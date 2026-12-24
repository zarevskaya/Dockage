'use strict';
/* Gestion des serveurs distants (agents Dockage) : liste, enrôlement par jeton unique,
   modification (nom / lecture seule) et révocation immédiate. */
const agents = require('../agents');
const auth = require('../auth');
const config = require('../config');
const docker = require('../docker');
const hostcpu = require('../hostcpu');
const stats = require('../stats');
const disks = require('../disks');
const { SELF_LABEL } = require('../updater');
const { isHttps } = require('../net');
const { db, save, audit } = require('../store');
const { limits } = require('./auth');

const nameOf = c => (c.Names?.[0] || '').replace(/^\//, '');

function extractMetrics({ containersList, hostInfo, hostSnap, statsSnap, disksSnap }) {
  const list = Array.isArray(containersList) ? containersList : [];
  const running = list.filter(c => c.state === 'running' || c.State === 'running').length;
  const unhealthy = list.filter(c => {
    const h = c.health ?? (/\(unhealthy\)/.test(c.Status || '') ? 'unhealthy' : null);
    return h === 'unhealthy';
  }).length;
  const stopped = list.length - running;
  const updates = list.filter(c => {
    if (c.self !== undefined) return !c.self && c.check?.state === 'update';
    const name = nameOf(c);
    return !c.Labels?.[SELF_LABEL] && db.checks?.[name]?.state === 'update';
  }).length;

  const cpus = hostSnap?.cores || hostInfo?.cpus || hostInfo?.NCPU || 0;
  const memTotal = hostSnap?.memTotal || hostInfo?.mem || hostInfo?.MemTotal || 0;

  let cpuPct = null, cpuHistory = [], memUsed = null, memPct = null, memHistory = [];
  if (hostSnap?.history?.length) {
    const last = hostSnap.history.at(-1);
    cpuPct = last.total;
    cpuHistory = hostSnap.history.slice(-24).map(x => x.total);
    if (Number.isFinite(last.mem) && memTotal > 0) {
      memUsed = last.mem;
      memPct = Math.round(last.mem / memTotal * 1000) / 10;
      memHistory = hostSnap.history.slice(-24).map(x => x.mem ?? null);
    }
  }
  if (cpuPct === null && statsSnap && typeof statsSnap === 'object') {
    const lastStats = Object.values(statsSnap).filter(Array.isArray).map(x => x.at(-1)).filter(x => x && typeof x === 'object');
    if (lastStats.length) {
      const rawCpu = lastStats.reduce((a, x) => a + (Number(x.cpu) || 0), 0);
      cpuPct = Math.round(Math.min(100, rawCpu / (cpus || 1)) * 10) / 10;
    }
  }
  if (memUsed === null && statsSnap && typeof statsSnap === 'object') {
    const lastStats = Object.values(statsSnap).filter(Array.isArray).map(x => x.at(-1)).filter(x => x && typeof x === 'object');
    if (lastStats.length) {
      memUsed = lastStats.reduce((a, x) => a + (Number(x.mem) || 0), 0);
      if (memTotal > 0) memPct = Math.round(memUsed / memTotal * 1000) / 10;
    }
  }

  const diskList = Array.isArray(disksSnap?.list) ? [...disksSnap.list].filter(d => d && typeof d === 'object').sort((a, b) => (Number(b.pct) || 0) - (Number(a.pct) || 0)) : [];
  const topDisk = diskList[0] ? { name: diskList[0].name, pct: diskList[0].pct, free: diskList[0].free, size: diskList[0].size } : null;

  return {
    containers: list.length,
    running,
    stopped,
    unhealthy,
    updates,
    cpus,
    memTotal,
    cpuPct,
    cpuHistory,
    memUsed,
    memPct,
    memHistory,
    diskAlert: disksSnap?.alert || 90,
    topDisk,
    disksCount: diskList.length,
  };
}

function buildComposeSnippet({ url, token, readOnly, allowSelfUpdate = false }) {
  const isHttp = /^http:\/\//i.test(url);
  const tz = String(process.env.TZ || 'Europe/Paris').replace(/["\r\n]/g, '');
  const disksPath = String(config.DISKS_PATH || '/srv').replace(/["\r\n]/g, '');
  return [
    'name: dockage-agent',
    '',
    'services:',
    '  dockage-agent:',
    '    image: ghcr.io/zarevskaya/dockage-agent:latest',
    '    container_name: dockage-agent',
    '    restart: unless-stopped',
    '    init: true',
    '    environment:',
    `      DOCKAGE_URL: "${url}"`,
    `      ENROLL_TOKEN: "${token}"`,
    `      READ_ONLY: "${readOnly ? 'true' : 'false'}"`,
    `      ALLOW_SELF_UPDATE: "${allowSelfUpdate && !readOnly ? 'true' : 'false'}"`,
    ...(isHttp ? ['      ALLOW_INSECURE_WS: "true"   # LAN HTTP uniquement — passez en HTTPS dès que possible'] : []),
    `      TZ: "${tz}"`,
    '      # STACKS_DIRS: "/opt/stacks"   # optionnel : dossiers de stacks Compose à gérer',
    '    labels:',
    '      dockage.agent: "true"',
    '    volumes:',
    '      - ./agent-data:/app/data',
    '      - /var/run/docker.sock:/var/run/docker.sock',
    `      - ${disksPath}:/host/srv:ro,rslave`,
    '      # - /opt/stacks:/opt/stacks:rw   # optionnel : même chemin absolu que STACKS_DIRS (1:1)',
    '    read_only: true',
    '    tmpfs:',
    '      - /tmp:size=8m,mode=1777,noexec,nosuid,nodev',
    '    cap_drop: [ALL]',
    '    cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, SETUID, SETGID]',
    '    security_opt:',
    '      - no-new-privileges:true',
    '    pids_limit: 128',
    '    mem_limit: 256m',
  ].join('\n');
}

function suggestedUrl(req, bodyUrl) {
  const custom = String(bodyUrl || '').trim();
  if (custom) {
    try {
      const u = new URL(custom);
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin + u.pathname.replace(/\/+$/, '');
    } catch {}
  }
  if (config.DOMAIN) return `https://${config.DOMAIN}`;
  const proto = isHttps(req) ? 'https' : 'http';
  const host = String(req.headers.host || 'localhost:3088').replace(/[\r\n]/g, '');
  return `${proto}://${host}`;
}

module.exports = router => {
  router.get('/api/agents', async ({ send }) => {
    const localUpdates = Object.values(db.checks || {}).filter(c => c?.state === 'update' && !c.self).length;
    const localAgentImage = await agents.localAgentImage();
    send(200, { agents: agents.listAgents(), local: { name: agents.getLocalName(), updates: localUpdates }, localAgentImage });
  });

  router.put('/api/servers/local', ({ req, send, body }) => {
    try {
      const res = agents.setLocalName(body?.name);
      audit(req, 'serveur local renommé', res.name, 'ok');
      send(200, res);
    } catch (e) {
      send(e.status || 400, { error: e.message });
    }
  });

  // Tableau de bord de la page « Serveurs » : statistiques en direct (CPU, RAM, disques, conteneurs, màj) de Local + chaque agent.
  router.get('/api/servers/summary', async ({ send }) => {
    const localPromise = (async () => {
      try {
        const [list, info, hostSnap, statsSnap, disksSnap] = await Promise.all([
          docker.containers(),
          docker.info(),
          hostcpu.snapshot().catch(() => null),
          stats.snapshot().catch(() => null),
          disks.snapshot().catch(() => null),
        ]);
        const m = extractMetrics({ containersList: list, hostInfo: info, hostSnap, statsSnap, disksSnap });
        return {
          id: 'local',
          name: db.localName || 'Serveur local',
          label: agents.getLocalName(),
          online: true,
          readOnly: false,
          hostname: info.Name || '',
          dockerVersion: info.ServerVersion || '',
          os: info.OperatingSystem || '',
          ...m,
        };
      } catch (e) {
        return {
          id: 'local',
          name: db.localName || 'Serveur local',
          label: agents.getLocalName(),
          online: false,
          readOnly: false,
          error: e.message,
          containers: 0, running: 0, stopped: 0, unhealthy: 0, updates: 0,
          cpus: 0, memTotal: 0, cpuPct: null, cpuHistory: [], memUsed: null, memPct: null, memHistory: [],
          diskAlert: 90, topDisk: null, disksCount: 0,
        };
      }
    })();

    const list = agents.listAgents();
    const agentsPromise = Promise.all(list.map(async a => {
      if (!a.online) {
        return {
          ...a,
          stopped: a.containers !== null && a.running !== null ? Math.max(0, a.containers - a.running) : 0,
          unhealthy: 0,
          memTotal: a.mem || 0,
          cpuPct: null, cpuHistory: [], memUsed: null, memPct: null, memHistory: [],
          diskAlert: 90, topDisk: null, disksCount: 0,
        };
      }
      try {
        // 1 seul aller-retour via le RPC composite « summary » (repli transparent sur les 4 RPC pour les anciens agents).
        let ovRaw = null, hostSnap = null, statsSnap = null, disksSnap = null;
        try {
          const bundle = await agents.call(a.id, 'summary', {}, { timeout: 8000 });
          ovRaw = bundle?.overview || null;
          hostSnap = bundle?.host || null;
          statsSnap = bundle?.stats || null;
          disksSnap = bundle?.disks || null;
        } catch (e) {
          if (e.status !== 403) throw e;
          [ovRaw, hostSnap, statsSnap, disksSnap] = await Promise.all([
            agents.call(a.id, 'overview', {}, { timeout: 8000 }).catch(() => null),
            agents.call(a.id, 'host', {}, { timeout: 8000 }).catch(() => null),
            agents.call(a.id, 'stats', {}, { timeout: 8000 }).catch(() => null),
            agents.call(a.id, 'disks', {}, { timeout: 8000 }).catch(() => null),
          ]);
        }
        const ov = ovRaw ? agents.syncOverview(a.id, ovRaw) : null;
        const m = extractMetrics({
          containersList: ov?.containers || [],
          hostInfo: ov?.host || { cpus: a.cpus, mem: a.mem },
          hostSnap,
          statsSnap,
          disksSnap,
        });
        return {
          ...a,
          hostname: ov?.host?.name || a.hostname,
          dockerVersion: ov?.host?.version || a.dockerVersion,
          os: ov?.host?.os || '',
          ...m,
          containers: ov ? m.containers : a.containers,
          running: ov ? m.running : a.running,
          updates: ov ? m.updates : a.updates,
        };
      } catch {
        return {
          ...a,
          stopped: a.containers !== null && a.running !== null ? Math.max(0, a.containers - a.running) : 0,
          unhealthy: 0,
          memTotal: a.mem || 0,
          cpuPct: null, cpuHistory: [], memUsed: null, memPct: null, memHistory: [],
          diskAlert: 90, topDisk: null, disksCount: 0,
        };
      }
    }));

    const [local, remote, localAgentImage] = await Promise.all([localPromise, agentsPromise, agents.localAgentImage()]);
    send(200, { local, agents: remote, localAgentImage });
  });

  router.post('/api/agents/enroll', ({ req, send, body }) => {
    try {
      const res = agents.createEnrollment({ name: body.name, readOnly: !!body.readOnly });
      const url = suggestedUrl(req, body.url);
      audit(req, 'enrôlement serveur généré', `${res.name}${res.readOnly ? ' (lecture seule)' : ''}`, 'ok');
      send(200, {
        ...res,
        url,
        compose: buildComposeSnippet({ url, token: res.token, readOnly: res.readOnly, allowSelfUpdate: !!body.allowSelfUpdate }),
      });
    } catch (e) {
      send(e.status || 400, { error: e.message });
    }
  });

  // Auto-mise à jour groupée de plusieurs agents distants (mot de passe + 2FA vérifiés une seule fois).
  router.post('/api/agents/self-update-all', async ctx => {
    const { req, send, body } = ctx;
    const { attempt, failed, succeeded } = limits(req, ctx);
    if (!attempt()) return send(429, { error: 'Trop d’essais, réessayez dans 15 minutes' });
    let ok;
    try { ok = await auth.checkAdmin(db.admin.user, body.password); }
    catch (e) { succeeded(); if (!e.busy) throw e; return send(503, { error: e.message }); }
    if (!ok) { failed(); return send(403, { error: 'Mot de passe de Dockage incorrect' }); }
    if (db.admin.totp) {
      if (!auth.checkSecondFactor(body.code)) {
        failed();
        return send(403, { error: 'Code de double authentification incorrect' });
      }
      save();
    }
    succeeded();

    const rawIds = Array.isArray(body.ids) ? body.ids : [];
    const seen = new Set();
    const ids = [];
    for (const raw of rawIds.slice(0, 64)) {
      const id = String(raw || '');
      if (agents.AGENT_ID_RE.test(id) && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    if (!ids.length) return send(400, { error: 'Aucun agent valide sélectionné.' });

    const started = [];
    const errors = [];
    for (const id of ids) {
      const a = agents.getAgent(id);
      const name = a?.name || id;
      try {
        const job = await agents.startSelfUpdate(id);
        started.push({ id, name, job });
      } catch (e) {
        errors.push({ id, name, error: e.message || 'Impossible de lancer la mise à jour' });
      }
    }
    if (started.length) {
      audit(req, 'mise à jour groupée d’agents lancée', started.map(x => x.name).join(', '), 'ok');
    }
    send(200, { started, errors });
  });

  // Auto-mise à jour d'un agent distant (poussée chiffrée de dockage-agent:latest via WSS) :
  // exige mot de passe (+ code 2FA si activée) + ALLOW_SELF_UPDATE=true côté agent.
  router.post(/^\/api\/agents\/([a-f0-9]{16,64})\/self-update$/, async ctx => {
    const { req, send, params: [id], body } = ctx;
    const { attempt, failed, succeeded } = limits(req, ctx);
    if (!attempt()) return send(429, { error: 'Trop d’essais, réessayez dans 15 minutes' });
    let ok;
    try { ok = await auth.checkAdmin(db.admin.user, body.password); }
    catch (e) { succeeded(); if (!e.busy) throw e; return send(503, { error: e.message }); }
    if (!ok) { failed(); return send(403, { error: 'Mot de passe de Dockage incorrect' }); }
    if (db.admin.totp) {
      if (!auth.checkSecondFactor(body.code)) {
        failed();
        return send(403, { error: 'Code de double authentification incorrect' });
      }
      save();
    }
    succeeded();
    try {
      const a = agents.getAgent(id);
      const job = await agents.startSelfUpdate(id);
      audit(req, 'mise à jour de l’agent lancée', a?.name || id, 'ok');
      send(200, { started: true, job });
    } catch (e) {
      send(e.status || 400, { error: e.message });
    }
  });

  router.put(/^\/api\/agents\/([a-f0-9]{16,64})$/, ({ req, send, params: [id], body }) => {
    try {
      const updated = agents.updateAgent(id, {
        name: body.name,
        readOnly: body.readOnly,
      });
      audit(req, 'serveur modifié', `${updated.name}${updated.readOnlyPolicy ? ' (lecture seule)' : ''}`, 'ok');
      send(200, updated);
    } catch (e) {
      send(e.status || 400, { error: e.message });
    }
  });

  router.delete(/^\/api\/agents\/([a-f0-9]{16,64})$/, ({ req, send, params: [id] }) => {
    try {
      const removed = agents.revokeAgent(id);
      audit(req, 'serveur révoqué', removed.name, 'ok');
      send(200, { revoked: true, id: removed.id });
    } catch (e) {
      send(e.status || 404, { error: e.message });
    }
  });
};
