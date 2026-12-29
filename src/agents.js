'use strict';
/* Hub des agents distants Dockage :
   - Enrôlement par jeton aléatoire 256 bits à usage unique (expire en 10 min, seul le hash SHA-256 est gardé en RAM).
   - Authentification cryptographique par paire de clés Ed25519 (défi aléatoire unique par connexion, anti-rejeu).
   - Liste blanche stricte d'opérations RPC + multiplexage des journaux temps réel (SSE).
   - Révocation immédiate par serveur + verrou lecture seule côté central (en plus du READ_ONLY côté agent). */
const crypto = require('crypto');
const zlib = require('zlib');
const { db, save, saveDeferred, record } = require('./store');
const { hostAllowed, clientIp } = require('./net');
const { acceptUpgrade, rejectUpgrade } = require('./ws');
const docker = require('./docker');
const checks = require('./checks');
const { MUTATING_OPS, IMG_ID_RE } = require('./core');

const ENROLL_TTL_MS = 10 * 60 * 1000;
const AUTH_TIMEOUT_MS = 10 * 1000;
const HEARTBEAT_MS = 25 * 1000;
const RPC_TIMEOUT_MS = 30 * 1000;
const PRE_AUTH_MAX_PAYLOAD = 16 * 1024;
const AUTHED_MAX_PAYLOAD = 4 * 1024 * 1024;
const MAX_PRE_AUTH_CONNS = 16;
const MAX_PENDING_ENROLL = 20;
const MAX_AGENTS = 64;
const MAX_CACHED_CHECKS = 2000;
const AGENT_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,47}$/;
const AGENT_ID_RE = /^[a-f0-9]{16,64}$/;
const ALLOWED_RPC_STATUS = new Set([400, 403, 404, 409, 429, 502, 503, 504]);
const safeRpcStatus = s => (Number.isInteger(s) && ALLOWED_RPC_STATUS.has(s) ? s : 502);
const safeCount = n => (Number.isInteger(n) && n >= 0 && n <= 100000 ? n : null);

db.agents = Object.assign(Object.create(null), db.agents || {});

// Jetons d'enrôlement en attente : tokenHashHex -> { name, readOnly, expiresAt, createdAt }
const enrollTokens = new Map();
// Connexions actives : agentId -> { ws, ip, connectedAt, alive, readOnlyAgent, version, host, summary, pending: Map, streams: Map, pingTimer }
const live = new Map();
// Vérifications automatiques déclenchées au redémarrage à froid d'un agent (évite les doublons)
const autoCheckInFlight = new Set();
// Mises à jour d'agents en cours : agentId -> { state, progress, phase, targetImageId, error, at, end, reconnectTimer }
const selfUpdates = new Map();
// Mises à jour d'agents en attente après un redémarrage de Dockage (enchaînement MAJ Dockage + agents) : agentId -> { at, expiresAt }
const pendingAgentUpdates = new Map();
let pendingAgentCleanupTimer = null;
let localImgCache = { at: 0, value: null };

async function localAgentImage({ fresh = false } = {}) {
  if (!fresh && Date.now() - localImgCache.at < 10000) return localImgCache.value;
  try {
    const img = await docker.inspectImage('dockage-agent:latest');
    if (img?.Config?.Labels?.['org.opencontainers.image.title'] === 'dockage-agent' && IMG_ID_RE.test(img.Id || '')) {
      localImgCache = {
        at: Date.now(),
        value: { id: img.Id, shortId: img.Id.slice(7, 19), created: img.Created || null, size: img.Size || 0 },
      };
      return localImgCache.value;
    }
  } catch {}
  localImgCache = { at: Date.now(), value: null };
  return null;
}

function publicSelfUpdate(job) {
  if (!job) return null;
  return { state: job.state, progress: job.progress, phase: job.phase, error: job.error || null, at: job.at, end: job.end || null };
}

function checkSelfUpdateReconnected(agentId, imageId, ip = '') {
  const job = selfUpdates.get(agentId);
  if (!job || job.state !== 'reconnecting') return;
  if (imageId && imageId === job.targetImageId) {
    if (job.reconnectTimer) { clearTimeout(job.reconnectTimer); job.reconnectTimer = null; }
    job.state = 'ok';
    job.progress = 100;
    job.phase = 'Agent mis à jour et reconnecté';
    job.end = Date.now();
    const a = db.agents[agentId];
    record('agent mis à jour', a?.name || agentId, ip, 'ok');
  }
}
// Rate limit simple par IP pour /api/agent/ws (anti-flood / brute-force jetons)
const wsRate = new Map(); // ip -> { count, resetAt }
let preAuthConns = 0;

