'use strict';
/* Horaires réglables dans l'interface (page Réglages) : recherche des mises à jour, heure de la nuit, délai de prudence.
   Le .env (CHECK_HOURS, AUTO_UPDATE_TIME, AUTO_UPDATE_DELAY) donne les valeurs de départ ; ce qui est choisi dans
   l'interface est gardé dans data/db.json (db.schedule) et passe avant. reset() revient aux valeurs du .env. */
const { CHECK_HOURS, AUTO_UPDATE_TIME, AUTO_UPDATE_DELAY, STACKS_DIRS, parseStacksDirs } = require('./config');
const { checkInt, checkTime } = require('./envcheck');
const { db, save } = require('./store');

const listeners = [];
const onChange = fn => listeners.push(fn);
const changed = () => { for (const fn of listeners) { try { fn(); } catch (e) { console.error('horaires :', e.message); } } };

const custom = () => !!db.schedule && typeof db.schedule === 'object';
function get() {
  const s = custom() ? db.schedule : {};
  return { checkHours: s.checkHours ?? CHECK_HOURS, autoTime: s.autoTime ?? AUTO_UPDATE_TIME, autoDelay: s.autoDelay ?? AUTO_UPDATE_DELAY, custom: custom() };
}
const hhmm = t => `${String(t.h).padStart(2, '0')}:${String(t.m).padStart(2, '0')}`;
const forDisplay = () => { const s = get(); return { autoDelay: s.autoDelay, checkHours: s.checkHours, autoTime: hhmm(s.autoTime), custom: s.custom }; };

// Les trois valeurs sont exigées. Nombres entiers seulement (pas de « 2.5 », pas de texte). Lance { status: 400 } sinon.
function set(body) {
  const int = (v, label, min, max) => {
    const r = typeof v === 'number' && Number.isInteger(v) ? checkInt(String(v), label, min, max) : { error: `${label} : un nombre entier entre ${min} et ${max}` };
    if (r.error) throw Object.assign(new Error(r.error), { status: 400 });
    return r.value;
  };
  const checkHours = int(body?.checkHours, 'Recherche des mises à jour (heures)', 1, 168);
  const autoDelay = int(body?.autoDelay, 'Délai de prudence (jours)', 0, 30);
  const t = typeof body?.autoTime === 'string' ? checkTime(body.autoTime, 'Heure des mises à jour automatiques') : { error: 'Heure des mises à jour automatiques : attendu une heure comme 04:00' };
  if (t.error) throw Object.assign(new Error(t.error), { status: 400 });
  db.schedule = { checkHours, autoTime: t.value, autoDelay };
  save(); changed();
  return forDisplay();
}

function reset() { delete db.schedule; save(); changed(); return forDisplay(); }

function getStacksDirs() {
  if (Array.isArray(db.stacksDirs)) return parseStacksDirs(db.stacksDirs.join(','));
  return STACKS_DIRS;
}

function setStacksDirs(raw) {
  const dirs = parseStacksDirs(Array.isArray(raw) ? raw.join(',') : String(raw || ''));
  db.stacksDirs = dirs;
  save();
  changed();
  return dirs;
}

function resetStacksDirs() {
  delete db.stacksDirs;
  save();
  changed();
  return STACKS_DIRS;
}

module.exports = { get, set, reset, forDisplay, onChange, getStacksDirs, setStacksDirs, resetStacksDirs };
