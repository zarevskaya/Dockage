'use strict';
/* Épinglage et politique d'exclusion de mises à jour (local et par agent distant).
   Modes possibles :
     - 'ignore' : exclut totalement le conteneur des mises à jour automatiques
     - 'minor'  : bloque uniquement les changements majeurs si une version semver est détectée
     - 'patch'  : autorise uniquement les correctifs (même majeur et mineur) si semver détecté
   Stocké dans db.pins[nodeId][containerName] = { mode, note, at }. */
const { db, save } = require('./store');

const VALID_MODES = new Set(['ignore', 'minor', 'patch']);

function ensureStore() {
  if (!db.pins || typeof db.pins !== 'object' || Array.isArray(db.pins)) {
    db.pins = Object.create(null);
  }
  return db.pins;
}

function keyNode(nodeId) {
  return nodeId && nodeId !== 'local' ? String(nodeId) : 'local';
}

function getPin(name, nodeId = 'local') {
  const store = ensureStore();
  const bucket = store[keyNode(nodeId)];
  if (!bucket || typeof bucket !== 'object') return null;
  const p = bucket[name];
  if (!p || !VALID_MODES.has(p.mode)) return null;
  return { mode: p.mode, note: String(p.note || ''), at: Number(p.at) || 0 };
}

function setPin(name, { mode = null, note = '' } = {}, nodeId = 'local') {
  const store = ensureStore();
  const nk = keyNode(nodeId);
  if (!mode) {
    if (store[nk]) {
      delete store[nk][name];
      if (!Object.keys(store[nk]).length) delete store[nk];
    }
    save();
    return null;
  }
  if (!VALID_MODES.has(mode)) {
    throw Object.assign(new Error('Politique invalide (ignore, minor, patch ou null).'), { status: 400 });
  }
  if (!store[nk] || typeof store[nk] !== 'object') store[nk] = Object.create(null);
  const cleanNote = String(note || '').trim().slice(0, 200);
  const entry = { mode, note: cleanNote, at: Date.now() };
  store[nk][name] = entry;
  save();
  return entry;
}

function listPins(nodeId = 'local') {
  const store = ensureStore();
  const bucket = store[keyNode(nodeId)];
  if (!bucket || typeof bucket !== 'object') return {};
  return { ...bucket };
}

// Extrait une version semver (ex: "nginx:1.27.4" -> [1, 27, 4], "app:v2.3" -> [2, 3, 0])
function parseSemverFromRef(ref) {
  const s = String(ref || '');
  const tag = s.includes(':') && s.lastIndexOf(':') > s.lastIndexOf('/')
    ? s.slice(s.lastIndexOf(':') + 1).split('@')[0]
    : '';
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(tag);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
}

// Détermine si une mise à jour automatique doit être bloquée selon la politique d'épinglage.
function isAutoUpdateBlocked(name, check = null, nodeId = 'local') {
  const pin = getPin(name, nodeId);
  if (!pin) return null;
  if (pin.mode === 'ignore') return pin.note ? `ignoré (${pin.note})` : 'ignoré';
  const cur = parseSemverFromRef(check?.currentRef || check?.ref);
  const next = parseSemverFromRef(check?.latestRef || check?.newRef);
  if (!cur || !next) return null; // si pas de tag semver clair (ex: :latest), seul 'ignore' bloque
  if (pin.mode === 'minor' && next[0] > cur[0]) return `majeure bloquée (${cur.join('.')} → ${next.join('.')})`;
  if (pin.mode === 'patch' && (next[0] > cur[0] || next[1] > cur[1])) return `mineure/majeure bloquée (${cur.join('.')} → ${next.join('.')})`;
  return null;
}

module.exports = { VALID_MODES, getPin, setPin, listPins, parseSemverFromRef, isAutoUpdateBlocked };
