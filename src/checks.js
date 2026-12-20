'use strict';
/* Recherche des mises à jour sur le serveur local : délègue au cœur partagé (core.js) et persiste dans db.checks. */
const { checkOne, createCheckRunner, SELF_LABEL } = require('./core');
const { db, save } = require('./store');
const notify = require('./notify');

db.checks = Object.assign(Object.create(null), db.checks || {});
db.notifiedUpdates = Object.assign(Object.create(null), db.notifiedUpdates || {});
let lastRun = db.lastCheck || 0;

/* Alerte « available » : envoie un résumé dès que de nouvelles mises à jour sont détectées (local ou agent distant),
   avec déduplication par digest distant pour ne pas renvoyer la même alerte à chaque vérification périodique. */
function notifyAvailable(nodeId, nodeLabel, checksMap) {
  if (!checksMap || typeof checksMap !== 'object') return [];
  db.notifiedUpdates = Object.assign(Object.create(null), db.notifiedUpdates || {});
  const prefix = `${nodeId}:`;
  const newlyAvailable = [];
  let dirty = false;

  for (const [name, c] of Object.entries(checksMap)) {
    if (!c || c.state !== 'update') continue;
    const key = prefix + name;
    const sig = String(c.remote || c.pending || c.ref || 'update');
    if (db.notifiedUpdates[key] !== sig) {
      db.notifiedUpdates[key] = sig;
      newlyAvailable.push({ name, ref: c.ref || '' });
      dirty = true;
    }
  }

  for (const key of Object.keys(db.notifiedUpdates)) {
    if (!key.startsWith(prefix)) continue;
    const name = key.slice(prefix.length);
    const cur = checksMap[name];
    // En cas d'erreur transitoire de registre, on garde la mémoire pour éviter un doublon au cycle suivant.
    if (!cur || (cur.state !== 'update' && cur.state !== 'error')) {
      delete db.notifiedUpdates[key];
      dirty = true;
    }
  }

  if (dirty) save();
  if (!newlyAvailable.length) return [];

  newlyAvailable.sort((a, b) => a.name.localeCompare(b.name));
  const tag = nodeId === 'local' ? '' : `[${nodeLabel || nodeId}] `;
  const title = newlyAvailable.length === 1
    ? `${tag}Mise à jour disponible : ${newlyAvailable[0].name}`
    : `${tag}${newlyAvailable.length} mises à jour disponibles`;
  const lines = newlyAvailable.map(u => `• ${u.name}${u.ref ? ` (${u.ref})` : ''}`);
  void notify.alert('available', {
    title,
    priority: 4,
    message: lines.join('\n') + '\n\nOuvrez la page Mises à jour de Dockage pour les installer.',
  });
  return newlyAvailable;
}

const runner = createCheckRunner({
  getChecks: () => db.checks,
  setCheck: (name, r) => { db.checks[name] = r; },
  deleteCheck: name => { delete db.checks[name]; },
  selfLabels: [SELF_LABEL],
  onDone: ts => {
    lastRun = db.lastCheck = ts;
    save();
    notifyAvailable('local', 'Local', db.checks);
    return db.checks;
  },
});

function markUpdated(name) {
  const c = db.checks[name];
  const key = 'local:' + name;
  let dirty = false;
  if (c) { c.state = 'uptodate'; c.at = Date.now(); dirty = true; }
  if (db.notifiedUpdates && key in db.notifiedUpdates) { delete db.notifiedUpdates[key]; dirty = true; }
  if (dirty) save();
}

function clearNodeNotifications(nodeId) {
  if (!db.notifiedUpdates) return;
  const prefix = `${nodeId}:`;
  let dirty = false;
  for (const key of Object.keys(db.notifiedUpdates)) {
    if (key.startsWith(prefix)) { delete db.notifiedUpdates[key]; dirty = true; }
  }
  if (dirty) save();
}

module.exports = {
  checkOne,
  checkAll: runner.checkAll,
  markUpdated,
  notifyAvailable,
  clearNodeNotifications,
  status: () => ({ checks: db.checks, lastRun, running: runner.isRunning(), progress: runner.progress() }),
};
