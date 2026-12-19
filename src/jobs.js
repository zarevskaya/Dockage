'use strict';
/* File des opérations longues (mises à jour locales). Une seule à la fois, dans l'ordre d'arrivée. */
const { createJobQueue } = require('./core');
const updater = require('./updater');
const checks = require('./checks');
const { record, db, save } = require('./store');
const notify = require('./notify');

/* Résumé des mises à jour automatiques (alerte « updates ») : envoyé une fois, quand plus aucune n'est prévue ni en cours. */
let night = [];
function nightDone(job, allJobs) {
  if (job.by !== 'automatique') return;
  night.push(job);
  if (allJobs.some(j => j.by === 'automatique' && (j.state === 'queued' || j.state === 'running'))) return;
  const done = night; night = [];
  const ok = done.filter(j => j.state === 'ok'), ko = done.filter(j => j.state === 'err');
  const lines = [...ok.map(j => `✓ ${j.name} : ${j.result}`), ...ko.map(j => `✗ ${j.name} : ${j.error}${j.rolledBack ? ' (ancienne version remise en place)' : ''}`)];
  notify.alert('updates', {
    title: `Mises à jour automatiques : ${ok.length} réussie${ok.length > 1 ? 's' : ''}, ${ko.length} ratée${ko.length > 1 ? 's' : ''}`,
    priority: ko.length ? 7 : 4,
    message: lines.join('\n') + (ko.length ? '\n\nDétails : page Mises à jour de Dockage.' : ''),
  });
}

/* Image remplacée par une mise à jour → nom du conteneur : la page Nettoyage peut dire « ancienne version de … ». */
function rememberReplaced(imageId, name) {
  db.replaced = Object.assign(Object.create(null), db.replaced || {}, { [imageId]: name });
  const keys = Object.keys(db.replaced);
  for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete db.replaced[k];
  save();
}

const queue = createJobQueue({
  runUpdate: (name, opts) => updater.update(name, opts),
  onOk: (job, r, { ip }) => {
    checks.markUpdated(job.name);
    if (r.changed && r.from) rememberReplaced(r.from, job.name);
    record(r.changed ? 'mise à jour' : 'mise à jour : déjà à jour', job.name, ip, 'ok');
  },
  onErr: (job, e, { ip }) => {
    record(`échec de mise à jour${e.rolledBack ? ' (ancien conteneur remis en place)' : ''}`, `${job.name} : ${e.message}`, ip, 'err');
  },
  onFinish: nightDone,
});

module.exports = queue;
