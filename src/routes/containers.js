'use strict';
// Conteneurs : liste, détails, démarrer/arrêter, journaux en direct, consommation, sauvegardes et journal d'activité.
const docker = require('../docker');
const checks = require('../checks');
const stats = require('../stats');
const hostcpu = require('../hostcpu');
const disks = require('../disks');
const backup = require('../backup');
const interrupted = require('../interrupted');
const proxycheck = require('../proxycheck');
const core = require('../core');
const { SELF_LABEL, blocker, recreate } = require('../updater');
const { db, audit, recentLog } = require('../store');
const execMod = require('../exec');
const sessions = require('../sessions');
const settings = require('../settings');
const ui = require('../ui');
const agents = require('../agents');
const cve = require('../cve');
const pins = require('../pins');

const ID = '([a-f0-9]{12,64})';
const FANOUT_TIMEOUT_MS = 8000;
const nodeOf = q => {
  const n = q?.get('node');
  return n && n !== 'local' ? n : null;
};
const ALLOWED_NODE_STATUS = new Set([400, 403, 404, 409, 429, 502, 503, 504]);
const failNode = (send, e) => send(
  Number.isInteger(e.status) && ALLOWED_NODE_STATUS.has(e.status) ? e.status : 502,
  { error: String(e.message || 'Erreur du serveur distant').slice(0, 300) },
);
const fail = (send, e) => send(e.status === 404 ? 404 : e.status === 409 ? 409 : 502, { error: e.message });

const VALID_STATES = new Set(['running', 'exited', 'created', 'restarting', 'paused', 'dead', 'removing']);
const VALID_HEALTH = new Set(['healthy', 'unhealthy', 'starting']);
const VALID_CHECK_STATES = new Set(['update', 'uptodate', 'local', 'pinned', 'error']);

function sanitizeRemoteHost(h, fallback = {}) {
  const src = h && typeof h === 'object' ? h : {};
  return {
    name: String(src.name || fallback.hostname || '').slice(0, 128),
    version: String(src.version || fallback.dockerVersion || '').slice(0, 64),
    os: String(src.os || '').slice(0, 128),
    cpus: Math.max(0, Math.min(4096, Number(src.cpus ?? fallback.cpus) || 0)),
    mem: Math.max(0, Number(src.mem ?? fallback.mem) || 0),
    images: Math.max(0, Number(src.images) || 0),
  };
}

function sanitizeRemoteContainer(c, { nodeId, nodeName, readOnly, nodeCpus, nodeMem }) {
  if (!c || typeof c !== 'object' || !core.ID_RE.test(String(c.id || ''))) return null;
  const name = String(c.name || '').slice(0, 255);
  if (!core.NAME_RE.test(name)) return null;
  const state = VALID_STATES.has(c.state) ? c.state : 'exited';
  const health = VALID_HEALTH.has(c.health) ? c.health : null;
  const ports = Array.isArray(c.ports)
    ? c.ports.slice(0, 64)
      .filter(p => p && typeof p === 'object' && Number.isInteger(p.public) && p.public > 0 && p.public <= 65535)
      .map(p => ({ public: p.public, private: Number.isInteger(p.private) ? p.private : 0, type: String(p.type || 'tcp').slice(0, 8) }))
    : [];
  let check = null;
  if (c.check && typeof c.check === 'object' && VALID_CHECK_STATES.has(c.check.state)) {
    check = {
      state: c.check.state,
      ref: typeof c.check.ref === 'string' ? c.check.ref.slice(0, 300) : undefined,
      at: Number.isFinite(c.check.at) ? c.check.at : undefined,
      ...(c.check.error ? { error: String(c.check.error).slice(0, 300) } : {}),
      ...(Number.isFinite(c.check.seenAt) ? { seenAt: c.check.seenAt } : {}),
    };
  }
  let cveSum = null;
  if (c.cve && typeof c.cve === 'object') {
    const cnt = c.cve.counts && typeof c.cve.counts === 'object' ? {
      critical: Math.max(0, Number(c.cve.counts.critical) || 0),
      high: Math.max(0, Number(c.cve.counts.high) || 0),
      medium: Math.max(0, Number(c.cve.counts.medium) || 0),
      low: Math.max(0, Number(c.cve.counts.low) || 0),
      fixable: Math.max(0, Number(c.cve.counts.fixable) || 0),
    } : null;
    cveSum = {
      at: Number.isFinite(c.cve.at) ? c.cve.at : 0,
      counts: cnt,
      error: c.cve.error ? String(c.cve.error).slice(0, 500) : null,
    };
  }
  return {
    id: c.id,
    name,
    image: String(c.image || '').slice(0, 300),
    state,
    status: String(c.status || '').slice(0, 120),
    created: Number.isFinite(c.created) ? c.created : 0,
    health,
    ports,
    networks: Array.isArray(c.networks) ? c.networks.slice(0, 16).map(n => String(n).slice(0, 80)) : [],
    project: typeof c.project === 'string' ? c.project.slice(0, 128) : null,
    service: typeof c.service === 'string' ? c.service.slice(0, 128) : null,
    workingDir: typeof c.workingDir === 'string' ? c.workingDir.slice(0, 300) : null,
    self: !!c.self,
    auto: !!(db.autoAgents && db.autoAgents[nodeId] && db.autoAgents[nodeId][name]),
    pin: pins.getPin(name, nodeId),
    check,
    ...(cveSum ? { cve: cveSum } : {}),
    nodeId,
    nodeName,
    readOnly: !!readOnly,
    nodeCpus: nodeCpus || 1,
    nodeMem: nodeMem || 0,
  };
}

