'use strict';
/* Audit 2, point 1 : avec DOMAIN, si le reverse proxy n'est pas reconnu (TRUST_PROXY), tous les visiteurs semblent venir de
   lui : n'importe qui peut alors faire bloquer l'adresse du proxy, donc vous. Dockage doit le détecter et dire quoi mettre
   dans .env. Seulement lors d'une connexion RÉUSSIE : sinon un intrus pourrait se faire passer pour le proxy et se faire
   recommander. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-proxy-'));
const sock = path.join(dir, 'docker.sock');
const fake = createFakeDocker(sock);
const PORT = 4080 + Math.floor(Math.random() * 9);
const DOMAIN = 'dockage.example.com';
const PW = 'unmotdepasselong';
let proc, code = '', out = '', cookie = '';

// http.request (et non fetch) : il faut pouvoir donner l'en-tête Host, comme le ferait le reverse proxy.
function req(method, url, body, headers = {}) {
  return new Promise((ok, ko) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: url, headers: {
      Host: DOMAIN, Origin: `https://${DOMAIN}`, ...(data && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }), ...headers } }, res => {
      let txt = ''; res.on('data', d => txt += d); res.on('end', () => {
        const sc = res.headers['set-cookie']?.[0]; if (sc && !sc.includes('Max-Age=0')) cookie = sc.split(';')[0];
        let json = null; try { json = JSON.parse(txt); } catch {}
        ok({ status: res.statusCode, data: json });
      });
    });
    r.on('error', ko); if (data) r.write(data); r.end();
  });
}
const proxyInfo = async () => (await req('GET', '/api/overview')).data.proxy;
const login = (password, headers) => { cookie = ''; return req('POST', '/api/login', { username: 'admin', password }, headers); };

test.before(async () => {
  await fake.listen();
  // 10.99.0.0/16 est reconnu comme proxy ; 127.0.0.1 (d'où viennent les requêtes du test) ne l'est pas.
  proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: path.join(dir, 'data'), LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN, TRUST_PROXY: '10.99.0.0/16' } });
  await new Promise((ok, ko) => {
    const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
    proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
    proc.stderr.on('data', d => { out += d; });
  });
  const s = await req('POST', '/api/setup', { code, username: 'admin', password: PW });
  assert.equal(s.status, 200, JSON.stringify(s.data));
});
test.after(async () => { proc?.kill(); await fake.close(); });

test('accès direct par le nom de domaine, sans proxy : aucune alerte', async () => {
  assert.equal((await login(PW)).status, 200);
  assert.strictEqual(await proxyInfo(), null);
});

test('un intrus qui se fait passer pour un proxy, sans le mot de passe : aucune alerte, rien ne lui est recommandé', async () => {
  assert.equal((await login('mauvaismotdepasse', { 'X-Forwarded-For': '203.0.113.9' })).status, 401);
  assert.equal((await login(PW)).status, 200);
  assert.strictEqual(await proxyInfo(), null);
  assert.doesNotMatch(out, /TRUST_PROXY=/);
});

test('connexion réussie à travers un proxy non reconnu : alerte avec la ligne exacte à mettre dans .env', async () => {
  assert.equal((await login(PW, { 'X-Forwarded-For': '203.0.113.7', 'X-Forwarded-Proto': 'https' })).status, 200);
  const p = await proxyInfo();
  assert.equal(p?.ip, '127.0.0.1');
  assert.equal(p?.line, 'TRUST_PROXY=127.0.0.1');
  await new Promise(ok => setTimeout(ok, 100));
  assert.match(out, /TRUST_PROXY=127\.0\.0\.1/, 'aussi dans les journaux du conteneur');
  const log = (await req('GET', '/api/log')).data;
  assert.ok(log.some(e => /proxy non reconnu/.test(e.action)), 'noté dans le journal d’activité');
});

test('adresse du proxy bloquée : le message « trop d’essais » met sur la piste de TRUST_PROXY (sans recommander d’adresse)', async () => {
  let r;
  for (let i = 0; i < 7; i++) r = await login('mauvaismotdepasse', { 'X-Forwarded-For': `198.51.100.${i + 1}` });
  assert.equal(r.status, 429);
  assert.match(r.data.error, /TRUST_PROXY/);
  assert.doesNotMatch(r.data.error, /\d+\.\d+\.\d+\.\d+/, 'aucune adresse proposée');
});
