'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');

// Environnement de test isolé
const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-feat-test-'));
process.env.DATA_DIR = tmpData;
process.env.NO_SCHEDULER = '1';

const pins = require('../src/pins');
const { convertDockerRun } = require('../src/docker-run');
const tokens = require('../src/tokens');
const webhooks = require('../src/webhooks');
const events = require('../src/events');

test('pins : set, get, semver minor/patch/ignore', () => {
  assert.equal(pins.getPin('nginx', 'local'), null);
  pins.setPin('nginx', { mode: 'ignore', note: 'critique' }, 'local');
  assert.equal(pins.getPin('nginx', 'local').mode, 'ignore');
  assert.match(pins.isAutoUpdateBlocked('nginx', { ref: 'nginx:1.25.0', latestRef: 'nginx:1.26.0' }, 'local'), /ignoré/);

  pins.setPin('app', { mode: 'minor' }, 'agent1');
  assert.match(pins.isAutoUpdateBlocked('app', { ref: 'app:1.2.3', latestRef: 'app:2.0.0' }, 'agent1'), /majeure bloquée/);
  assert.equal(pins.isAutoUpdateBlocked('app', { ref: 'app:1.2.3', latestRef: 'app:1.3.0' }, 'agent1'), null);

  pins.setPin('db', { mode: 'patch' }, 'local');
  assert.match(pins.isAutoUpdateBlocked('db', { ref: 'postgres:16.2.1', latestRef: 'postgres:16.3.0' }, 'local'), /mineure\/majeure bloquée/);
  assert.equal(pins.isAutoUpdateBlocked('db', { ref: 'postgres:16.2.1', latestRef: 'postgres:16.2.2' }, 'local'), null);

  pins.setPin('nginx', { mode: null }, 'local');
  assert.equal(pins.getPin('nginx', 'local'), null);
});

test('docker-run : convertit une commande complète en YAML Compose', () => {
  const res = convertDockerRun('docker run -d --name mon-nginx -p 8080:80 -v /srv/html:/usr/share/nginx/html -e TZ=Europe/Paris --restart unless-stopped nginx:1.27');
  assert.equal(res.project, 'mon-nginx');
  assert.match(res.yaml, /image:\s*nginx:1\.27/);
  assert.match(res.yaml, /8080:80/);
  assert.match(res.yaml, /TZ=Europe\/Paris/);
  assert.match(res.yaml, /unless-stopped/);
});

test('tokens : création, vérification timing-safe et révocation', () => {
  const { token, meta } = tokens.create({ name: 'Home Assistant', expiresInDays: 30 });
  assert.ok(token.startsWith('dk_'));
  const ok = tokens.verifyRequest({ headers: { authorization: `Bearer ${token}` } });
  assert.equal(ok.name, 'Home Assistant');
  assert.equal(tokens.verifyRequest({ headers: { authorization: 'Bearer dk_invalide_000000000000000000' } }), null);
  assert.equal(tokens.revoke(meta.id), true);
  assert.equal(tokens.verifyRequest({ headers: { authorization: `Bearer ${token}` } }), null);
});

test('webhooks : création, vérification secret et suppression', () => {
  const { secret, hook } = webhooks.create({ name: 'CI Deploy', project: 'web', action: 'update' });
  assert.equal(webhooks.findAndVerify(hook.id, 'bad-secret'), null);
  const verified = webhooks.findAndVerify(hook.id, secret);
  assert.equal(verified.project, 'web');
  webhooks.markTriggered(hook.id);
  assert.equal(webhooks.list().find(w => w.id === hook.id).triggerCount, 1);
  assert.equal(webhooks.remove(hook.id), true);
});

test('events : capture des événements conteneurs et nettoyage', () => {
  events.handleDockerEvent({
    Type: 'container',
    Action: 'oom',
    Actor: { ID: 'abcdef1234567890', Attributes: { name: 'heavy-app', image: 'test:1' } },
    time: Math.floor(Date.now() / 1000),
  });
  const list = events.list(10);
  assert.ok(list.some(e => e.action === 'oom' && e.container === 'heavy-app'));
});

test.after(() => {
  fs.rmSync(tmpData, { recursive: true, force: true });
});
