'use strict';
/* Point 6 : délai de prudence des mises à jour automatiques (AUTO_UPDATE_DELAY, en jours ; 0 = aucun).
   Une nouvelle version n'est installée la nuit qu'après N jours depuis que Dockage l'a vue pour la première fois :
   une image piégée est en général repérée et retirée avant. Si la version change entre-temps, le compte repart de zéro. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-delai-'));
process.env.DOCKER_SOCKET = path.join(dir, 'docker.sock');
process.env.DATA_DIR = path.join(dir, 'data');
process.env.AUTO_UPDATE_DELAY = '2';
const { createFakeDocker, createFakeRegistry } = require('./fake-docker');
const { checkInt } = require('../src/envcheck');
const config = require('../src/config');
const scheduler = require('../src/scheduler');
const jobs = require('../src/jobs');
const { db } = require('../src/store');
const settings = require('../src/settings');

const fake = createFakeDocker(process.env.DOCKER_SOCKET);
const reg = createFakeRegistry();
let host, queued = [];
const realQueue = jobs.queueUpdate;
test.before(async () => { await fake.listen(); host = await reg.listen(); jobs.queueUpdate = name => queued.push(name); });
test.after(async () => { jobs.queueUpdate = realQueue; await reg.close(); await fake.close(); });
const DAY = 86400e3;

test('réglage lu dans .env : 2 jours ici ; 0 à 30 accepté', () => {
  assert.equal(config.AUTO_UPDATE_DELAY, 2);
  assert.equal(checkInt('0', 'AUTO_UPDATE_DELAY', 0, 30).value, 0);
  assert.ok(checkInt('45', 'AUTO_UPDATE_DELAY', 0, 30).error);
});

test('nouvelle version : attend le délai, puis est installée la nuit ; republiée entre-temps : le compte repart', async () => {
  fake.addImage(`${host}/app:1`, { digest: 'sha256:ancienne' });
  fake.run('app', { Image: `${host}/app:1` });
  db.auto.app = true;
  reg.tags.set('app:1', 'sha256:nouvelle');

  await scheduler.nightly();
  assert.deepEqual(queued, [], 'vue aujourd’hui : pas encore');
  assert.ok(db.checks.app.seenAt > Date.now() - 5000, 'date de première vue notée');

  db.checks.app.seenAt = Date.now() - 1 * DAY;
  await scheduler.nightly();
  assert.deepEqual(queued, [], '1 jour : pas encore');

  db.checks.app.seenAt = Date.now() - 2 * DAY - 1000;
  await scheduler.nightly();
  assert.deepEqual(queued, ['app'], '2 jours : installée');

  queued = [];
  reg.tags.set('app:1', 'sha256:republiee');   // l'éditeur a remplacé la version (par exemple, retiré une image piégée)
  await scheduler.nightly();
  assert.deepEqual(queued, [], 'nouvelle version vue : le délai repart de zéro');
  assert.ok(db.checks.app.seenAt > Date.now() - 5000);
});

test('panne passagère du registre : le compte du délai continue (il ne repart pas de zéro)', async () => {
  queued = [];
  db.checks.app.seenAt = Date.now() - 1.5 * DAY;
  const seen = db.checks.app.seenAt;
  reg.tags.delete('app:1');                     // le registre ne répond plus correctement
  await scheduler.nightly();
  assert.equal(db.checks.app.state, 'error');
  reg.tags.set('app:1', 'sha256:republiee');     // de retour, même version qu'avant
  await scheduler.nightly();
  assert.equal(db.checks.app.state, 'update');
  assert.equal(db.checks.app.seenAt, seen, 'date de première vue gardée');
});

test('délai changé dans l’interface : appliqué dès la nuit suivante, sans redémarrer', async () => {
  queued = [];
  settings.set({ checkHours: 6, autoTime: '04:00', autoDelay: 0 });
  try {
    await scheduler.nightly();
    assert.deepEqual(queued, ['app'], 'délai 0 : installée tout de suite');
  } finally { settings.reset(); }
});

test('horaires changés dans l’interface : les minuteries sont recalées tout de suite', () => {
  scheduler.start();
  try {
    settings.set({ checkHours: 1, autoTime: '05:15', autoDelay: 2 });
    const n = scheduler.next();
    assert.ok(Math.abs(n.check - (Date.now() + 36e5)) < 5000, 'prochaine recherche dans 1 h');
    const night = new Date(n.night);
    assert.equal(night.getHours(), 5); assert.equal(night.getMinutes(), 15);
  } finally { scheduler.stop(); settings.reset(); }
});

test('règle du délai : 0 = immédiat ; date inconnue = on attend', () => {
  const now = Date.now();
  assert.equal(scheduler.ripe({ state: 'update', seenAt: now }, 0, now), true);
  assert.equal(scheduler.ripe({ state: 'update', seenAt: now - 3 * DAY }, 2, now), true);
  assert.equal(scheduler.ripe({ state: 'update', seenAt: now - DAY }, 2, now), false);
  assert.equal(scheduler.ripe({ state: 'update' }, 2, now), false);
  assert.equal(scheduler.ripe({ state: 'update' }, 0, now), true);
  assert.equal(scheduler.ripe({ state: 'uptodate', seenAt: 0 }, 0, now), false);
});