db.auto = Object.assign(Object.create(null), db.auto || {});
const summary = c => {
  const name = core.nameOf(c);
  let chk = db.checks[name] || null;
  if (chk && chk.state === 'update' && chk.imageId && chk.imageId !== c.ImageID) {
    chk = { ...chk, state: 'uptodate' };
  }
  const out = core.formatSummary(c, { check: chk, auto: !!db.auto[name], selfLabels: [SELF_LABEL] });
  out.pin = pins.getPin(name, 'local');
  const cveSum = cve.summaryFor(c.ImageID);
  if (cveSum) out.cve = cveSum;
  return out;
};

async function fetchLocalOverview() {
  const [list, info] = await Promise.all([docker.containers(), docker.info()]);
  const st = checks.status();
  const selfUpdating = list.some(c => c.Labels?.['dockage.self.updater'] && c.State === 'running');
  const visibleList = selfUpdating
    ? list.filter(c => !(core.nameOf(c).endsWith(core.BACKUP_SUFFIX) && core.isSelfLabels(c.Labels, [SELF_LABEL])))
    : list;
  const host = { name: info.Name, version: info.ServerVersion, os: info.OperatingSystem, cpus: info.NCPU, mem: info.MemTotal, images: info.Images };
  const containers = visibleList.map(summary).sort((a, b) => a.name.localeCompare(b.name));
  return {
    host,
    containers,
    lastCheck: st.lastRun || 0,
    checking: !!st.running,
    checkProgress: st.progress || null,
    interrupted: interrupted.list(list),
  };
}

let streams = 0;
const STREAMS_MAX = 20;
const openStreams = new Map();   // sid → Set(fonction de fermeture)
sessions.onEnd(sid => { for (const close of openStreams.get(sid) || []) close(); openStreams.delete(sid); });