function sha256Hex(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function keyFingerprint(pubPem) {
  const der = crypto.createPublicKey(pubPem).export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(der).digest('hex');
}

function allowWsIp(ip) {
  const now = Date.now();
  let rec = wsRate.get(ip);
  if (!rec || now > rec.resetAt) {
    if (!rec && wsRate.size >= 2000) {
      for (const [k, v] of wsRate) if (now > v.resetAt) wsRate.delete(k);
      while (wsRate.size >= 2000) wsRate.delete(wsRate.keys().next().value);
    }
    rec = { count: 0, resetAt: now + 60 * 1000 };
    wsRate.set(ip, rec);
  }
  rec.count++;
  return rec.count <= 30;
}

function pruneEnrollTokens() {
  const now = Date.now();
  for (const [k, v] of enrollTokens) if (now > v.expiresAt) enrollTokens.delete(k);
}

function createEnrollment({ name, readOnly = false } = {}) {
  pruneEnrollTokens();
  const cleanName = String(name || '').trim();
  if (!AGENT_NAME_RE.test(cleanName)) {
    throw Object.assign(new Error('Nom de serveur invalide (1 à 48 caractères : lettres, chiffres, espace, -, _, .)'), { status: 400 });
  }
  if (Object.keys(db.agents).length >= MAX_AGENTS) {
    throw Object.assign(new Error(`Nombre maximal de serveurs atteint (${MAX_AGENTS})`), { status: 400 });
  }
  if (enrollTokens.size >= MAX_PENDING_ENROLL) {
    const oldest = enrollTokens.keys().next().value;
    if (oldest) enrollTokens.delete(oldest);
  }
  const token = 'dkg_enr_' + crypto.randomBytes(24).toString('base64url');
  const hash = sha256Hex(token);
  const expiresAt = Date.now() + ENROLL_TTL_MS;
  enrollTokens.set(hash, { name: cleanName, readOnly: !!readOnly, expiresAt, createdAt: Date.now() });
  return { token, name: cleanName, readOnly: !!readOnly, expiresAt };
}

function publicAgent(a) {
  const conn = live.get(a.id);
  const online = !!conn && !conn.ws.closed;
  const su = selfUpdates.get(a.id);
  const suAge = su ? Date.now() - (su.end || su.at) : Infinity;
  const suVisible = !!(su && (
    su.state === 'running' || su.state === 'reconnecting'
    || (su.state === 'err' && suAge < 60000)
  ));
  const pend = !suVisible ? pendingAgentUpdates.get(a.id) : null;
  const pendVisible = !!(pend && Date.now() <= pend.expiresAt);
  const selfUpdateJob = suVisible
    ? publicSelfUpdate(su)
    : (pendVisible ? { state: 'running', progress: 2, phase: 'En attente de reconnexion de l’agent…', error: null, at: pend.at, end: null } : null);
  return {
    id: a.id,
    name: a.name,
    online,
    readOnly: !!a.readOnly || !!conn?.readOnlyAgent,
    readOnlyPolicy: !!a.readOnly,
    readOnlyAgent: !!conn?.readOnlyAgent,
    allowSelfUpdate: !!conn?.allowSelfUpdate && !a.readOnly && !conn?.readOnlyAgent,
    selfUpdateAvailable: !!conn?.selfUpdateAvailable,
    caps: Array.isArray(conn?.caps) ? conn.caps : [],
    imageId: conn?.imageId || a.imageId || '',
    selfUpdateJob,
    fingerprint: a.fingerprint || '',
    hostname: conn?.host?.name || a.hostname || '',
    dockerVersion: conn?.host?.version || a.dockerVersion || '',
    cpus: conn?.host?.cpus || a.cpus || 0,
    mem: conn?.host?.mem || a.mem || 0,
    agentVersion: conn?.version || a.agentVersion || '',
    containers: conn?.summary?.containers ?? a.lastContainers ?? null,
    running: conn?.summary?.running ?? a.lastRunning ?? null,
    updates: conn?.summary?.updates ?? a.lastUpdates ?? null,
    ip: conn?.ip || a.lastIp || '',
    publicHost: a.publicHost || '',
    createdAt: a.createdAt || null,
    connectedAt: conn?.connectedAt || null,
    lastSeen: online ? Date.now() : (a.lastSeen || null),
  };
}

function getLocalName() {
  return typeof db.localName === 'string' && AGENT_NAME_RE.test(db.localName) ? db.localName : 'Local';
}

function setLocalName(raw) {
  const clean = String(raw || '').trim();
  if (!clean) {
    delete db.localName;
    save();
    return { name: 'Local', custom: false };
  }
  if (!AGENT_NAME_RE.test(clean)) {
    throw Object.assign(new Error('Nom de serveur invalide (1 à 48 caractères : lettres, chiffres, espace, -, _, .)'), { status: 400 });
  }
  db.localName = clean;
  save();
  return { name: clean, custom: true };
}

function listAgents() {
  return Object.values(db.agents)
    .map(publicAgent)
    .sort((a, b) => a.name.localeCompare(b.name));
}

function getAgent(id) {
  if (!AGENT_ID_RE.test(String(id || ''))) return null;
  return db.agents[id] || null;
}

function updateAgent(id, patch = {}) {
  const a = getAgent(id);
  if (!a) throw Object.assign(new Error('Serveur introuvable'), { status: 404 });
  if (patch.name !== undefined) {
    const clean = String(patch.name || '').trim();
    if (!AGENT_NAME_RE.test(clean)) {
      throw Object.assign(new Error('Nom de serveur invalide'), { status: 400 });
    }
    a.name = clean;
  }
  if (patch.readOnly !== undefined) {
    a.readOnly = !!patch.readOnly;
  }
  if (patch.publicHost !== undefined) {
    const cleanHost = String(patch.publicHost || '').trim().slice(0, 128);
    if (cleanHost && !/^(https?:\/\/)?[A-Za-z0-9._:-]{1,120}$/.test(cleanHost)) {
      throw Object.assign(new Error('Adresse publique invalide (ex. 192.168.1.20 ou nas.local)'), { status: 400 });
    }
    a.publicHost = cleanHost;
  }
  save();
  return publicAgent(a);
}

function revokeAgent(id) {
  const a = getAgent(id);
  if (!a) throw Object.assign(new Error('Serveur introuvable'), { status: 404 });
  const name = a.name;
  delete db.agents[id];
  checks.clearNodeNotifications(id);
  save();
  const conn = live.get(id);
  if (conn) {
    cleanupConn(id, conn, 'Serveur révoqué');
    conn.ws.close(4003, 'revoked');
  }
  return { id, name };
}

function cleanupConn(agentId, conn, reason = 'Agent déconnecté', { persist = true } = {}) {
  if (conn.pingTimer) { clearInterval(conn.pingTimer); conn.pingTimer = null; }
  for (const [, p] of conn.pending) {
    clearTimeout(p.timer);
    p.reject(Object.assign(new Error(reason), { status: 503 }));
  }
  conn.pending.clear();
  for (const [, s] of conn.streams) {
    try { s.onEnd?.(); } catch {}
  }
  conn.streams.clear();
  for (const [, ex] of conn.execs || []) {
    try { ex.onEnd?.(); } catch {}
  }
  conn.execs?.clear();
  if (live.get(agentId) === conn) {
    live.delete(agentId);
    const a = db.agents[agentId];
    if (a) { a.lastSeen = Date.now(); if (persist) saveDeferred(); }
  }
}

function attachAuthenticated(agentId, ws, ip, meta = {}) {
  const prev = live.get(agentId);
  if (prev && prev.ws !== ws) {
    cleanupConn(agentId, prev, 'Nouvelle connexion de cet agent');
    prev.ws.close(4001, 'replaced');
  }

  const cleanImageId = IMG_ID_RE.test(String(meta.imageId || '')) ? String(meta.imageId) : '';
  const conn = {
    ws,
    ip,
    connectedAt: Date.now(),
    alive: true,
    readOnlyAgent: !!meta.readOnly,
    allowSelfUpdate: !!meta.allowSelfUpdate && !meta.readOnly,
    caps: Array.isArray(meta.caps) ? meta.caps.filter(x => typeof x === 'string').slice(0, 16) : [],
    imageId: cleanImageId,
    version: String(meta.version || '').slice(0, 32),
    host: meta.host || null,
    summary: meta.summary || null,
    pending: new Map(),
    streams: new Map(),
    execs: new Map(),
    pingTimer: null,
  };
  live.set(agentId, conn);

  const a = db.agents[agentId];
  if (a) {
    a.lastSeen = Date.now();
    a.lastIp = ip;
    if (cleanImageId) a.imageId = cleanImageId;
    if (meta.version) a.agentVersion = String(meta.version).slice(0, 32);
    if (meta.host?.name) a.hostname = String(meta.host.name).slice(0, 128);
    if (meta.host?.version) a.dockerVersion = String(meta.host.version).slice(0, 64);
    if (meta.host?.cpus) a.cpus = Number(meta.host.cpus) || 0;
    if (meta.host?.mem) a.mem = Number(meta.host.mem) || 0;
    saveDeferred();
  }
  if (cleanImageId) checkSelfUpdateReconnected(agentId, cleanImageId, ip);

  ws.on('pong', () => { conn.alive = true; });
  conn.pingTimer = setInterval(() => {
    if (!conn.alive) {
      ws.close(4002, 'heartbeat timeout');
      cleanupConn(agentId, conn, 'Délai de réponse dépassé');
      return;
    }
    conn.alive = false;
    ws.ping();
  }, HEARTBEAT_MS);
  conn.pingTimer.unref();

  ws.on('close', () => {
    if (live.get(agentId) === conn) {
      cleanupConn(agentId, conn);
    }
  });

  return conn;
}

function handleUpgrade(req, socket, head) {
  const path = String(req.url || '').split('?')[0];
  if (path !== '/api/agent/ws') {
    rejectUpgrade(socket, 404, 'Not Found');
    return;
  }
  // Un vrai agent Dockage n'envoie jamais d'en-tête Origin : bloque les connexions WebSocket cross-site depuis un navigateur.
  if (req.headers.origin) {
    rejectUpgrade(socket, 403, 'Forbidden');
    return;
  }
  if (!hostAllowed(req)) {
    rejectUpgrade(socket, 421, 'Misdirected Request');
    return;
  }
  const ip = clientIp(req);
  if (!allowWsIp(ip)) {
    rejectUpgrade(socket, 429, 'Too Many Requests');
    return;
  }
  if (preAuthConns >= MAX_PRE_AUTH_CONNS) {
    rejectUpgrade(socket, 503, 'Service Unavailable');
    return;
  }

  const ws = acceptUpgrade(req, socket, head, { maxPayload: PRE_AUTH_MAX_PAYLOAD });
  if (!ws) return;

  preAuthConns++;
  let preAuthReleased = false;
  const releasePreAuth = () => { if (!preAuthReleased) { preAuthReleased = true; preAuthConns = Math.max(0, preAuthConns - 1); } };

  const nonce = crypto.randomBytes(32).toString('hex');
  let agentId = null;
  let conn = null;

  const authTimer = setTimeout(() => {
    if (!agentId) ws.close(4000, 'auth timeout');
  }, AUTH_TIMEOUT_MS);
  authTimer.unref();

  ws.sendJson({ type: 'hello', nonce, ts: Date.now() });

  ws.on('close', () => { clearTimeout(authTimer); releasePreAuth(); });
  ws.on('error', () => { clearTimeout(authTimer); releasePreAuth(); });

  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { ws.close(1003, 'invalid json'); return; }
    if (!msg || typeof msg !== 'object') { ws.close(1003, 'invalid frame'); return; }

    // Phase 1 : authentification ou enrôlement obligatoire sur le 1er message
    if (!agentId) {
      clearTimeout(authTimer);

      if (msg.type === 'enroll') {
        pruneEnrollTokens();
        const token = String(msg.token || '');
        const hash = sha256Hex(token);
        const pending = enrollTokens.get(hash);
        if (!pending || Date.now() > pending.expiresAt) {
          enrollTokens.delete(hash);
          record('enrôlement agent refusé', 'jeton invalide ou expiré', ip, 'err');
          ws.sendJson({ type: 'error', error: 'Jeton d’enrôlement invalide ou expiré' });
          ws.close(4003, 'invalid enroll token');
          return;
        }
        const pubPem = String(msg.publicKey || '');
        const sigB64 = String(msg.sig || '');
        const hostname = String(msg.hostname || '').slice(0, 128);
        let pubKey;
        try {
          pubKey = crypto.createPublicKey(pubPem);
          if (pubKey.asymmetricKeyType !== 'ed25519') throw new Error('ed25519 requis');
        } catch {
          ws.sendJson({ type: 'error', error: 'Clé publique Ed25519 invalide' });
          ws.close(4003, 'invalid public key');
          return;
        }
        const payload = Buffer.from(`enroll:${nonce}:${hash}:${hostname}`);
        let validSig = false;
        try { validSig = crypto.verify(null, payload, pubKey, Buffer.from(sigB64, 'base64')); } catch { validSig = false; }
        if (!validSig) {
          record('enrôlement agent refusé', 'signature Ed25519 invalide', ip, 'err');
          ws.sendJson({ type: 'error', error: 'Signature invalide' });
          ws.close(4003, 'invalid signature');
          return;
        }

        // Consomme le jeton immédiatement (usage unique)
        enrollTokens.delete(hash);
        if (Object.keys(db.agents).length >= MAX_AGENTS) {
          ws.sendJson({ type: 'error', error: `Nombre maximal de serveurs atteint (${MAX_AGENTS})` });
          ws.close(4003, 'agent limit');
          return;
        }
        const newId = crypto.randomBytes(16).toString('hex');
        const fp = keyFingerprint(pubPem);
        db.agents[newId] = {
          id: newId,
          name: pending.name,
          publicKey: pubPem,
          fingerprint: fp,
          readOnly: !!pending.readOnly,
          hostname,
          agentVersion: String(msg.version || '').slice(0, 32),
          createdAt: Date.now(),
          lastSeen: Date.now(),
          lastIp: ip,
        };
        releasePreAuth();
        ws.maxPayload = AUTHED_MAX_PAYLOAD;
        agentId = newId;
        conn = attachAuthenticated(agentId, ws, ip, { readOnly: !!msg.readOnly, allowSelfUpdate: !!msg.allowSelfUpdate, caps: msg.caps, imageId: msg.imageId, version: msg.version, host: msg.host });
        save();
        record('agent enrôlé', `${pending.name} (${fp.slice(0, 12)})`, ip, 'ok');
        ws.sendJson({ type: 'enrolled', agentId: newId, name: pending.name });
        return;
      }

      if (msg.type === 'auth') {
        const id = String(msg.agentId || '');
        const ts = Number(msg.ts || 0);
        const sigB64 = String(msg.sig || '');
        const a = getAgent(id);
        if (!a || !a.publicKey) {
          ws.sendJson({ type: 'error', error: 'Agent inconnu ou révoqué' });
          ws.close(4003, 'unknown agent');
          return;
        }
        if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 60 * 1000) {
          ws.sendJson({ type: 'error', error: 'Horodatage hors tolérance' });
          ws.close(4003, 'clock skew');
          return;
        }
        const payload = Buffer.from(`auth:${id}:${nonce}:${ts}`);
        let validSig = false;
        try {
          validSig = crypto.verify(null, payload, crypto.createPublicKey(a.publicKey), Buffer.from(sigB64, 'base64'));
        } catch { validSig = false; }
        if (!validSig) {
          record('connexion agent refusée', `${a.name} : signature invalide`, ip, 'err');
          ws.sendJson({ type: 'error', error: 'Signature invalide' });
          ws.close(4003, 'invalid signature');
          return;
        }
        releasePreAuth();
        ws.maxPayload = AUTHED_MAX_PAYLOAD;
        agentId = id;
        conn = attachAuthenticated(agentId, ws, ip, { readOnly: !!msg.readOnly, allowSelfUpdate: !!msg.allowSelfUpdate, caps: msg.caps, imageId: msg.imageId, version: msg.version, host: msg.host });
        ws.sendJson({ type: 'authed', agentId: id, name: a.name });
        if (pendingAgentUpdates.has(id)) {
          setTimeout(() => { void consumePendingUpdate(id); }, 150).unref?.();
        }
        return;
      }

      ws.close(4003, 'auth required');
      return;
    }

    // Phase 2 : messages d'un agent authentifié
    conn.alive = true;
    if (msg.type === 'res' && typeof msg.id === 'string') {
      const p = conn.pending.get(msg.id);
      if (!p) return;
      conn.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.data);
      else p.reject(Object.assign(new Error(String(msg.error || 'Erreur de l’agent distant').slice(0, 300)), { status: safeRpcStatus(msg.status) }));
      return;
    }
    if (msg.type === 'status') {
      const a = db.agents[agentId];
      let dirty = false;
      if (msg.host && typeof msg.host === 'object') {
        const host = {
          name: String(msg.host.name || '').slice(0, 128),
          version: String(msg.host.version || '').slice(0, 64),
          cpus: Math.max(0, Math.min(4096, Number(msg.host.cpus) || 0)),
          mem: Math.max(0, Number(msg.host.mem) || 0),
        };
        conn.host = host;
        if (a) {
          if (host.name && a.hostname !== host.name) { a.hostname = host.name; dirty = true; }
          if (host.version && a.dockerVersion !== host.version) { a.dockerVersion = host.version; dirty = true; }
          if (host.cpus && a.cpus !== host.cpus) { a.cpus = host.cpus; dirty = true; }
          if (host.mem && a.mem !== host.mem) { a.mem = host.mem; dirty = true; }
        }
      }
      if (msg.summary && typeof msg.summary === 'object') {
        const containers = safeCount(msg.summary.containers);
        const running = safeCount(msg.summary.running);
        const updates = safeCount(msg.summary.updates);
        if (containers !== null && running !== null && updates !== null) {
          const hasChecked = msg.summary.checked === true || updates > 0 || !a?.cachedLastCheck;
          const effectiveUpdates = hasChecked ? updates : (a?.lastUpdates ?? updates);
          conn.summary = { containers, running, updates: effectiveUpdates, checked: msg.summary.checked === true };
          if (a) {
            if (a.lastContainers !== containers) { a.lastContainers = containers; dirty = true; }
            if (a.lastRunning !== running) { a.lastRunning = running; dirty = true; }
            if (hasChecked && a.lastUpdates !== updates) { a.lastUpdates = updates; dirty = true; }
            a.lastSeen = Date.now();
          }
        }
      }
      if (typeof msg.readOnly === 'boolean') conn.readOnlyAgent = msg.readOnly;
      if (typeof msg.allowSelfUpdate === 'boolean') conn.allowSelfUpdate = msg.allowSelfUpdate && !conn.readOnlyAgent;
      if (typeof msg.selfUpdateAvailable === 'boolean') conn.selfUpdateAvailable = msg.selfUpdateAvailable;
      if (Array.isArray(msg.caps)) conn.caps = msg.caps.filter(x => typeof x === 'string').slice(0, 16);
      if (IMG_ID_RE.test(String(msg.imageId || ''))) {
        conn.imageId = String(msg.imageId);
        if (a && a.imageId !== conn.imageId) { a.imageId = conn.imageId; dirty = true; }
        checkSelfUpdateReconnected(agentId, conn.imageId, conn.ip);
      }
      if (dirty) saveDeferred();
      return;
    }
    if (msg.type === 'log' && typeof msg.streamId === 'string') {
      const st = conn.streams.get(msg.streamId);
      if (st) st.onLine?.({ t: msg.t || null, s: msg.s || 1, ...(msg.svc ? { svc: String(msg.svc).slice(0, 128) } : {}), l: String(msg.l ?? '') });
      return;
    }
    if (msg.type === 'log.end' && typeof msg.streamId === 'string') {
      const st = conn.streams.get(msg.streamId);
      if (st) {
        conn.streams.delete(msg.streamId);
        st.onEnd?.();
      }
      return;
    }
    if (msg.type === 'exec.out' && typeof msg.sessionId === 'string') {
      const ex = conn.execs.get(msg.sessionId);
      if (ex) ex.onData?.(String(msg.data ?? ''));
      return;
    }
    if (msg.type === 'exec.end' && typeof msg.sessionId === 'string') {
      const ex = conn.execs.get(msg.sessionId);
      if (ex) {
        conn.execs.delete(msg.sessionId);
        ex.onEnd?.();
      }
    }
  });
}

