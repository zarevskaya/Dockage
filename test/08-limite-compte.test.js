'use strict';
/* Audit, point 2 : un attaquant qui change d'adresse à chaque essai doit quand même être freiné, par une limite
   propre au compte (au-delà de 10 échecs en 15 minutes : un essai toutes les 2 secondes, 5 en attente au plus). */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-compte-'));
const sock = path.join(dir, 'docker.sock');
const fake = createFakeDocker(sock);
const PORT = 4030 + Math.floor(Math.random() * 9);
const base = `http://127.0.0.1:${PORT}`;
const PW = 'unmotdepasselong';
let proc, code = '', ipN = 0;

// TRUST_PROXY=1 : chaque essai annonce une adresse différente (X-Forwarded-For), comme un attaquant aux nombreuses adresses.
const login = (password, ip = `10.0.${Math.floor(++ipN / 250)}.${ipN % 250 + 1}`, cookie = '') =>
  fetch(base + '/api/login', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', 'X-Forwarded-For': ip, ...(cookie && { Cookie: cookie }) },
    body: JSON.stringify({ username: 'admin', password }) }).then(async r => ({ status: r.status, error: (await r.json()).error,
      device: r.headers.getSetCookie().find(c => c.startsWith('dkdev='))?.split(';')[0] }));

test.before(async () => {
  await fake.listen();
  proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: path.join(dir, 'data'), LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '1' } });
  let out = '';
  await new Promise((ok, ko) => {
    const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
    proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
  });
  const r = await fetch(base + '/api/setup', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ code, username: 'admin', password: PW }) });
  assert.equal(r.status, 200);
});
test.after(async () => { proc?.kill(); await fake.close(); });

test('10 échecs depuis 10 adresses : ensuite le compte est freiné, quelle que soit l’adresse', async () => {
  for (let i = 0; i < 10; i++) assert.equal((await login('mauvais' + i)).status, 401);
  // 8 essais simultanés depuis 8 nouvelles adresses : 1 passe tout de suite, 5 attendent leur tour, les 2 autres sont refusés.
  const t0 = Date.now();
  const res = await Promise.all(Array.from({ length: 8 }, (_, i) => login('encore' + i)));
  const refused = res.filter(r => r.status === 429);
  assert.equal(refused.length, 2, `essais refusés : ${refused.length} (attendu : 2)`);
  assert.equal(res.filter(r => r.status === 401).length, 6);
  assert.match(refused[0].error, /compte/);
  assert.ok(Date.now() - t0 >= 7000, 'les essais acceptés sont espacés de 2 secondes');
});

test('le bon mot de passe passe toujours (plus lentement), et remet le compteur à zéro', async () => {
  assert.equal((await login(PW)).status, 200);
  const t0 = Date.now();
  assert.equal((await login('mauvais')).status, 401);
  assert.ok(Date.now() - t0 < 1500, 'plus de frein après une connexion réussie');
});

test('un attaquant qui occupe la file ne bloque pas le propriétaire : un appareil déjà connu (cookie) passe le frein du compte', async () => {
  const HOME = '192.168.1.20';
  const first = await login(PW, HOME);
  assert.equal(first.status, 200, 'le propriétaire s’est déjà connecté depuis chez lui');
  assert.ok(first.device, 'son navigateur a reçu le cookie d’appareil');
  for (let i = 0; i < 10; i++) await login('mauvais' + i);
  const attack = Array.from({ length: 6 }, (_, i) => login('attaque' + i));   // remplit la file d'attente du compte
  await new Promise(ok => setTimeout(ok, 200));
  const t0 = Date.now();
  const me = await login(PW, HOME, first.device);   // depuis le même navigateur (cookie d'appareil)
  assert.equal(me.status, 200, me.error);
  assert.ok(Date.now() - t0 < 1500, 'pas d’attente pour un appareil connu');
  await Promise.all(attack);
});
