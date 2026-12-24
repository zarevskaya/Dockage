'use strict';
/* Pont WebSocket /api/exec/ws (navigateur <-> PTY Docker local ou agent distant).
   Sécurité :
   - Ticket à usage unique (15 s) émis par POST /api/containers/:id/exec/ticket (protégé cookie + CSRF + SameOrigin).
   - Vérification hostAllowed + sameOrigin + session active.
   - Fermeture automatique à l'expiration de la session utilisateur. */
const { hostAllowed, sameOrigin, clientIp } = require('./net');
const { acceptUpgrade, rejectUpgrade } = require('./ws');
const sessions = require('./sessions');
const execMod = require('./exec');
const agents = require('./agents');
const { record } = require('./store');

const activeBySid = new Map(); // sid -> Set(closeFn)
let localCount = 0;

sessions.onEnd(sid => {
  const set = activeBySid.get(sid);
  if (!set) return;
  for (const close of set) { try { close(); } catch {} }
  activeBySid.delete(sid);
});

async function handleUpgrade(req, socket, head) {
  let u;
  try { u = new URL(req.url || '/', 'http://x'); } catch { return rejectUpgrade(socket, 400, 'Bad Request'); }
  if (u.pathname !== '/api/exec/ws') return rejectUpgrade(socket, 404, 'Not Found');
  if (!hostAllowed(req)) return rejectUpgrade(socket, 421, 'Misdirected Request');
  if (req.headers.origin && !sameOrigin(req)) return rejectUpgrade(socket, 403, 'Forbidden');

  const sid = sessions.token(req);
  if (!sessions.authed(req)) return rejectUpgrade(socket, 401, 'Unauthorized');

  const ticket = execMod.consumeTicket(u.searchParams.get('ticket') || '');
  if (!ticket || !ticket.sid || ticket.sid !== sid || (ticket.ip && ticket.ip !== clientIp(req))) {
    return rejectUpgrade(socket, 403, 'Invalid or expired exec ticket');
  }

  const cols = Math.max(20, Math.min(400, Number(u.searchParams.get('cols')) || 80));
  const rows = Math.max(10, Math.min(200, Number(u.searchParams.get('rows')) || 24));

  if (ticket.node === 'local' && localCount >= execMod.MAX_LOCAL_EXECS) {
    return rejectUpgrade(socket, 429, 'Too Many Exec Sessions');
  }

  const ws = acceptUpgrade(req, socket, head, { maxPayload: 256 * 1024 });
  if (!ws) return;

  let backend = null;
  let closed = false;
  const isLocal = ticket.node === 'local';
  if (isLocal) localCount++;

  const close = () => {
    if (closed) return;
    closed = true;
    if (isLocal) localCount = Math.max(0, localCount - 1);
    try { backend?.close(); } catch {}
    backend = null;
    if (!ws.closed) ws.close(1000, 'closed');
    const set = activeBySid.get(sid);
    set?.delete(close);
    if (set && !set.size) activeBySid.delete(sid);
  };

  if (!activeBySid.has(sid)) activeBySid.set(sid, new Set());
  activeBySid.get(sid).add(close);

  ws.on('close', close);
  ws.on('error', close);

  const onData = data => {
    if (!closed && !ws.closed) ws.sendJson({ type: 'out', data });
  };
  const onEnd = () => {
    if (!closed && !ws.closed) {
      ws.sendJson({ type: 'end' });
      close();
    }
  };

  try {
    if (isLocal) {
      backend = await execMod.openDockerExec({
        containerId: ticket.id,
        shell: ticket.shell,
        cols,
        rows,
        onData,
        onEnd,
      });
    } else {
      backend = await agents.openExecStream(ticket.node, {
        containerId: ticket.id,
        shell: ticket.shell,
        cols,
        rows,
        onData,
        onEnd,
      });
    }
    const label = isLocal ? ticket.id.slice(0, 12) : `[${agents.getAgent(ticket.node)?.name || ticket.node}] ${ticket.id.slice(0, 12)}`;
    record('console ouverte', `${label} (${ticket.shell})`, clientIp(req), 'ok');
    if (closed) { backend.close(); return; }
    ws.sendJson({ type: 'ready' });
  } catch (e) {
    ws.sendJson({ type: 'error', error: e.message || 'Impossible d’ouvrir la console' });
    close();
    return;
  }

  ws.on('message', raw => {
    if (closed || !backend) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'in' && typeof msg.data === 'string') {
      sessions.touch(sid);
      backend.write(msg.data);
    } else if (msg.type === 'resize') {
      const c = Math.max(20, Math.min(400, Number(msg.cols) || 80));
      const r = Math.max(10, Math.min(200, Number(msg.rows) || 24));
      backend.resize(c, r);
    }
  });
}

module.exports = { handleUpgrade };
