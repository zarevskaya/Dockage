'use strict';
/* Tâches régulières :
   - recherche des mises à jour au démarrage (après 20 s) puis toutes les N heures ;
   - chaque nuit à l'heure choisie : nouvelle recherche, puis mise à jour des conteneurs choisis (« auto »), après le délai
     de prudence. Les horaires viennent de settings.js (.env, ou page Réglages) : un changement recale les minuteries. */
const settings = require('./settings');
const checks = require('./checks');
const jobs = require('./jobs');
const agents = require('./agents');
const { db, record } = require('./store');

// Nouvelle version assez ancienne pour être installée automatiquement ? (date de première vue inconnue : on attend)
const ripe = (c, days, now = Date.now()) => c?.state === 'update' && (days === 0 || !!c.seenAt && now - c.seenAt >= days * 86400e3);

async function nightly() {
  try {
    const delay = settings.get().autoDelay;
    const all = await checks.checkAll();
    const auto = Object.entries(all).filter(([name, c]) => db.auto[name] && c.state === 'update');
    const todo = auto.filter(([, c]) => ripe(c, delay)).map(([name]) => name);
    const waiting = auto.filter(([, c]) => !ripe(c, delay)).map(([name]) => name);
    if (waiting.length) record(`mises à jour automatiques en attente (délai de prudence : ${delay} j)`, waiting.join(', '));
    if (todo.length) record('mises à jour automatiques', todo.join(', '));
    for (const name of todo) jobs.queueUpdate(name, { by: 'automatique' });
  } catch (e) { record('mises à jour automatiques impossibles', e.message, '', 'err'); }
}

// Prochaine occurrence de l'heure h:m (heure locale du conteneur : variable TZ).
function nextAt({ h, m }, now = new Date()) {
  const t = new Date(now); t.setHours(h, m, 0, 0);
  if (t <= now) t.setDate(t.getDate() + 1);
  return t;
}

let started = false, first = null, checkTimer = null, nightTimer = null, plannedCheck = 0, plannedNight = 0;
const check = () => {
  checks.checkAll().catch(e => console.error('Recherche des mises à jour :', e.message));
  const online = agents.listAgents().filter(a => a.online);
  online.forEach((a, i) => {
    const t = setTimeout(() => {
      if (!started) return;
      agents.call(a.id, 'updates.check', {}, { timeout: 120000 }).catch(() => {});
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
function plan() { planCheck(); planNight(); }

function start() {
  if (started) return;
  started = true;
  first = setTimeout(check, 20000); first.unref?.();
  plan();
}
function stop() { started = false; clearTimeout(first); clearTimeout(checkTimer); clearTimeout(nightTimer); }
settings.onChange(() => { if (started) plan(); });

const next = () => ({ check: plannedCheck, night: plannedNight });

module.exports = { start, stop, nightly, nextAt, ripe, next };