function call(agentId, op, params = {}, { timeout = RPC_TIMEOUT_MS } = {}) {
  const a = getAgent(agentId);
  if (!a) return Promise.reject(Object.assign(new Error('Serveur distant introuvable'), { status: 404 }));
  const conn = live.get(agentId);
  if (!conn || conn.ws.closed) {
    return Promise.reject(Object.assign(new Error(`Le serveur « ${a.name} » est hors ligne`), { status: 503 }));
  }
  if (MUTATING_OPS.has(op) && (a.readOnly || conn.readOnlyAgent)) {
    return Promise.reject(Object.assign(new Error(`Le serveur « ${a.name} » est en lecture seule`), { status: 403 }));
  }

  return new Promise((resolve, reject) => {
    const id = crypto.randomBytes(8).toString('hex');
    const timer = setTimeout(() => {
      conn.pending.delete(id);
      reject(Object.assign(new Error(`Le serveur « ${a.name} » ne répond pas (délai dépassé)`), { status: 504 }));
    }, timeout);
    timer.unref();
    conn.pending.set(id, { resolve, reject, timer });
    if (!conn.ws.sendJson({ type: 'req', id, op, params })) {
      clearTimeout(timer);
      conn.pending.delete(id);
      reject(Object.assign(new Error(`Envoi impossible vers « ${a.name} »`), { status: 503 }));
    }
  });
}

