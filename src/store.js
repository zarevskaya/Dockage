'use strict';
/* ---------- Stockage ----------
   data/db.json  : compte, réglages (conteneurs en mise à jour automatique…). Écrit de façon atomique.
   data/log.json : journal d'activité (mises à jour, démarrages, connexions…), écrit par lots. */
const fs = require('fs'), path = require('path');
const { fatal } = require('./util');
const { DATA } = require('./config');
const { clientIp } = require('./net');

const DB = path.join(DATA, 'db.json'), LOG = path.join(DATA, 'log.json');
const LOG_MAX = 2000;

try { fs.mkdirSync(DATA, { recursive: true }); fs.accessSync(DATA, fs.constants.W_OK); }
catch {
  const u = `${process.getuid()}:${process.getgid()}`;
  fatal(`Le dossier data/ n'est pas accessible en écriture pour l'uid ${u}. Sur l'hôte : chown -R ${u} data`);
}

// Copie de sauvegarde (nouvelle version, ou celle du jour) AVANT de relire et de réécrire les réglages (voir backup.js).
try { require('./backup').get().atStart(); } catch (e) { console.error(`  ATTENTION : sauvegarde des réglages impossible (${e.message})`); }

function readJson(file, fallback, { tolerateCorrupt = false } = {}) {
  if (!fs.existsSync(file)) return fallback;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    if (!tolerateCorrupt) fatal(`data/${path.basename(file)} est illisible (${e.message}). Restaurez une sauvegarde de data/, ou déplacez ce fichier pour repartir de zéro.`);
    console.error(`  ATTENTION : data/${path.basename(file)} est corrompu (${e.message}), réinitialisation.`);
    try { fs.renameSync(file, file + '.corrupt'); } catch {}
    return fallback;
  }
}
const writeAtomic = (file, data) => { fs.writeFileSync(file + '.tmp', data, { mode: 0o600 }); fs.renameSync(file + '.tmp', file); };

const db = readJson(DB, { version: 1 });
const bare = o => Object.assign(Object.create(null), o && typeof o === 'object' && !Array.isArray(o) ? o : {});
db.settings = bare(db.settings);
db.auto = bare(db.auto);            // nom du conteneur → true : mis à jour automatiquement la nuit
let log = readJson(LOG, [], { tolerateCorrupt: true });
if (!Array.isArray(log)) log = [];
let saveTimer = null;
function flushDb() {
  if (!saveTimer) return;
  clearTimeout(saveTimer); saveTimer = null;
  try { writeAtomic(DB, JSON.stringify(db)); } catch (e) { console.error('base :', e.message); }
}
function save() {
  clearTimeout(saveTimer); saveTimer = null;
  writeAtomic(DB, JSON.stringify(db));
}
function saveDeferred(ms = 3000) {
  saveTimer ??= setTimeout(flushDb, ms);
  saveTimer.unref?.();
}
save();

/* Journal : en mémoire, enregistré au plus une fois par seconde (et à l'arrêt). */
let logTimer = null;
function flushLog() {
  flushDb();
  clearTimeout(logTimer); logTimer = null;
  try { writeAtomic(LOG, JSON.stringify(log)); } catch (e) { console.error('journal :', e.message); }
}
// level : 'info' | 'ok' | 'err'
function record(action, target = '', ip = '', level = 'info') {
  log.unshift({ at: new Date().toISOString(), action, target, ip, level });
  if (log.length > LOG_MAX) log.length = LOG_MAX;
  logTimer ??= setTimeout(flushLog, 1000);
}
const audit = (req, action, target = '', level = 'info') => record(action, target, clientIp(req), level);
const recentLog = (n = 200) => log.slice(0, n);

module.exports = { DATA, db, save, saveDeferred, record, audit, flushLog, recentLog };
