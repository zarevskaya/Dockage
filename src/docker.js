'use strict';
/* Client de l'API Docker (Docker Engine API), par la prise /var/run/docker.sock montée dans le conteneur.
   Aucune dépendance : de simples requêtes HTTP sur la prise. */
const http = require('http');
const { DOCKER_SOCKET } = require('./config');

class DockerError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function raw(method, path, { body, timeout = 30000, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      socketPath: DOCKER_SOCKET, method, path,
      headers: { Host: 'docker', ...(data && { 'Content-Type': 'application/json', 'Content-Length': data.length }), ...headers },
    }, resolve);
    req.on('error', e => reject(new DockerError(0, e.code === 'ENOENT' || e.code === 'EACCES'
      ? `Docker injoignable (${e.code}) : la prise ${DOCKER_SOCKET} est-elle montée dans le conteneur ?` : `Docker injoignable : ${e.message}`)));
    if (timeout) req.setTimeout(timeout, () => req.destroy(new Error('Docker ne répond pas (délai dépassé)')));
    req.end(data);
  });
}

async function readAll(res, max = 64 * 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const c of res) { size += c.length; if (size > max) { res.destroy(); throw new Error('réponse de Docker trop grande'); } chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}

// Requête simple : renvoie le JSON (ou null si la réponse est vide). Lève DockerError si le statut est une erreur.
async function api(method, path, opts = {}) {
  const res = await raw(method, path, opts);
  const text = await readAll(res);
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (res.statusCode >= 400) throw new DockerError(res.statusCode, json?.message || text.trim() || `erreur Docker ${res.statusCode}`);
  return json;
}

const q = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)).toString();
const enc = encodeURIComponent;

/* Téléchargement d'une image. Docker répond par une suite de lignes JSON (progression) ; une erreur arrive
   dans une ligne « error » alors que le statut HTTP est 200. onProgress reçoit chaque ligne. */
async function pull(ref, onProgress = () => {}) {
  const { repo, tag, digest } = splitRef(ref);
  let regAuth = null;
  try { regAuth = require('./registries').dockerAuthHeader(ref); } catch {}
  // Délai d'inactivité de 5 minutes : un téléchargement bloqué ne bloque pas la file des mises à jour pour toujours.
  const res = await raw('POST', `/images/create?${q({ fromImage: repo, tag: digest || tag })}`, {
    timeout: 300000,
    headers: regAuth ? { 'X-Registry-Auth': regAuth } : {},
  });
  if (res.statusCode >= 400) {
    const text = await readAll(res);
    let msg; try { msg = JSON.parse(text).message; } catch { msg = text; }
    throw new DockerError(res.statusCode, msg || `téléchargement refusé (${res.statusCode})`);
  }
  let rest = '', error = null;
  res.setEncoding('utf8');
  for await (const chunk of res) {
    rest += chunk;
    let i;
    while ((i = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, i).trim(); rest = rest.slice(i + 1);
      if (!line) continue;
      let ev; try { ev = JSON.parse(line); } catch { continue; }
      if (ev.error) error = ev.error;
      onProgress(ev);
    }
  }
  if (error) throw new DockerError(500, error);
}

// « nginx:1.27 » → { repo: 'nginx', tag: '1.27' } ; « ghcr.io/a/b@sha256:… » → { repo, digest } ; sans étiquette : latest.
function splitRef(ref) {
  let s = String(ref), digest = null;
  const at = s.indexOf('@');
  if (at >= 0) { digest = s.slice(at + 1); s = s.slice(0, at); }
  const slash = s.lastIndexOf('/'), colon = s.lastIndexOf(':');
  let repo = s, tag = 'latest';
  if (colon > slash) { repo = s.slice(0, colon); tag = s.slice(colon + 1); }
  return { repo, tag, digest };
}

/* Journaux : Docker mélange sortie normale et sortie d'erreur dans un même flux, chaque morceau précédé d'un en-tête de
   8 octets (sauf si le conteneur a un terminal, TTY). Cette fonction rend le texte, ligne par ligne. */
