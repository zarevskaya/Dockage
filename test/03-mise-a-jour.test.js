'use strict';
// Mise à jour complète d'un conteneur sur un faux Docker : réussite, retour en arrière, cas refusés, conteneurs liés.
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-maj-'));
process.env.DOCKER_SOCKET = path.join(dir, 'docker.sock');
process.env.DATA_DIR = path.join(dir, 'data');
const { createFakeDocker, createFakeRegistry } = require('./fake-docker');
const updater = require('../src/updater');
const checks = require('../src/checks');

const fake = createFakeDocker(process.env.DOCKER_SOCKET);
const timing = { poll: 10, grace: 50, healthMax: 300 };
test.before(() => fake.listen());
test.after(() => fake.close());

function setupWeb() {
  fake.containers.clear(); fake.images.clear(); fake.remote.clear();
  fake.addImage('nginx:latest', { config: { Env: ['PATH=/usr/bin', 'NGINX_VERSION=1.26'], Volumes: { '/cache': {} } } });
  return fake.run('web', { Image: 'nginx:latest', Env: ['TZ=Europe/Paris'], HostConfig: { NetworkMode: 'site_default', RestartPolicy: { Name: 'unless-stopped' }, PortBindings: { '80/tcp': [{ HostPort: '8080' }] } },
    NetworkingConfig: { EndpointsConfig: { site_default: { Aliases: ['web'] }, proxy: { Aliases: ['web'] } } } });
}

test('mise à jour réussie : même nom, mêmes réglages, même volume, ancien conteneur supprimé', async () => {
  const old = setupWeb();
  const anon = old.Mounts.find(m => m.Destination === '/cache').Name;
  fake.publish('nginx:latest', { config: { Env: ['PATH=/usr/bin', 'NGINX_VERSION=1.27'], Volumes: { '/cache': {} } } });
  const steps = [];
  const r = await updater.update('web', { log: s => steps.push(s), timing });
  assert.equal(r.changed, true);
  const now = fake.findContainer('web');
  assert.notEqual(now.Id, old.Id);
  assert.equal(fake.containers.has(old.Id), false, 'ancien conteneur supprimé');
  assert.equal(now.State.Running, true);
  assert.ok(now.Config.Env.includes('NGINX_VERSION=1.27'), 'variable de la nouvelle image');
  assert.ok(now.Config.Env.includes('TZ=Europe/Paris'), 'variable du conteneur gardée');
  assert.deepEqual(now.HostConfig.PortBindings, { '80/tcp': [{ HostPort: '8080' }] });
  assert.equal(now.Mounts.find(m => m.Destination === '/cache').Name, anon, 'même volume anonyme');
  assert.deepEqual(Object.keys(now.NetworkSettings.Networks).sort(), ['proxy', 'site_default']);
  assert.ok(steps.some(s => /Téléchargement/.test(s)));
});

test('déjà à jour : rien n’est recréé', async () => {
  const old = setupWeb();
  const img = fake.findImage('nginx:latest');
  fake.remote.set('nginx:latest', { digest: img.RepoDigests[0].split('@')[1], config: img.Config });
  const r = await updater.update('web', { timing });
  assert.equal(r.changed, false);
  assert.equal(fake.findContainer('web').Id, old.Id);
});

test('le nouveau conteneur plante : l’ancien est remis en place et redémarré', async () => {
  const old = setupWeb();
  fake.publish('nginx:latest', { crash: true });
  await assert.rejects(updater.update('web', { timing }), e => {
    assert.match(e.message, /arrêté \(code de sortie 1\)/);
    assert.equal(e.rolledBack, true);
    assert.ok(e.logs.some(l => /erreur fatale/.test(l)), 'les dernières lignes du journal expliquent l’échec');
    return true;
  });
  const now = fake.findContainer('web');
  assert.equal(now.Id, old.Id, 'c’est bien l’ancien conteneur');
  assert.equal(now.State.Running, true);
  assert.equal(fake.containers.size, 1, 'le conteneur raté est supprimé');
});