async function openLogStream(agentId, { containerId, tail = 300, onLine, onEnd }) {
  const a = getAgent(agentId);
  if (!a) throw Object.assign(new Error('Serveur distant introuvable'), { status: 404 });
  const conn = live.get(agentId);
  if (!conn || conn.ws.closed) {
    throw Object.assign(new Error(`Le serveur « ${a.name} » est hors ligne`), { status: 503 });
  }
  const streamId = crypto.randomBytes(8).toString('hex');
  conn.streams.set(streamId, { onLine, onEnd });
  try {
    await call(agentId, 'logs.open', { streamId, id: containerId, tail });
  } catch (e) {
    conn.streams.delete(streamId);
    throw e;
  }
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    conn.streams.delete(streamId);
    if (!conn.ws.closed) conn.ws.sendJson({ type: 'logs.close', streamId });
  };
}

async function openStackLogStream(agentId, { project, tail = 200, onLine, onEnd }) {
  const a = getAgent(agentId);
  if (!a) throw Object.assign(new Error('Serveur distant introuvable'), { status: 404 });
  const conn = live.get(agentId);
  if (!conn || conn.ws.closed) {
    throw Object.assign(new Error(`Le serveur « ${a.name} » est hors ligne`), { status: 503 });
  }
  const streamId = crypto.randomBytes(8).toString('hex');
  conn.streams.set(streamId, { onLine, onEnd });
  try {
    await call(agentId, 'stacks.logs.open', { streamId, project, tail });
  } catch (e) {
    conn.streams.delete(streamId);
    throw e;
  }
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    conn.streams.delete(streamId);
    if (!conn.ws.closed) conn.ws.sendJson({ type: 'logs.close', streamId });
  };
}