function demux(tty, onLine) {
  let buf = Buffer.alloc(0), text = { 1: '', 2: '' };
  const emit = (stream, s) => {
    text[stream] += s;
    let i;
    while ((i = text[stream].indexOf('\n')) >= 0) { onLine(text[stream].slice(0, i).replace(/\r$/, ''), stream); text[stream] = text[stream].slice(i + 1); }
    if (text[stream].length > 65536) { onLine(text[stream], stream); text[stream] = ''; }
  };
  return {
    push(chunk) {
      if (tty) return emit(1, chunk.toString('utf8'));
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 8) {
        const size = buf.readUInt32BE(4);
        if (buf.length < 8 + size) break;
        const stream = buf[0] === 2 ? 2 : 1;
        emit(stream, buf.subarray(8, 8 + size).toString('utf8'));
        buf = buf.subarray(8 + size);
      }
    },
    end() { for (const s of [1, 2]) if (text[s]) { onLine(text[s], s); text[s] = ''; } },
  };
}

// Flux de journaux (suivi en direct) : renvoie la réponse HTTP de Docker, à lire avec demux().
const logStream = (id, { tail = 300, follow = true, since, until, timestamps = true } = {}) =>
  raw('GET', `/containers/${enc(id)}/logs?${q({ stdout: 1, stderr: 1, timestamps: timestamps ? 1 : 0, tail, follow: follow ? 1 : 0, since, until })}`, { timeout: 0 });

// Dernières lignes du journal d'un conteneur (texte), pour expliquer un échec.
async function lastLogs(id, n = 30) {
  try {
    const info = await api('GET', `/containers/${enc(id)}/json`);
    const res = await logStream(id, { tail: n, follow: false });
    const lines = [], d = demux(!!info.Config?.Tty, l => lines.push(l.replace(/^\S+Z /, '')));
    for await (const c of res) d.push(c);
    d.end();
    return lines;
  } catch { return []; }
}

// Exporte une image locale en flux tar (sans la charger en RAM).
async function exportImageStream(ref) {
  const res = await raw('GET', `/images/${enc(ref)}/get`, { timeout: 0 });
  if (res.statusCode >= 400) {
    const text = await readAll(res);
    let msg; try { msg = JSON.parse(text).message; } catch { msg = text; }
    throw new DockerError(res.statusCode, msg || `export d’image refusé (${res.statusCode})`);
  }
  return res;
}

// Charge un flux tar d'image dans Docker (POST /images/load?quiet=1) en streaming direct (zéro tampon disque).
function loadImageStream(readable, { timeout = 300000 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
    const req = http.request({
      socketPath: DOCKER_SOCKET,
      method: 'POST',
      path: '/images/load?quiet=1',
      headers: { Host: 'docker', 'Content-Type': 'application/x-tar' },
    }, async res => {
      try {
        const text = await readAll(res);
        if (res.statusCode >= 400) {
          let msg; try { msg = JSON.parse(text).message; } catch { msg = text; }
          return done(reject, new DockerError(res.statusCode, msg || `chargement d’image refusé (${res.statusCode})`));
        }
        let errMsg = null;
        for (const line of text.split('\n')) {
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line);
            if (ev.error || ev.errorDetail?.message) errMsg = ev.error || ev.errorDetail.message;
          } catch {}
        }
        if (errMsg) return done(reject, new DockerError(500, errMsg));
        done(resolve, { ok: true });
      } catch (e) { done(reject, e); }
    });
    const timer = setTimeout(() => {
      readable.destroy(new Error('Délai de chargement d’image dépassé'));
      req.destroy(new Error('Délai de chargement d’image dépassé'));
    }, timeout);
    req.on('error', e => done(reject, new DockerError(0, `Docker injoignable : ${e.message}`)));
    readable.on('error', e => { req.destroy(e); done(reject, e); });
    readable.pipe(req);
  });
}

// Ouvre une session exec interactive (hijack TCP) sur un execId créé via execCreate().
function execStart(execId, { tty = true, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify({ Detach: false, Tty: !!tty }));
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
    const req = http.request({
      socketPath: DOCKER_SOCKET,
      method: 'POST',
      path: `/exec/${enc(execId)}/start`,
      headers: {
        Host: 'docker',
        Connection: 'Upgrade',
        Upgrade: 'tcp',
        'Content-Type': 'application/json',
        'Content-Length': data.length,
      },
    });
    const timer = setTimeout(() => {
      req.destroy(new Error('Délai de connexion exec dépassé'));
    }, timeout);
    req.on('upgrade', (res, socket, head) => {
      socket.setNoDelay(true);
      done(resolve, { socket, head });
    });
    req.on('response', async res => {
      try {
        const text = await readAll(res);
        let msg; try { msg = JSON.parse(text).message; } catch { msg = text; }
        done(reject, new DockerError(res.statusCode || 500, msg || `exec refusé (${res.statusCode})`));
      } catch (e) { done(reject, e); }
    });
    req.on('error', e => done(reject, new DockerError(0, `Docker injoignable : ${e.message}`)));
    req.end(data);
  });
}

