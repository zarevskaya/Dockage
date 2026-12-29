'use strict';
/* Alertes envoyées aux bons moments : connexion depuis un nouvel appareil, adresse bloquée (une alerte par quart d'heure
   au plus : pas d'inondation), mise à jour interrompue trouvée au démarrage. Rien de secret dans les messages. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');
const { certificat, fauxGotify } = require('./fake-notify');

const PW = 'unmotdepasselong', TOKEN = 'JetonGotify_Secret42';
const KEY = 'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-evenements-'));
const sock = path.join(dir, 'docker.sock'), DATA = path.join(dir, 'data');
const fake = createFakeDocker(sock);
const PORT = 4200 + Math.floor(Math.random() * 20);
const base = `http://127.0.0.1:${PORT}`;
let proc, cert, gotify, cookie = '', device = '';
const wait = ms => new Promise(ok => setTimeout(ok, ms));

async function start() {
  proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: DATA, LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '1',
      NODE_EXTRA_CA_CERTS: cert.cert, SECRET_KEY: KEY } });
  let out = '', code = '';
  await new Promise((ok, ko) => {
    const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
    proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (/joignable/.test(out)) { clearTimeout(t); ok(); } });
  });
  return code;
}
async function stop() { proc.kill(); await new Promise(ok => proc.once('exit', ok)); }
// Requête depuis une adresse donnée (X-Forwarded-For, TRUST_PROXY=1) ; jar : cookies du « navigateur ».
async function req(method, url, body, { ip = '10.0.0.1', jar = null, ua } = {}) {
  const c = jar ? Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') : cookie;
  const r = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', 'X-Forwarded-For': ip, ...(ua && { 'User-Agent': ua }), ...(c && { Cookie: c }) }, body: body && JSON.stringify(body) });
  for (const sc of r.headers.getSetCookie()) { const [kv] = sc.split(';'); const i = kv.indexOf('='); if (jar) jar[kv.slice(0, i)] = kv.slice(i + 1); else if (kv.startsWith('dsid=')) cookie = kv; }
  return { status: r.status, data: await r.json().catch(() => null) };
}
const titles = () => gotify.requests.map(r => r.body.title);
const settings = events => req('PUT', '/api/notify', { current: PW, gotify: { enabled: true, url: `https://localhost:${gotify.address().port}`, token: TOKEN },
  email: { enabled: false }, events: { login: true, blocked: true, updates: true, interrupted: true, ...events } });

test.before(async () => {
  cert = certificat(); gotify = await fauxGotify({ tls: cert });
  await fake.listen();
  const code = await start();
  assert.equal((await req('POST', '/api/setup', { code, username: 'admin', password: PW })).status, 200);
  assert.equal((await settings()).status, 200);
});
test.after(async () => { await stop().catch(() => {}); await fake.close(); gotify.close(); fs.rmSync(cert.dir, { recursive: true, force: true }); });

test('connexion depuis un nouvel appareil : une alerte (adresse, navigateur abrégé) ; le même appareil ensuite : rien', async () => {
  const before = gotify.requests.length, browser = {};
  assert.equal((await req('POST', '/api/login', { username: 'admin', password: PW }, { ip: '10.1.0.1', jar: browser, ua: 'Navigateur/1.0 ' + 'x'.repeat(500) })).status, 200);
  await wait(500);
  const sent = gotify.requests.slice(before);
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.title, /Nouvelle connexion/);
  assert.match(sent[0].body.message, /10\.1\.0\.1/);
  assert.match(sent[0].body.message, /Navigateur\/1\.0/);
  assert.ok(sent[0].body.message.length < 600, 'navigateur abrégé');
  assert.ok(!sent[0].body.message.includes(PW));
  assert.equal((await req('POST', '/api/login', { username: 'admin', password: PW }, { ip: '10.1.0.1', jar: browser })).status, 200);
  await wait(500);
  assert.equal(gotify.requests.length, before + 1, 'appareil déjà connu : pas d’alerte');
});

test('adresse bloquée : une alerte ; une deuxième adresse bloquée juste après : pas de nouvelle alerte (pas d’inondation)', async () => {
  const before = gotify.requests.length;
  for (let i = 0; i < 5; i++) await req('POST', '/api/login', { username: 'admin', password: 'mauvais' + i }, { ip: '10.2.0.1', jar: {} });
  await wait(500);
  let sent = gotify.requests.slice(before);
  assert.equal(sent.length, 1, JSON.stringify(sent.map(s => s.body.title)));
  assert.match(sent[0].body.title, /refusés/);
  assert.match(sent[0].body.message, /10\.2\.0\.1/);
  assert.ok(!sent[0].body.message.includes('mauvais'), 'mots de passe essayés jamais envoyés');
  for (let i = 0; i < 5; i++) await req('POST', '/api/login', { username: 'admin', password: 'encore' + i }, { ip: '10.3.0.1', jar: {} });
  await wait(500);
  assert.equal(gotify.requests.length, before + 1, 'gardée pour la prochaine alerte');
});

test('alerte décochée : rien n’est envoyé', async () => {
  assert.equal((await settings({ login: false })).status, 200);
  const before = gotify.requests.length;
  assert.equal((await req('POST', '/api/login', { username: 'admin', password: PW }, { ip: '10.4.0.1', jar: {} })).status, 200);
  await wait(500);
  assert.equal(gotify.requests.length, before);
  assert.equal((await settings()).status, 200);
});

test('mise à jour interrompue trouvée au démarrage : une alerte qui dit quoi faire', async () => {
  await stop();
  fake.addImage('nginx:latest');
  const old = fake.run('web', { Image: 'nginx:latest' });
  old.State = { ...old.State, Status: 'exited', Running: false };
  old.Name = '/web-dockage-ancien';
  const before = gotify.requests.length;
  await start();
  await wait(1500);
  const sent = gotify.requests.slice(before).filter(r => /interrompue/.test(r.body.title));
  assert.equal(sent.length, 1, JSON.stringify(titles()));
  assert.match(sent[0].body.message, /web/);
  assert.match(sent[0].body.message, /Conteneurs/);
});
