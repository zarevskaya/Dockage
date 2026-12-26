'use strict';
/* Dockage Agent : agent léger à déployer sur un serveur Docker distant.
   - Zéro port exposé : connexion sortante WebSocket chiffrée (WSS) vers Dockage central.
   - Enrôlement par jeton unique puis authentification Ed25519 (défi anti-rejeu à chaque reconnexion).
   - Liste blanche stricte d'actions (jamais de proxy brut sur /var/run/docker.sock ni de docker exec).
   - Mode READ_ONLY=true appliqué physiquement côté agent + protection dockage.agent / dockage.self.
   - Partage le cœur métier Docker (src/core.js) avec le central pour éviter toute duplication. */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PassThrough } = require('stream');
const zlib = require('zlib');

const { connectWs } = require('../src/ws');
const docker = require('../src/docker');
const { pickUpdates } = require('../src/pick');
const stats = require('../src/stats');
const hostcpu = require('../src/hostcpu');
const disks = require('../src/disks');
const core = require('../src/core');
const { createCveScanner } = require('../src/cve-scanner');
const stacksMod = require('../src/stacks');
const editContainer = require('../src/edit-container');
const execMod = require('../src/exec');

const AGENT_CAPS = ['stacks', 'exec', 'containers.ext'];

const AGENT_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version || '0.1.0'; }
  catch { return '0.1.0'; }
})();
const STREAMS_MAX = 20;

const sha256Hex = s => crypto.createHash('sha256').update(String(s)).digest('hex');

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function loadOrCreateIdentity(dataDir) {
  const file = path.join(dataDir, 'identity.json');
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed.privateKey && parsed.publicKey) {
      return { file, data: parsed };
    }
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const data = { agentId: null, name: null, publicKey, privateKey, createdAt: Date.now() };
  writeAtomic(file, JSON.stringify(data, null, 2));
  return { file, data };
}

function buildWsUrl(rawUrl) {
  const s = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!s) throw new Error('DOCKAGE_URL manquant (ex. https://dockage.exemple.fr)');
  const u = new URL(s);
  if (u.protocol === 'https:') u.protocol = 'wss:';
  else if (u.protocol === 'http:') u.protocol = 'ws:';
  if (!u.pathname || u.pathname === '/') u.pathname = '/api/agent/ws';
  else if (!u.pathname.endsWith('/api/agent/ws')) u.pathname = u.pathname.replace(/\/+$/, '') + '/api/agent/ws';
  return u.toString();
}

function loadState(dataDir) {
  const file = path.join(dataDir, 'state.json');
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && typeof parsed === 'object') return { file, data: parsed };
    } catch {}
  }
  return { file, data: {} };
}

