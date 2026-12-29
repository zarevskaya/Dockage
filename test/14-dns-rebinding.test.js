'use strict';
/* Audit 2, point 4 : sans DOMAIN, un site piégé peut faire pointer son propre nom vers l'IP du NAS (« DNS rebinding ») et
   parler à Dockage depuis votre navigateur. Parade : n'accepter que les adresses IP, localhost, les noms locaux (sans point,
   ou en .local, .lan, .home, .internal, .home.arpa, .localdomain) et ceux de ALLOWED_HOSTS. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');
const { checkHosts } = require('../src/envcheck');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-rebinding-'));
const sock = path.join(dir, 'docker.sock');
const fake = createFakeDocker(sock);
const PORT = 4130 + Math.floor(Math.random() * 9);
let proc;

const get = (host, url = '/', method = 'GET') => new Promise((ok, ko) => {
  const r = http.request({ host: '127.0.0.1', port: PORT, path: url, method, headers: { Host: host, ...(method === 'POST' && { Origin: `http://${host}`, 'Content-Type': 'application/json' }) } }, res => {
    let t = ''; res.on('data', d => t += d); res.on('end', () => ok({ status: res.statusCode, body: t, type: res.headers['content-type'] || '' }));
  });
  r.on('error', ko); if (method === 'POST') r.write('{}'); r.end();
});

test.before(async () => {
  await fake.listen();
  proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: path.join(dir, 'data'), LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '', ALLOWED_HOSTS: 'nas.mondomaine.fr' } });
  let out = '';
  await new Promise((ok, ko) => {
    const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
    proc.stdout.on('data', d => { out += d; if (/joignable/.test(out)) { clearTimeout(t); ok(); } });
    proc.stderr.on('data', d => { out += d; });
  });
});
test.after(async () => { proc?.kill(); await fake.close(); });

test('adresses IP, localhost, noms locaux et ALLOWED_HOSTS : acceptés', async () => {
  for (const h of [`127.0.0.1:${PORT}`, '192.168.1.20:3088', '192.168.1.20', '[::1]:3088', '[fd00::20]:3088', 'localhost:3088',
    'nas:3088', 'openmediavault', 'nas.local:3088', 'nas.lan', 'nas.home', 'nas.home.arpa', 'nas.internal', 'nas.localdomain',
    'NAS.LAN:3088', 'nas.mondomaine.fr:3088', 'nas.mondomaine.fr']) {
    const r = await get(h, '/api/status');
    assert.equal(r.status, 200, `${h} devrait être accepté`);
  }
});

test('noms publics (sites piégés) : refusés, page et API', async () => {
  for (const h of ['evil.example.com', 'evil.example.com:3088', '192.168.1.20.nip.io:3088', 'nas.lan.evil.com', 'autre.mondomaine.fr',
    'xn--nas-xyz.com', '1.2.3.4.evil.net', 'nas.lan:3088@evil.com']) {
    assert.equal((await get(h, '/api/status')).status, 421, `${h} : API refusée`);
    assert.equal((await get(h, '/api/login', 'POST')).status, 421, `${h} : connexion refusée`);
    const page = await get(h, '/');
    assert.equal(page.status, 421, `${h} : page refusée`);
    assert.match(page.body, /ALLOWED_HOSTS/, 'la page explique quoi faire si c’est bien vous');
    assert.equal((await get(h, '/app.js')).status, 421, `${h} : fichiers de l’interface refusés`);
  }
});

test('le contrôle de santé de Docker marche toujours', async () => {
  assert.equal((await get('evil.example.com', '/healthz')).status, 200);
});

test('ALLOWED_HOSTS mal écrit : erreur claire au démarrage', () => {
  assert.equal(checkHosts('').error, undefined);
  assert.deepEqual(checkHosts(' NAS.MonDomaine.fr, autre.lan ').value, ['nas.mondomaine.fr', 'autre.lan']);
  assert.match(checkHosts('http://nas.fr/').error || '', /ALLOWED_HOSTS/);
  assert.match(checkHosts('nas mon domaine!').error || '', /ALLOWED_HOSTS/);
});

test('nom piégé contenant du HTML : réaffiché sans danger sur la page de refus', async () => {
  const page = await get('<img src=x onerror=alert(1)>.evil.com');
  assert.equal(page.status, 421);
  assert.doesNotMatch(page.body, /<img/);
  assert.match(page.body, /&#60;img/);
});
