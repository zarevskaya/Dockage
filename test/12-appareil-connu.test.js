'use strict';
/* Audit 2, point 2 : l'appareil connu est reconnu par un cookie secret, plus par son adresse IP (qui se partage et s'imite).
   Un appareil connu n'est ni ralenti ni bloqué par les essais des autres ; 5 échecs de sa part et il est oublié. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-appareil-'));
const DATA = path.join(dir, 'data');
const sock = path.join(dir, 'docker.sock');
const fake = createFakeDocker(sock);
const PORT = 4110 + Math.floor(Math.random() * 9);
const base = `http://127.0.0.1:${PORT}`;
const PW = 'unmotdepasselong', HOME = '192.168.1.20';
let proc, code = '', ipN = 0;

// TRUST_PROXY=1 : chaque requête annonce son adresse (X-Forwarded-For) ; ici un attaquant peut donc imiter celle du propriétaire.
async function call(url, body, { ip = `10.0.${Math.floor(++ipN / 250)}.${ipN % 250 + 1}`, jar = {} } = {}) {
  const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const r = await fetch(base + url, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', 'X-Forwarded-For': ip, ...(cookie && { Cookie: cookie }) },
    body: JSON.stringify(body) });
  const setCookies = r.headers.getSetCookie();
  for (const c of setCookies) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
  let data = {}; try { data = await r.json(); } catch {}
  return { status: r.status, error: data.error, setCookies };
}
const login = (password, opts) => call('/api/login', { username: 'admin', password }, opts);
const deviceCookie = r => r.setCookies.find(c => c.startsWith('dkdev='));

test.before(async () => {
  await fake.listen();
  proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: DATA, LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '1' } });
  let out = '';
  await new Promise((ok, ko) => {
    const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
    proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
  });
  assert.equal((await call('/api/setup', { code, username: 'admin', password: PW })).status, 200);
});
test.after(async () => { proc?.kill(); await fake.close(); });

const phone = {}, pc = {};

test('connexion réussie : cookie d’appareil secret, HttpOnly, 30 jours ; jamais gardé en clair', async () => {
  const r = await login(PW, { ip: HOME, jar: pc });
  assert.equal(r.status, 200);
  const c = deviceCookie(r);
  assert.ok(c, 'cookie d’appareil déposé');
  assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Strict/); assert.match(c, /Max-Age=2592000/);
  assert.match(pc.dkdev, /^[A-Za-z0-9_-]{43}$/, '256 bits aléatoires');
  assert.ok(!fs.readFileSync(path.join(DATA, 'db.json'), 'utf8').includes(pc.dkdev), 'seule son empreinte est gardée');
  assert.equal((await login(PW, { jar: phone })).status, 200);
});

test('un attaquant qui imite l’adresse IP du propriétaire (sans son cookie) est freiné comme les autres', async () => {
  for (let i = 0; i < 10; i++) await login('mauvais' + i);
  const t0 = Date.now();
  await login('attaque1', { ip: HOME });
  await login('attaque2', { ip: HOME });
  assert.ok(Date.now() - t0 >= 1800, `pas de passe-droit pour une adresse imitée (${Date.now() - t0} ms)`);
});

test('adresse du propriétaire bloquée par un attaquant : l’appareil connu entre quand même, sans attendre', async () => {
  for (let i = 0; i < 6; i++) await login('bloquer' + i, { ip: HOME });
  assert.equal((await login(PW, { ip: HOME })).status, 429, 'sans cookie : adresse bloquée');
  const t0 = Date.now();
  const r = await login(PW, { ip: HOME, jar: pc });
  assert.equal(r.status, 200, r.error);
  assert.ok(Date.now() - t0 < 1500, 'pas de frein du compte pour l’appareil connu');
});

test('cookie inventé : sans effet', async () => {
  assert.equal((await login(PW, { ip: HOME, jar: { dkdev: 'A'.repeat(43) } })).status, 429);
});

test('un appareil connu qui se trompe 5 fois est oublié (un ordinateur volé n’essaie pas sans limite)', async () => {
  const stolen = { ...phone };
  for (let i = 0; i < 5; i++) assert.equal((await login('vol' + i, { ip: '10.77.0.1', jar: stolen })).status, 401);
  const db = JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8'));
  const key = require('crypto').createHash('sha256').update('dockage-appareil:' + stolen.dkdev).digest('hex');
  assert.ok(!db.devices[key], 'appareil oublié');
  // Redevenu un inconnu : les 5 essais normaux de son adresse, puis blocage.
  for (let i = 0; i < 5; i++) assert.equal((await login('encore' + i, { ip: '10.77.0.1', jar: stolen })).status, 401);
  assert.equal((await login(PW, { ip: '10.77.0.1', jar: stolen })).status, 429);
});

test('appareil volé qui envoie 20 essais en même temps : 5 examinés au plus', async () => {
  const thief = {};
  assert.equal((await login(PW, { ip: '10.66.0.1', jar: thief })).status, 200);
  const res = await Promise.all(Array.from({ length: 20 }, (_, i) => login('rafale' + i, { ip: '10.66.0.1', jar: { ...thief } })));
  const examined = res.filter(r => r.status === 401).length;
  assert.ok(examined <= 5, `essais examinés : ${examined} (5 au plus)`);
});

test('changement de mot de passe : les autres appareils sont oubliés, celui qui le change est gardé', async () => {
  const other = {};
  assert.equal((await login(PW, { ip: '10.88.0.1', jar: other })).status, 200);
  const NEW = 'unnouveaumotdepasse';
  assert.equal((await call('/api/password', { current: PW, password: NEW }, { ip: '10.88.0.2', jar: pc })).status, 200);
  // pc reste connu : il passe malgré l'adresse bloquée ; other ne l'est plus.
  assert.equal((await login(NEW, { ip: HOME, jar: pc })).status, 200);
  assert.equal((await login(NEW, { ip: HOME, jar: other })).status, 429);
});
