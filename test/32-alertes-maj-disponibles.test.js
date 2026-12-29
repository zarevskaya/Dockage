'use strict';
/* Alerte « mises à jour disponibles » (available) :
   - envoyée dès qu’une nouvelle image est détectée (local ou agent distant) ;
   - dédupliquée par digest distant : pas de doublon aux vérifications suivantes ni après une erreur réseau transitoire ;
   - renvoyée si un nouveau digest sort ou après mise à jour du conteneur. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-dispo-'));
process.env.DOCKER_SOCKET = path.join(dir, 'docker.sock');
process.env.DATA_DIR = path.join(dir, 'data');

const { createFakeDocker } = require('./fake-docker');
const registry = require('../src/registry');
const notify = require('../src/notify');
const checks = require('../src/checks');

const fake = createFakeDocker(process.env.DOCKER_SOCKET);
const sent = [];
const realAlert = notify.alert;
const realRemote = registry.remoteDigest;
const remoteDigests = new Map();

test.before(async () => {
  await fake.listen();
  notify.alert = async (event, msg) => { sent.push({ event, ...msg }); };
  registry.remoteDigest = async ref => {
    const v = remoteDigests.get(ref);
    if (v instanceof Error) throw v;
    if (!v) throw new Error('image absente du registre simulé');
    return v;
  };
});

test.after(async () => {
  notify.alert = realAlert;
  registry.remoteDigest = realRemote;
  await fake.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('local : alerte unique à la détection, dédupliquée aux cycles suivants, puis renvoyée sur nouveau digest', async () => {
  const dWeb1 = 'sha256:' + '1'.repeat(64);
  fake.addImage('nginx:latest', { digest: dWeb1 });
  fake.run('web', { Image: 'nginx:latest' });
  remoteDigests.set('nginx:latest', dWeb1);

  await checks.checkAll();
  assert.equal(sent.length, 0, 'à jour : aucune alerte');

  // Nouvelle image distante publiée
  remoteDigests.set('nginx:latest', 'sha256:' + 'a'.repeat(64));
  await checks.checkAll();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].event, 'available');
  assert.match(sent[0].title, /Mise à jour disponible : web/);
  assert.match(sent[0].message, /web \(nginx:latest\)/);

  // Vérification suivante avec le même digest : pas de doublon
  await checks.checkAll();
  assert.equal(sent.length, 1, 'même digest : pas de doublon');

  // Erreur transitoire de registre puis retour du même digest : pas de doublon
  remoteDigests.set('nginx:latest', new Error('timeout'));
  await checks.checkAll();
  remoteDigests.set('nginx:latest', 'sha256:' + 'a'.repeat(64));
  await checks.checkAll();
  assert.equal(sent.length, 1, 'après erreur transitoire : pas de doublon');

  // Nouveau digest encore plus récent : nouvelle alerte
  remoteDigests.set('nginx:latest', 'sha256:' + 'b'.repeat(64));
  await checks.checkAll();
  assert.equal(sent.length, 2);

  // Après mise à jour locale, un futur digest redéclenche l’alerte
  checks.markUpdated('web');
  remoteDigests.set('nginx:latest', 'sha256:' + 'b'.repeat(64));
  await checks.checkAll();
  assert.equal(sent.length, 3);
});

test('local + agent distant : regroupement multi-conteneurs et préfixe du serveur distant', async () => {
  sent.length = 0;
  const imgA = fake.addImage('app-a:latest');
  const imgB = fake.addImage('app-b:latest');
  fake.run('app-a', { Image: 'app-a:latest' });
  fake.run('app-b', { Image: 'app-b:latest' });
  remoteDigests.set('app-a:latest', 'sha256:' + 'c'.repeat(64));
  remoteDigests.set('app-b:latest', 'sha256:' + 'd'.repeat(64));

  await checks.checkAll();
  assert.equal(sent.length, 1);
  assert.match(sent[0].title, /^2 mises à jour disponibles$/);
  assert.match(sent[0].message, /app-a/);
  assert.match(sent[0].message, /app-b/);

  // Agent distant
  const remoteChecks = {
    plex: { state: 'update', ref: 'lscr.io/linuxserver/plex:latest', remote: 'sha256:' + 'e'.repeat(64) },
    redis: { state: 'uptodate', ref: 'redis:8' },
  };
  checks.notifyAvailable('agent1234567890ab', 'NAS-2', remoteChecks);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].event, 'available');
  assert.match(sent[1].title, /\[NAS-2\] Mise à jour disponible : plex/);

  // Même résultat distant : dédupliqué
  checks.notifyAvailable('agent1234567890ab', 'NAS-2', remoteChecks);
  assert.equal(sent.length, 2);

  // Nettoyage à la révocation de l’agent
  checks.clearNodeNotifications('agent1234567890ab');
  checks.notifyAvailable('agent1234567890ab', 'NAS-2', remoteChecks);
  assert.equal(sent.length, 3);
});
