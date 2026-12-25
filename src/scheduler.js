'use strict';
/* Tâches régulières :
   - recherche des mises à jour au démarrage (après 20 s) puis toutes les N heures ;
   - chaque nuit à l'heure choisie : nouvelle recherche, puis mise à jour des conteneurs choisis (« auto »), après le délai
     de prudence. Les horaires viennent de settings.js (.env, ou page Réglages) : un changement recale les minuteries. */
const settings = require('./settings');
const checks = require('./checks');
const jobs = require('./jobs');
const agents = require('./agents');
const cve = require('./cve');
const pins = require('./pins');
const docker = require('./docker');
const core = require('./core');
const { db, record } = require('./store');

// Nouvelle version assez ancienne pour être installée automatiquement ? (date de première vue inconnue : on attend)
const ripe = (c, days, now = Date.now()) => c?.state === 'update' && (days === 0 || !!c.seenAt && now - c.seenAt >= days * 86400e3);

async function nightly() {
  try {
    const delay = settings.get().autoDelay;
    const all = await checks.checkAll();
    const auto = Object.entries(all).filter(([name, c]) => db.auto[name] && c.state === 'update');
    const cveCfg = cve.getConfig();
    let imgByName = null;
    if (delay > 0 && cveCfg.enabled && cveCfg.bypassDelay && auto.length) {
      imgByName = Object.create(null);
      try {
        for (const c of await docker.containers()) imgByName[core.nameOf(c)] = c.ImageID;
      } catch {}
    }
    const todo = [], waiting = [], cveUrgent = [], pinned = [];
    for (const [name, c] of auto) {
      const blocked = pins.isAutoUpdateBlocked(name, c, 'local');
      if (blocked) { pinned.push(`${name} (${blocked})`); continue; }
      if (ripe(c, delay)) {
        todo.push(name);
      } else if (imgByName && cve.shouldBypassDelay(imgByName[name])) {
        todo.push(name);
        cveUrgent.push(name);
      } else {
        waiting.push(name);
      }
    }
    if (pinned.length) record('mises à jour automatiques ignorées (épinglage)', pinned.join(', '));
    if (waiting.length) record(`mises à jour automatiques en attente (délai de prudence : ${delay} j)`, waiting.join(', '));
    if (cveUrgent.length) record('mises à jour automatiques prioritaires (CVE : délai de prudence ignoré)', cveUrgent.join(', '));
    if (todo.length) record('mises à jour automatiques', todo.join(', '));
    for (const name of todo) jobs.queueUpdate(name, { by: 'automatique' });
  } catch (e) { record('mises à jour automatiques impossibles', e.message, '', 'err'); }

  // Agents distants : mises à jour automatiques nocturnes pour les conteneurs marqués dans db.autoAgents
  const autoAgents = db.autoAgents && typeof db.autoAgents === 'object' ? db.autoAgents : {};
  const delay = settings.get().autoDelay;
  for (const a of agents.listAgents().filter(x => x.online && !x.readOnly)) {
    const map = autoAgents[a.id];
    if (!map || typeof map !== 'object') continue;
    const enabledNames = Object.keys(map).filter(k => map[k]);
    if (!enabledNames.length) continue;
    try {
      const ov = await agents.call(a.id, 'overview', {}, { timeout: 15000 });
      const list = Array.isArray(ov?.containers) ? ov.containers : [];
      const toRun = [];
      for (const c of list) {
        if (!c || c.self || !map[c.name] || c.check?.state !== 'update') continue;
        const blocked = pins.isAutoUpdateBlocked(c.name, c.check, a.id);
        if (blocked) continue;
        if (ripe(c.check, delay)) toRun.push(c.name);
      }
      if (toRun.length) {
        await agents.call(a.id, 'updates.all', { names: toRun });
        record(`mises à jour automatiques [${a.name}]`, toRun.join(', '));
      }
    } catch (e) {
      record(`mises à jour automatiques impossibles [${a.name}]`, e.message, '', 'err');
    }
  }
}

// Prochaine occurrence de l'heure h:m (heure locale du conteneur : variable TZ).
function nextAt({ h, m }, now = new Date()) {
  const t = new Date(now); t.setHours(h, m, 0, 0);
  if (t <= now) t.setDate(t.getDate() + 1);
  return t;
}

let started = false, first = null, checkTimer = null, nightTimer = null, cveTimer = null, plannedCheck = 0, plannedNight = 0;
const check = () => {
  checks.checkAll().catch(e => console.error('Recherche des mises à jour :', e.message));
  const online = agents.listAgents().filter(a => a.online);
  online.forEach((a, i) => {
    const t = setTimeout(() => {
      if (!started) return;
      agents.call(a.id, 'updates.check', {}, { timeout: 120000 })
        .then(r => checks.notifyAvailable(a.id, a.name, r))
        .catch(() => {});
    }, i * 1500);
    t.unref?.();
  });
};

// (Re)programme la recherche régulière et la nuit indépendamment, d'après les horaires actuels.
function planCheck() {
  clearTimeout(checkTimer);
  if (!started) return;
  const every = settings.get().checkHours * 36e5;
  plannedCheck = Date.now() + every;
  checkTimer = setTimeout(() => { if (!started) return; check(); planCheck(); }, every);
  checkTimer.unref?.();
}
function planNight() {
  clearTimeout(nightTimer);
  if (!started) return;
  const night = nextAt(settings.get().autoTime);
  plannedNight = +night;
  nightTimer = setTimeout(() => { if (!started) return; nightly().finally(() => { if (started) planNight(); }); }, night - Date.now());
  nightTimer.unref?.();
}
function planCve() {
  clearTimeout(cveTimer);
  if (!started) return;
  const cfg = cve.getConfig();
  if (!cfg.enabled) return;
  const every = cfg.intervalHours * 36e5;
  cveTimer = setTimeout(() => {
    if (!started) return;
    cve.scanAll().catch(e => console.error('Analyse CVE :', e.message)).finally(() => { if (started) planCve(); });
    const online = agents.listAgents().filter(a => a.online && !a.readOnly);
    online.forEach((a, i) => {
      const t = setTimeout(() => {
        if (!started) return;
        agents.call(a.id, 'cve.scanAll', { force: false, intervalHours: cfg.intervalHours }).catch(() => {});
      }, (i + 1) * 2000);
      t.unref?.();
    });
  }, every);
  cveTimer.unref?.();
}
function plan() { planCheck(); planNight(); planCve(); }

function start() {
  if (started) return;
  started = true;
  first = setTimeout(check, 20000); first.unref?.();
  plan();
}
function stop() { started = false; clearTimeout(first); clearTimeout(checkTimer); clearTimeout(nightTimer); clearTimeout(cveTimer); }
settings.onChange(() => { if (started) plan(); });
cve.onChange(() => { if (started) planCve(); });

const next = () => ({ check: plannedCheck, night: plannedNight });

module.exports = { start, stop, nightly, ripe, next };