// Aide explicite si un reverse proxy docker-socket-proxy renvoie 403.
function formatDockerError(e, hintFlag = '') {
  if (e instanceof DockerError && e.status === 403) {
    const flag = hintFlag ? ` (${hintFlag})` : '';
    return `Action refusée par le proxy Docker (403)${flag}. Vérifiez les permissions de votre docker-socket-proxy.`;
  }
  return e?.message || 'Erreur Docker';
}

// Flux d'événements Docker (GET /events).
const eventsStream = ({ filters, since } = {}) =>
  raw('GET', `/events?${q({ since, filters: filters ? JSON.stringify(filters) : undefined })}`, { timeout: 0 });

module.exports = {
  DockerError, api, raw, pull, splitRef, demux, logStream, lastLogs, eventsStream, exportImageStream, loadImageStream,
  execStart, formatDockerError,
  info: () => api('GET', '/info'),
  version: () => api('GET', '/version'),
  containers: () => api('GET', '/containers/json?all=1'),
  inspect: id => api('GET', `/containers/${enc(id)}/json`),
  inspectImage: ref => api('GET', `/images/${enc(ref)}/json`),
  images: () => api('GET', '/images/json'),
  removeImage: (id, force = false) => api('DELETE', `/images/${enc(id)}?${q({ force: force ? 1 : 0 })}`),
  pruneBuildCache: (all = false) => api('POST', `/build/prune?${q({ all: all ? 1 : 0 })}`, { timeout: 120000 }),
  start: id => api('POST', `/containers/${enc(id)}/start`),
  stop: (id, t = 10) => api('POST', `/containers/${enc(id)}/stop?t=${t}`, { timeout: (t + 30) * 1000 }),
  restart: (id, t = 10) => api('POST', `/containers/${enc(id)}/restart?t=${t}`, { timeout: (t + 30) * 1000 }),
  pause: id => api('POST', `/containers/${enc(id)}/pause`),
  unpause: id => api('POST', `/containers/${enc(id)}/unpause`),
  kill: (id, signal = 'SIGKILL') => api('POST', `/containers/${enc(id)}/kill?${q({ signal })}`),
  rename: (id, name) => api('POST', `/containers/${enc(id)}/rename?${q({ name })}`),
  remove: (id, force = false, v = false) => api('DELETE', `/containers/${enc(id)}?${q({ force: force ? 1 : 0, v: v ? 1 : 0 })}`),
  wait: (id, timeout = 300000) => api('POST', `/containers/${enc(id)}/wait`, { timeout }),
  create: (name, body) => api('POST', `/containers/create?${q({ name })}`, { body }),
  connect: (net, Container, EndpointConfig) => api('POST', `/networks/${enc(net)}/connect`, { body: { Container, EndpointConfig } }),
  disconnect: (net, Container, Force = false) => api('POST', `/networks/${enc(net)}/disconnect`, { body: { Container, Force } }),
  networks: () => api('GET', '/networks'),
  inspectNetwork: id => api('GET', `/networks/${enc(id)}`),
  createNetwork: body => api('POST', '/networks/create', { body }),
  removeNetwork: id => api('DELETE', `/networks/${enc(id)}`),
  pruneNetworks: () => api('POST', '/networks/prune'),
  volumes: () => api('GET', '/volumes'),
  inspectVolume: name => api('GET', `/volumes/${enc(name)}`),
  createVolume: body => api('POST', '/volumes/create', { body }),
  removeVolume: (name, force = false) => api('DELETE', `/volumes/${enc(name)}?${q({ force: force ? 1 : 0 })}`),
  pruneVolumes: () => api('POST', '/volumes/prune'),
  systemDf: () => api('GET', '/system/df', { timeout: 15000 }),
  execCreate: (id, { cmd = ['/bin/sh'], tty = true } = {}) =>
    api('POST', `/containers/${enc(id)}/exec`, { body: { AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: !!tty, Cmd: cmd } }),
  execResize: (execId, cols, rows) =>
    api('POST', `/exec/${enc(execId)}/resize?${q({ h: Math.max(1, Math.min(500, Math.round(Number(rows) || 24))), w: Math.max(1, Math.min(500, Math.round(Number(cols) || 80))) })}`),
  stats: id => api('GET', `/containers/${enc(id)}/stats?stream=false&one-shot=true`, { timeout: 10000 }),
};
