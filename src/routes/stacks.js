'use strict';
/* Routes HTTP de gestion des Stacks Compose (local et agents distants) + paramètres STACKS_DIRS. */
const stacksMod = require('../stacks');
const stackTemplates = require('../stack-templates');
const settings = require('../settings');
const checks = require('../checks');
const agents = require('../agents');
const sessions = require('../sessions');
const { audit } = require('../store');
const { SELF_LABEL } = require('../updater');
const { nodeOf, failNode, FANOUT_TIMEOUT_MS } = require('./containers');

const localStacks = stacksMod.createStackManager({
  getStacksDirs: () => settings.getStacksDirs(),
  selfLabels: [SELF_LABEL],
  onDeployed: async () => {
    try { await checks.checkAll(); } catch {}
  },
});

let stackStreams = 0;
const STACK_STREAMS_MAX = 12;
const openStackStreams = new Map();
sessions.onEnd(sid => {
  for (const close of openStackStreams.get(sid) || []) close();
  openStackStreams.delete(sid);
});

const VALID_ACTIONS = new Set(['up', 'stop', 'restart', 'down', 'pull', 'update']);

module.exports = router => {
  router.get('/api/stacks/dirs', ({ send }) => {
    send(200, { dirs: settings.getStacksDirs() });
  });

  router.put('/api/stacks/dirs', ({ req, send, body }) => {
    const dirs = settings.setStacksDirs(body.dirs);
    audit(req, 'dossiers de stacks modifiés', dirs.join(', ') || '(aucun)', 'ok');
    send(200, { dirs });
  });

  router.post('/api/stacks/dirs/reset', ({ req, send }) => {
    const dirs = settings.resetStacksDirs();
    audit(req, 'dossiers de stacks : retour au .env', dirs.join(', ') || '(aucun)', 'ok');
    send(200, { dirs });
  });

  router.get('/api/stacks/templates', ({ send }) => {
    send(200, { templates: stackTemplates.TEMPLATES });
  });

  router.post('/api/stacks/git-fetch', async ({ send, body }) => {
    try {
      const r = await stackTemplates.fetchGitCompose({
        repoUrl: body.repoUrl,
        branch: body.branch,
        composePath: body.composePath,
      });
      send(200, r);
    } catch (e) { send(e.status || 400, { error: e.message }); }
  });

  router.get('/api/stacks', async ({ send, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      const online = agents.listAgents().filter(a => a.online);
      const localRes = await localStacks.list()
        .then(r => r.stacks.map(s => ({ ...s, nodeId: 'local', nodeName: agents.getLocalName(), readOnly: false })))
        .catch(() => []);
      const remoteRes = await Promise.all(online.map(a =>
        agents.call(a.id, 'stacks.list', {}, { timeout: FANOUT_TIMEOUT_MS })
          .then(r => (Array.isArray(r?.stacks) ? r.stacks : []).map(s => ({ ...s, nodeId: a.id, nodeName: a.name, readOnly: !!a.readOnly })))
          .catch(() => []),
      ));
      const all = [...localRes, ...remoteRes.flat()].sort((a, b) => a.project.localeCompare(b.project));
      return send(200, { dirs: settings.getStacksDirs(), stacks: all });
    }
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'stacks.list', {}, { timeout: FANOUT_TIMEOUT_MS });
        const stacks = (Array.isArray(r?.stacks) ? r.stacks : []).map(s => ({ ...s, nodeId: node, nodeName: a?.name || node, readOnly: !!a?.readOnly }));
        return send(200, { dirs: r?.dirs || [], composeAvailable: !!r?.composeAvailable, stacks });
      } catch (e) { return failNode(send, e); }
    }
    try {
      const r = await localStacks.list();
      send(200, {
        ...r,
        stacks: r.stacks.map(s => ({ ...s, nodeId: 'local', nodeName: agents.getLocalName(), readOnly: false })),
      });
    } catch (e) { send(502, { error: e.message }); }
  });

  router.get(/^\/api\/stacks\/([^/]+)$/, async ({ send, params: [project], q }) => {
    const clean = String(project || '');
    if (!stacksMod.PROJECT_RE.test(clean)) return send(400, { error: 'Nom de stack invalide' });
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'stacks.get', { project: clean });
        return send(200, { ...r, nodeId: node, nodeName: a?.name || node, readOnly: !!a?.readOnly });
      } catch (e) { return failNode(send, e); }
    }
    try {
      const s = await localStacks.get(clean);
      send(200, { ...s, nodeId: 'local', nodeName: agents.getLocalName(), readOnly: false });
    } catch (e) { send(e.status || 502, { error: e.message }); }
  });

  router.post('/api/stacks', async ({ req, send, body, q }) => {
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'stacks.create', body, { timeout: 30000 });
        audit(req, 'stack créée', `[${a?.name || node}] ${r.project}`, 'ok');
        if (body.deploy) {
          const job = await agents.call(node, 'stacks.action', { project: r.project, action: 'up' });
          return send(201, { stack: { ...r, nodeId: node, nodeName: a?.name || node }, job });
        }
        return send(201, { stack: { ...r, nodeId: node, nodeName: a?.name || node } });
      } catch (e) { return failNode(send, e); }
    }
    try {
      const s = await localStacks.create(body);
      audit(req, 'stack créée', s.project, 'ok');
      if (body.deploy) {
        const job = await localStacks.action(s.project, 'up');
        return send(201, { stack: { ...s, nodeId: 'local', nodeName: agents.getLocalName() }, job });
      }
      send(201, { stack: { ...s, nodeId: 'local', nodeName: agents.getLocalName() } });
    } catch (e) { send(e.status || 502, { error: e.message }); }
  }, { maxBody: 2 * 1024 * 1024 });

  router.put(/^\/api\/stacks\/([^/]+)\/files$/, async ({ req, send, params: [project], body, q }) => {
    const clean = String(project || '');
    if (!stacksMod.PROJECT_RE.test(clean)) return send(400, { error: 'Nom de stack invalide' });
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'stacks.save', { project: clean, ...body }, { timeout: 30000 });
        audit(req, 'stack modifiée', `[${a?.name || node}] ${clean}`, 'ok');
        return send(200, { ...r, nodeId: node, nodeName: a?.name || node, readOnly: !!a?.readOnly });
      } catch (e) { return failNode(send, e); }
    }
    try {
      const r = await localStacks.saveFiles(clean, body);
      audit(req, 'stack modifiée', clean, 'ok');
      send(200, { ...r, nodeId: 'local', nodeName: agents.getLocalName(), readOnly: false });
    } catch (e) { send(e.status || 502, { error: e.message }); }
  }, { maxBody: 2 * 1024 * 1024 });

  router.post(/^\/api\/stacks\/([^/]+)\/action$/, async ({ req, send, params: [project], body, q }) => {
    const clean = String(project || '');
    const op = String(body.action || '');
    if (!stacksMod.PROJECT_RE.test(clean)) return send(400, { error: 'Nom de stack invalide' });
    if (!VALID_ACTIONS.has(op)) return send(400, { error: `Action stack invalide : ${op}` });
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'stacks.action', {
          project: clean,
          action: op,
          removeOrphans: body.removeOrphans !== false,
          removeVolumes: body.removeVolumes === true,
        });
        audit(req, `stack ${op}`, `[${a?.name || node}] ${clean}${body.removeVolumes ? ' (volumes supprimés)' : ''}`, 'ok');
        return send(200, r);
      } catch (e) { return failNode(send, e); }
    }
    try {
      const r = await localStacks.action(clean, op, {
        removeOrphans: body.removeOrphans !== false,
        removeVolumes: body.removeVolumes === true,
      });
      audit(req, `stack ${op}`, `${clean}${body.removeVolumes ? ' (volumes supprimés)' : ''}`, 'ok');
      send(200, r);
    } catch (e) { send(e.status || 502, { error: e.message }); }
  });

  router.get(/^\/api\/stacks\/([^/]+)\/jobs\/([a-f0-9-]{16,64})$/, async ({ send, params: [project, jobId], q }) => {
    const clean = String(project || '');
    if (!stacksMod.PROJECT_RE.test(clean)) return send(400, { error: 'Nom de stack invalide' });
    const node = nodeOf(q);
    if (node) {
      try {
        const job = await agents.call(node, 'stacks.job', { project: clean, jobId });
        if (!job || job.project !== clean) return send(404, { error: 'Opération introuvable' });
        return send(200, job);
      } catch (e) { return failNode(send, e); }
    }
    const job = localStacks.getJob(jobId);
    if (!job || job.project !== clean) return send(404, { error: 'Opération introuvable' });
    send(200, job);
  });

  router.get(/^\/api\/stacks\/([^/]+)\/logs$/, async ({ req, res, send, params: [project], q, sid }) => {
    const clean = String(project || '');
    if (!stacksMod.PROJECT_RE.test(clean)) return send(400, { error: 'Nom de stack invalide' });
    if (stackStreams >= STACK_STREAMS_MAX) return send(429, { error: 'Trop de journaux de stacks ouverts en même temps' });
    stackStreams++;
    let released = false;
    const release = () => { if (!released) { released = true; stackStreams--; } };
    const asked = q.get('tail');
    const tail = /^\d{1,9}$/.test(asked || '') && +asked >= 1 ? Math.min(2000, +asked) : 200;
    const node = nodeOf(q);

    let closed = false, closeRemote = null, ping = null, endedEarly = false;
    const early = [];
    const writeSse = chunk => { if (!closed && !res.writableEnded && !res.destroyed) res.write(chunk); };
    const close = () => {
      if (closed) return;
      closed = true;
      release();
      if (ping) clearInterval(ping);
      try { closeRemote?.(); } catch {}
      if (!res.writableEnded && !res.destroyed) res.end();
      const set = openStackStreams.get(sid); set?.delete(close); if (set && !set.size) openStackStreams.delete(sid);
    };

    try {
      if (node) {
        closeRemote = await agents.openStackLogStream(node, {
          project: clean,
          tail,
          onLine: line => {
            if (closed) return;
            const frame = `data: ${JSON.stringify(line)}\n\n`;
            if (res.headersSent) writeSse(frame);
            else if (early.length < 2000) early.push(frame);
          },
          onEnd: () => {
            if (closed) return;
            if (!res.headersSent) { endedEarly = true; return; }
            writeSse('event: end\ndata: {}\n\n');
            close();
          },
        });
      } else {
        closeRemote = await localStacks.openLogs({
          project: clean,
          tail,
          onLine: line => {
            if (closed) return;
            const frame = `data: ${JSON.stringify(line)}\n\n`;
            if (res.headersSent) writeSse(frame);
            else if (early.length < 2000) early.push(frame);
          },
          onEnd: () => {
            if (closed) return;
            if (!res.headersSent) { endedEarly = true; return; }
            writeSse('event: end\ndata: {}\n\n');
            close();
          },
        });
      }
    } catch (e) {
      release();
      return node ? failNode(send, e) : send(e.status || 502, { error: e.message });
    }

    if (closed || res.destroyed || req.socket.destroyed || !sessions.alive(sid)) return close();
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    writeSse(': ok\n\n');
    for (const f of early) writeSse(f);
    early.length = 0;
    if (endedEarly) { writeSse('event: end\ndata: {}\n\n'); return close(); }
    ping = setInterval(() => writeSse(': ping\n\n'), 25000);
    if (!openStackStreams.has(sid)) openStackStreams.set(sid, new Set());
    openStackStreams.get(sid).add(close);
    req.on('close', close);
    res.on('close', close);
    res.on('error', close);
  });
};

module.exports.localStacks = localStacks;
