'use strict';
/* Alerte « mises à jour automatiques » : un seul résumé quand toutes celles de la nuit sont finies (réussies et ratées).
   Les mises à jour lancées à la main n'y sont pas. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-nuit-'));
process.env.DOCKER_SOCKET = path.join(dir, 'docker.sock');
process.env.DATA_DIR = path.join(dir, 'data');
const { createFakeDocker } = require('./fake-docker');
const notify = require('../src/notify');
const jobs = require('../src/jobs');

const fake = createFakeDocker(process.env.DOCKER_SOCKET);
const timing = { poll: 10, grace: 50, healthMax: 300 };
const sent = [];
const realAlert = notify.alert;
test.before(async () => { await fake.listen(); notify.alert = async (event, msg) => { sent.push({ event, ...msg }); }; });
test.after(async () => { notify.alert = realAlert; await fake.close(); });

test('résumé unique après la dernière mise à jour automatique : réussies, ratées ; pas celles faites à la main', async () => {
  for (const n of ['web', 'api', 'base']) { fake.addImage(`${n}:latest`); fake.run(n, { Image: `${n}:latest` }); }
  fake.publish('web:latest');
  fake.publish('api:latest', { crash: true });   // la nouvelle version plante : retour en arrière
  fake.publish('base:latest');
  jobs.queueUpdate('web', { by: 'automatique', timing });
  jobs.queueUpdate('api', { by: 'automatique', timing });
  jobs.queueUpdate('base', { by: 'vous', timing });
  await jobs.idle();
  await new Promise(ok => setTimeout(ok, 100));
  const updates = sent.filter(s => s.event === 'updates');
  assert.equal(updates.length, 1, JSON.stringify(sent));
  assert.match(updates[0].title, /1 réussie, 1 ratée/);
  assert.match(updates[0].message, /web/);
  assert.match(updates[0].message, /api/);
  assert.doesNotMatch(updates[0].message, /base/);
});
