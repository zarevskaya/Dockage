'use strict';
/* Gestionnaire partagé des stacks Docker Compose (serveur central + agent distant).
   - Découverte récursive lecture seule dans STACKS_DIRS + croisement avec les labels Docker Compose.
   - Validation YAML (paquet « yaml ») + écriture atomique préservant mode et uid:gid (sans symlink sortant).
   - Exécution de docker-compose v2 standalone via spawn({ shell: false }) — zéro concaténation shell.
   - Protection stricte des stacks portant dockage.self / dockage.agent. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
let _yaml = null;
const getYaml = () => (_yaml ??= require('yaml'));
const docker = require('./docker');
const { DOCKER_SOCKET } = require('./config');
const core = require('./core');

const COMPOSE_NAMES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];
const ENV_FILE_RE = /^\.env(\.[A-Za-z0-9._-]{1,40})?$/;
const NEW_STACK_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const PROJECT_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_SCAN_DEPTH = 4;
const MAX_SCAN_DIRS = 500;
const MAX_OP_LINES = 500;
const IGNORE_DIRS = new Set([
  'node_modules', '.git', 'logs', 'log', 'cache', 'tmp',
  'postgres', 'pgdata', 'mysql', 'mariadb', 'redis', 'mongodb', 'valkey',
  'backups', 'sauvegardes', 'snapshots', 'thumbnails', 'encoded-video',
]);

const COMPOSE_CANDIDATES = [
  '/usr/libexec/docker/cli-plugins/docker-compose',
  '/usr/local/lib/docker/cli-plugins/docker-compose',
  '/usr/bin/docker-compose',
];

function findComposeBin() {
  for (const p of COMPOSE_CANDIDATES) {
    try { fs.accessSync(p, fs.constants.X_OK); return { bin: p, prefix: [] }; } catch {}
  }
  return { bin: 'docker', prefix: ['compose'] };
}

function parseStacksDirs(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[,:]+/);
  const out = [];
  for (const part of list) {
    if (typeof part !== 'string') continue;
    const p = part.trim().replace(/\/+$/, '');
    if (!p || !p.startsWith('/') || p.includes('\0') || p.split('/').includes('..') || p === '/') continue;
    if (!out.includes(p)) out.push(p);
  }
  return out.slice(0, 16);
}

function isInsideReal(targetReal, rootReal) {
  return targetReal === rootReal || targetReal.startsWith(rootReal + path.sep);
}

function resolveRealRoots(dirs) {
  const out = [];
  for (const d of dirs || []) {
    try {
      const r = fs.realpathSync(d);
      if (fs.statSync(r).isDirectory() && !out.includes(r)) out.push(r);
    } catch {}
  }
  return out;
}

function assertSafeDir(rawDir, allowedRoots) {
  if (typeof rawDir !== 'string' || !rawDir.startsWith('/') || rawDir.includes('\0')) {
    throw Object.assign(new Error('Chemin de stack invalide'), { status: 400 });
  }
  if (rawDir.split('/').includes('..')) {
    throw Object.assign(new Error('Chemin interdit (« .. » détecté)'), { status: 403 });
  }
  const roots = resolveRealRoots(allowedRoots);
  let real;
  try { real = fs.realpathSync(rawDir); } catch {
    throw Object.assign(new Error('Dossier de stack introuvable ou non monté'), { status: 404 });
  }
  if (!roots.some(root => isInsideReal(real, root))) {
    throw Object.assign(new Error('Accès refusé : dossier hors des répertoires autorisés (STACKS_DIRS)'), { status: 403 });
  }
  return real;
}

function validateFileName(name) {
  if (typeof name !== 'string' || !name || name.includes('/') || name.includes('\\') || name.includes('\0') || name.includes('..')) {
    throw Object.assign(new Error(`Nom de fichier invalide : ${name}`), { status: 400 });
  }
  if (COMPOSE_NAMES.includes(name) || ENV_FILE_RE.test(name)) return name;
  throw Object.assign(new Error(`Fichier non autorisé : ${name}`), { status: 400 });
}

function assertSafeFile(realDir, fileName, allowedRoots, { forWrite = false } = {}) {
  const clean = validateFileName(fileName);
  const full = path.join(realDir, clean);
  if (path.dirname(full) !== realDir) {
    throw Object.assign(new Error('Chemin de fichier hors du dossier de stack'), { status: 403 });
  }
  const roots = resolveRealRoots(allowedRoots);
  try {
    const lst = fs.lstatSync(full);
    if (lst.isSymbolicLink()) {
      if (forWrite) throw Object.assign(new Error(`Écriture refusée sur un lien symbolique (${clean})`), { status: 403 });
      const real = fs.realpathSync(full);
      if (!roots.some(root => isInsideReal(real, root)) || !isInsideReal(real, realDir)) {
        throw Object.assign(new Error(`Lien symbolique hors périmètre (${clean})`), { status: 403 });
      }
    } else if (!lst.isFile()) {
      throw Object.assign(new Error(`${clean} n’est pas un fichier régulier`), { status: 400 });
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  return full;
}

function validateComposeYaml(content) {
  if (typeof content !== 'string' || !content.trim()) {
    return { ok: false, error: 'Le fichier compose est vide.' };
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    return { ok: false, error: 'Le fichier compose dépasse la limite de 1 Mo.' };
  }
  try {
    const doc = getYaml().parseDocument(content, { prettyErrors: true });
    if (doc.errors && doc.errors.length) {
      const e = doc.errors[0];
      const pos = e.linePos && e.linePos[0] ? ` (ligne ${e.linePos[0].line}, col. ${e.linePos[0].col})` : '';
      return { ok: false, error: `YAML invalide : ${e.message.split('\n')[0]}${pos}` };
    }
    const obj = doc.toJSON();
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return { ok: false, error: 'Le fichier compose doit contenir un objet YAML racine.' };
    }
    if (!obj.services || typeof obj.services !== 'object' || Array.isArray(obj.services) || !Object.keys(obj.services).length) {
      return { ok: false, error: 'Section « services » absente ou vide.' };
    }
    if (obj.name !== undefined && (typeof obj.name !== 'string' || !PROJECT_RE.test(obj.name))) {
      return { ok: false, error: 'Champ « name » invalide (lettres, chiffres, ., - ou _, 1 à 128 caractères).' };
    }
    return { ok: true, services: Object.keys(obj.services), projectName: typeof obj.name === 'string' ? obj.name : null };
  } catch (e) {
    return { ok: false, error: `YAML invalide : ${e.message}` };
  }
}

function atomicWritePreserve(filePath, content, { defaultMode = 0o640 } = {}) {
  const bytes = Buffer.from(String(content ?? ''), 'utf8');
  if (bytes.length > MAX_FILE_BYTES) {
    throw Object.assign(new Error('Fichier trop volumineux (max 1 Mo)'), { status: 400 });
  }
  const dir = path.dirname(filePath);
  let exists = false, st = null;
  try {
    st = fs.lstatSync(filePath);
    if (st.isSymbolicLink()) throw Object.assign(new Error('Écriture refusée sur un lien symbolique'), { status: 403 });
    exists = true;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }

  const tmp = path.join(dir, `.dockage-tmp-${crypto.randomBytes(6).toString('hex')}`);
  try {
    fs.writeFileSync(tmp, bytes, { mode: exists ? (st.mode & 0o7777) : defaultMode, flag: 'wx' });
    if (exists) {
      try { fs.chmodSync(tmp, st.mode & 0o7777); } catch {}
      try { fs.chownSync(tmp, st.uid, st.gid); } catch {
        try { fs.chownSync(tmp, -1, st.gid); } catch {}
      }
    } else {
      try { fs.chmodSync(tmp, defaultMode); } catch {}
    }
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    if (e.code === 'EACCES' || e.code === 'EPERM') {
      throw Object.assign(new Error(`Permission refusée pour écrire ${path.basename(filePath)} (vérifiez PUID/PGID ou les droits du dossier).`), { status: 403 });
    }
    throw e;
  }
}

function checkAccess(filePath) {
  let readable = false, writable = false;
  try { fs.accessSync(filePath, fs.constants.R_OK); readable = true; } catch {}
  try { fs.accessSync(filePath, fs.constants.W_OK); writable = true; } catch {}
  return { readable, writable };
}

function inspectDirFiles(dir) {
  let entries;
  try { entries = fs.readdirSync(dir); } catch { return null; }
  const composeFile = COMPOSE_NAMES.find(n => entries.includes(n)) || null;
  if (!composeFile) return null;
  const envFiles = entries.filter(n => ENV_FILE_RE.test(n)).sort((a, b) => (a === '.env' ? -1 : b === '.env' ? 1 : a.localeCompare(b)));
  return { composeFile, envFiles };
}

function readComposeMeta(composePath) {
  try {
    const raw = fs.readFileSync(composePath, 'utf8');
    if (Buffer.byteLength(raw, 'utf8') > MAX_FILE_BYTES) return { services: [], name: null, error: 'Fichier > 1 Mo' };
    const doc = getYaml().parseDocument(raw);
    const obj = doc.toJSON();
    if (!obj || typeof obj !== 'object') return { services: [], name: null, error: null };
    const services = obj.services && typeof obj.services === 'object' ? Object.keys(obj.services) : [];
    return { services, name: typeof obj.name === 'string' && PROJECT_RE.test(obj.name) ? obj.name : null, error: null };
  } catch (e) {
    return { services: [], name: null, error: e.message };
  }
}

function scanStackDirs(roots) {
  const found = [];
  const visited = new Set();
  const realRoots = resolveRealRoots(roots);

  function walk(dir, depth) {
    if (depth > MAX_SCAN_DEPTH || visited.size >= MAX_SCAN_DIRS) return;
    let real;
    try { real = fs.realpathSync(dir); } catch { return; }
    if (visited.has(real)) return;
    if (!realRoots.some(r => isInsideReal(real, r))) return;
    visited.add(real);

    const files = inspectDirFiles(real);
    if (files) {
      found.push({ dir: real, ...files });
    }
    if (depth >= MAX_SCAN_DEPTH) return;
    let entries;
    try { entries = fs.readdirSync(real, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (visited.size >= MAX_SCAN_DIRS) break;
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      if (ent.name.startsWith('.') || IGNORE_DIRS.has(ent.name)) continue;
      walk(path.join(real, ent.name), depth + 1);
    }
  }

  for (const r of realRoots) walk(r, 0);
  return found;
}

function computeStatus({ hasFile, containers, declaredCount }) {
  if (!hasFile) return 'orphaned';
  if (!containers.length) return 'stopped';
  const running = containers.filter(c => c.state === 'running');
  const unhealthy = containers.some(c => c.health === 'unhealthy' || c.state === 'restarting' || c.state === 'dead');
  if (running.length === 0) return 'stopped';
  if (running.length === containers.length && !unhealthy && (declaredCount === 0 || containers.length >= declaredCount)) {
    return 'running';
  }
  return 'partial';
}

function createStackManager({
  getStacksDirs = () => [],
  selfLabels = core.SELF_LABELS,
  onDeployed = null,
  composeRunner = null,
} = {}) {
  const jobs = [];
  const busyStacks = new Set();

  function activeDirs() {
    return parseStacksDirs(getStacksDirs());
  }

  async function discover() {
    const dirs = activeDirs();
    const realRoots = resolveRealRoots(dirs);
    const containers = await docker.containers();
    const byProject = new Map();

    for (const c of containers) {
      const L = c.Labels || {};
      const project = L['com.docker.compose.project'];
      if (!project || !PROJECT_RE.test(project)) continue;
      const wd = L['com.docker.compose.project.working_dir'] || null;
      const cfgFiles = L['com.docker.compose.project.config_files'] || null;
      if (!byProject.has(project)) {
        byProject.set(project, { project, workingDir: wd, configFiles: cfgFiles, containers: [], self: false });
      }
      const entry = byProject.get(project);
      if (wd && !entry.workingDir) entry.workingDir = wd;
      if (core.isSelfLabels(L, selfLabels)) entry.self = true;
      entry.containers.push({
        id: c.Id,
        name: core.nameOf(c),
        service: L['com.docker.compose.service'] || core.nameOf(c),
        image: c.Image,
        state: c.State,
        status: c.Status,
        health: core.healthOf(c.Status),
        ports: (c.Ports || []).filter(p => p.PublicPort).map(p => ({ public: p.PublicPort, private: p.PrivatePort, type: p.Type })),
        networks: Object.keys(c.NetworkSettings?.Networks || {}),
        self: core.isSelfLabels(L, selfLabels),
      });
    }

    const diskEntries = scanStackDirs(dirs).map(entry => {
      const composePath = path.join(entry.dir, entry.composeFile);
      const acc = checkAccess(composePath);
      const meta = acc.readable ? readComposeMeta(composePath) : { services: [], name: null, error: 'Permission refusée' };
      const baseProject = meta.name || path.basename(entry.dir);
      const exactWd = byProject.get(baseProject)?.workingDir;
      const matchesWd = !!(exactWd && path.resolve(exactWd) === entry.dir);
      return { ...entry, acc, meta, baseProject, matchesWd };
    }).sort((a, b) => (b.matchesWd ? 1 : 0) - (a.matchesWd ? 1 : 0));

    const stacks = new Map();

    // 1. Stacks trouvées sur disque dans STACKS_DIRS
    for (const entry of diskEntries) {
      const { acc, meta } = entry;
      let project = entry.baseProject;
      if (stacks.has(project)) {
        const parent = path.basename(path.dirname(entry.dir));
        const candidate = `${parent}-${project}`.replace(/[^a-zA-Z0-9_.-]/g, '-');
        if (parent && PROJECT_RE.test(candidate) && !stacks.has(candidate)) {
          project = candidate;
        } else {
          let suffix = 2;
          while (stacks.has(`${project}-${suffix}`)) suffix++;
          project = `${project}-${suffix}`;
        }
      }
      const matched = byProject.get(project);
      if (matched) byProject.delete(project);

      const dirWritable = checkAccess(entry.dir).writable;
      const envStatuses = entry.envFiles.map(n => ({ name: n, ...checkAccess(path.join(entry.dir, n)) }));
      const conts = matched ? matched.containers : [];
      const mountMismatch = !!(matched?.workingDir && path.resolve(matched.workingDir) !== entry.dir);

      stacks.set(project, {
        project,
        dir: entry.dir,
        workingDir: matched?.workingDir || entry.dir,
        mountMismatch,
        hasFile: true,
        composeFile: entry.composeFile,
        envFiles: envStatuses,
        readable: acc.readable,
        writable: acc.writable && dirWritable,
        services: meta.services,
        yamlError: meta.error,
        containers: conts.sort((a, b) => a.name.localeCompare(b.name)),
        runningCount: conts.filter(c => c.state === 'running').length,
        totalCount: conts.length,
        status: computeStatus({ hasFile: true, containers: conts, declaredCount: meta.services.length }),
        self: !!matched?.self,
        source: 'disk',
      });
    }

    // 2. Projets Docker restants (dans STACKS_DIRS au-delà de MAX_SCAN_DEPTH, ou réellement Orphaned hors STACKS_DIRS)
    for (const [project, info] of byProject.entries()) {
      let dir = null, files = null;
      if (info.workingDir && info.workingDir.startsWith('/') && !info.workingDir.split('/').includes('..')) {
        try {
          const realWd = fs.realpathSync(info.workingDir);
          if (realRoots.some(r => isInsideReal(realWd, r))) {
            const candidate = inspectDirFiles(realWd);
            if (candidate) {
              dir = realWd;
              files = candidate;
            }
          }
        } catch {}
      }
      if (dir && files) {
        const composePath = path.join(dir, files.composeFile);
        const acc = checkAccess(composePath);
        const meta = acc.readable ? readComposeMeta(composePath) : { services: [], name: null, error: 'Permission refusée' };
        const dirWritable = checkAccess(dir).writable;
        const envStatuses = files.envFiles.map(n => ({ name: n, ...checkAccess(path.join(dir, n)) }));
        stacks.set(project, {
          project,
          dir,
          workingDir: info.workingDir,
          mountMismatch: false,
          hasFile: true,
          composeFile: files.composeFile,
          envFiles: envStatuses,
          readable: acc.readable,
          writable: acc.writable && dirWritable,
          services: meta.services,
          yamlError: meta.error,
          containers: info.containers.sort((a, b) => a.name.localeCompare(b.name)),
          runningCount: info.containers.filter(c => c.state === 'running').length,
          totalCount: info.containers.length,
          status: computeStatus({ hasFile: true, containers: info.containers, declaredCount: meta.services.length }),
          self: info.self,
          source: 'docker-label',
        });
      } else {
        stacks.set(project, {
          project,
          dir: null,
          workingDir: info.workingDir,
          mountMismatch: false,
          hasFile: false,
          composeFile: null,
          envFiles: [],
          readable: false,
          writable: false,
          services: [...new Set(info.containers.map(c => c.service))],
          yamlError: null,
          containers: info.containers.sort((a, b) => a.name.localeCompare(b.name)),
          runningCount: info.containers.filter(c => c.state === 'running').length,
          totalCount: info.containers.length,
          status: 'orphaned',
          self: info.self,
          source: 'orphaned',
        });
      }
    }

    return {
      dirs,
      allowedRoots: dirs,
      stacks: [...stacks.values()].sort((a, b) => a.project.localeCompare(b.project)),
    };
  }

  async function list() {
    const { dirs, stacks } = await discover();
    return {
      dirs,
      composeAvailable: !!findComposeBin().bin,
      stacks: stacks.map(s => ({ ...s, busy: busyStacks.has(s.project) })),
    };
  }

  async function get(project) {
    if (!PROJECT_RE.test(String(project || ''))) {
      throw Object.assign(new Error('Nom de stack invalide'), { status: 400 });
    }
    const { stacks, allowedRoots } = await discover();
    const s = stacks.find(x => x.project === project);
    if (!s) throw Object.assign(new Error(`Stack « ${project} » introuvable`), { status: 404 });

    const files = { compose: null, envs: [] };
    if (s.hasFile && s.dir) {
      const realDir = assertSafeDir(s.dir, allowedRoots);
      const cp = assertSafeFile(realDir, s.composeFile, allowedRoots);
      try {
        const content = fs.readFileSync(cp, 'utf8');
        files.compose = { name: s.composeFile, content: s.self ? null : content, redacted: s.self, ...checkAccess(cp) };
      } catch {
        files.compose = { name: s.composeFile, content: null, readable: false, writable: false };
      }
      for (const ef of s.envFiles) {
        const ep = assertSafeFile(realDir, ef.name, allowedRoots);
        try {
          const content = fs.readFileSync(ep, 'utf8');
          files.envs.push({ name: ef.name, content: s.self ? null : content, redacted: s.self, ...checkAccess(ep) });
        } catch {
          files.envs.push({ name: ef.name, content: null, readable: false, writable: false });
        }
      }
    }
    return { ...s, busy: busyStacks.has(project), files, activeJob: jobs.find(j => j.project === project) || null };
  }

  async function saveFiles(project, { composeContent, composeFile, envs } = {}) {
    if (!PROJECT_RE.test(String(project || ''))) throw Object.assign(new Error('Nom de stack invalide'), { status: 400 });
    const { stacks, allowedRoots } = await discover();
    const s = stacks.find(x => x.project === project);
    if (!s) throw Object.assign(new Error(`Stack « ${project} » introuvable`), { status: 404 });
    if (s.self) throw Object.assign(new Error('Impossible de modifier la stack de Dockage ou de l’agent depuis l’interface web.'), { status: 403 });
    if (!s.hasFile || !s.dir) throw Object.assign(new Error('Fichier compose introuvable sur le disque pour cette stack.'), { status: 404 });

    const realDir = assertSafeDir(s.dir, allowedRoots);
    const targetComposeName = composeFile ? validateFileName(composeFile) : s.composeFile;
    let nextProject = project;
    if (composeContent !== undefined) {
      const v = validateComposeYaml(composeContent);
      if (!v.ok) throw Object.assign(new Error(v.error), { status: 400 });
      const cp = assertSafeFile(realDir, targetComposeName, allowedRoots, { forWrite: true });
      atomicWritePreserve(cp, composeContent, { defaultMode: 0o640 });
      nextProject = v.projectName || path.basename(realDir);
    }
    if (Array.isArray(envs)) {
      for (const item of envs) {
        if (!item || typeof item.name !== 'string' || typeof item.content !== 'string') continue;
        if (!ENV_FILE_RE.test(item.name)) throw Object.assign(new Error(`Nom de fichier .env invalide : ${item.name}`), { status: 400 });
        const ep = assertSafeFile(realDir, item.name, allowedRoots, { forWrite: true });
        atomicWritePreserve(ep, item.content, { defaultMode: 0o600 });
      }
    }
    try {
      return await get(project);
    } catch (e) {
      if (e.status === 404 && nextProject && nextProject !== project) return get(nextProject);
      throw e;
    }
  }

  async function create({ rootDir, name, composeContent, envContent } = {}) {
    const cleanName = String(name || '').trim().toLowerCase();
    if (!NEW_STACK_RE.test(cleanName)) {
      throw Object.assign(new Error('Nom de stack invalide (minuscules, chiffres, - ou _, 1 à 63 caractères)'), { status: 400 });
    }
    const dirs = activeDirs();
    if (!dirs.length) {
      throw Object.assign(new Error('Aucun répertoire de stacks configuré (STACKS_DIRS). Ajoutez-en un dans Réglages ou votre docker-compose.yml.'), { status: 400 });
    }
    const chosenRoot = rootDir ? String(rootDir).trim().replace(/\/+$/, '') : dirs[0];
    const realRoot = assertSafeDir(chosenRoot, dirs);
    const v = validateComposeYaml(composeContent);
    if (!v.ok) throw Object.assign(new Error(v.error), { status: 400 });

    const targetDir = path.join(realRoot, cleanName);
    if (path.dirname(targetDir) !== realRoot) {
      throw Object.assign(new Error('Chemin cible invalide'), { status: 403 });
    }
    if (fs.existsSync(targetDir)) {
      throw Object.assign(new Error(`Le dossier « ${cleanName} » existe déjà dans ${chosenRoot}`), { status: 409 });
    }
    fs.mkdirSync(targetDir, { mode: 0o750 });
    atomicWritePreserve(path.join(targetDir, 'compose.yaml'), composeContent, { defaultMode: 0o640 });
    if (typeof envContent === 'string' && envContent.length > 0) {
      atomicWritePreserve(path.join(targetDir, '.env'), envContent, { defaultMode: 0o600 });
    }
    return get(v.projectName || cleanName);
  }

  function defaultRunCompose(cwd, args, { onLine = () => {} } = {}) {
    return new Promise((resolve, reject) => {
      const { bin, prefix } = findComposeBin();
      const child = spawn(bin, [...prefix, ...args], {
        cwd,
        shell: false,
        env: {
          PATH: process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
          HOME: '/tmp',
          TMPDIR: '/tmp',
          DOCKER_HOST: `unix://${DOCKER_SOCKET}`,
          GOMEMLIMIT: '64MiB',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const feed = (stream, isErr) => {
        let rest = '';
        stream.setEncoding('utf8');
        stream.on('data', chunk => {
          rest += chunk;
          let i;
          while ((i = rest.indexOf('\n')) >= 0) {
            const line = rest.slice(0, i).replace(/\r$/, '');
            rest = rest.slice(i + 1);
            if (line) onLine(line, isErr ? 2 : 1);
          }
        });
        stream.on('end', () => { if (rest.trim()) onLine(rest.trim(), isErr ? 2 : 1); });
      };
      feed(child.stdout, false);
      feed(child.stderr, true);
      let settled = false;
      let killTimer = null;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill('SIGTERM'); } catch {}
        killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000);
        killTimer.unref?.();
        reject(new Error('docker-compose a dépassé le délai maximal (10 min)'));
      }, 600000);
      timer.unref?.();
      const finish = fn => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        fn();
      };
      child.on('error', e => finish(() => reject(new Error(`Impossible de lancer docker-compose : ${e.message}`))));
      child.on('close', code => finish(() => {
        if (code === 0) resolve({ code: 0 });
        else reject(new Error(`docker-compose s’est terminé avec le code ${code}`));
      }));
    });
  }

  async function action(project, op, opts = {}) {
    const allowedOps = new Set(['up', 'stop', 'restart', 'down', 'pull', 'update']);
    if (!allowedOps.has(op)) throw Object.assign(new Error(`Action stack inconnue : ${op}`), { status: 400 });
    if (!PROJECT_RE.test(String(project || ''))) throw Object.assign(new Error('Nom de stack invalide'), { status: 400 });
    if (busyStacks.has(project)) throw Object.assign(new Error(`Une opération est déjà en cours sur « ${project} »`), { status: 409 });

    // Verrouillage synchrone avant tout await pour éliminer la fenêtre TOCTOU
    busyStacks.add(project);
    let s, allowedRoots;
    try {
      const found = await discover();
      allowedRoots = found.allowedRoots;
      s = found.stacks.find(x => x.project === project);
      if (!s) throw Object.assign(new Error(`Stack « ${project} » introuvable`), { status: 404 });
      if (s.self) throw Object.assign(new Error('Action interdite sur la stack de Dockage ou de l’agent.'), { status: 403 });
    } catch (e) {
      busyStacks.delete(project);
      throw e;
    }

    const job = {
      id: crypto.randomUUID(),
      project,
      op,
      state: 'running',
      lines: [],
      error: null,
      at: Date.now(),
      end: null,
    };
    jobs.unshift(job);
    if (jobs.length > 30) jobs.pop();

    const pushLine = (text, stream = 1) => {
      job.lines.push({ t: Date.now(), s: stream, l: String(text).slice(0, 1000) });
      if (job.lines.length > MAX_OP_LINES) job.lines.shift();
      opts.onLine?.(text, stream);
    };

    const run = async () => {
      try {
        if (!s.hasFile || !s.dir) {
          // Mode secours pour stack Orphaned : API Docker directe
          if (!['up', 'stop', 'restart'].includes(op)) {
            throw new Error(`Stack orpheline (fichier compose introuvable) : « ${op} » impossible.`);
          }
          const fn = op === 'up' ? 'start' : op;
          for (const c of s.containers) {
            pushLine(`${op} ${c.name}…`);
            try { await docker[fn](c.id); } catch (e) { if (e.status !== 304) throw e; }
          }
          job.state = 'ok';
          pushLine('Terminé.');
          return;
        }

        const realDir = assertSafeDir(s.dir, allowedRoots);
        const runCmd = composeRunner || defaultRunCompose;
        const baseArgs = ['-p', project, '-f', s.composeFile];
        if (op === 'up') {
          await runCmd(realDir, [...baseArgs, 'up', '-d'], { onLine: pushLine });
        } else if (op === 'stop') {
          await runCmd(realDir, [...baseArgs, 'stop'], { onLine: pushLine });
        } else if (op === 'restart') {
          await runCmd(realDir, [...baseArgs, 'restart'], { onLine: pushLine });
        } else if (op === 'down') {
          const args = [...baseArgs, 'down'];
          if (opts.removeOrphans !== false) args.push('--remove-orphans');
          if (opts.removeVolumes === true) args.push('-v');
          await runCmd(realDir, args, { onLine: pushLine });
        } else if (op === 'pull') {
          await runCmd(realDir, [...baseArgs, 'pull'], { onLine: pushLine });
        } else if (op === 'update') {
          pushLine('Téléchargement des nouvelles images…');
          await runCmd(realDir, [...baseArgs, 'pull'], { onLine: pushLine });
          pushLine('Redéploiement des services…');
          await runCmd(realDir, [...baseArgs, 'up', '-d'], { onLine: pushLine });
        }
        job.state = 'ok';
        pushLine('Terminé.');
        if ((op === 'up' || op === 'update') && onDeployed) {
          try { await onDeployed(project, s.containers); } catch {}
        }
      } catch (e) {
        job.state = 'err';
        job.error = e.message || 'Échec de l’opération';
        pushLine(`ERREUR : ${job.error}`, 2);
      } finally {
        job.end = Date.now();
        busyStacks.delete(project);
        opts.onEnd?.(job);
      }
    };

    if (opts.wait) {
      await run();
      return job;
    }
    void run();
    return { jobId: job.id, project, op, state: 'running' };
  }

  async function openLogs({ project, tail = 200, onLine, onEnd }) {
    const { stacks } = await discover();
    const s = stacks.find(x => x.project === project);
    if (!s) throw Object.assign(new Error(`Stack « ${project} » introuvable`), { status: 404 });
    if (!s.containers.length) {
      onEnd?.();
      return () => {};
    }

    let closed = false;
    let remaining = s.containers.length;
    const ups = [];

    const close = () => {
      if (closed) return;
      closed = true;
      for (const u of ups) { try { u.destroy(); } catch {} }
    };

    await Promise.all(s.containers.map(async c => {
      const label = c.service || c.name;
      try {
        const info = await docker.inspect(c.id);
        const up = await docker.logStream(c.id, { tail, follow: true });
        if (closed) {
          up.destroy();
          remaining--;
          return;
        }
        if (up.statusCode >= 400) {
          up.resume?.();
          remaining--;
          if (remaining <= 0 && !closed) { closed = true; onEnd?.(); }
          return;
        }
        ups.push(up);
        const d = docker.demux(!!info.Config?.Tty, (line, stream) => {
          if (closed) return;
          const m = /^(\S+Z) (.*)$/s.exec(line);
          onLine({ t: m?.[1] || null, s: stream, svc: label, l: m ? m[2] : line });
        });
        up.on('data', chunk => d.push(chunk));
        let streamDone = false;
        const done = () => {
          if (streamDone) return;
          streamDone = true;
          d.end();
          remaining--;
          if (remaining <= 0 && !closed) { closed = true; onEnd?.(); }
        };
        up.on('end', done);
        up.on('error', done);
      } catch {
        remaining--;
        if (remaining <= 0 && !closed) { closed = true; onEnd?.(); }
      }
    }));

    return close;
  }

  return {
    list,
    get,
    saveFiles,
    create,
    action,
    openLogs,
    getJob: id => jobs.find(j => j.id === id) || null,
  };
}

module.exports = {
  PROJECT_RE,
  findComposeBin,
  parseStacksDirs,
  assertSafeDir,
  assertSafeFile,
  validateComposeYaml,
  atomicWritePreserve,
  createStackManager,
};