test('un reste « -dockage-ancien » bloque la mise à jour sans rien toucher', async () => {
  const old = setupWeb();
  fake.run('web-dockage-ancien', { Image: 'nginx:latest' });
  fake.publish('nginx:latest');
  await assert.rejects(updater.update('web', { timing }), /existe déjà/);
  assert.equal(fake.findContainer('web').Id, old.Id);
  assert.equal(fake.findContainer('web').State.Running, true);
});

test('cas refusés : Dockage lui-même, conteneur --rm', async () => {
  setupWeb();
  fake.run('dockage', { Image: 'nginx:latest', Labels: { 'dockage.self': 'true' } });
  fake.run('jetable', { Image: 'nginx:latest', HostConfig: { AutoRemove: true } });
  await assert.rejects(updater.update('dockage', { timing }), /Dockage lui-même/);
  await assert.rejects(updater.update('jetable', { timing }), /--rm/);
});

test('un conteneur qui passe par le réseau d’un autre (VPN) est rebranché sur le nouveau', async () => {
  fake.containers.clear(); fake.images.clear(); fake.remote.clear();
  fake.addImage('vpn:latest'); fake.addImage('torrent:latest');
  const vpn = fake.run('vpn', { Image: 'vpn:latest' });
  fake.run('torrent', { Image: 'torrent:latest', HostConfig: { NetworkMode: `container:${vpn.Id}` } });
  fake.publish('vpn:latest');
  const r = await updater.update('vpn', { timing });
  const t = fake.findContainer('torrent');
  assert.equal(t.HostConfig.NetworkMode, `container:${r.newId}`);
  assert.equal(t.State.Running, true);
});

test('recherche des mises à jour : à jour, nouvelle version, image locale, image privée', async () => {
  fake.containers.clear(); fake.images.clear(); fake.remote.clear();
  const reg = createFakeRegistry();
  const host = await reg.listen();
  try {
    fake.addImage(`${host}/a:1`, { digest: 'sha256:aaa' });
    fake.addImage(`${host}/b:1`, { digest: 'sha256:bbb' });
    fake.addImage('maison:latest', { local: true });
    fake.addImage(`${host}/c:1`, { digest: 'sha256:ccc' });
    reg.tags.set('a:1', 'sha256:aaa');
    reg.tags.set('b:1', 'sha256:nouveau');
    for (const [n, i] of [['a', `${host}/a:1`], ['b', `${host}/b:1`], ['maison', 'maison:latest'], ['c', `${host}/c:1`]]) fake.run(n, { Image: i });
    const all = await checks.checkAll();
    assert.equal(all.a.state, 'uptodate');
    assert.equal(all.b.state, 'update');
    assert.equal(all.maison.state, 'local');
    assert.equal(all.c.state, 'error');
    assert.match(all.c.error, /introuvable/);
  } finally { await reg.close(); }
});

test('progression : pullTracker et update() émettent un pourcentage croissant de 5 à 100 %', async () => {
  const seen = [];
  const track = updater.pullTracker((pct, phase) => seen.push([pct, phase]));
  track({ id: 'l1', status: 'Downloading', progressDetail: { current: 50, total: 100 } });
  track({ id: 'l2', status: 'Already exists' });
  track({ id: 'l1', status: 'Extracting', progressDetail: { current: 100, total: 100 } });
  track({ id: 'l1', status: 'Pull complete' });
  assert.ok(seen.length >= 3);
  assert.ok(seen[0][0] >= 8 && seen.at(-1)[0] === 68);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i][0] >= seen[i - 1][0], 'progression monotone');

  fake.containers.clear(); fake.images.clear(); fake.remote.clear();
  fake.addImage('app:1');
  fake.run('app', { Image: 'app:1' });
  fake.publish('app:1');
  const pcts = [];
  await updater.update('app', { timing, progress: p => pcts.push(p) });
  assert.equal(pcts[0], 5);
  assert.equal(pcts.at(-1), 100);
});