async function openExecStream(agentId, { containerId, shell = '/bin/sh', cols = 80, rows = 24, onData, onEnd }) {
  const a = getAgent(agentId);
  if (!a) throw Object.assign(new Error('Serveur distant introuvable'), { status: 404 });
  const conn = live.get(agentId);
  if (!conn || conn.ws.closed) {
    throw Object.assign(new Error(`Le serveur « ${a.name} » est hors ligne`), { status: 503 });
  }
  if (a.readOnly || conn.readOnlyAgent) {
    throw Object.assign(new Error(`Le serveur « ${a.name} » est en lecture seule`), { status: 403 });
  }
  const sessionId = crypto.randomBytes(8).toString('hex');
  conn.execs.set(sessionId, { onData, onEnd });
  try {
    await call(agentId, 'exec.open', { sessionId, id: containerId, shell, cols, rows });
  } catch (e) {
    conn.execs.delete(sessionId);
    throw e;
  }
  let closed = false;
  return {
    write(data) {
      if (closed || conn.ws.closed) return;
      conn.ws.sendJson({ type: 'exec.in', sessionId, data: String(data ?? '') });
    },
    resize(c, r) {
      if (closed || conn.ws.closed) return;
      conn.ws.sendJson({ type: 'exec.resize', sessionId, cols: c, rows: r });
    },
    close() {
      if (closed) return;
      closed = true;
      conn.execs.delete(sessionId);
      if (!conn.ws.closed) conn.ws.sendJson({ type: 'exec.close', sessionId });
    },
  };
}

