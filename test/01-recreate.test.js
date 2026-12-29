'use strict';
// Calcul de la configuration d'un conteneur recréé : ce qui vient de l'image est retiré, les données sont gardées.
const test = require('node:test'), assert = require('node:assert');
const { createConfig, health } = require('../src/recreate');

const ID = 'a'.repeat(12) + 'b'.repeat(52);
const oldImage = { Config: { Env: ['PATH=/usr/bin', 'VERSION=1.0'], Cmd: ['serve'], Labels: { 'org.opencontainers.image.version': '1.0' },
  ExposedPorts: { '80/tcp': {} }, Volumes: { '/data': {} }, WorkingDir: '/app' } };
const info = () => ({
  Id: ID, Name: '/web', Image: 'sha256:old',
  Config: { Hostname: ID.slice(0, 12), Image: 'nginx:latest', Env: ['PATH=/usr/bin', 'VERSION=1.0', 'TZ=Europe/Paris'], Cmd: ['serve'],
    Labels: { 'org.opencontainers.image.version': '1.0', 'com.docker.compose.project': 'site' }, ExposedPorts: { '80/tcp': {} },
    Volumes: { '/data': {} }, WorkingDir: '/app' },
  HostConfig: { NetworkMode: 'site_default', Binds: ['/srv/site:/usr/share/nginx/html:ro'], RestartPolicy: { Name: 'unless-stopped' },
    PortBindings: { '80/tcp': [{ HostIp: '', HostPort: '8080' }] } },
  Mounts: [{ Type: 'bind', Source: '/srv/site', Destination: '/usr/share/nginx/html', RW: false },
    { Type: 'volume', Name: 'f00dcafe', Destination: '/data', RW: true }],
  NetworkSettings: { Networks: {
    site_default: { NetworkID: 'n1', Aliases: ['web', ID.slice(0, 12)], IPAMConfig: null },
    proxy: { NetworkID: 'n2', Aliases: ['web'], IPAMConfig: { IPv4Address: '172.30.0.5' } } } },
  State: { Running: true },
});

test('ce qui vient de l’ancienne image est retiré, les réglages du conteneur sont gardés', () => {
  const { name, body } = createConfig(info(), oldImage);
  assert.equal(name, 'web');
  assert.deepEqual(body.Env, ['TZ=Europe/Paris']);
  assert.equal(body.Cmd, undefined);
  assert.equal(body.WorkingDir, undefined);
  assert.deepEqual(body.Labels, { 'com.docker.compose.project': 'site' });
  assert.equal(body.ExposedPorts, undefined);
  assert.equal(body.Hostname, undefined, 'le nom d’hôte automatique (identifiant court) n’est pas recopié');
  assert.equal(body.Image, 'nginx:latest');
  assert.deepEqual(body.HostConfig.RestartPolicy, { Name: 'unless-stopped' });
  assert.deepEqual(body.HostConfig.PortBindings, { '80/tcp': [{ HostIp: '', HostPort: '8080' }] });
});

test('le volume anonyme de l’ancien conteneur est rebranché (pas de données « perdues »)', () => {
  const { body } = createConfig(info(), oldImage);
  assert.deepEqual(body.HostConfig.Binds, ['/srv/site:/usr/share/nginx/html:ro', 'f00dcafe:/data']);
});

test('réseaux : le principal à la création (sans l’alias automatique), les autres ensuite avec leur IP fixe', () => {
  const { body, networks } = createConfig(info(), oldImage);
  assert.deepEqual(body.NetworkingConfig, { EndpointsConfig: { site_default: { Aliases: ['web'] } } });
  assert.deepEqual(networks, [{ name: 'proxy', endpoint: { Aliases: ['web'], IPAMConfig: { IPv4Address: '172.30.0.5' } } }]);
});

test('un nom d’hôte choisi par l’utilisateur est gardé', () => {
  const i = info(); i.Config.Hostname = 'monserveur';
  assert.equal(createConfig(i, oldImage).body.Hostname, 'monserveur');
});

test('réseau partagé avec un autre conteneur (VPN) : ni ports, ni nom d’hôte, ni réseau propre', () => {
  const i = info(); i.HostConfig.NetworkMode = 'container:' + 'c'.repeat(64); i.NetworkSettings.Networks = {};
  const { body, networks } = createConfig(i, oldImage, { networkMode: 'container:' + 'd'.repeat(64) });
  assert.equal(body.HostConfig.NetworkMode, 'container:' + 'd'.repeat(64));
  assert.equal(body.HostConfig.PortBindings, undefined);
  assert.equal(body.Hostname, undefined);
  assert.equal(body.NetworkingConfig, undefined);
  assert.deepEqual(networks, []);
});

test('image d’origine disparue : la configuration reste complète', () => {
  const { body } = createConfig(info(), null);
  assert.deepEqual(body.Env, ['PATH=/usr/bin', 'VERSION=1.0', 'TZ=Europe/Paris']);
  assert.deepEqual(body.Cmd, ['serve']);
});

test('vérification du démarrage', () => {
  const t0 = 1000;
  assert.equal(health({ State: { Running: true } }, t0, t0 + 1000), 'wait');
  assert.equal(health({ State: { Running: true } }, t0, t0 + 9000), 'ok');
  assert.match(health({ State: { Running: false, ExitCode: 1 } }, t0, t0 + 500), /arrêté \(code de sortie 1\)/);
  assert.equal(health({ State: { Running: true, Health: { Status: 'starting' } } }, t0, t0 + 20000), 'wait');
  assert.equal(health({ State: { Running: true, Health: { Status: 'healthy' } } }, t0, t0 + 100), 'ok');
  assert.match(health({ State: { Running: true, Health: { Status: 'unhealthy' } } }, t0, t0 + 100), /mauvaise santé/);
  assert.match(health({ State: { Running: true, Restarting: true, ExitCode: 2 } }, t0, t0 + 9000), /boucle/);
});
