'use strict';
/* Routes HTTP de gestion des Stacks Compose (local et agents distants) + paramètres STACKS_DIRS. */
const fs = require('fs');
const path = require('path');
const stacksMod = require('../stacks');
const stackSecrets = require('../stack-secrets');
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

  router.put('/api/stacks/dirs', async ctx => {
    const { confirmAdmin } = require('./auth');
    if (!await confirmAdmin(ctx)) return;
    const dirs = settings.setStacksDirs(ctx.body.dirs);
    audit(ctx.req, 'dossiers de stacks modifiés', dirs.join(', ') || '(aucun)', 'ok');
    ctx.send(200, { dirs });
  });

  router.post('/api/stacks/dirs/reset', async ctx => {
    const { confirmAdmin } = require('./auth');
    if (!await confirmAdmin(ctx)) return;
    const dirs = settings.resetStacksDirs();
    audit(ctx.req, 'dossiers de stacks : retour au .env', dirs.join(', ') || '(aucun)', 'ok');
    ctx.send(200, { dirs });
  });

  router.get('/api/stacks/templates', ({ send }) => {
    send(200, { templates: stackTemplates.TEMPLATES });
  });

  async function auditLocalStacks() {
    const dirs = settings.getStacksDirs();
    const listed = await localStacks.list();
    const results = [];
    let totalExposed = 0;
    const locName = agents.getLocalName();
    for (const s of listed.stacks || []) {
      if (s.self || !s.dir || !s.composeFile) continue;
      try {
        const realDir = stacksMod.assertSafeDir(s.dir, dirs);
        const composePath = stacksMod.assertSafeFile(realDir, s.composeFile, dirs);
        const text = fs.readFileSync(composePath, 'utf8');
        const findings = stackSecrets.publicFindings(stackSecrets.scanComposeText(text));
        const hasBak = stackSecrets.hasBackup(realDir);
        totalExposed += findings.length;
        results.push({
          project: s.project,
          dir: s.dir,
          composeFile: s.composeFile,
          status: s.status,
          exposedCount: findings.length,
          hasBackup: hasBak,
          findings,
          nodeId: 'local',
          nodeName: locName,
          readOnly: false,
        });
      } catch {}
    }
    results.sort((a, b) => b.exposedCount - a.exposedCount || a.project.localeCompare(b.project));
    return { totalExposed, stacks: results };
  }

  // Audit & Assistant de protection des secrets (local, agent distant ou tous les serveurs)
  router.get('/api/stacks/secrets-audit', async ({ send, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      const online = agents.listAgents().filter(a => a.online);
      const [localRes, ...remoteRes] = await Promise.all([
        auditLocalStacks().catch(() => ({ totalExposed: 0, stacks: [] })),
        ...online.map(a =>
          agents.call(a.id, 'stacks.secretsAudit', {}, { timeout: FANOUT_TIMEOUT_MS })
            .then(r => ({
              totalExposed: Number(r?.totalExposed) || 0,
              stacks: (Array.isArray(r?.stacks) ? r.stacks : []).map(s => ({
                ...s,
                nodeId: a.id,
                nodeName: a.name,
                readOnly: !!a.readOnly,
              })),
            }))
            .catch(() => ({ totalExposed: 0, stacks: [] })),
        ),
      ]);
      const allStacks = [localRes, ...remoteRes].flatMap(r => r.stacks);
      allStacks.sort((a, b) => b.exposedCount - a.exposedCount || a.project.localeCompare(b.project));
      const totalExposed = allStacks.reduce((sum, s) => sum + (Number(s.exposedCount) || 0), 0);
      return send(200, { totalExposed, stacks: allStacks });
    }
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'stacks.secretsAudit', {}, { timeout: 30000 });
        const stacks = (Array.isArray(r?.stacks) ? r.stacks : []).map(s => ({
          ...s,
          nodeId: node,
          nodeName: a?.name || node,
          readOnly: !!a?.readOnly,
        }));
        return send(200, { totalExposed: Number(r?.totalExposed) || 0, stacks });
      } catch (e) { return failNode(send, e); }
    }
    try { send(200, await auditLocalStacks()); }
    catch (e) { send(502, { error: e.message }); }
  });

  router.post(/^\/api\/stacks\/([^/]+)\/secrets\/preview$/, async ({ send, params: [project], body, q }) => {
    const clean = String(project || '');
    if (!stacksMod.PROJECT_RE.test(clean)) return send(400, { error: 'Nom de stack invalide' });
    const node = nodeOf(q);
    if (node) {
      try { return send(200, await agents.call(node, 'stacks.secretsPreview', { project: clean, ids: body.ids, mode: body.mode })); }
      catch (e) { return failNode(send, e); }
    }
    try {
      const dirs = settings.getStacksDirs();
      const s = await localStacks.get(clean);
      if (s.self) return send(403, { error: 'Action interdite sur la stack de Dockage ou de l’agent.' });
      if (!s.dir || !s.composeFile) return send(400, { error: 'Dossier Compose introuvable pour cette stack' });
      const realDir = stacksMod.assertSafeDir(s.dir, dirs);
      const composePath = stacksMod.assertSafeFile(realDir, s.composeFile, dirs);
      const composeText = fs.readFileSync(composePath, 'utf8');
      const envCandidate = path.join(realDir, '.env');
      const envText = fs.existsSync(envCandidate)
        ? fs.readFileSync(stacksMod.assertSafeFile(realDir, '.env', dirs), 'utf8')
        : '';
      const mode = body.mode === 'docker_secret' ? 'docker_secret' : 'env';
      const mig = stackSecrets.buildMigration(composeText, envText, body.ids, mode);
      send(200, {
        project: clean,
        mode,
        migratedCount: mig.migratedCount,
        envCount: mig.envCount,
        dockerSecretCount: mig.dockerSecretCount,
        envKeys: mig.envKeys,
        secretNames: mig.secretFiles.map(sf => sf.name),
        maskedBefore: mig.maskedBefore,
        maskedAfter: mig.maskedAfter,
      });
    } catch (e) { send(e.status || 400, { error: e.message }); }
  });

  router.post(/^\/api\/stacks\/([^/]+)\/secrets\/apply$/, async ({ req, send, params: [project], body, q }) => {
    const clean = String(project || '');
    if (!stacksMod.PROJECT_RE.test(clean)) return send(400, { error: 'Nom de stack invalide' });
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const res = await agents.call(node, 'stacks.secretsApply', { project: clean, ids: body.ids, mode: body.mode, redeploy: !!body.redeploy }, { timeout: 60000 });
        audit(req, 'secrets protégés', `[${a?.name || node}] ${clean} (${res?.migratedCount || 0} secret(s))`, 'ok');
        return send(200, res);
      } catch (e) { return failNode(send, e); }
    }
    try {
      const dirs = settings.getStacksDirs();
      const s = await localStacks.get(clean);
      if (s.self) return send(403, { error: 'Action interdite sur la stack de Dockage ou de l’agent.' });
      if (!s.dir || !s.composeFile) return send(400, { error: 'Dossier Compose introuvable pour cette stack' });
      const realDir = stacksMod.assertSafeDir(s.dir, dirs);
      stacksMod.assertSafeFile(realDir, s.composeFile, dirs, { forWrite: true });
      if (fs.existsSync(path.join(realDir, '.env'))) stacksMod.assertSafeFile(realDir, '.env', dirs, { forWrite: true });
      const mode = body.mode === 'docker_secret' ? 'docker_secret' : 'env';
      const res = stackSecrets.applyMigration(realDir, s.composeFile, body.ids, mode, stacksMod.findComposeBin());
      audit(req, 'secrets protégés', `${clean} (${res.migratedCount} secret(s), mode ${mode})`, 'ok');
      let job = null;
      if (body.redeploy) {
        job = await localStacks.action(clean, 'up');
      }
      send(200, { ...res, job });
    } catch (e) { send(e.status || 400, { error: e.message }); }
  });

  router.post(/^\/api\/stacks\/([^/]+)\/secrets\/restore$/, async ({ req, send, params: [project], q }) => {
    const clean = String(project || '');
    if (!stacksMod.PROJECT_RE.test(clean)) return send(400, { error: 'Nom de stack invalide' });
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const res = await agents.call(node, 'stacks.secretsRestore', { project: clean });
        audit(req, 'sauvegarde secrets restaurée', `[${a?.name || node}] ${clean}`, 'ok');
        return send(200, res);
      } catch (e) { return failNode(send, e); }
    }
    try {
      const dirs = settings.getStacksDirs();
      const s = await localStacks.get(clean);
      if (s.self) return send(403, { error: 'Action interdite sur la stack de Dockage ou de l’agent.' });
      if (!s.dir || !s.composeFile) return send(400, { error: 'Dossier Compose introuvable pour cette stack' });
      const realDir = stacksMod.assertSafeDir(s.dir, dirs);
      stacksMod.assertSafeFile(realDir, s.composeFile, dirs, { forWrite: true });
      if (fs.existsSync(path.join(realDir, '.env'))) stacksMod.assertSafeFile(realDir, '.env', dirs, { forWrite: true });
      const res = stackSecrets.restoreBackup(realDir, s.composeFile);
      audit(req, 'sauvegarde secrets restaurée', clean, 'ok');
      send(200, res);
    } catch (e) { send(e.status || 400, { error: e.message }); }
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

  router.post('/api/stacks/from-run', ({ send, body }) => {
    try {
      const { convertDockerRun } = require('../docker-run');
      send(200, convertDockerRun(body.command));
    } catch (e) { send(e.status || 400, { error: e.message }); }
  });

  router.get('/api/stacks/git-sync', ({ send }) => {
    send(200, { list: require('../git-sync').list() });
  });

  router.post('/api/stacks/git-sync', ({ req, send, body }) => {
    try {
      const entry = require('../git-sync').upsert(body);
      audit(req, 'synchro Git configurée', `${entry.project} (${entry.intervalMinutes} min)`, 'ok');
      send(200, { entry });
    } catch (e) { send(e.status || 400, { error: e.message }); }
  });

  router.delete(/^\/api\/stacks\/git-sync\/([^/]+)$/, ({ req, send, params: [project] }) => {
    const ok = require('../git-sync').remove(project);
    if (!ok) return send(404, { error: 'Synchro Git introuvable' });
    audit(req, 'synchro Git supprimée', project, 'ok');
    send(200, {});
  });

  router.post('/api/stacks/git-sync/now', async ({ req, send, body }) => {
    const gs = require('../git-sync');
    const entry = gs.list().find(x => x.project === body.project);
    if (!entry) return send(404, { error: 'Synchro Git introuvable' });
    const r = await gs.syncOne(entry);
    audit(req, 'synchro Git lancée', `${entry.project} : ${r.ok ? (r.changed ? 'mis à jour' : 'inchangé') : r.error}`, r.ok ? 'ok' : 'err');
    send(r.ok ? 200 : 502, r);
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