function syncOverview(agentId, data) {
  const a = getAgent(agentId);
  if (!a || !data || !Array.isArray(data.containers)) return data;
  if (data.lastCheck > 0) {
    const nextChecks = Object.create(null);
    let updates = 0, count = 0;
    for (const c of data.containers) {
      if (count >= MAX_CACHED_CHECKS) break;
      const cname = typeof c?.name === 'string' ? c.name.slice(0, 255) : '';
      if (!cname) continue;
      if (c.check && typeof c.check === 'object') {
        const st = ['update', 'uptodate', 'local', 'pinned', 'error'].includes(c.check.state) ? c.check.state : 'error';
        nextChecks[cname] = {
          state: st,
          ref: typeof c.check.ref === 'string' ? c.check.ref.slice(0, 300) : undefined,
          at: Number.isFinite(c.check.at) ? c.check.at : Date.now(),
          ...(c.check.error ? { error: String(c.check.error).slice(0, 300) } : {}),
          ...(Number.isFinite(c.check.seenAt) ? { seenAt: c.check.seenAt } : {}),
        };
        count++;
      }
      if (c.check?.state === 'update' && !c.self) updates++;
    }
    const prevKey = `${a.cachedLastCheck || 0}:${a.lastUpdates ?? -1}`;
    const nextKey = `${data.lastCheck}:${updates}`;
    a.cachedChecks = nextChecks;
    a.cachedLastCheck = data.lastCheck;
    a.lastUpdates = updates;
    const conn = live.get(agentId);
    if (conn?.summary) conn.summary.updates = updates;
    if (prevKey !== nextKey) saveDeferred();
    return data;
  }

  // L'agent vient de redémarrer sans historique en RAM : on réaffiche le dernier état connu et on relance une recherche en fond.
  if (!data.checking && !autoCheckInFlight.has(agentId) && live.has(agentId)) {
    autoCheckInFlight.add(agentId);
    call(agentId, 'updates.check', {}, { timeout: 120000 })
      .then(r => checks.notifyAvailable(agentId, a.name, r))
      .catch(() => {})
      .finally(() => { autoCheckInFlight.delete(agentId); });
  }
  const cached = a.cachedChecks;
  if (!cached || typeof cached !== 'object') {
    return autoCheckInFlight.has(agentId) ? { ...data, checking: true } : data;
  }
  let updates = 0;
  const containers = data.containers.map(c => {
    const prev = !c.check ? cached[c.name] : null;
    const check = prev && (!prev.ref || prev.ref === c.image) ? prev : c.check;
    if (check?.state === 'update' && !c.self) updates++;
    return check === c.check ? c : { ...c, check };
  });
  const conn = live.get(agentId);
  if (conn?.summary && conn.summary.updates === 0 && updates > 0) conn.summary.updates = updates;
  return {
    ...data,
    containers,
    lastCheck: a.cachedLastCheck || 0,
    checking: !!data.checking || autoCheckInFlight.has(agentId),
  };
}

