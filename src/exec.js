'use strict';
/* Gestionnaire Exec PTY (partagé local + agent distant) :
   - Ticket à usage unique (15 s) pour ouvrir /api/exec/ws (protection anti-CSWSH).
   - Ouvre une session interactive /bin/sh ou /bin/bash via l'API Docker Engine (hijack TCP).
   - Interdit formellement l'exec sur les conteneurs auto-protégés (dockage.self / dockage.agent).
   - Plafond de sessions simultanées + timeout d'inactivité (30 min). */
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');
const docker = require('./docker');
const core = require('./core');

const ALLOWED_SHELLS = new Set(['/bin/sh', '/bin/bash', '/bin/ash']);
const TICKET_TTL_MS = 15 * 1000;
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_LOCAL_EXECS = 8;

const tickets = new Map(); // ticketHash -> { id, node, shell, sid, ip, expiresAt }

const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');

function pruneTickets() {
  const now = Date.now();
  for (const [k, v] of tickets) if (now > v.expiresAt) tickets.delete(k);
}

function issueTicket({ id, node = 'local', shell = '/bin/sh', sid = '', ip = '' }) {
  pruneTickets();
  if (!core.ID_RE.test(String(id || ''))) {
    throw Object.assign(new Error('Identifiant de conteneur invalide'), { status: 400 });
  }
  const cleanShell = ALLOWED_SHELLS.has(shell) ? shell : '/bin/sh';
  if (tickets.size >= 64) {
    const oldest = tickets.keys().next().value;
    if (oldest) tickets.delete(oldest);
  }
  const token = 'dkg_ex_' + crypto.randomBytes(24).toString('base64url');
  tickets.set(sha256(token), {
    id: String(id),
    node: node || 'local',
    shell: cleanShell,
    sid,
    ip,
    expiresAt: Date.now() + TICKET_TTL_MS,
  });
  return { ticket: token, expiresIn: TICKET_TTL_MS };
}

function consumeTicket(token) {
  pruneTickets();
  if (typeof token !== 'string' || !token.startsWith('dkg_ex_')) return null;
  const hash = sha256(token);
  const t = tickets.get(hash);
  if (!t || Date.now() > t.expiresAt) { tickets.delete(hash); return null; }
  tickets.delete(hash);
  return t;
}

// Ouvre une session PTY locale sur Docker Engine et retourne { write, resize, close }.
async function openDockerExec({ containerId, shell = '/bin/sh', cols = 80, rows = 24, onData, onEnd, selfLabels = core.SELF_LABELS }) {
  if (!core.ID_RE.test(String(containerId || ''))) {
    throw Object.assign(new Error('Identifiant de conteneur invalide'), { status: 400 });
  }
  const cleanShell = ALLOWED_SHELLS.has(shell) ? shell : '/bin/sh';
  const info = await docker.inspect(containerId);
  if (core.isSelfLabels(info.Config?.Labels, selfLabels)) {
    throw Object.assign(new Error('Console interdite sur le conteneur Dockage ou l’agent.'), { status: 403 });
  }
  if (!info.State?.Running) {
    throw Object.assign(new Error('Le conteneur doit être en marche pour ouvrir une console.'), { status: 409 });
  }

  let created;
  try {
    created = await docker.execCreate(containerId, { cmd: [cleanShell], tty: true });
  } catch (e) {
    throw Object.assign(new Error(docker.formatDockerError(e, 'EXEC=1')), { status: e.status || 502 });
  }
  const execId = created.Id;
  const { socket, head } = await docker.execStart(execId, { tty: true });

  // Dimensionnement initial (non bloquant)
  docker.execResize(execId, cols, rows).catch(() => {});

  let closed = false;
  let idleTimer = null;
  const decoder = new StringDecoder('utf8');
  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => close(), IDLE_TIMEOUT_MS);
    idleTimer.unref?.();
  };
  resetIdle();

  const close = () => {
    if (closed) return;
    closed = true;
    if (idleTimer) clearTimeout(idleTimer);
    const rem = decoder.end();
    if (rem) onData?.(rem);
    try { socket.destroy(); } catch {}
    onEnd?.();
  };

  if (head && head.length) {
    const s = decoder.write(head);
    if (s) onData?.(s);
  }
  socket.on('data', chunk => {
    resetIdle();
    const s = decoder.write(chunk);
    if (s) onData?.(s);
  });
  socket.on('end', close);
  socket.on('close', close);
  socket.on('error', close);

  return {
    execId,
    socket,
    write(data) {
      if (closed || socket.destroyed) return;
      resetIdle();
      try { socket.write(String(data ?? ''), 'utf8'); } catch {}
    },
    resize(c, r) {
      if (closed) return;
      docker.execResize(execId, c, r).catch(() => {});
    },
    pause() { try { socket.pause(); } catch {} },
    resume() { try { socket.resume(); } catch {} },
    close,
  };
}

module.exports = {
  ALLOWED_SHELLS,
  MAX_LOCAL_EXECS,
  issueTicket,
  consumeTicket,
  openDockerExec,
};
