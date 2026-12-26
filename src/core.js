'use strict';
/* Cœur métier Docker partagé entre le serveur central (src/) et l'agent distant (agent/agent.js).
   Indépendant de store.js : chaque appelant injecte sa propre persistance (db.json ou state.json). */
const crypto = require('crypto');
const docker = require('./docker');
const { createConfig, health } = require('./recreate');
const registry = require('./registry');
const { imageOrigin } = require('./images');

const SELF_LABEL = 'dockage.self';
const SELF_LABELS = ['dockage.self', 'dockage.agent'];
const BACKUP_SUFFIX = '-dockage-ancien';
const BOOT_ID = crypto.randomBytes(6).toString('hex');
const ID_RE = /^[a-f0-9]{12,64}$/;
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/;
const IMG_ID_RE = /^sha256:[a-f0-9]{64}$/;

const MUTATING_OPS = new Set([
  'container.start',
  'container.stop',
  'container.restart',
  'container.pause',
  'container.unpause',
  'container.kill',
  'container.recreate',
  'container.edit',
  'container.remove',
  'container.update',
  'updates.all',
  'networks.create',
  'networks.remove',
  'networks.prune',
  'networks.connect',
  'networks.disconnect',
  'volumes.create',
  'volumes.remove',
  'volumes.prune',
  'images.prune',
  'images.pull',
  'images.remove',
  'images.buildCachePrune',
  'stacks.save',
  'stacks.create',
  'stacks.action',
  'stacks.secretsApply',
  'stacks.secretsRestore',
  'exec.open',
  'exec.resize',
  'agent.update.start',
  'agent.update.chunk',
  'agent.update.finish',
  'agent.update.abort',
  'agent.update.pull',
  'cve.scanAll',
  'cve.scanImage',
]);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const nameOf = c => (c.Names?.[0] || '').replace(/^\//, '');
const healthOf = status => /\((healthy|unhealthy|health: starting)\)/.exec(status || '')?.[1]?.replace('health: ', '') || null;
const isSelfLabels = (L, labels = SELF_LABELS) => !!(L && labels.some(k => L[k]));
const findSelfContainer = (list, labels = [SELF_LABEL]) => {
  const candidates = (Array.isArray(list) ? list : [])
    .filter(c => isSelfLabels(c.Labels, labels) && !nameOf(c).endsWith(BACKUP_SUFFIX));
  return candidates.find(c => c.State === 'running') || candidates[0] || null;
};

function blocker(info, {
  selfLabels = [SELF_LABEL],
  selfMessage = 'c’est Dockage lui-même : mettez-le à jour avec docker compose (voir le README)',
} = {}) {
  if (isSelfLabels(info.Config?.Labels, selfLabels)) return selfMessage;
  if (info.HostConfig?.AutoRemove) return 'lancé avec --rm : il serait effacé à l’arrêt, sans retour en arrière possible';
  if (/^sha256:/.test(info.Config?.Image || '')) return 'créé à partir d’un identifiant d’image, sans nom à mettre à jour';
  return null;
}

function formatSummary(c, { check = null, auto = false, selfLabels = [SELF_LABEL] } = {}) {
  const name = nameOf(c), L = c.Labels || {};
  const ports = [];
  for (const p of c.Ports || []) {
    if (p.PublicPort && !ports.some(x => x.public === p.PublicPort && x.type === p.Type)) {
      ports.push({ public: p.PublicPort, private: p.PrivatePort, type: p.Type });
    }
  }
  const networks = Object.keys(c.NetworkSettings?.Networks || {}).filter(Boolean).slice(0, 16);
  return {
    id: c.Id,
    name,
    image: check?.ref || c.Image,
    state: c.State,
    status: c.Status,
    created: c.Created,
    health: healthOf(c.Status),
    ports: ports.sort((a, b) => a.public - b.public),
    networks,
    project: L['com.docker.compose.project'] || null,
    service: L['com.docker.compose.service'] || null,
    workingDir: L['com.docker.compose.project.working_dir'] || null,
    configFiles: L['com.docker.compose.project.config_files'] || null,
    self: isSelfLabels(L, selfLabels),
    auto: !!auto,
    check: check || null,
  };
}

// Nettoie les valeurs sensibles d'un inspect brut pour les conteneurs auto-protégés (dockage.self / dockage.agent).
function sanitizeInspectRaw(info, selfLabels = SELF_LABELS) {
  if (!info || typeof info !== 'object') return info;
  const copy = JSON.parse(JSON.stringify(info));
  if (isSelfLabels(copy.Config?.Labels, selfLabels) && Array.isArray(copy.Config?.Env)) {
    copy.Config.Env = copy.Config.Env.map(e => {
      const i = String(e).indexOf('=');
      return i >= 0 ? `${e.slice(0, i)}=[masqué]` : e;
    });
  }
  return copy;
}

function formatInspect(i, { blockerFn = info => blocker(info) } = {}) {
  const L = i.Config?.Labels || {};
  return {
    id: i.Id,
    name: i.Name.replace(/^\//, ''),
    image: i.Config.Image,
    imageId: i.Image,
    created: i.Created,
    started: i.State?.StartedAt,
    state: i.State?.Status,
    exitCode: i.State?.ExitCode,
    health: i.State?.Health?.Status || null,
    restart: i.HostConfig?.RestartPolicy?.Name || 'no',
    networkMode: i.HostConfig?.NetworkMode,
    networks: Object.entries(i.NetworkSettings?.Networks || {}).map(([n, v]) => ({ name: n, ip: v.IPAddress })),
    mounts: (i.Mounts || []).map(m => ({ type: m.Type, source: m.Name || m.Source, dest: m.Destination, rw: m.RW })),
    ports: Object.entries(i.HostConfig?.PortBindings || {}).flatMap(([p, b]) => (b || []).map(x => ({ container: p, host: x.HostPort, ip: x.HostIp }))),
    env: (i.Config?.Env || []).map(e => e.split('=')[0]),   // noms seulement : les valeurs peuvent être des secrets
    compose: L['com.docker.compose.project'] ? { project: L['com.docker.compose.project'], service: L['com.docker.compose.service'], dir: L['com.docker.compose.project.working_dir'] || null } : null,
    blocker: blockerFn(i),
  };
}

async function listUnusedImages(replacedMap = {}) {
  const [imgs, list] = await Promise.all([docker.images(), docker.containers()]);
  const used = new Set(list.map(c => c.ImageID));
  return imgs.filter(i => !used.has(i.Id)).map(i => ({
    id: i.Id,
    tags: (i.RepoTags || []).filter(t => t !== '<none>:<none>'),
    size: i.Size,
    created: i.Created,
    origin: imageOrigin(i, replacedMap || {}),
  })).sort((a, b) => b.size - a.size);
}

async function pruneUnusedImages(ids, replacedMap = {}) {
  const wanted = new Set((Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string' && IMG_ID_RE.test(id)));
  const unused = (await listUnusedImages(replacedMap)).filter(i => wanted.has(i.id));
  let freed = 0, removed = 0;
  const errors = [];
  for (const img of unused) {
    try {
      for (const t of img.tags) await docker.removeImage(t);
      if (!img.tags.length) await docker.removeImage(img.id);
      freed += img.size;
      removed++;
    } catch (e) {
      errors.push(`${img.tags[0] || img.id.slice(7, 19)} : ${e.message}`);
    }
  }
  return { removed, freed, errors };
}

async function checkOne(info, cache = new Map(), { missingMsg = 'image introuvable sur le NAS' } = {}) {
  const ref = info.Config?.Image || '';
  const out = { ref, at: Date.now(), imageId: info.Image || null };
  if (/^sha256:/.test(ref)) return { ...out, state: 'error', error: 'conteneur créé à partir d’un identifiant d’image' };
  if (ref.includes('@')) return { ...out, state: 'pinned' };
  let img;
  try { img = await docker.inspectImage(info.Image); } catch { return { ...out, state: 'error', error: missingMsg }; }
  const digests = img.RepoDigests || [];
  if (!digests.length) return { ...out, state: 'local' };
  try {
    if (!cache.has(ref)) cache.set(ref, registry.remoteDigest(ref));
    const remote = await cache.get(ref);
    let current = digests.some(d => d.endsWith('@' + remote));
    if (!current && img.Os && img.Architecture && typeof registry.remotePlatformDigest === 'function') {
      const platKey = `${ref}|${img.Os}/${img.Architecture}/${img.Variant || ''}`;
      if (!cache.has(platKey)) cache.set(platKey, registry.remotePlatformDigest(ref, img.Os, img.Architecture, img.Variant).catch(() => null));
      const platDigest = await cache.get(platKey);
      if (platDigest && digests.some(d => d.endsWith('@' + platDigest))) current = true;
    }
    return { ...out, state: current ? 'uptodate' : 'update', remote, created: img.Created };
  } catch (e) {
    return { ...out, state: 'error', error: e.message };
  }
}

function createCheckRunner({ getChecks, setCheck, deleteCheck, onDone, selfLabels = [SELF_LABEL], missingMsg }) {
  let running = null;
  let state = { done: 0, total: 0, current: '' };
  function checkAll() {
    running ??= (async () => {
      try {
        const list = await docker.containers();
        state = { done: 0, total: list.length, current: '' };
        const cache = new Map(), seen = new Set();
        const queue = [...list];
        await Promise.all(Array.from({ length: 4 }, async () => {
          for (let c; (c = queue.shift());) {
            const name = nameOf(c);
            if (name.endsWith(BACKUP_SUFFIX)) { state.done++; continue; }
            state.current = name;
            seen.add(name);
            const isSelf = isSelfLabels(c.Labels, selfLabels);
            try {
              const prev = getChecks()[name];
              const r = await checkOne(await docker.inspect(c.Id), cache, { missingMsg });
              if (isSelf) r.self = true;
              if (r.state === 'update') {
                r.seenAt = prev?.seenAt && prev.pending === r.remote ? prev.seenAt : Date.now();
                r.pending = r.remote;
              }
              if (r.state === 'error' && prev?.seenAt) { r.seenAt = prev.seenAt; r.pending = prev.pending; }
              setCheck(name, r);
            } catch (e) {
              setCheck(name, { state: 'error', error: e.message, at: Date.now(), ...(isSelf ? { self: true } : {}) });
            } finally {
              state.done++;
            }
          }
        }));
        for (const n of Object.keys(getChecks())) if (!seen.has(n)) deleteCheck(n);
        const ts = Date.now();
        return onDone ? onDone(ts) : getChecks();
      } finally { running = null; state = { done: 0, total: 0, current: '' }; }
    })();
    return running;
  }
  return {
    checkAll,
    isRunning: () => !!running,
    progress: () => (running ? { ...state } : null),
  };
}

// Suit l'avancement du téléchargement + extraction par couche Docker (pondéré par la taille en octets) → 8 → 68 %.
function pullTracker(progress) {
  const layers = new Map(); // id -> { dl: 0..1, ex: 0..1, size: number, done: boolean, cached: boolean }
  let lastPct = 8;
  return ev => {
    if (!ev || !ev.id) return;
    const st = String(ev.status || '');
    const l = layers.get(ev.id) || { dl: 0, ex: 0, size: 0, done: false, cached: false };
    const cur = Number(ev.progressDetail?.current) || 0;
    const tot = Number(ev.progressDetail?.total) || 0;
    if (tot > 0) l.size = Math.max(l.size, tot);
    const ratio = tot > 0 ? Math.min(1, Math.max(0, cur / tot)) : null;
    let phase = null;
    if (/Downloading/i.test(st)) {
      if (ratio !== null) l.dl = Math.max(l.dl, ratio);
      phase = 'Téléchargement de l’image…';
    } else if (/Verifying Checksum|Download complete/i.test(st)) {
      l.dl = 1;
      phase = 'Téléchargement de l’image…';
    } else if (/Extracting/i.test(st)) {
      l.dl = 1;
      if (ratio !== null) l.ex = Math.max(l.ex, ratio);
      phase = 'Extraction de l’image…';
    } else if (/Already exists/i.test(st)) {
      l.dl = 1; l.ex = 1; l.done = true; l.cached = true;
    } else if (/Pull complete/i.test(st)) {
      l.dl = 1; l.ex = 1; l.done = true;
    } else {
      layers.set(ev.id, l);
      return;
    }
    layers.set(ev.id, l);
    let knownBytes = 0, knownCount = 0;
    for (const v of layers.values()) {
      if (v.size > 0) { knownBytes += v.size; knownCount++; }
    }
    const fallbackWeight = knownCount > 0 ? Math.max(1, knownBytes / knownCount) : 1;
    let weightedDone = 0, weightedTotal = 0;
    for (const v of layers.values()) {
      const w = v.size > 0 ? v.size : (v.cached ? fallbackWeight * 0.05 : fallbackWeight);
      weightedTotal += w;
      weightedDone += w * (v.done ? 1 : (v.dl * 0.65 + v.ex * 0.35));
    }
    const ratioAll = weightedTotal > 0 ? weightedDone / weightedTotal : 0;
    const pct = Math.max(lastPct, Math.min(68, 8 + Math.round(ratioAll * 60)));
    lastPct = pct;
    progress(pct, phase || 'Téléchargement de l’image…');
  };
}

function createUpdater({ setPending = () => {}, selfLabels = [SELF_LABEL], selfMessage, defaultTiming = {} } = {}) {
  const checkBlocker = info => blocker(info, { selfLabels, selfMessage });

  async function recreate(info, { log = () => {}, progress = () => {}, networkMode, timing: t = {} } = {}) {
    const timing = { ...defaultTiming, ...t }, { poll = 1000 } = timing;
    const name = info.Name.replace(/^\//, '');
    let oldImage = null;
    try { oldImage = await docker.inspectImage(info.Image); } catch {}
    const { body, networks } = createConfig(info, oldImage, { networkMode });
    const wasRunning = !!info.State?.Running;
    const backup = name + BACKUP_SUFFIX;

    try {
      await docker.inspect(backup);
      throw new Error(`un conteneur « ${backup} » existe déjà (reste d’une mise à jour interrompue ?). Vérifiez-le puis supprimez-le avant de réessayer.`);
    } catch (e) {
      if (!(e instanceof docker.DockerError && e.status === 404)) throw e;
    }

    setPending(name, { wasRunning, at: Date.now() });
    try {
      if (wasRunning) {
        progress(72, 'Arrêt de l’ancien conteneur…');
        log('Arrêt de l’ancien conteneur');
        await docker.stop(info.Id, info.Config?.StopTimeout ?? 10);
      }
      await docker.rename(info.Id, backup);
    } catch (e) { setPending(name, null); throw e; }

    let newId = null;
    try {
      progress(80, 'Création du nouveau conteneur…');
      log('Création du nouveau conteneur');
      newId = (await docker.create(name, body)).Id;
      for (const n of networks) await docker.connect(n.name, newId, n.endpoint);
      if (wasRunning) {
        progress(86, 'Démarrage…');
        log('Démarrage');
        await docker.start(newId);
        const since = Date.now();
        const grace = timing.grace || 8000;
        for (;;) {
          await sleep(poll);
          const elapsed = Date.now() - since;
          progress(Math.min(95, 88 + Math.round(Math.min(1, elapsed / grace) * 7)), 'Vérification du démarrage…');
          const verdict = health(await docker.inspect(newId), since, Date.now(), timing);
          if (verdict === 'ok') break;
          if (verdict !== 'wait') {
            const lines = await docker.lastLogs(newId, 15);
            throw Object.assign(new Error(`le nouveau conteneur ${verdict}`), { logs: lines });
          }
        }
      }
    } catch (e) {
      progress(90, 'Échec : retour à l’ancien conteneur…');
      log('Échec : retour à l’ancien conteneur');
      if (newId) await docker.remove(newId, true).catch(() => {});
      else await docker.remove(name, true).catch(() => {});
      try {
        await docker.rename(info.Id, name);
        if (wasRunning) await docker.start(info.Id);
        e.rolledBack = true;
        setPending(name, null);
      } catch (e2) {
        e.message += ` — ATTENTION, retour en arrière incomplet (${e2.message}) : l’ancien conteneur s’appelle « ${backup} »`;
      }
      throw e;
    }

    progress(97, 'Suppression de l’ancien conteneur…');
    log('Suppression de l’ancien conteneur (ses volumes sont gardés)');
    await docker.remove(info.Id, true).catch(e => log(`Ancien conteneur non supprimé : ${e.message}`));
    setPending(name, null);
    return newId;
  }

  async function update(idOrName, { log = () => {}, progress = () => {}, timing } = {}) {
    progress(5, 'Inspection du conteneur…');
    const info = await docker.inspect(idOrName);
    const why = checkBlocker(info);
    if (why) throw new Error(`Mise à jour impossible : ${why}`);
    const ref = info.Config.Image;
    progress(8, `Téléchargement de ${ref}…`);
    log(`Téléchargement de ${ref}`);
    let last = 0;
    const trackPull = pullTracker(progress);
    await docker.pull(ref, ev => {
      trackPull(ev);
      if (Date.now() - last > 3000 && ev.status && ev.progressDetail?.total) { last = Date.now(); log(`${ev.status}…`); }
    });
    progress(70, 'Vérification de l’image…');
    const img = await docker.inspectImage(ref);
    if (img.Id === info.Image) {
      progress(100, 'Déjà à jour');
      log('Déjà à jour : le conteneur utilise la dernière image');
      return { changed: false };
    }

    const all = await docker.containers();
    const deps = all.filter(c => c.Id !== info.Id && (c.HostConfig?.NetworkMode === `container:${info.Id}` || c.HostConfig?.NetworkMode === `container:${info.Name.replace(/^\//, '')}`));

    const newId = await recreate(info, { log, progress, timing });
    for (const d of deps) {
      const di = await docker.inspect(d.Id);
      const dname = di.Name.replace(/^\//, '');
      try {
        progress(98, `Rebranchement de ${dname}…`);
        if (di.HostConfig.NetworkMode === `container:${info.Id}`) {
          const depBlocker = checkBlocker(di);
          if (depBlocker) { log(`${dname} non rebranché (${depBlocker})`); continue; }
          log(`Rebranchement de ${dname} (il partage le réseau de ce conteneur)`);
          await recreate(di, { log, networkMode: `container:${newId}`, timing });
        } else if (di.State?.Running) {
          log(`Redémarrage de ${dname} (il partage le réseau de ce conteneur)`);
          await docker.restart(di.Id);
        }
      } catch (e) { log(`${dname} n’a pas pu être rebranché : ${e.message}`); }
    }
    progress(100, 'Terminé');
    return { changed: true, from: info.Image, to: img.Id, newId };
  }

  return { blocker: checkBlocker, recreate, update };
}

function createJobQueue({ runUpdate, onOk, onErr, onFinish, keep = 50, maxSteps = 200 }) {
  const jobs = [];
  let busy = false;

  const publicJob = j => { const { run, ...rest } = j; return rest; };
  const pendingFor = name => jobs.some(j => j.name === name && (j.state === 'queued' || j.state === 'running'));

  function queueUpdate(name, { by = 'vous', ip = '', timing } = {}) {
    const existing = jobs.find(j => j.name === name && (j.state === 'queued' || j.state === 'running'));
    if (existing) return existing;
    const job = { id: crypto.randomUUID(), kind: 'update', name, by, state: 'queued', progress: 0, phase: 'En attente…', steps: [], at: Date.now() };
    job.run = async () => {
      const log = text => {
        job.steps.push({ at: Date.now(), text });
        if (job.steps.length > maxSteps) job.steps.shift();
      };
      const progress = (pct, phase) => {
        if (Number.isFinite(pct)) job.progress = Math.max(0, Math.min(100, Math.round(pct)));
        if (phase) job.phase = phase;
      };
      try {
        const r = await runUpdate(name, { log, progress, timing });
        job.state = 'ok';
        job.progress = 100;
        job.phase = r.changed ? 'Mis à jour' : 'Déjà à jour';
        job.result = r.changed ? 'mis à jour' : 'déjà à jour';
        try { onOk?.(job, r, { ip }); } catch {}
      } catch (e) {
        job.state = 'err';
        job.phase = 'Échec';
        job.error = e.message;
        job.logs = e.logs;
        job.rolledBack = !!e.rolledBack;
        try { onErr?.(job, e, { ip }); } catch {}
      }
      job.end = Date.now();
      try { onFinish?.(job, jobs); } catch {}
    };
    jobs.unshift(job);
    if (jobs.length > keep) {
      const i = jobs.findLastIndex(j => j.state !== 'queued' && j.state !== 'running');
      if (i >= 0) jobs.splice(i, 1);
    }
    pump();
    return job;
  }

  async function pump() {
    if (busy) return;
    busy = true;
    try {
      for (let next; (next = jobs.findLast(j => j.state === 'queued'));) {
        next.state = 'running'; next.start = Date.now();
        await next.run();
      }
    } finally { busy = false; }
  }

  async function idle() {
    while (busy || jobs.some(j => j.state === 'queued' || j.state === 'running')) await sleep(50);
  }

  return { busy: pendingFor, queueUpdate, list: () => jobs.map(publicJob), idle };
}

function createInterrupted({ isBusy, getPending, clearPending }) {
  const err = (status, message) => Object.assign(new Error(message), { status });

  function list(containers) {
    const out = [];
    const selfUpdating = containers.some(x => x.State === 'running'
      && (x.Labels?.['dockage.self.updater'] || x.Labels?.['dockage.agent.updater']));
    for (const c of containers) {
      const full = nameOf(c);
      if (!full.endsWith(BACKUP_SUFFIX)) continue;
      const name = full.slice(0, -BACKUP_SUFFIX.length);
      if (!name || isBusy(name)) continue;
      const cur = containers.find(x => nameOf(x) === name);
      if (selfUpdating && isSelfLabels(cur?.Labels || c.Labels, SELF_LABELS)) continue;
      out.push({ name, backupId: c.Id, image: c.Image, current: cur ? { id: cur.Id, state: cur.State, image: cur.Image } : null });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async function find(name) {
    if (isBusy(name)) throw err(409, 'Une mise à jour de ce conteneur est en cours : attendez qu’elle se termine.');
    let backup;
    try { backup = await docker.inspect(name + BACKUP_SUFFIX); }
    catch (e) { if (e.status === 404) throw err(404, 'Rien à remettre en place pour ce conteneur.'); throw e; }
    let current = null;
    try { current = await docker.inspect(name); } catch (e) { if (e.status !== 404) throw e; }
    return { backup, current };
  }

  async function restore(name) {
    const { backup, current } = await find(name);
    if (current) await docker.remove(current.Id, true);
    await docker.rename(backup.Id, name);
    const wasRunning = getPending(name)?.wasRunning !== false;
    if (wasRunning) await docker.start(backup.Id).catch(e => { if (e.status !== 304) throw e; });
    clearPending(name);
    return { removedNew: !!current, started: wasRunning };
  }

  async function keep(name) {
    const { backup, current } = await find(name);
    if (!current?.State?.Running) throw err(409, 'Pas de nouvelle version en marche à garder : remettez plutôt l’ancien en place.');
    await docker.remove(backup.Id, true);
    clearPending(name);
  }

  return { list, restore, keep };
}

module.exports = {
  SELF_LABEL,
  SELF_LABELS,
  BACKUP_SUFFIX,
  BOOT_ID,
  ID_RE,
  NAME_RE,
  IMG_ID_RE,
  MUTATING_OPS,
  nameOf,
  healthOf,
  isSelfLabels,
  findSelfContainer,
  blocker,
  formatSummary,
  formatInspect,
  sanitizeInspectRaw,
  listUnusedImages,
  pruneUnusedImages,
  checkOne,
  createCheckRunner,
  pullTracker,
  createUpdater,
  createJobQueue,
  createInterrupted,
};