async function startSelfUpdate(agentId, { forcePull = false } = {}) {
  const a = getAgent(agentId);
  if (!a) throw Object.assign(new Error('Serveur distant introuvable'), { status: 404 });
  const conn = live.get(agentId);
  if (!conn || conn.ws.closed) throw Object.assign(new Error(`Le serveur « ${a.name} » est hors ligne`), { status: 503 });
  if (a.readOnly || conn.readOnlyAgent) throw Object.assign(new Error(`Le serveur « ${a.name} » est en lecture seule`), { status: 403 });
  if (!conn.allowSelfUpdate) {
    throw Object.assign(new Error(`L’auto-mise à jour est désactivée sur « ${a.name} ». Ajoutez ALLOW_SELF_UPDATE=true dans son docker-compose.yml.`), { status: 403 });
  }
  const existing = selfUpdates.get(agentId);
  if (existing && (existing.state === 'running' || existing.state === 'reconnecting')) {
    throw Object.assign(new Error(`Une mise à jour de « ${a.name} » est déjà en cours`), { status: 409 });
  }
  const localImg = await localAgentImage({ fresh: true });
  const canPushLocal = !!(localImg && (!conn.imageId || conn.imageId !== localImg.id));
  if (!canPushLocal && !conn.selfUpdateAvailable && !forcePull) {
    if (localImg && conn.imageId === localImg.id) {
      throw Object.assign(new Error(`L’agent « ${a.name} » utilise déjà la dernière image dockage-agent:latest.`), { status: 409 });
    }
    throw Object.assign(new Error('Image dockage-agent:latest introuvable sur le serveur central et aucune mise à jour GHCR détectée pour cet agent.'), { status: 404 });
  }

  const job = {
    state: 'running',
    progress: 3,
    phase: canPushLocal ? 'Préparation de l’envoi…' : 'Téléchargement depuis le registre (GHCR)…',
    targetImageId: canPushLocal ? localImg.id : null,
    at: Date.now(),
    end: null,
    error: null,
    reconnectTimer: null,
  };
  selfUpdates.set(agentId, job);
  if (canPushLocal) void runSelfUpdatePush(agentId, a.name, localImg, job);
  else void runSelfUpdatePull(agentId, a.name, job);
  return publicSelfUpdate(job);
}

async function consumePendingUpdate(agentId) {
  const entry = pendingAgentUpdates.get(agentId);
  if (!entry) return false;
  if (Date.now() > entry.expiresAt) {
    pendingAgentUpdates.delete(agentId);
    return false;
  }
  const a = getAgent(agentId);
  const name = a?.name || agentId;
  try {
    await startSelfUpdate(agentId, { forcePull: true });
    pendingAgentUpdates.delete(agentId);
    record('mise à jour de l’agent lancée (suite à MAJ Dockage)', name, '', 'ok');
    return true;
  } catch (e) {
    // Erreur transitoire (agent brièvement déconnecté pendant la fenêtre de reconnexion) : on garde l'entrée jusqu'au TTL.
    if (e?.status === 503 && Date.now() < entry.expiresAt) return false;
    pendingAgentUpdates.delete(agentId);
    record('mise à jour agent ignorée (suite à MAJ Dockage)', `${name} : ${e.message || 'impossible'}`, '', 'err');
    return false;
  }
}

function schedulePostRebootUpdates(agentIds, { ttlMs = 5 * 60 * 1000 } = {}) {
  const now = Date.now();
  const expiresAt = now + ttlMs;
  const scheduled = [];
  for (const raw of (Array.isArray(agentIds) ? agentIds : []).slice(0, MAX_AGENTS)) {
    const id = String(raw || '');
    if (!AGENT_ID_RE.test(id) || !getAgent(id) || pendingAgentUpdates.has(id)) continue;
    pendingAgentUpdates.set(id, { at: now, expiresAt });
    scheduled.push(id);
  }
  if (!scheduled.length) return [];
  if (pendingAgentCleanupTimer) clearTimeout(pendingAgentCleanupTimer);
  pendingAgentCleanupTimer = setTimeout(() => {
    const t = Date.now();
    for (const [id, entry] of pendingAgentUpdates) {
      if (t >= entry.expiresAt) {
        pendingAgentUpdates.delete(id);
        const a = getAgent(id);
        record('mise à jour agent expirée (suite à MAJ Dockage)', `${a?.name || id} : non reconnecté dans le délai imparti`, '', 'err');
      }
    }
    pendingAgentCleanupTimer = null;
  }, ttlMs + 1000);
  pendingAgentCleanupTimer.unref?.();

  // Déclenche immédiatement pour les agents déjà reconnectés avant l'appel.
  for (const id of scheduled) {
    const conn = live.get(id);
    if (conn && !conn.ws.closed) {
      setTimeout(() => { void consumePendingUpdate(id); }, 150).unref?.();
    }
  }
  return scheduled;
}