module.exports = router => {
  router.get('/api/overview', async ({ send, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      const nodes = [];
      const containers = [];
      let localHost = null, localInterrupted = [], localLastCheck = 0;
      try {
        const loc = await fetchLocalOverview();
        localHost = loc.host;
        localLastCheck = loc.lastCheck;
        localInterrupted = loc.interrupted;
        const runningCount = loc.containers.filter(c => c.state === 'running').length;
        const updatesCount = loc.containers.filter(c => c.check?.state === 'update' && !c.self).length;
        const locName = agents.getLocalName();
        nodes.push({
          id: 'local', name: locName, online: true, readOnly: false,
          host: localHost, lastCheck: localLastCheck, checking: loc.checking,
          checkProgress: loc.checkProgress || null,
          containersCount: loc.containers.length, runningCount, updatesCount,
        });
        for (const c of loc.containers) {
          containers.push({ ...c, nodeId: 'local', nodeName: locName, readOnly: false, nodeCpus: localHost.cpus || 1, nodeMem: localHost.mem || 0 });
        }
      } catch (e) {
        nodes.push({ id: 'local', name: agents.getLocalName(), online: false, readOnly: false, error: e.message, containersCount: 0, runningCount: 0, updatesCount: 0 });
      }

      const agentList = agents.listAgents();
      const remoteResults = await Promise.all(agentList.map(async a => {
        if (!a.online) {
          return {
            meta: {
              id: a.id, name: a.name, online: false, readOnly: a.readOnly, error: 'Hors ligne',
              containersCount: a.containers ?? 0, runningCount: a.running ?? 0, updatesCount: a.updates ?? 0,
            },
            containers: [],
            cve: null,
          };
        }
        try {
          const data = agents.syncOverview(a.id, await agents.call(a.id, 'overview', {}, { timeout: FANOUT_TIMEOUT_MS }));
          const ro = !!(a.readOnly || data.readOnly);
          const host = sanitizeRemoteHost(data.host, a);
          const list = (Array.isArray(data.containers) ? data.containers : [])
            .map(c => sanitizeRemoteContainer(c, { nodeId: a.id, nodeName: a.name, readOnly: ro, nodeCpus: host.cpus || 1, nodeMem: host.mem || 0 }))
            .filter(Boolean);
          const runningCount = list.filter(c => c.state === 'running').length;
          const updatesCount = list.filter(c => c.check?.state === 'update' && !c.self).length;
          return {
            meta: {
              id: a.id, name: a.name, online: true, readOnly: ro,
              host, lastCheck: Number.isFinite(data.lastCheck) ? data.lastCheck : 0, checking: !!data.checking,
              checkProgress: data.checkProgress && typeof data.checkProgress === 'object' ? data.checkProgress : null,
              containersCount: list.length, runningCount, updatesCount,
            },
            containers: list,
            cve: data.cve && typeof data.cve === 'object' ? { ...data.cve, nodeName: a.name } : null,
          };
        } catch (e) {
          return {
            meta: {
              id: a.id, name: a.name, online: false, readOnly: a.readOnly, error: e.message,
              containersCount: a.containers ?? 0, runningCount: a.running ?? 0, updatesCount: a.updates ?? 0,
            },
            containers: [],
            cve: null,
          };
        }
      }));

      for (const r of remoteResults) {
        nodes.push(r.meta);
        containers.push(...r.containers);
      }

      const lastChecks = nodes.filter(n => n.online && n.lastCheck).map(n => n.lastCheck);
      const lastCheck = lastChecks.length ? Math.max(...lastChecks) : localLastCheck;
      const checking = nodes.some(n => n.online && n.checking);
      let checkProgress = null;
      if (checking) {
        let done = 0, total = 0, current = '', hasAny = false;
        for (const n of nodes) {
          if (!n.online) continue;
          if (n.checking && n.checkProgress && n.checkProgress.total > 0) {
            hasAny = true;
            done += Math.min(n.checkProgress.total, n.checkProgress.done || 0);
            total += n.checkProgress.total;
            if (!current && n.checkProgress.current) current = `${n.name} · ${n.checkProgress.current}`;
          } else if (n.checking) {
            total += Math.max(1, n.containersCount || 0);
          } else if (n.containersCount > 0) {
            done += n.containersCount;
            total += n.containersCount;
          }
        }
        if (hasAny && total > 0) checkProgress = { done: Math.min(total, done), total, current };
      }
      const totalCpus = nodes.reduce((s, n) => s + (n.online ? (n.host?.cpus || 0) : 0), 0);
      const totalMem = nodes.reduce((s, n) => s + (n.online ? (n.host?.mem || 0) : 0), 0);

      const localCve = cve.status();
      const allCves = [localCve, ...remoteResults.map(r => r.cve).filter(Boolean)];
      const activeCve = allCves.find(x => x.running);
      const mergedCve = {
        ...localCve,
        running: allCves.some(x => !!x.running),
        current: activeCve?.current
          ? { ...activeCve.current, imageRef: activeCve.nodeName ? `[${activeCve.nodeName}] ${activeCve.current.imageRef}` : activeCve.current.imageRef }
          : null,
        queued: allCves.reduce((s, x) => s + (Number(x.queued) || 0), 0),
        batchDone: allCves.reduce((s, x) => s + (Number(x.batchDone) || 0), 0),
        batchTotal: allCves.reduce((s, x) => s + (Number(x.batchTotal) || 0), 0),
        lastRun: Math.max(0, ...allCves.map(x => Number(x.lastRun) || 0)),
      };

      return send(200, {
        node: { id: 'all', name: 'Tous les serveurs', readOnly: false },
        nodes,
        host: { name: 'Tous les serveurs', version: localHost?.version || '', cpus: totalCpus || 1, mem: totalMem },
        containers,
        lastCheck,
        checking,
        checkProgress,
        interrupted: localInterrupted,
        proxy: proxycheck.info(),
        schedule: settings.forDisplay(),
        startPage: ui.getStartPage(),
        cve: mergedCve,
      });
    }
    if (node) {
      try {
        const a = agents.getAgent(node);
        const data = agents.syncOverview(node, await agents.call(node, 'overview'));
        const ro = !!(a?.readOnly || data.readOnly);
        const host = sanitizeRemoteHost(data.host, a || {});
        const containers = (Array.isArray(data.containers) ? data.containers : [])
          .map(c => sanitizeRemoteContainer(c, { nodeId: node, nodeName: a?.name || node, readOnly: ro, nodeCpus: host.cpus || 1, nodeMem: host.mem || 0 }))
          .filter(Boolean);
        const remoteCve = data.cve && typeof data.cve === 'object' ? data.cve : {};
        return send(200, {
          host,
          containers,
          lastCheck: Number.isFinite(data.lastCheck) ? data.lastCheck : 0,
          checking: !!data.checking,
          checkProgress: data.checkProgress && typeof data.checkProgress === 'object' ? data.checkProgress : null,
          interrupted: [],
          proxy: null,
          readOnly: ro,
          node: { id: node, name: a?.name || node, readOnly: ro },
          schedule: settings.forDisplay(),
          startPage: ui.getStartPage(),
          cve: {
            ...cve.getConfig(),
            running: !!remoteCve.running,
            current: remoteCve.current || null,
            queued: Number(remoteCve.queued) || 0,
            batchDone: Number(remoteCve.batchDone) || 0,
            batchTotal: Number(remoteCve.batchTotal) || 0,
            lastRun: Number(remoteCve.lastRun) || 0,
            summary: remoteCve.summary || { scanned: 0, critical: 0, high: 0, medium: 0, low: 0, fixable: 0 },
          },
        });
      } catch (e) { return failNode(send, e); }
    }
    try {
      const loc = await fetchLocalOverview();
      send(200, {
        ...loc,
        proxy: proxycheck.info(),
        schedule: settings.forDisplay(),
        startPage: ui.getStartPage(),
        cve: cve.status(),
      });
    } catch (e) { send(502, { error: e.message }); }
  });

  /* Dockage lui-même (audit 2, point 3) : version de Node.js, âge de son image et mise à jour disponible sur le registre. */
  router.get('/api/self', async ({ send }) => {
    let imageAge = null, dir = null, updateAvailable = false, checkedAt = 0;
    try {
      const me = core.findSelfContainer(await docker.containers(), [SELF_LABEL]);
      if (me) {
        const chk = db.checks?.[core.nameOf(me)];
        if (chk) {
          const sameImage = !chk.imageId || chk.imageId === me.ImageID;
          updateAvailable = chk.state === 'update' && sameImage;
          checkedAt = chk.at || 0;
        }
        const wd = me.Labels['com.docker.compose.project.working_dir'];
        if (typeof wd === 'string' && /^\/[A-Za-z0-9._\/-]{1,300}$/.test(wd)) dir = wd;
        const img = await docker.inspectImage((await docker.inspect(me.Id)).Image);
        const t = typeof img.Created === 'number' ? img.Created * 1000 : Date.parse(img.Created);
        if (Number.isFinite(t)) imageAge = Math.max(0, Math.floor((Date.now() - t) / 86400e3));
      }
    } catch {}
    send(200, { node: process.version, imageAge, old: imageAge !== null && imageAge > 30, dir, updateAvailable, checkedAt });
  });

  router.get(new RegExp(`^/api/containers/${ID}$`), async ({ send, params: [id], q }) => {
    const raw = q.get('raw') === '1';
    const node = nodeOf(q);
    if (node) {
      try { return send(200, await agents.call(node, raw ? 'inspect.raw' : 'inspect', { id })); }
      catch (e) { return failNode(send, e); }
    }
    try {
      const i = await docker.inspect(id);
      send(200, raw ? core.sanitizeInspectRaw(i, [SELF_LABEL]) : core.formatInspect(i, { blockerFn: blocker }));
    } catch (e) { fail(send, e); }
  });

  for (const action of ['start', 'stop', 'restart', 'pause', 'unpause']) {
    router.post(new RegExp(`^/api/containers/${ID}/${action}$`), async ({ req, send, params: [id], q }) => {
      const labelFr = { start: 'démarrage', stop: 'arrêt', restart: 'redémarrage', pause: 'mise en pause', unpause: 'reprise' }[action];
      const node = nodeOf(q);
      if (node) {
        try {
          const a = agents.getAgent(node);
          const r = await agents.call(node, 'container.' + action, { id });
          audit(req, labelFr, `[${a?.name || node}] ${r?.name || id.slice(0, 12)}`);
          return send(200, {});
        } catch (e) { return failNode(send, e); }
      }
      try {
        const i = await docker.inspect(id);
        if (action !== 'start' && action !== 'unpause' && i.Config?.Labels?.[SELF_LABEL]) return send(409, { error: 'Dockage ne peut pas s’arrêter ni se mettre en pause lui-même.' });
        await docker[action](id);
        audit(req, labelFr, i.Name.replace(/^\//, ''));
        send(200, {});
      } catch (e) { if (e.status === 304) return send(200, {}); send(e.status === 404 ? 404 : e.status === 409 ? 409 : 502, { error: docker.formatDockerError(e) }); }
    });
  }

  router.post(new RegExp(`^/api/containers/${ID}/kill$`), async ({ req, send, params: [id], body, q }) => {
    const signal = /^(SIG)?[A-Z0-9]{2,12}$/.test(String(body.signal || '')) ? String(body.signal) : 'SIGKILL';
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'container.kill', { id, signal });
        audit(req, `kill (${signal})`, `[${a?.name || node}] ${r?.name || id.slice(0, 12)}`, 'ok');
        return send(200, {});
      } catch (e) { return failNode(send, e); }
    }
    try {
      const i = await docker.inspect(id);
      if (i.Config?.Labels?.[SELF_LABEL]) return send(409, { error: 'Dockage ne peut pas se tuer lui-même.' });
      await docker.kill(id, signal);
      audit(req, `kill (${signal})`, i.Name.replace(/^\//, ''), 'ok');
      send(200, {});
    } catch (e) { fail(send, e); }
  });

  router.post(new RegExp(`^/api/containers/${ID}/recreate$`), async ({ req, send, params: [id], q }) => {
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'container.recreate', { id }, { timeout: 120000 });
        audit(req, 'conteneur recréé', `[${a?.name || node}] ${r?.name || id.slice(0, 12)}`, 'ok');
        return send(200, r);
      } catch (e) { return failNode(send, e); }
    }
    try {
      const i = await docker.inspect(id);
      const why = blocker(i);
      if (why) return send(409, { error: `Recréation impossible : ${why}` });
      const newId = await recreate(i);
      audit(req, 'conteneur recréé', i.Name.replace(/^\//, ''), 'ok');
      send(200, { name: i.Name.replace(/^\//, ''), newId });
    } catch (e) { fail(send, e); }
  });

  router.post(new RegExp(`^/api/containers/${ID}/edit$`), async ({ req, send, params: [id], body, q }) => {
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'container.edit', { id, patch: body }, { timeout: 120000 });
        audit(req, 'conteneur modifié', `[${a?.name || node}] ${r?.name || id.slice(0, 12)}`, 'ok');
        return send(200, r);
      } catch (e) { return failNode(send, e); }
    }
    try {
      const editContainer = require('../edit-container');
      const i = await docker.inspect(id);
      const r = await editContainer.editAndRecreate(i, body, { selfLabels: [SELF_LABEL] });
      audit(req, 'conteneur modifié', r.name, 'ok');
      send(200, r);
    } catch (e) { send(e.status || 502, { error: e.message }); }
  });

  router.delete(new RegExp(`^/api/containers/${ID}$`), async ({ req, send, params: [id], q }) => {
    const force = q.get('force') === '1';
    const volumes = q.get('volumes') === '1';
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'container.remove', { id, force, volumes });
        audit(req, 'conteneur supprimé', `[${a?.name || node}] ${r?.name || id.slice(0, 12)}${volumes ? ' (volumes)' : ''}`, 'ok');
        return send(200, {});
      } catch (e) { return failNode(send, e); }
    }
    try {
      const i = await docker.inspect(id);
      if (i.Config?.Labels?.[SELF_LABEL]) return send(409, { error: 'Dockage ne peut pas se supprimer lui-même.' });
      await docker.remove(id, force, volumes);
      audit(req, 'conteneur supprimé', `${i.Name.replace(/^\//, '')}${volumes ? ' (volumes)' : ''}`, 'ok');
      send(200, {});
    } catch (e) { fail(send, e); }
  });

  router.post(new RegExp(`^/api/containers/${ID}/exec/ticket$`), async ({ send, params: [id], body, q, sid, ip }) => {
    const node = nodeOf(q) || 'local';
    if (node !== 'local') {
      const a = agents.getAgent(node);
      if (!a) return send(404, { error: 'Serveur distant introuvable' });
      if (a.readOnly) return send(403, { error: 'Console désactivée sur un serveur en lecture seule.' });
    }
    try {
      const shell = typeof body.shell === 'string' ? body.shell : '/bin/sh';
      const r = execMod.issueTicket({ id, node, shell, sid, ip });
      send(200, r);
    } catch (e) { send(e.status || 400, { error: e.message }); }
  });

  // Journaux en direct (Server-Sent Events) + filtre since/until + téléchargement texte brut (download=1).
  router.get(new RegExp(`^/api/containers/${ID}/logs$`), async ({ req, res, send, params: [id], q, sid }) => {
    const asked = q.get('tail'), tail = /^\d{1,9}$/.test(asked || '') && +asked >= 1 ? Math.min(5000, +asked) : 300;
    const since = /^\d{1,12}$/.test(q.get('since') || '') ? q.get('since') : undefined;
    const until = /^\d{1,12}$/.test(q.get('until') || '') ? q.get('until') : undefined;
    const download = q.get('download') === '1';
    const node = nodeOf(q);

    if (download && !node) {
      try {
        const info = await docker.inspect(id);
        const cname = String(info.Name || id.slice(0, 12)).replace(/^\//, '').replace(/[^a-zA-Z0-9._-]/g, '_');
        const up = await docker.logStream(id, { tail: Math.min(10000, Math.max(tail, 1000)), follow: false, since, until });
        const lines = [];
        const d = docker.demux(!!info.Config?.Tty, line => lines.push(line));
        for await (const c of up) d.push(c);
        d.end();
        const text = lines.join('\n') + '\n';
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="${cname}.log"`,
          'Cache-Control': 'no-store',
        });
        return res.end(text);
      } catch (e) { return fail(send, e); }
    }

    if (streams >= STREAMS_MAX) return send(429, { error: 'Trop de journaux ouverts en même temps' });
    streams++;
    let released = false;
    const release = () => { if (!released) { released = true; streams--; } };

    if (node) {
      let closeRemote = null, closed = false, endedEarly = false, ping = null;
      const early = [];
      const writeSse = chunk => { if (!closed && !res.writableEnded && !res.destroyed) res.write(chunk); };
      const close = () => {
        if (closed) return;
        closed = true;
        release();
        if (ping) clearInterval(ping);
        try { closeRemote?.(); } catch {}
        if (!res.writableEnded && !res.destroyed) res.end();
        const set = openStreams.get(sid); set?.delete(close); if (set && !set.size) openStreams.delete(sid);
      };
      try {
        closeRemote = await agents.openLogStream(node, {
          containerId: id,
          tail,
          onLine: line => {
            if (closed) return;
            const frame = `data: ${JSON.stringify(line)}\n\n`;
            if (res.headersSent) writeSse(frame);
            else if (early.length < 5000) early.push(frame);
          },
          onEnd: () => {
            if (closed) return;
            if (!res.headersSent) { endedEarly = true; return; }
            writeSse('event: end\ndata: {}\n\n');
            close();
          },
        });
      } catch (e) {
        release();
        return failNode(send, e);
      }
      if (closed || res.destroyed || req.socket.destroyed || !sessions.alive(sid)) return close();
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      writeSse(': ok\n\n');
      for (const frame of early) writeSse(frame);
      early.length = 0;
      if (endedEarly) { writeSse('event: end\ndata: {}\n\n'); return close(); }
      ping = setInterval(() => writeSse(': ping\n\n'), 25000);
      if (!openStreams.has(sid)) openStreams.set(sid, new Set());
      openStreams.get(sid).add(close);
      req.on('close', close);
      res.on('close', close);
      res.on('error', close);
      return;
    }

    let info, up;
    try { info = await docker.inspect(id); up = await docker.logStream(id, { tail, since, until }); }
    catch (e) { release(); return fail(send, e); }
    if (up.statusCode >= 400) { release(); up.resume(); return send(502, { error: 'Journaux indisponibles' }); }
    if (res.destroyed || req.socket.destroyed) { release(); up.destroy(); return; }
    let closed = false;
    const writeSse = chunk => { if (!closed && !res.writableEnded && !res.destroyed) res.write(chunk); };
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    writeSse(': ok\n\n');
    const d = docker.demux(!!info.Config?.Tty, (line, stream) => {
      const m = /^(\S+Z) (.*)$/s.exec(line);
      writeSse(`data: ${JSON.stringify({ t: m?.[1] || null, s: stream, l: m ? m[2] : line })}\n\n`);
    });
    const ping = setInterval(() => writeSse(': ping\n\n'), 25000);
    const close = () => {
      if (closed) return; closed = true; release(); clearInterval(ping); up.destroy();
      if (!res.writableEnded && !res.destroyed) res.end();
      const set = openStreams.get(sid); set?.delete(close); if (set && !set.size) openStreams.delete(sid);
    };
    if (!sessions.alive(sid)) return close();
    if (!openStreams.has(sid)) openStreams.set(sid, new Set());
    openStreams.get(sid).add(close);
    up.on('data', c => d.push(c));
    up.on('end', () => { d.end(); writeSse('event: end\ndata: {}\n\n'); close(); });
    up.on('error', close);
    req.on('close', close);
    res.on('close', close);
    res.on('error', close);
  });

  router.get('/api/stats', async ({ send, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      const online = agents.listAgents().filter(a => a.online);
      const [localSnap, ...remoteSnaps] = await Promise.all([
        stats.snapshot().catch(() => ({})),
        ...online.map(a => agents.call(a.id, 'stats', {}, { timeout: FANOUT_TIMEOUT_MS }).catch(() => ({}))),
      ]);
      return send(200, Object.assign({}, localSnap, ...remoteSnaps));
    }
    if (node) { try { return send(200, await agents.call(node, 'stats')); } catch (e) { return failNode(send, e); } }
    send(200, await stats.snapshot());
  });

  router.get('/api/host', async ({ send, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      const online = agents.listAgents().filter(a => a.online);
      const [localHost, ...remoteHosts] = await Promise.all([
        hostcpu.snapshot().then(h => ({ ...h, nodeId: 'local', nodeName: agents.getLocalName() }), () => null),
        ...online.map(a => agents.call(a.id, 'host', {}, { timeout: FANOUT_TIMEOUT_MS }).then(h => ({ ...h, nodeId: a.id, nodeName: a.name }), () => null)),
      ]);
      const hosts = [localHost, ...remoteHosts].filter(Boolean);
      const cores = hosts.reduce((s, h) => s + (Number(h.cores) || 0), 0);
      const memTotal = hosts.reduce((s, h) => s + (Number(h.memTotal) || 0), 0);
      return send(200, { cores, memTotal, history: localHost?.history || [], nodes: hosts });
    }
    if (node) { try { return send(200, await agents.call(node, 'host')); } catch (e) { return failNode(send, e); } }
    send(200, await hostcpu.snapshot());
  });

  router.get('/api/backups', ({ send }) => send(200, { list: backup.get().list() }));
  let lastManual = 0;
  router.post('/api/backups', ({ req, send }) => {
    if (Date.now() - lastManual < 60e3) return send(429, { error: 'Une sauvegarde vient d’être faite : réessayez dans une minute.' });
    try {
      const r = backup.get().make('manuelle');
      if (r.ok) {
        lastManual = Date.now();
        audit(req, 'sauvegarde des réglages', r.name, 'ok');
      }
      send(200, { made: r.ok, reason: r.reason || null });
    } catch (e) { send(500, { error: `Sauvegarde impossible : ${e.message}` }); }
  });

  router.get('/api/disks', async ({ send, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      const online = agents.listAgents().filter(a => a.online);
      const [localDisks, ...remoteDisks] = await Promise.all([
        disks.snapshot().then(d => ({ ...d, nodeId: 'local', nodeName: agents.getLocalName() }), () => null),
        ...online.map(a => agents.call(a.id, 'disks', {}, { timeout: FANOUT_TIMEOUT_MS }).then(d => ({ ...d, nodeId: a.id, nodeName: a.name }), () => null)),
      ]);
      const all = [];
      let alert = 90;
      for (const d of [localDisks, ...remoteDisks]) {
        if (!d) continue;
        if (Number.isFinite(d.alert)) alert = d.alert;
        for (const item of d.list || []) all.push({ ...item, nodeId: d.nodeId, nodeName: d.nodeName });
      }
      return send(200, { visible: all.length > 0, alert, list: all });
    }
    if (node) { try { return send(200, await agents.call(node, 'disks')); } catch (e) { return failNode(send, e); } }
    send(200, await disks.snapshot());
  });

  router.get('/api/events', ({ send, q }) => {
    const eventsMod = require('../events');
    send(200, { events: eventsMod.list(q.get('limit') || 100) });
  });

  router.get('/api/log', ({ send }) => send(200, recentLog(300)));

  router.get('/api/log/export', ({ res, q }) => {
    const format = q.get('format') === 'csv' ? 'csv' : 'json';
    const entries = recentLog(2000);
    if (format === 'csv') {
      const escCsv = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const csv = ['at,level,action,target,ip', ...entries.map(e => [e.at, e.level, e.action, e.target, e.ip].map(escCsv).join(','))].join('\n') + '\n';
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="dockage-audit.csv"',
        'Cache-Control': 'no-store',
      });
      return res.end(csv);
    }
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="dockage-audit.json"',
      'Cache-Control': 'no-store',
    });
    return res.end(JSON.stringify(entries, null, 2));
  });
};

module.exports.summary = summary;
module.exports.nodeOf = nodeOf;
module.exports.fail = fail;
module.exports.failNode = failNode;
module.exports.FANOUT_TIMEOUT_MS = FANOUT_TIMEOUT_MS;