function createAgentRuntime(opts = {}) {
  const dockageUrl = buildWsUrl(opts.url || process.env.DOCKAGE_URL);
  const enrollToken = String(opts.enrollToken ?? process.env.ENROLL_TOKEN ?? '').trim();
  const readOnly = opts.readOnly !== undefined
    ? !!opts.readOnly
    : /^(1|true|yes|oui)$/i.test(String(process.env.READ_ONLY || '').trim());
  const allowSelfUpdate = opts.allowSelfUpdate !== undefined
    ? !!opts.allowSelfUpdate
    : /^(1|true|yes|oui)$/i.test(String(process.env.ALLOW_SELF_UPDATE || '').trim());
  const canSelfUpdate = allowSelfUpdate && !readOnly;
  const pinSha256 = String(opts.pinSha256 ?? process.env.DOCKAGE_TLS_PIN ?? '').trim();
  const allowInsecure = opts.allowInsecure !== undefined
    ? !!opts.allowInsecure
    : /^(1|true|yes)$/i.test(String(process.env.ALLOW_INSECURE_WS || '').trim());
  const dataDir = path.resolve(opts.dataDir || process.env.DATA_DIR || path.join(__dirname, '..', 'agent-data'));
  const aliveFile = opts.aliveFile ?? (process.env.AGENT_ALIVE_FILE || '/tmp/dockage-agent.alive');
  const timing = opts.timing || (process.env.DOCKAGE_TEST_TIMING === '1' ? { poll: 20, grace: 100, healthMax: 500 } : {});

  const ident = loadOrCreateIdentity(dataDir);
  const privKey = crypto.createPrivateKey(ident.data.privateKey);
  const state = loadState(dataDir);
  const checksMap = Object.assign(Object.create(null), state.data.checks && typeof state.data.checks === 'object' ? state.data.checks : {});
  const replacedMap = Object.assign(Object.create(null), state.data.replaced && typeof state.data.replaced === 'object' ? state.data.replaced : {});
  const pendingMap = Object.assign(Object.create(null), state.data.pending && typeof state.data.pending === 'object' ? state.data.pending : {});
  let lastCheck = Number(state.data.lastCheck) || 0;

  let stopped = false;
  let currentWs = null;
  let statusTimer = null;
  let reconnectTimer = null;
  let backoff = 2000;
  let onReadyResolve = null;
  const openLogs = new Map(); // streamId -> closeFn
  const openExecs = new Map(); // sessionId -> session
  let activeTransfer = null;

  const stackManager = stacksMod.createStackManager({
    getStacksDirs: () => opts.stacksDirs ?? stacksMod.parseStacksDirs(process.env.STACKS_DIRS || ''),
    selfLabels: core.SELF_LABELS,
    composeRunner: opts.composeRunner || null,
    onDeployed: () => { void pushStatus(currentWs); },
  });

  function findSelfContainer(list) {
    const host = os.hostname();
    const candidates = (list || []).filter(c => c.Labels?.['dockage.agent']);
    const exact = candidates.find(c => c.Id?.startsWith(host));
    const c = exact || candidates[0];
    return c ? { id: c.Id, name: core.nameOf(c), image: c.Image, imageId: c.ImageID } : null;
  }

  async function launchSelfUpdater(me, targetImageId, hostSock) {
    if (typeof opts.onSelfUpdate === 'function') {
      await opts.onSelfUpdate({ targetContainerId: me.id, targetImageId, hostSock });
      return;
    }
    const helperName = `dockage-agent-updater-${crypto.randomBytes(4).toString('hex')}`;
    const helperBody = {
      Image: targetImageId,
      Entrypoint: ['node', '/app/agent/self-update.js'],
      User: `${process.getuid()}:${process.getgid()}`,
      Env: [
        `TARGET_CONTAINER_ID=${me.id}`,
        `TARGET_IMAGE_ID=${targetImageId}`,
        ...(process.env.DOCKAGE_TEST_TIMING === '1' ? ['DOCKAGE_TEST_TIMING=1'] : []),
      ],
      Labels: { 'dockage.agent.updater': 'true' },
      HostConfig: {
        AutoRemove: true,
        ReadonlyRootfs: true,
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges:true'],
        Binds: [`${hostSock}:/var/run/docker.sock`],
        Memory: 128 * 1024 * 1024,
        PidsLimit: 64,
      },
    };
    const created = await docker.create(helperName, helperBody);
    await docker.start(created.Id);
  }

  function abortTransfer(reason = 'annulé') {
    if (!activeTransfer) return;
    const t = activeTransfer;
    activeTransfer = null;
    clearTimeout(t.timer);
    try { t.input.destroy(new Error(reason)); } catch {}
    try { t.gunzip?.destroy(new Error(reason)); } catch {}
  }

  function armTransferTimer(t) {
    clearTimeout(t.timer);
    t.timer = setTimeout(() => {
      if (activeTransfer === t) abortTransfer('délai de transfert dépassé');
    }, 60 * 1000);
    t.timer.unref?.();
  }

  function saveState() {
    try {
      const repKeys = Object.keys(replacedMap);
      for (const k of repKeys.slice(0, Math.max(0, repKeys.length - 200))) delete replacedMap[k];
      writeAtomic(state.file, JSON.stringify({ lastCheck, checks: checksMap, replaced: replacedMap, pending: pendingMap }));
    } catch (e) {
      if (!opts.silent) console.error(`[agent] écriture state.json impossible : ${e.message}`);
    }
  }

  const updater = core.createUpdater({
    setPending: (name, v) => {
      if (v) pendingMap[name] = v;
      else delete pendingMap[name];
      saveState();
    },
    selfLabels: core.SELF_LABELS,
    selfMessage: 'c’est Dockage ou son agent : mettez-le à jour avec docker compose',
    defaultTiming: timing,
  });

  const checkRunner = core.createCheckRunner({
    getChecks: () => checksMap,
    setCheck: (name, r) => { checksMap[name] = r; },
    deleteCheck: name => { delete checksMap[name]; },
    selfLabels: core.SELF_LABELS,
    missingMsg: 'image introuvable',
    onDone: ts => {
      lastCheck = ts;
      saveState();
      void pushStatus(currentWs);
      return { lastRun: lastCheck, running: false };
    },
  });

  const jobs = core.createJobQueue({
    runUpdate: (name, runOpts) => updater.update(name, runOpts),
    onOk: (job, r) => {
      if (checksMap[job.name]) { checksMap[job.name].state = 'uptodate'; checksMap[job.name].at = Date.now(); }
      if (r.changed && r.from) replacedMap[r.from] = job.name;
      saveState();
    },
    onFinish: () => { void pushStatus(currentWs); },
  });

  const interrupted = core.createInterrupted({
    isBusy: name => jobs.busy(name),
    getPending: name => pendingMap[name],
    clearPending: name => { if (pendingMap[name]) { delete pendingMap[name]; saveState(); } },
  });

  const cveScanner = createCveScanner({ file: path.join(dataDir, 'cve.json') });
  if (typeof opts.cveRunner === 'function') cveScanner._setRunner(opts.cveRunner);

  async function buildOverview() {
    const [list, info] = await Promise.all([docker.containers(), docker.info()]);
    return {
      host: { name: info.Name, version: info.ServerVersion, os: info.OperatingSystem, cpus: info.NCPU, mem: info.MemTotal, images: info.Images },
      containers: list.map(c => {
        const out = core.formatSummary(c, {
          check: checksMap[core.nameOf(c)] || null,
          auto: false,
          selfLabels: core.SELF_LABELS,
        });
        const cveSum = cveScanner.summaryFor(c.ImageID);
        if (cveSum) out.cve = cveSum;
        return out;
      }).sort((a, b) => a.name.localeCompare(b.name)),
      lastCheck,
      checking: checkRunner.isRunning(),
      checkProgress: checkRunner.progress(),
      interrupted: interrupted.list(list),
      cve: cveScanner.status(),
      proxy: null,
      readOnly,
    };
  }

  // Liste blanche stricte des opérations RPC acceptées par l'agent
  async function dispatch(ws, op, params = {}) {
    if (readOnly && core.MUTATING_OPS.has(op)) {
      throw Object.assign(new Error('Agent configuré en lecture seule (READ_ONLY=true)'), { status: 403 });
    }

    switch (op) {
      case 'overview':
        return buildOverview();

      // Agrégation en 1 seul aller-retour pour le tableau de bord « Serveurs » du central.
      case 'summary': {
        const [overview, hostSnap, statsSnap, disksSnap] = await Promise.all([
          buildOverview(),
          hostcpu.snapshot().catch(() => null),
          stats.snapshot().catch(() => null),
          disks.snapshot().catch(() => null),
        ]);
        return { overview, host: hostSnap, stats: statsSnap, disks: disksSnap };
      }

      case 'inspect': {
        const id = String(params.id || '');
        if (!core.ID_RE.test(id)) throw Object.assign(new Error('Identifiant de conteneur invalide'), { status: 400 });
        const i = await docker.inspect(id);
        return core.formatInspect(i, { blockerFn: updater.blocker });
      }

      case 'inspect.raw': {
        const id = String(params.id || '');
        if (!core.ID_RE.test(id)) throw Object.assign(new Error('Identifiant de conteneur invalide'), { status: 400 });
        const i = await docker.inspect(id);
        return core.sanitizeInspectRaw(i, core.SELF_LABELS);
      }

      case 'container.start':
      case 'container.stop':
      case 'container.restart':
      case 'container.pause':
      case 'container.unpause': {
        const action = op.split('.')[1];
        const id = String(params.id || '');
        if (!core.ID_RE.test(id)) throw Object.assign(new Error('Identifiant de conteneur invalide'), { status: 400 });
        const i = await docker.inspect(id);
        if (action !== 'start' && action !== 'unpause' && core.isSelfLabels(i.Config?.Labels, core.SELF_LABELS)) {
          throw Object.assign(new Error('L’agent ne peut pas s’arrêter ni se mettre en pause lui-même.'), { status: 409 });
        }
        try { await docker[action](id); } catch (e) { if (e.status !== 304) throw e; }
        return { name: i.Name.replace(/^\//, '') };
      }

      case 'container.kill': {
        const id = String(params.id || '');
        if (!core.ID_RE.test(id)) throw Object.assign(new Error('Identifiant de conteneur invalide'), { status: 400 });
        const signal = /^(SIG)?[A-Z0-9]{2,12}$/.test(String(params.signal || '')) ? String(params.signal) : 'SIGKILL';
        const i = await docker.inspect(id);
        if (core.isSelfLabels(i.Config?.Labels, core.SELF_LABELS)) {
          throw Object.assign(new Error('L’agent ne peut pas se tuer lui-même.'), { status: 409 });
        }
        await docker.kill(id, signal);
        return { name: i.Name.replace(/^\//, '') };
      }

      case 'container.recreate': {
        const id = String(params.id || '');
        if (!core.ID_RE.test(id)) throw Object.assign(new Error('Identifiant de conteneur invalide'), { status: 400 });
        const i = await docker.inspect(id);
        const why = updater.blocker(i);
        if (why) throw Object.assign(new Error(`Recréation impossible : ${why}`), { status: 409 });
        const newId = await updater.recreate(i, { timing });
        return { name: i.Name.replace(/^\//, ''), newId };
      }

      case 'container.remove': {
        const id = String(params.id || '');
        if (!core.ID_RE.test(id)) throw Object.assign(new Error('Identifiant de conteneur invalide'), { status: 400 });
        const i = await docker.inspect(id);
        if (core.isSelfLabels(i.Config?.Labels, core.SELF_LABELS)) {
          throw Object.assign(new Error('L’agent ne peut pas se supprimer lui-même.'), { status: 409 });
        }
        await docker.remove(id, !!params.force, !!params.volumes);
        return { name: i.Name.replace(/^\//, '') };
      }

      case 'container.edit': {
        const id = String(params.id || '');
        if (!core.ID_RE.test(id)) throw Object.assign(new Error('Identifiant de conteneur invalide'), { status: 400 });
        const i = await docker.inspect(id);
        return editContainer.editAndRecreate(i, params.patch || {}, { selfLabels: core.SELF_LABELS, timing });
      }

      case 'stacks.secretsAudit': {
        const stackSecrets = require('../src/stack-secrets');
        const dirs = opts.stacksDirs ?? stacksMod.parseStacksDirs(process.env.STACKS_DIRS || '');
        const listed = await stackManager.list();
        const results = [];
        let totalExposed = 0;
        for (const s of listed.stacks || []) {
          if (s.self || !s.dir || !s.composeFile) continue;
          try {
            const realDir = stacksMod.assertSafeDir(s.dir, dirs);
            const composePath = stacksMod.assertSafeFile(realDir, s.composeFile, dirs);
            const text = fs.readFileSync(composePath, 'utf8');
            const findings = stackSecrets.publicFindings(stackSecrets.scanComposeText(text));
            totalExposed += findings.length;
            results.push({
              project: s.project, dir: s.dir, composeFile: s.composeFile, status: s.status,
              exposedCount: findings.length, hasBackup: stackSecrets.hasBackup(realDir), findings,
            });
          } catch {}
        }
        results.sort((a, b) => b.exposedCount - a.exposedCount || a.project.localeCompare(b.project));
        return { totalExposed, stacks: results };
      }

      case 'stacks.secretsPreview': {
        const stackSecrets = require('../src/stack-secrets');
        const dirs = opts.stacksDirs ?? stacksMod.parseStacksDirs(process.env.STACKS_DIRS || '');
        const clean = String(params.project || '');
        const s = await stackManager.get(clean);
        if (s.self) throw Object.assign(new Error('Action interdite sur la stack de l’agent.'), { status: 403 });
        if (!s.dir || !s.composeFile) throw Object.assign(new Error('Dossier Compose introuvable'), { status: 400 });
        const realDir = stacksMod.assertSafeDir(s.dir, dirs);
        const composeText = fs.readFileSync(stacksMod.assertSafeFile(realDir, s.composeFile, dirs), 'utf8');
        const envCandidate = path.join(realDir, '.env');
        const envText = fs.existsSync(envCandidate) ? fs.readFileSync(stacksMod.assertSafeFile(realDir, '.env', dirs), 'utf8') : '';
        const mode = params.mode === 'docker_secret' ? 'docker_secret' : 'env';
        const mig = stackSecrets.buildMigration(composeText, envText, params.ids, mode);
        return {
          project: clean, mode, migratedCount: mig.migratedCount, envCount: mig.envCount,
          dockerSecretCount: mig.dockerSecretCount, envKeys: mig.envKeys,
          secretNames: mig.secretFiles.map(sf => sf.name),
          maskedBefore: mig.maskedBefore, maskedAfter: mig.maskedAfter,
        };
      }

      case 'stacks.secretsApply': {
        const stackSecrets = require('../src/stack-secrets');
        const dirs = opts.stacksDirs ?? stacksMod.parseStacksDirs(process.env.STACKS_DIRS || '');
        const clean = String(params.project || '');
        const s = await stackManager.get(clean);
        if (s.self) throw Object.assign(new Error('Action interdite sur la stack de l’agent.'), { status: 403 });
        if (!s.dir || !s.composeFile) throw Object.assign(new Error('Dossier Compose introuvable'), { status: 400 });
        const realDir = stacksMod.assertSafeDir(s.dir, dirs);
        stacksMod.assertSafeFile(realDir, s.composeFile, dirs, { forWrite: true });
        if (fs.existsSync(path.join(realDir, '.env'))) stacksMod.assertSafeFile(realDir, '.env', dirs, { forWrite: true });
        const mode = params.mode === 'docker_secret' ? 'docker_secret' : 'env';
        const res = stackSecrets.applyMigration(realDir, s.composeFile, params.ids, mode, stacksMod.findComposeBin());
        let job = null;
        if (params.redeploy) job = await stackManager.action(clean, 'up');
        return { ...res, job };
      }

      case 'stacks.secretsRestore': {
        const stackSecrets = require('../src/stack-secrets');
        const dirs = opts.stacksDirs ?? stacksMod.parseStacksDirs(process.env.STACKS_DIRS || '');
        const clean = String(params.project || '');
        const s = await stackManager.get(clean);
        if (s.self) throw Object.assign(new Error('Action interdite sur la stack de l’agent.'), { status: 403 });
        if (!s.dir || !s.composeFile) throw Object.assign(new Error('Dossier Compose introuvable'), { status: 400 });
        const realDir = stacksMod.assertSafeDir(s.dir, dirs);
        stacksMod.assertSafeFile(realDir, s.composeFile, dirs, { forWrite: true });
        if (fs.existsSync(path.join(realDir, '.env'))) stacksMod.assertSafeFile(realDir, '.env', dirs, { forWrite: true });
        return stackSecrets.restoreBackup(realDir, s.composeFile);
      }

      case 'stacks.list':
        return stackManager.list();

      case 'stacks.get':
        return stackManager.get(String(params.project || ''));

      case 'stacks.save':
        return stackManager.saveFiles(String(params.project || ''), params);

      case 'stacks.create':
        return stackManager.create(params);

      case 'stacks.action':
        return stackManager.action(String(params.project || ''), String(params.action || ''), {
          removeOrphans: params.removeOrphans !== false,
          removeVolumes: params.removeVolumes === true,
        });

      case 'stacks.job': {
        const job = stackManager.getJob(String(params.jobId || ''));
        if (!job || (params.project && job.project !== String(params.project))) {
          throw Object.assign(new Error('Opération introuvable'), { status: 404 });
        }
        return job;
      }

      case 'stacks.logs.open': {
        if (openLogs.size >= STREAMS_MAX) throw Object.assign(new Error('Trop de journaux ouverts en même temps'), { status: 429 });
        const streamId = String(params.streamId || '');
        const project = String(params.project || '');
        if (!streamId || !stacksMod.PROJECT_RE.test(project)) throw Object.assign(new Error('Paramètres de journal stack invalides'), { status: 400 });
        const tail = Math.min(2000, Math.max(1, Number(params.tail) || 200));
        const closeFn = await stackManager.openLogs({
          project,
          tail,
          onLine: line => {
            if (!ws.closed) ws.sendJson({ type: 'log', streamId, ...line });
          },
          onEnd: () => {
            openLogs.delete(streamId);
            if (!ws.closed) ws.sendJson({ type: 'log.end', streamId });
          },
        });
        openLogs.set(streamId, () => { openLogs.delete(streamId); closeFn(); });
        return { opened: true };
      }

      case 'exec.open': {
        if (openExecs.size >= execMod.MAX_LOCAL_EXECS) throw Object.assign(new Error('Trop de consoles ouvertes sur cet agent'), { status: 429 });
        const sessionId = String(params.sessionId || '');
        const id = String(params.id || '');
        if (!sessionId || !core.ID_RE.test(id)) throw Object.assign(new Error('Paramètres de console invalides'), { status: 400 });
        const cols = Math.max(20, Math.min(400, Number(params.cols) || 80));
        const rows = Math.max(10, Math.min(200, Number(params.rows) || 24));
        let session = null;
        let paused = false;
        session = await execMod.openDockerExec({
          containerId: id,
          shell: String(params.shell || '/bin/sh'),
          cols,
          rows,
          onData: data => {
            if (ws.closed) return;
            ws.sendJson({ type: 'exec.out', sessionId, data });
            // Backpressure : met le flux PTY en pause si le tampon WS dépasse 256 Ko pour protéger le heartbeat.
            if (ws.socket?.writableLength > 256 * 1024 && !paused && session) {
              paused = true;
              session.pause();
              const check = setInterval(() => {
                if (ws.closed || !openExecs.has(sessionId)) { clearInterval(check); return; }
                if (!ws.socket || ws.socket.writableLength < 64 * 1024) {
                  clearInterval(check);
                  paused = false;
                  session.resume();
                }
              }, 30);
              check.unref?.();
            }
          },
          onEnd: () => {
            openExecs.delete(sessionId);
            if (!ws.closed) ws.sendJson({ type: 'exec.end', sessionId });
          },
        });
        openExecs.set(sessionId, session);
        return { opened: true };
      }

      case 'logs.open': {
        if (openLogs.size >= STREAMS_MAX) throw Object.assign(new Error('Trop de journaux ouverts en même temps'), { status: 429 });
        const streamId = String(params.streamId || '');
        const id = String(params.id || '');
        if (!streamId || !core.ID_RE.test(id)) throw Object.assign(new Error('Paramètres de journal invalides'), { status: 400 });
        const tail = Math.min(5000, Math.max(1, Number(params.tail) || 300));
        const info = await docker.inspect(id);
        const up = await docker.logStream(id, { tail });
        if (up.statusCode >= 400) { up.resume(); throw Object.assign(new Error('Journaux indisponibles'), { status: 502 }); }
        const d = docker.demux(!!info.Config?.Tty, (line, stream) => {
          const m = /^(\S+Z) (.*)$/s.exec(line);
          ws.sendJson({ type: 'log', streamId, t: m?.[1] || null, s: stream, l: m ? m[2] : line });
        });
        let closed = false;
        const close = () => {
          if (closed) return;
          closed = true;
          openLogs.delete(streamId);
          up.destroy();
        };
        openLogs.set(streamId, close);
        up.on('data', c => d.push(c));
        up.on('end', () => { d.end(); ws.sendJson({ type: 'log.end', streamId }); close(); });
        up.on('error', () => { ws.sendJson({ type: 'log.end', streamId }); close(); });
        return { opened: true };
      }

      case 'stats':
        return stats.snapshot();

      case 'host':
        return hostcpu.snapshot();

      case 'disks':
        return disks.snapshot();

      case 'updates.check':
        return checkRunner.checkAll();

      case 'container.update': {
        const name = String(params.name || '');
        if (!core.NAME_RE.test(name)) throw Object.assign(new Error('Nom de conteneur invalide'), { status: 400 });
        const job = jobs.queueUpdate(name);
        return { job: job.id };
      }

      case 'updates.all': {
        const list = await docker.containers();
        const available = list
          .filter(c => !core.isSelfLabels(c.Labels, core.SELF_LABELS) && checksMap[core.nameOf(c)]?.state === 'update')
          .map(core.nameOf);
        const names = pickUpdates(available, params.names);
        for (const n of names) jobs.queueUpdate(n);
        return { queued: names };
      }

      case 'jobs':
        return jobs.list();

      case 'images.unused':
        return core.listUnusedImages(replacedMap);

      case 'images.prune':
        return core.pruneUnusedImages(params.ids, replacedMap);

      case 'images.list': {
        const [imgs, ctrs] = await Promise.all([docker.images(), docker.containers()]);
        const usedBy = new Map();
        for (const c of ctrs || []) {
          if (!usedBy.has(c.ImageID)) usedBy.set(c.ImageID, []);
          usedBy.get(c.ImageID).push(core.nameOf(c));
        }
        return (imgs || []).map(i => ({
          id: i.Id,
          tags: (i.RepoTags || []).filter(t => t !== '<none>:<none>'),
          size: i.Size || 0,
          created: i.Created || 0,
          inUse: usedBy.has(i.Id),
          containers: (usedBy.get(i.Id) || []).sort(),
        })).sort((a, b) => Number(b.inUse) - Number(a.inUse) || b.size - a.size);
      }

      case 'images.pull': {
        const ref = String(params.ref || '').trim();
        if (!ref || ref.length > 300 || /\s/.test(ref)) throw Object.assign(new Error('Référence d’image invalide'), { status: 400 });
        await docker.pull(ref);
        return { pulled: ref };
      }

      case 'images.remove': {
        const id = String(params.id || '');
        if (!id) throw Object.assign(new Error('Identifiant d’image manquant'), { status: 400 });
        await docker.removeImage(id, !!params.force);
        return { removed: id };
      }

      case 'images.buildCachePrune': {
        const r = await docker.pruneBuildCache(!!params.all);
        return { reclaimed: r?.SpaceReclaimed || 0, cachesDeleted: r?.CachesDeleted || [] };
      }

      case 'networks.inspect':
        return docker.inspectNetwork(String(params.id || ''));
      case 'networks.connect':
        return docker.connect(String(params.netId || ''), String(params.containerId || ''), {});
      case 'networks.disconnect':
        return docker.disconnect(String(params.netId || ''), String(params.containerId || ''), !!params.force);

      case 'volumes.inspect':
        return docker.inspectVolume(String(params.name || ''));

      case 'networks.list': {
        const [nets, ctrs] = await Promise.all([docker.networks(), docker.containers().catch(() => [])]);
        const sys = new Set(['bridge', 'host', 'none']);
        const byNet = new Map();
        for (const c of ctrs || []) {
          const cname = core.nameOf(c);
          for (const [nName, info] of Object.entries(c.NetworkSettings?.Networks || {})) {
            const k = info?.NetworkID || nName;
            if (!byNet.has(k)) byNet.set(k, []);
            byNet.get(k).push({ id: c.Id, name: cname, state: c.State || 'exited', ipv4: info?.IPAddress || '' });
          }
        }
        return (Array.isArray(nets) ? nets : []).map(n => {
          const cfg = n.IPAM?.Config?.[0] || {};
          return {
            id: n.Id, name: n.Name, driver: n.Driver || 'bridge', scope: n.Scope || 'local',
            internal: !!n.Internal, subnet: cfg.Subnet || '', gateway: cfg.Gateway || '',
            created: n.Created || '', system: sys.has(n.Name),
            containers: (byNet.get(n.Id) || byNet.get(n.Name) || []).sort((a, b) => a.name.localeCompare(b.name)),
          };
        });
      }
      case 'networks.create':
        return docker.createNetwork(params.payload || {});
      case 'networks.remove':
        return docker.removeNetwork(String(params.id || ''));
      case 'networks.prune':
        return docker.pruneNetworks();

      case 'volumes.list': {
        const [volRes, ctrs, df] = await Promise.all([
          docker.volumes(),
          docker.containers().catch(() => []),
          docker.systemDf().catch(() => null),
        ]);
        const usage = new Map();
        for (const v of df?.Volumes || []) if (v?.Name) usage.set(v.Name, { size: v.UsageData?.Size ?? -1, refCount: v.UsageData?.RefCount ?? 0 });
        const byVol = new Map();
        for (const c of ctrs || []) {
          const cname = core.nameOf(c);
          for (const m of c.Mounts || []) {
            if (m?.Type === 'volume' && m.Name) {
              if (!byVol.has(m.Name)) byVol.set(m.Name, []);
              byVol.get(m.Name).push({ id: c.Id, name: cname, state: c.State || 'exited', rw: m.RW !== false });
            }
          }
        }
        return (volRes?.Volumes || []).map(v => {
          const u = usage.get(v.Name), attached = byVol.get(v.Name) || [];
          const size = Number.isFinite(v.UsageData?.Size) && v.UsageData.Size >= 0 ? v.UsageData.Size : (u && u.size >= 0 ? u.size : null);
          const refCount = Math.max(attached.length, u?.refCount || 0, v.UsageData?.RefCount || 0);
          return {
            name: v.Name, driver: v.Driver || 'local', scope: v.Scope || 'local',
            mountpoint: v.Mountpoint || '', created: v.CreatedAt || '',
            size, refCount, inUse: refCount > 0,
            containers: attached.sort((a, b) => a.name.localeCompare(b.name)),
          };
        });
      }
      case 'volumes.create':
        return docker.createVolume({ Name: String(params.Name || ''), Driver: String(params.Driver || 'local') });
      case 'volumes.remove':
        return docker.removeVolume(String(params.name || ''), !!params.force);
      case 'volumes.prune':
        return docker.pruneVolumes();

      case 'agent.update.start': {
        if (!canSelfUpdate) {
          throw Object.assign(new Error('Auto-mise à jour désactivée sur cet agent (ajoutez ALLOW_SELF_UPDATE=true dans son docker-compose.yml)'), { status: 403 });
        }
        if (activeTransfer) {
          throw Object.assign(new Error('Une mise à jour de l’agent est déjà en cours'), { status: 409 });
        }
        const transferId = String(params.transferId || '');
        const imageId = String(params.imageId || '');
        const gzip = params.gzip !== false;
        if (!/^[a-f0-9]{16,64}$/.test(transferId) || !core.IMG_ID_RE.test(imageId)) {
          throw Object.assign(new Error('Paramètres de transfert d’image invalides'), { status: 400 });
        }
        const input = new PassThrough();
        const gunzip = gzip ? zlib.createGunzip({ maxOutputLength: 1024 * 1024 * 1024 }) : null;
        const tarStream = gunzip ? input.pipe(gunzip) : input;
        if (gunzip) {
          input.on('error', e => gunzip.destroy(e));
        }
        const loadPromise = docker.loadImageStream(tarStream);
        loadPromise.catch(() => {}); // évite tout unhandledRejection en cas d'annulation
        const t = {
          id: transferId,
          imageId,
          input,
          gunzip,
          loadPromise,
          hash: crypto.createHash('sha256'),
          bytes: 0,
          timer: null,
        };
        activeTransfer = t;
        armTransferTimer(t);
        return { ready: true };
      }

      case 'agent.update.chunk': {
        if (!canSelfUpdate) throw Object.assign(new Error('Auto-mise à jour désactivée'), { status: 403 });
        const transferId = String(params.transferId || '');
        const t = activeTransfer;
        if (!t || t.id !== transferId) {
          throw Object.assign(new Error('Transfert d’image introuvable ou expiré'), { status: 404 });
        }
        const b64 = params.data;
        if (typeof b64 !== 'string' || b64.length > 1024 * 1024) {
          abortTransfer('morceau invalide');
          throw Object.assign(new Error('Morceau d’image invalide ou trop grand'), { status: 400 });
        }
        const buf = Buffer.from(b64, 'base64');
        t.bytes += buf.length;
        if (t.bytes > 512 * 1024 * 1024) {
          abortTransfer('archive trop volumineuse');
          throw Object.assign(new Error('Archive d’image trop volumineuse'), { status: 400 });
        }
        t.hash.update(buf);
        armTransferTimer(t);
        if (!t.input.write(buf)) {
          await new Promise((resolve, reject) => {
            const onDrain = () => { cleanup(); resolve(); };
            const onErr = e => { cleanup(); reject(e); };
            const cleanup = () => { t.input.off('drain', onDrain); t.input.off('error', onErr); t.input.off('close', onDrain); };
            t.input.on('drain', onDrain);
            t.input.on('error', onErr);
            t.input.on('close', onDrain);
          });
        }
        return { ok: true, bytes: t.bytes };
      }

      case 'agent.update.finish': {
        if (!canSelfUpdate) throw Object.assign(new Error('Auto-mise à jour désactivée'), { status: 403 });
        const transferId = String(params.transferId || '');
        const expectedSha = String(params.sha256 || '').toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(expectedSha)) {
          abortTransfer('empreinte SHA-256 absente ou invalide');
          throw Object.assign(new Error('Empreinte SHA-256 requise pour finaliser la mise à jour'), { status: 400 });
        }
        const t = activeTransfer;
        if (!t || t.id !== transferId) {
          throw Object.assign(new Error('Transfert d’image introuvable ou expiré'), { status: 404 });
        }
        activeTransfer = null;
        clearTimeout(t.timer);
        t.input.end();
        await t.loadPromise;

        const actualSha = t.hash.digest('hex');
        if (expectedSha) {
          if (!/^[a-f0-9]{64}$/.test(expectedSha) || !crypto.timingSafeEqual(Buffer.from(actualSha, 'hex'), Buffer.from(expectedSha, 'hex'))) {
            await docker.removeImage(t.imageId).catch(() => {});
            throw Object.assign(new Error('Empreinte SHA-256 de l’archive incorrecte'), { status: 400 });
          }
        }

        const loaded = await docker.inspectImage(t.imageId);
        if (String(loaded.Config?.Labels?.['org.opencontainers.image.title'] || '').toLowerCase() !== 'dockage-agent') {
          throw Object.assign(new Error('Image refusée : étiquette dockage-agent absente'), { status: 400 });
        }

        const me = findSelfContainer(await docker.containers());
        if (!me) {
          throw Object.assign(new Error('Conteneur dockage-agent introuvable (étiquette dockage.agent requise)'), { status: 409 });
        }
        const meInfo = await docker.inspect(me.id);
        const sockMount = (meInfo.Mounts || []).find(m => m.Destination === '/var/run/docker.sock');
        const hostSock = sockMount?.Source || '/var/run/docker.sock';
        await launchSelfUpdater(me, loaded.Id, hostSock);
        return { updating: true, from: me.imageId, to: loaded.Id };
      }

      case 'agent.update.abort': {
        const transferId = String(params.transferId || '');
        if (activeTransfer && (!transferId || activeTransfer.id === transferId)) {
          abortTransfer('annulé par le central');
        }
        return { aborted: true };
      }

      case 'agent.update.pull': {
        if (!canSelfUpdate) {
          throw Object.assign(new Error('Auto-mise à jour désactivée sur cet agent (ajoutez ALLOW_SELF_UPDATE=true dans son docker-compose.yml)'), { status: 403 });
        }
        const me = findSelfContainer(await docker.containers());
        if (!me) {
          throw Object.assign(new Error('Conteneur dockage-agent introuvable (étiquette dockage.agent requise)'), { status: 409 });
        }
        const meInfo = await docker.inspect(me.id);
        const ref = String(meInfo.Config?.Image || '').trim();
        if (!ref || ref.startsWith('sha256:') || !ref.includes('/')) {
          throw Object.assign(new Error(`L’image « ${ref || '?'} » n’est pas une image de registre (ex. ghcr.io/zarevskaya/dockage-agent:latest)`), { status: 400 });
        }
        await docker.pull(ref);
        const pulled = await docker.inspectImage(ref);
        if (String(pulled.Config?.Labels?.['org.opencontainers.image.title'] || '').toLowerCase() !== 'dockage-agent') {
          throw Object.assign(new Error('Image téléchargée refusée : étiquette org.opencontainers.image.title="dockage-agent" absente'), { status: 400 });
        }
        if (pulled.Id === meInfo.Image) {
          if (checksMap[me.name]) { checksMap[me.name].state = 'uptodate'; checksMap[me.name].at = Date.now(); saveState(); }
          return { upToDate: true, imageId: pulled.Id };
        }
        const sockMount = (meInfo.Mounts || []).find(m => m.Destination === '/var/run/docker.sock');
        const hostSock = sockMount?.Source || '/var/run/docker.sock';
        await launchSelfUpdater(me, pulled.Id, hostSock);
        if (checksMap[me.name]) { checksMap[me.name].state = 'uptodate'; checksMap[me.name].at = Date.now(); saveState(); }
        return { updating: true, from: me.imageId, to: pulled.Id };
      }

      case 'cve.status':
        return cveScanner.status();

      case 'cve.scanAll':
        return cveScanner.scanAll({ force: !!params.force, intervalHours: params.intervalHours });

      case 'cve.scanImage': {
        const id = String(params.id || '');
        if (!core.ID_RE.test(id)) throw Object.assign(new Error('Identifiant de conteneur invalide'), { status: 400 });
        const info = await docker.inspect(id);
        const imageId = info.Image;
        const imageRef = info.Config?.Image || '';
        cveScanner.scanImage(imageId, imageRef).catch(() => {});
        return { started: true, imageId, status: cveScanner.status() };
      }

      case 'cve.detail': {
        const id = String(params.id || '');
        if (!core.ID_RE.test(id)) throw Object.assign(new Error('Identifiant de conteneur invalide'), { status: 400 });
        const info = await docker.inspect(id);
        const imageId = info.Image;
        const name = (info.Name || '').replace(/^\//, '');
        const st = cveScanner.status();
        return {
          imageId,
          imageRef: info.Config?.Image || '',
          scanning: st.running && st.current?.imageId === imageId,
          updateAvailable: checksMap[name]?.state === 'update',
          self: core.isSelfLabels(info.Config?.Labels, core.SELF_LABELS),
          scan: cveScanner.detailFor(imageId),
        };
      }

      default:
        throw Object.assign(new Error(`Opération non autorisée : ${op}`), { status: 403 });
    }
  }

  function touchAlive(ok) {
    if (!aliveFile) return;
    try {
      if (ok) fs.writeFileSync(aliveFile, String(Date.now()));
      else if (fs.existsSync(aliveFile)) fs.unlinkSync(aliveFile);
    } catch {}
  }

  async function pushStatus(ws) {
    if (!ws || ws.closed) return;
    try {
      const [list, info] = await Promise.all([docker.containers(), docker.info()]);
      const running = list.filter(c => c.State === 'running').length;
      const updates = list.filter(c => checksMap[core.nameOf(c)]?.state === 'update' && !core.isSelfLabels(c.Labels, core.SELF_LABELS)).length;
      const selfInfo = findSelfContainer(list);
      ws.sendJson({
        type: 'status',
        readOnly,
        allowSelfUpdate: canSelfUpdate,
        selfUpdateAvailable: !!(selfInfo && checksMap[selfInfo.name]?.state === 'update'),
        caps: AGENT_CAPS,
        imageId: opts.selfImageId || selfInfo?.imageId || '',
        host: { name: info.Name, version: info.ServerVersion, cpus: info.NCPU, mem: info.MemTotal },
        summary: { containers: list.length, running, updates, checked: lastCheck > 0 },
      });
      touchAlive(true);
    } catch {}
  }

  let lastServerActivity = Date.now();

  async function connectOnce() {
    if (stopped) return;
    let ws;
    try {
      ws = await connectWs(dockageUrl, {
        pinSha256,
        allowInsecure,
        headers: { 'User-Agent': `dockage-agent/${AGENT_VERSION}` },
      });
    } catch (e) {
      if (!opts.silent) console.error(`[agent] connexion impossible : ${e.message}`);
      scheduleReconnect();
      return;
    }
    if (stopped) { ws.close(1000, 'shutdown'); return; }
    currentWs = ws;
    let authenticated = false;
    lastServerActivity = Date.now();
    const authTimer = setTimeout(() => {
      if (!authenticated && !ws.closed) ws.close(4008, 'auth timeout');
    }, 15000);
    authTimer.unref?.();

    ws.on('pong', () => { lastServerActivity = Date.now(); });
    ws.on('ping', () => { lastServerActivity = Date.now(); });
    ws.on('error', err => {
      if (!opts.silent) console.error(`[agent] erreur WebSocket : ${err?.message || err}`);
    });

    ws.on('message', async raw => {
      lastServerActivity = Date.now();
      try {
        let msg;
        try { msg = JSON.parse(raw); } catch { return; }
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'hello' && typeof msg.nonce === 'string') {
          const hostname = os.hostname();
          let host = null, selfInfo = null;
          try {
            const [info, list] = await Promise.all([docker.info(), docker.containers()]);
            host = { name: info.Name, version: info.ServerVersion, cpus: info.NCPU, mem: info.MemTotal };
            selfInfo = findSelfContainer(list);
          } catch {}
          const imageId = opts.selfImageId || selfInfo?.imageId || '';

          if (ident.data.agentId) {
            const ts = Date.now();
            const sig = crypto.sign(null, Buffer.from(`auth:${ident.data.agentId}:${msg.nonce}:${ts}`), privKey).toString('base64');
            ws.sendJson({ type: 'auth', agentId: ident.data.agentId, ts, readOnly, allowSelfUpdate: canSelfUpdate, caps: AGENT_CAPS, imageId, version: AGENT_VERSION, host, sig });
          } else if (enrollToken) {
            const tokenHash = sha256Hex(enrollToken);
            const sig = crypto.sign(null, Buffer.from(`enroll:${msg.nonce}:${tokenHash}:${hostname}`), privKey).toString('base64');
            ws.sendJson({ type: 'enroll', token: enrollToken, publicKey: ident.data.publicKey, hostname, readOnly, allowSelfUpdate: canSelfUpdate, caps: AGENT_CAPS, imageId, version: AGENT_VERSION, host, sig });
          } else {
            if (!opts.silent) console.error('[agent] aucun agentId enregistré et ENROLL_TOKEN absent.');
            ws.close(4000, 'missing enroll token');
          }
          return;
        }

        if (msg.type === 'enrolled' && msg.agentId) {
          authenticated = true;
          ident.data.agentId = msg.agentId;
          ident.data.name = msg.name || null;
          writeAtomic(ident.file, JSON.stringify(ident.data, null, 2));
          backoff = 2000;
          if (!opts.silent) console.log(`[agent] enrôlé avec succès : ${msg.name} (${msg.agentId})`);
          await pushStatus(ws);
          startStatusLoop(ws);
          onReadyResolve?.({ agentId: msg.agentId, name: msg.name });
          onReadyResolve = null;
          return;
        }

        if (msg.type === 'authed') {
          authenticated = true;
          backoff = 2000;
          if (!opts.silent) console.log(`[agent] connecté au serveur central (${msg.name || ident.data.agentId})`);
          await pushStatus(ws);
          startStatusLoop(ws);
          onReadyResolve?.({ agentId: ident.data.agentId, name: msg.name });
          onReadyResolve = null;
          return;
        }

        if (msg.type === 'error') {
          if (!opts.silent) console.error(`[agent] refusé par le central : ${msg.error}`);
          return;
        }

        if (!authenticated) return;

        if (msg.type === 'logs.close' && typeof msg.streamId === 'string') {
          const closeFn = openLogs.get(msg.streamId);
          if (closeFn) closeFn();
          return;
        }

        if (msg.type === 'exec.in' && typeof msg.sessionId === 'string') {
          const ex = openExecs.get(msg.sessionId);
          if (ex && typeof msg.data === 'string') ex.write(msg.data);
          return;
        }

        if (msg.type === 'exec.resize' && typeof msg.sessionId === 'string') {
          const ex = openExecs.get(msg.sessionId);
          if (ex) ex.resize(Number(msg.cols) || 80, Number(msg.rows) || 24);
          return;
        }

        if (msg.type === 'exec.close' && typeof msg.sessionId === 'string') {
          const ex = openExecs.get(msg.sessionId);
          if (ex) { openExecs.delete(msg.sessionId); ex.close(); }
          return;
        }

        if (msg.type === 'req' && typeof msg.id === 'string' && typeof msg.op === 'string') {
          try {
            const data = await dispatch(ws, msg.op, msg.params || {});
            ws.sendJson({ type: 'res', id: msg.id, ok: true, data });
          } catch (e) {
            ws.sendJson({ type: 'res', id: msg.id, ok: false, status: e.status || 502, error: e.message || 'erreur interne agent' });
          }
        }
      } catch (e) {
        if (!opts.silent) console.error(`[agent] erreur traitement message : ${e?.message || e}`);
      }
    });

    ws.on('close', (code, reason) => {
      clearTimeout(authTimer);
      if (statusTimer) { clearInterval(statusTimer); statusTimer = null; }
      for (const closeFn of openLogs.values()) closeFn();
      openLogs.clear();
      for (const ex of openExecs.values()) { try { ex.close(); } catch {} }
      openExecs.clear();
      abortTransfer('connexion fermée');
      touchAlive(false);
      if (currentWs === ws) currentWs = null;
      if (code === 4003) {
        if (!opts.silent) console.error(`[agent] connexion refusée (${reason || 'révoqué'}). Nouvel essai dans 30 s.`);
        backoff = 30000;
      }
      scheduleReconnect();
    });
  }

  function startStatusLoop(ws) {
    if (statusTimer) clearInterval(statusTimer);
    statusTimer = setInterval(() => {
      if (ws.closed) return;
      if (Date.now() - lastServerActivity > 90 * 1000) {
        touchAlive(false);
        ws.close(1001, 'hub timeout');
        return;
      }
      try { ws.ping(); } catch {}
      void pushStatus(ws);
    }, 30 * 1000);
    statusTimer.unref();
  }

  function scheduleReconnect() {
    if (stopped) return;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    const delay = opts.reconnectMs || backoff;
    backoff = Math.min(30000, Math.round(backoff * 1.5));
    reconnectTimer = setTimeout(() => void connectOnce(), delay);
    reconnectTimer.unref();
  }

  const ready = new Promise(resolve => { onReadyResolve = resolve; });

  return {
    start() {
      void connectOnce();
      return ready;
    },
    stop() {
      stopped = true;
      if (statusTimer) { clearInterval(statusTimer); statusTimer = null; }
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      for (const closeFn of openLogs.values()) closeFn();
      openLogs.clear();
      for (const ex of openExecs.values()) { try { ex.close(); } catch {} }
      openExecs.clear();
      abortTransfer('arrêt de l’agent');
      if (currentWs) { currentWs.close(1000, 'shutdown'); currentWs = null; }
      touchAlive(false);
    },
    identity: () => ({ ...ident.data, privateKey: undefined }),
  };
}

if (require.main === module) {
  process.on('unhandledRejection', e => console.error('[agent] erreur non traitée :', e?.stack || e));
  const rt = createAgentRuntime();
  rt.start();
  const stop = sig => { console.log(`[agent] ${sig} reçu, arrêt…`); rt.stop(); setTimeout(() => process.exit(0), 300).unref(); };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

module.exports = { createAgentRuntime, buildWsUrl, AGENT_VERSION };