async function runSelfUpdatePull(agentId, name, job) {
  try {
    job.progress = 25;
    job.phase = 'Téléchargement de la nouvelle image sur le serveur distant…';
    const r = await call(agentId, 'agent.update.pull', {}, { timeout: 300000 });
    if (r?.upToDate) {
      job.state = 'ok';
      job.progress = 100;
      job.phase = 'Agent déjà à jour';
      job.end = Date.now();
      return;
    }
    if (r?.to) job.targetImageId = r.to;
    job.state = 'reconnecting';
    job.progress = 85;
    job.phase = 'Remplacement et redémarrage de l’agent…';
    const curConn = live.get(agentId);
    if (curConn) curConn.selfUpdateAvailable = false;
    job.reconnectTimer = setTimeout(() => {
      if (job.state === 'reconnecting') {
        job.state = 'err';
        job.error = 'L’agent ne s’est pas reconnecté avec la nouvelle image dans les 90 s (vérifiez ses journaux).';
        job.end = Date.now();
        record('mise à jour agent échouée', `${name} : délai de reconnexion dépassé`, '', 'err');
      }
    }, 90000);
    job.reconnectTimer.unref?.();
  } catch (e) {
    job.state = 'err';
    job.error = e.message || 'Mise à jour de l’agent échouée';
    job.end = Date.now();
    record('mise à jour agent échouée', `${name} : ${job.error}`, '', 'err');
  }
}

async function runSelfUpdatePush(agentId, name, localImg, job) {
  const transferId = crypto.randomBytes(16).toString('hex');
  let rawStream = null;
  let startedRemote = false;
  try {
    job.progress = 5;
    job.phase = 'Préparation de l’agent distant…';
    await call(agentId, 'agent.update.start', { transferId, imageId: localImg.id, gzip: true }, { timeout: 30000 });
    startedRemote = true;

    job.progress = 8;
    job.phase = 'Export et envoi de l’image…';
    rawStream = await docker.exportImageStream('dockage-agent:latest');
    const gzip = zlib.createGzip({ level: 6 });
    rawStream.on('error', e => gzip.destroy(e));
    rawStream.pipe(gzip);

    const CHUNK_SIZE = 192 * 1024;
    const hash = crypto.createHash('sha256');
    const estCompressed = Math.max(1024 * 1024, Math.round((localImg.size || 150e6) * 0.36));
    let buf = Buffer.alloc(0);
    let sent = 0;

    const flushChunk = async slice => {
      hash.update(slice);
      await call(agentId, 'agent.update.chunk', { transferId, data: slice.toString('base64') }, { timeout: 60000 });
      sent += slice.length;
      job.progress = Math.min(74, 8 + Math.round((sent / estCompressed) * 66));
      job.phase = `Envoi de l’image (${(sent / 1048576).toFixed(1).replace('.', ',')} Mo)…`;
    };

    for await (const piece of gzip) {
      buf = buf.length ? Buffer.concat([buf, piece]) : piece;
      while (buf.length >= CHUNK_SIZE) {
        const slice = buf.subarray(0, CHUNK_SIZE);
        buf = buf.subarray(CHUNK_SIZE);
        await flushChunk(slice);
      }
    }
    if (buf.length) await flushChunk(buf);

    const sha256 = hash.digest('hex');
    job.progress = 78;
    job.phase = 'Chargement et vérification de l’image…';
    await call(agentId, 'agent.update.finish', { transferId, sha256 }, { timeout: 120000 });

    job.state = 'reconnecting';
    job.progress = 88;
    job.phase = 'Redémarrage de l’agent distant…';
    // Si l'agent s'est déjà reconnecté très vite avec la nouvelle image (tests ou LAN ultra-rapide) :
    const curConn = live.get(agentId);
    if (curConn && !curConn.ws.closed && curConn.imageId === localImg.id) {
      checkSelfUpdateReconnected(agentId, curConn.imageId, curConn.ip);
      return;
    }
    job.reconnectTimer = setTimeout(() => {
      if (job.state === 'reconnecting') {
        job.state = 'err';
        job.phase = 'Délai de reconnexion dépassé';
        job.error = 'L’agent n’a pas confirmé la nouvelle image sous 90 s (vérifiez ses journaux sur le serveur distant).';
        job.end = Date.now();
        record('échec mise à jour agent', `${name} : délai de reconnexion dépassé`, '', 'err');
      }
    }, 90 * 1000);
    job.reconnectTimer.unref?.();
  } catch (e) {
    try { rawStream?.destroy(); } catch {}
    if (startedRemote) call(agentId, 'agent.update.abort', { transferId }, { timeout: 5000 }).catch(() => {});
    job.state = 'err';
    job.phase = 'Échec';
    job.error = e.message || 'Mise à jour de l’agent impossible';
    job.end = Date.now();
    record('échec mise à jour agent', `${name} : ${job.error}`, '', 'err');
  }
}

function closeAll() {
  if (pendingAgentCleanupTimer) { clearTimeout(pendingAgentCleanupTimer); pendingAgentCleanupTimer = null; }
  pendingAgentUpdates.clear();
  for (const job of selfUpdates.values()) if (job.reconnectTimer) clearTimeout(job.reconnectTimer);
  const entries = [...live.entries()];
  for (const [id, conn] of entries) {
    cleanupConn(id, conn, 'Arrêt de Dockage', { persist: false });
    conn.ws.close(1001, 'shutdown');
  }
  if (entries.length) save();
}

module.exports = {
  createEnrollment,
  getLocalName,
  setLocalName,
  listAgents,
  getAgent,
  updateAgent,
  revokeAgent,
  handleUpgrade,
  call,
  syncOverview,
  openLogStream,
  openStackLogStream,
  openExecStream,
  localAgentImage,
  startSelfUpdate,
  schedulePostRebootUpdates,
  closeAll,
  AGENT_ID_RE,
  AGENT_NAME_RE,
};
