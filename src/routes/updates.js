'use strict';
// Mises à jour : vérification, lancement unitaire ou groupé (multi-serveurs), auto nocturne, horaires, file de jobs et reprises.
const crypto = require('node:crypto');
const docker = require('../docker');
const { DOCKER_SOCKET } = require('../config');
const checks = require('../checks');
const jobs = require('../jobs');
const { pickUpdates } = require('../pick');
const interrupted = require('../interrupted');
const core = require('../core');
const { SELF_LABEL } = require('../updater');
const { db, save, audit } = require('../store');
const auth = require('../auth');
const { limits } = require('./auth');
const settings = require('../settings');
const agents = require('../agents');
const { nodeOf, fail, failNode, FANOUT_TIMEOUT_MS } = require('./containers');

async function queueLocalUpdates(requestedNames, ip) {
  const list = await docker.containers();
  const available = list
    .filter(c => !c.Labels?.[SELF_LABEL] && db.checks[core.nameOf(c)]?.state === 'update')
    .map(core.nameOf);
  const names = pickUpdates(available, requestedNames);
  for (const n of names) jobs.queueUpdate(n, { ip });
  return names;
}

module.exports = router => {
  router.post('/api/updates/check', async ({ send, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      const online = agents.listAgents().filter(a => a.online);
      const tasks = [
        checks.checkAll().then(
          () => ({ id: 'local', name: agents.getLocalName(), ok: true }),
          e => ({ id: 'local', name: agents.getLocalName(), ok: false, error: e.message }),
        ),
        ...online.map(a => agents.call(a.id, 'updates.check', {}, { timeout: 120000 }).then(
          r => { checks.notifyAvailable(a.id, a.name, r); return { id: a.id, name: a.name, ok: true }; },
          e => ({ id: a.id, name: a.name, ok: false, error: e.message }),
        )),
      ];
      const results = await Promise.all(tasks);
      return send(200, { results, lastRun: Date.now(), running: false });
    }
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'updates.check', {}, { timeout: 120000 });
        checks.notifyAvailable(node, a?.name || node, r);
        return send(200, r);
      } catch (e) { return failNode(send, e); }
    }
    try { await checks.checkAll(); send(200, checks.status()); } catch (e) { send(502, { error: e.message }); }
  });

  router.post(/^\/api\/containers\/([^/]+)\/update$/, async ({ req, send, params: [name], ip, q }) => {
    if (!core.NAME_RE.test(name)) return send(400, { error: 'Nom de conteneur invalide' });
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'container.update', { name });
        audit(req, 'mise à jour demandée', `[${a?.name || node}] ${name}`);
        return send(200, r);
      } catch (e) { return failNode(send, e); }
    }
    const job = jobs.queueUpdate(name, { ip });
    audit(req, 'mise à jour demandée', name);
    send(200, { job: job.id });
  });

  // Toutes les mises à jour disponibles, ou seulement la sélection (body.names) cochée sur la page Mises à jour.
  router.post('/api/updates/all', async ({ req, send, ip, body, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      let targets;
      if (body.targets !== undefined) {
        if (!Array.isArray(body.targets) || body.targets.length > 65) {
          return send(400, { error: 'Liste de serveurs invalide' });
        }
        const seenNodes = new Set();
        targets = [];
        for (const t of body.targets) {
          if (!t || typeof t !== 'object' || typeof t.node !== 'string') {
            return send(400, { error: 'Cible de mise à jour invalide' });
          }
          if (t.node !== 'local' && !agents.AGENT_ID_RE.test(t.node)) {
            return send(400, { error: 'Identifiant de serveur invalide' });
          }
          if (seenNodes.has(t.node)) continue;
          seenNodes.add(t.node);
          if (t.names !== undefined) {
            try { pickUpdates([], t.names); } catch (e) { return send(e.status || 400, { error: e.message }); }
          }
          targets.push({ node: t.node, names: t.names });
        }
      } else {
        const writableAgents = agents.listAgents().filter(a => a.online && !a.readOnly);
        targets = [{ node: 'local', names: undefined }, ...writableAgents.map(a => ({ node: a.id, names: undefined }))];
      }

      const queued = [], errors = [], auditParts = [];
      await Promise.all(targets.map(async t => {
        if (t.node === 'local') {
          try {
            const locName = agents.getLocalName();
            const names = await queueLocalUpdates(t.names, ip);
            for (const n of names) queued.push({ node: 'local', nodeName: locName, name: n });
            if (names.length) auditParts.push(`[${locName}] ${names.join(', ')}`);
          } catch (e) {
            errors.push({ node: 'local', nodeName: agents.getLocalName(), error: e.message });
          }
          return;
        }
        const a = agents.getAgent(t.node);
        const label = a?.name || t.node;
        try {
          const r = await agents.call(t.node, 'updates.all', { names: t.names });
          const names = Array.isArray(r?.queued) ? r.queued : [];
          for (const n of names) queued.push({ node: t.node, nodeName: label, name: n });
          if (names.length) auditParts.push(`[${label}] ${names.join(', ')}`);
        } catch (e) {
          errors.push({ node: t.node, nodeName: label, error: e.message });
        }
      }));

      if (auditParts.length) {
        audit(req, body.targets ? 'mettre à jour la sélection (multi-serveurs)' : 'tout mettre à jour (multi-serveurs)', auditParts.join(' · '));
      }
      return send(200, { queued, errors });
    }
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'updates.all', { names: body.names });
        if (r?.queued?.length) audit(req, body.names ? 'mettre à jour la sélection' : 'tout mettre à jour', `[${a?.name || node}] ${r.queued.join(', ')}`);
        return send(200, r);
      } catch (e) { return failNode(send, e); }
    }
    let list;
    try { list = await docker.containers(); } catch (e) { return fail(send, e); }
    const available = list
      .filter(c => !c.Labels?.[SELF_LABEL] && db.checks[core.nameOf(c)]?.state === 'update')
      .map(core.nameOf);
    let names;
    try { names = pickUpdates(available, body.names); } catch (e) { return send(e.status || 400, { error: e.message }); }
    for (const n of names) jobs.queueUpdate(n, { ip });
    if (names.length) audit(req, body.names ? 'mettre à jour la sélection' : 'tout mettre à jour', names.join(', '));
    send(200, { queued: names });
  });

  router.put(/^\/api\/containers\/([^/]+)\/auto$/, ({ req, send, params: [name], body, q }) => {
    if (!core.NAME_RE.test(name)) return send(400, { error: 'Nom de conteneur invalide' });
    const node = nodeOf(q);
    if (node) {
      const a = agents.getAgent(node);
      if (!a) return send(404, { error: 'Serveur distant introuvable' });
      if (a.readOnly) return send(403, { error: 'Serveur en lecture seule.' });
      if (!db.autoAgents || typeof db.autoAgents !== 'object') db.autoAgents = Object.create(null);
      if (!db.autoAgents[node] || typeof db.autoAgents[node] !== 'object') db.autoAgents[node] = Object.create(null);
      if (body.auto) db.autoAgents[node][name] = true; else delete db.autoAgents[node][name];
      save();
      audit(req, body.auto ? 'mise à jour automatique activée' : 'mise à jour automatique désactivée', `[${a.name}] ${name}`);
      return send(200, { auto: !!db.autoAgents[node][name] });
    }
    if (body.auto) db.auto[name] = true; else delete db.auto[name];
    save();
    audit(req, body.auto ? 'mise à jour automatique activée' : 'mise à jour automatique désactivée', name);
    send(200, { auto: !!db.auto[name] });
  });

  router.put(/^\/api\/containers\/([^/]+)\/pin$/, ({ req, send, params: [name], body, q }) => {
    if (!core.NAME_RE.test(name)) return send(400, { error: 'Nom de conteneur invalide' });
    const node = nodeOf(q) || 'local';
    if (node !== 'local' && !agents.getAgent(node)) return send(404, { error: 'Serveur distant introuvable' });
    try {
      const pins = require('../pins');
      const mode = body.mode ? String(body.mode) : null;
      const pin = pins.setPin(name, { mode, note: body.note || '' }, node);
      const label = node === 'local' ? name : `[${agents.getAgent(node)?.name || node}] ${name}`;
      audit(req, pin ? `politique màj (${pin.mode})` : 'politique màj retirée', `${label}${pin?.note ? ' — ' + pin.note : ''}`, 'ok');
      send(200, { pin });
    } catch (e) { send(e.status || 400, { error: e.message }); }
  });

  router.put('/api/schedule', ({ req, send, body }) => {
    try {
      const s = settings.set(body);
      audit(req, 'horaires modifiés', `recherche toutes les ${s.checkHours} h, nuit à ${s.autoTime}, délai ${s.autoDelay} j`, 'ok');
      send(200, s);
    } catch (e) { if (e.status !== 400) throw e; send(400, { error: e.message }); }
  });
  router.post('/api/schedule/reset', ({ req, send }) => {
    const s = settings.reset();
    audit(req, 'horaires : retour aux valeurs du .env', `recherche toutes les ${s.checkHours} h, nuit à ${s.autoTime}, délai ${s.autoDelay} j`, 'ok');
    send(200, s);
  });

  router.get('/api/jobs', async ({ send, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      const online = agents.listAgents().filter(a => a.online);
      const localJobs = jobs.list().map(j => ({ ...j, nodeId: 'local', nodeName: agents.getLocalName() }));
      const remoteLists = await Promise.all(online.map(a =>
        agents.call(a.id, 'jobs', {}, { timeout: FANOUT_TIMEOUT_MS }).then(
          list => (Array.isArray(list) ? list : []).map(j => ({ ...j, nodeId: a.id, nodeName: a.name })),
          () => [],
        ),
      ));
      const merged = [...localJobs, ...remoteLists.flat()]
        .sort((a, b) => (b.at || 0) - (a.at || 0))
        .slice(0, 60);
      return send(200, merged);
    }
    if (node) { try { return send(200, await agents.call(node, 'jobs')); } catch (e) { return failNode(send, e); } }
    send(200, jobs.list());
  });

  router.post(/^\/api\/interrupted\/([^/]+)\/(restore|keep)$/, async ({ req, send, params: [name, action] }) => {
    if (!core.NAME_RE.test(name)) return send(400, { error: 'Nom de conteneur invalide' });
    try {
      if (action === 'restore') {
        const r = await interrupted.restore(name);
        audit(req, 'mise à jour interrompue : ancien conteneur remis en place', `${name}${r.removedNew ? ' (nouveau supprimé)' : ''}`, 'ok');
      } else {
        await interrupted.keep(name);
        audit(req, 'mise à jour interrompue : nouvelle version gardée', name, 'ok');
      }
      send(200, {});
    } catch (e) { send(e.status === 404 ? 404 : e.status === 409 ? 409 : 502, { error: e.message }); }
  });

  // Auto-mise à jour de Dockage lui-même via un conteneur helper éphémère (AutoRemove: true).
  // Exige le mot de passe (+ code 2FA si activée), vérifie l'étiquette org.opencontainers.image.title="dockage",
  // puis déclenche le remplacement avec rollback automatique en cas d'échec.
  let selfUpdateInFlight = false;
  let selfUpdateProgress = { active: false, pct: 0, phase: '' };
  router.post('/api/self-update', async ctx => {
    const { req, send, body } = ctx;
    if (selfUpdateInFlight) return send(409, { error: 'Une auto-mise à jour de Dockage est déjà en cours' });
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

    // Liste optionnelle d'agents à mettre à jour automatiquement juste après le redémarrage de Dockage.
    const validAgentIds = [];
    if (Array.isArray(body.agentIds)) {
      const seen = new Set();
      for (const raw of body.agentIds.slice(0, 64)) {
        const id = String(raw || '');
        if (agents.AGENT_ID_RE.test(id) && !seen.has(id) && agents.getAgent(id)) {
          seen.add(id);
          validAgentIds.push(id);
        }
      }
    }

    selfUpdateInFlight = true;
    selfUpdateProgress = { active: true, pct: 5, phase: 'Inspection du conteneur…' };
    try {
      const listNow = await docker.containers();
      if (listNow.some(c => c.Labels?.['dockage.self.updater'] && c.State === 'running')) {
        return send(409, { error: 'Une auto-mise à jour de Dockage est déjà en cours' });
      }
      const me = core.findSelfContainer(listNow, [SELF_LABEL]);
      if (!me) return send(409, { error: 'Conteneur Dockage introuvable (étiquette dockage.self absente)' });
      const meInfo = await docker.inspect(me.Id);
      const ref = String(meInfo.Config?.Image || '').trim();
      if (!ref || ref.startsWith('sha256:')) {
        return send(400, { error: 'Impossible de mettre à jour une image sans étiquette de registre' });
      }
      if (!ref.includes('/')) {
        return send(400, { error: `L’image « ${ref} » est locale (sans registre). Utilisez docker compose build --pull.` });
      }

      selfUpdateProgress = { active: true, pct: 8, phase: `Téléchargement de ${ref}…` };
      const trackSelfPull = core.pullTracker((pct, phase) => {
        selfUpdateProgress = { active: true, pct, phase };
      });
      await docker.pull(ref, trackSelfPull);
      selfUpdateProgress = { active: true, pct: 70, phase: 'Vérification de l’image…' };
      const pulled = await docker.inspectImage(ref);
      if (String(pulled.Config?.Labels?.['org.opencontainers.image.title'] || '').toLowerCase() !== 'dockage') {
        return send(400, { error: 'Image téléchargée refusée : étiquette org.opencontainers.image.title="dockage" absente' });
      }
      if (pulled.Id === meInfo.Image) {
        checks.markUpdated(core.nameOf(me));
        let agentsStarted = 0;
        const agentErrors = [];
        for (const id of validAgentIds) {
          const a = agents.getAgent(id);
          try {
            await agents.startSelfUpdate(id, { forcePull: true });
            agentsStarted++;
          } catch (e) {
            agentErrors.push({ id, name: a?.name || id, error: e.message || 'Impossible de lancer la mise à jour' });
          }
        }
        if (agentsStarted) {
          audit(req, 'mise à jour groupée d’agents lancée', `${agentsStarted} agent${agentsStarted > 1 ? 's' : ''} (Dockage déjà à jour)`, 'ok');
        }
        return send(200, { upToDate: true, imageId: pulled.Id, agentsStarted, ...(agentErrors.length ? { agentErrors } : {}) });
      }

      // Nettoie les anciens helpers terminés avant d'en créer un nouveau.
      for (const c of await docker.containers()) {
        if (c.Labels?.['dockage.self.updater'] && c.State !== 'running') {
          await docker.remove(c.Id, true).catch(() => {});
        }
      }

      const sockMount = (meInfo.Mounts || []).find(m => m.Destination === DOCKER_SOCKET || m.Destination === '/var/run/docker.sock');
      const hostSock = sockMount?.Source || DOCKER_SOCKET;
      const groups = new Set([
        ...(Array.isArray(meInfo.HostConfig?.GroupAdd) ? meInfo.HostConfig.GroupAdd.map(String) : []),
        ...(typeof process.getgroups === 'function' ? process.getgroups().map(String) : []),
      ]);
      const groupAdd = [...groups].filter(Boolean);
      const helperName = `dockage-self-updater-${crypto.randomBytes(4).toString('hex')}`;
      const helperBody = {
        Image: pulled.Id,
        Entrypoint: ['node', '/app/src/self-update.js'],
        Cmd: [],
        User: `${process.getuid()}:${process.getgid()}`,
        Env: [
          `TARGET_CONTAINER_ID=${meInfo.Id}`,
          `TARGET_IMAGE_ID=${pulled.Id}`,
          `TARGET_IMAGE_REF=${ref}`,
          ...(DOCKER_SOCKET !== '/var/run/docker.sock' ? [`DOCKER_SOCKET=${DOCKER_SOCKET}`] : []),
          ...(process.env.DOCKER_HOST ? [`DOCKER_HOST=${process.env.DOCKER_HOST}`] : []),
        ],
        Labels: { 'dockage.self.updater': 'true' },
        HostConfig: {
          AutoRemove: false,
          ReadonlyRootfs: true,
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges:true'],
          ...(groupAdd.length ? { GroupAdd: groupAdd } : {}),
          Binds: [`${hostSock}:${DOCKER_SOCKET}`],
          Memory: 256 * 1024 * 1024,
          PidsLimit: 128,
        },
      };
      const created = await docker.create(helperName, helperBody);
      const sessSnap = require('../sessions').snapshot(ctx.sid);
      db.pendingSelfUpdate = {
        name: core.nameOf(me),
        from: meInfo.Image,
        to: pulled.Id,
        at: Date.now(),
        ...(sessSnap ? { session: sessSnap } : {}),
        ...(validAgentIds.length ? { agentIds: validAgentIds } : {}),
      };
      save();
      selfUpdateProgress = { active: true, pct: 78, phase: 'Lancement de la mise à jour…' };
      await docker.start(created.Id);
      audit(
        req,
        'auto-mise à jour de Dockage lancée',
        `${meInfo.Image.slice(7, 19)} → ${pulled.Id.slice(7, 19)}${validAgentIds.length ? ` (+ ${validAgentIds.length} agent${validAgentIds.length > 1 ? 's' : ''})` : ''}`,
        'ok',
      );
      send(200, { updating: true, from: meInfo.Image, to: pulled.Id, helperId: created.Id, bootId: core.BOOT_ID, agentCount: validAgentIds.length });
    } catch (e) {
      if (db.pendingSelfUpdate) { delete db.pendingSelfUpdate; save(); }
      audit(req, 'auto-mise à jour de Dockage échouée', e.message, 'err');
      send(502, { error: e.message });
    } finally {
      selfUpdateInFlight = false;
      selfUpdateProgress = { active: false, pct: 0, phase: '' };
    }
  });

  // Suivi du helper d'auto-mise à jour : permet à l'interface de détecter un échec du helper
  // (et d'afficher la cause exacte) au lieu de croire à tort que Dockage a redémarré à jour.
  const reportedFailedHelpers = new Set();
  router.get('/api/self-update/status', async ({ req, q, send }) => {
    if (q.get('pull') === '1') {
      if (selfUpdateInFlight && selfUpdateProgress.active) {
        return send(200, { state: 'pulling', pct: selfUpdateProgress.pct, phase: selfUpdateProgress.phase, bootId: core.BOOT_ID });
      }
      return send(200, { state: 'idle', pct: 0, phase: '', bootId: core.BOOT_ID });
    }
    const helperId = String(q.get('helper') || '').trim();
    if (!core.ID_RE.test(helperId)) return send(400, { error: 'Identifiant de helper invalide' });
    try {
      const info = await docker.inspect(helperId);
      if (info.Config?.Labels?.['dockage.self.updater'] !== 'true') {
        return send(404, { state: 'gone', bootId: core.BOOT_ID });
      }
      if (info.State?.Running) return send(200, { state: 'running', bootId: core.BOOT_ID });
      const code = info.State?.ExitCode ?? 1;
      if (code === 0) return send(200, { state: 'ok', bootId: core.BOOT_ID });
      const rawLogs = await docker.lastLogs(helperId, 20);
      const logLines = Array.isArray(rawLogs) ? rawLogs : String(rawLogs || '').split('\n');
      const errLine = logLines.map(l => String(l).trim()).filter(Boolean).slice(-3).join(' · ')
        || info.State?.Error
        || `Le conteneur de mise à jour a quitté avec le code ${code}`;
      if (!reportedFailedHelpers.has(helperId)) {
        if (reportedFailedHelpers.size >= 100) reportedFailedHelpers.clear();
        reportedFailedHelpers.add(helperId);
        audit(req, 'auto-mise à jour de Dockage échouée', errLine.slice(0, 400), 'err');
      }
      send(200, { state: 'failed', code, error: errLine, bootId: core.BOOT_ID });
    } catch (e) {
      if (e.status === 404) return send(200, { state: 'gone', bootId: core.BOOT_ID });
      send(502, { error: e.message });
    }
  });
};
