'use strict';
/* Synchronisation Git périodique légère pour les stacks importées depuis Git HTTPS.
   Vérifie régulièrement si le docker-compose.yml distant a changé (SHA-256) et met à jour
   la stack (avec redéploiement optionnel). */
const crypto = require('crypto');
const stackTemplates = require('./stack-templates');
const { db, save, record } = require('./store');

const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
let timer = null;
let running = false;

function ensure() {
  if (!Array.isArray(db.gitSync)) db.gitSync = [];
  return db.gitSync;
}

function list() {
  return ensure().map(e => ({ ...e }));
}

function upsert({ project, repoUrl, branch = 'main', composePath = '', intervalMinutes = 60, autoDeploy = true } = {}) {
  const cleanProject = String(project || '').trim();
  const cleanUrl = String(repoUrl || '').trim();
  if (!cleanProject || !cleanUrl) throw Object.assign(new Error('Stack et URL Git requises'), { status: 400 });
  if (!/^https:\/\//i.test(cleanUrl)) throw Object.assign(new Error('Seules les URL HTTPS sont autorisées'), { status: 400 });
  const interval = Math.max(5, Math.min(1440, Number(intervalMinutes) || 60));
  const arr = ensure();
  let entry = arr.find(x => x.project === cleanProject);
  if (!entry) {
    entry = { project: cleanProject, createdAt: Date.now(), lastHash: '', lastSyncAt: 0, lastError: null };
    arr.push(entry);
  }
  entry.repoUrl = cleanUrl;
  entry.branch = String(branch || 'main').trim();
  entry.composePath = String(composePath || '').trim();
  entry.intervalMinutes = interval;
  entry.autoDeploy = !!autoDeploy;
  save();
  return { ...entry };
}

function remove(project) {
  const arr = ensure();
  const idx = arr.findIndex(x => x.project === project);
  if (idx < 0) return false;
  arr.splice(idx, 1);
  save();
  return true;
}

async function syncOne(entry) {
  const { localStacks } = require('./routes/stacks');
  try {
    const res = await stackTemplates.fetchGitCompose({
      repoUrl: entry.repoUrl,
      branch: entry.branch,
      composePath: entry.composePath,
    });
    const yamlText = res.compose || '';
    const hash = sha256(yamlText);
    const changed = entry.lastHash && entry.lastHash !== hash;
    entry.lastSyncAt = Date.now();
    entry.lastError = null;
    if (!entry.lastHash || changed) {
      entry.lastHash = hash;
      await localStacks.saveFiles(entry.project, { composeContent: yamlText });
      if (changed && entry.autoDeploy) {
        await localStacks.action(entry.project, 'update');
        record('synchro Git : stack redéployée', entry.project, '', 'ok');
      } else if (changed) {
        record('synchro Git : fichier mis à jour', entry.project, '', 'ok');
      }
    }
    save();
    return { ok: true, changed };
  } catch (e) {
    entry.lastSyncAt = Date.now();
    entry.lastError = String(e.message || e).slice(0, 300);
    save();
    return { ok: false, error: entry.lastError };
  }
}

async function tick() {
  if (running) return;
  running = true;
  try {
    const now = Date.now();
    for (const entry of ensure()) {
      const due = !entry.lastSyncAt || (now - entry.lastSyncAt >= (entry.intervalMinutes || 60) * 60e3);
      if (due) await syncOne(entry);
    }
  } finally { running = false; }
}

function start() {
  if (timer) return;
  timer = setInterval(() => { void tick(); }, 5 * 60 * 1000);
  timer.unref?.();
}

function stop() {
  clearInterval(timer);
  timer = null;
}

module.exports = { list, upsert, remove, syncOne, start, stop };
