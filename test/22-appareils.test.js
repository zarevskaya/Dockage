'use strict';
/* Liste des appareils reconnus (Réglages › Sécurité) : navigateur, adresse, dates ; « oublier » un appareil le déconnecte
   aussitôt. Mot de passe exigé. Jamais le secret du cookie dans les réponses. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');

const PW = 'unmotdepasselong';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-appareils-'));
const sock = path.join(dir, 'docker.sock');
const fake = createFakeDocker(sock);
const PORT = 4230 + Math.floor(Math.random() * 20);
const base = `http://127.0.0.1:${PORT}`;
let proc;
const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0';
const CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

// Un « navigateur » : ses cookies, son adresse, son User-Agent.
const browser = (ip, ua) => ({ ip, ua, jar: {} });
async function req(b, method, url, body) {
  const cookie = Object.entries(b.jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const r = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', 'X-Forwarded-For': b.ip, 'User-Agent': b.ua, ...(cookie && { Cookie: cookie }) }, body: body && JSON.stringify(body) });
  for (const sc of r.headers.getSetCookie()) { const [kv] = sc.split(';'); const i = kv.indexOf('='); b.jar[kv.slice(0, i)] = kv.slice(i + 1); }
  return { status: r.status, data: await r.json().catch(() => null) };
}
const setupB = browser('10.0.0.1', 'Installation/1.0'), A = browser('10.1.0.1', FIREFOX), B = browser('10.2.0.1', CHROME);
const login = b => req(b, 'POST', '/api/login', { username: 'admin', password: PW });

test.before(async () => {
  await fake.listen();
  proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: path.join(dir, 'data'), LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '1' } });
  let out = '', code = '';
  await new Promise((ok, ko) => {
    const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
    proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
  });
  assert.equal((await req(setupB, 'POST', '/api/setup', { code, username: 'admin', password: PW })).status, 200);
  assert.equal((await login(A)).status, 200);
  assert.equal((await login(B)).status, 200);
});
test.after(async () => { proc?.kill(); await fake.close(); });

test('liste : chaque appareil avec navigateur, adresse et dates ; le mien marqué ; jamais le secret du cookie', async () => {
  const r = await req(A, 'GET', '/api/devices');
  assert.equal(r.status, 200);
  assert.equal(r.data.length, 3);
  const me = r.data.find(d => d.current);
  assert.match(me.ua, /Firefox/); assert.equal(me.ip, '10.1.0.1');
  assert.ok(me.first > 0 && me.seen >= me.first);
  assert.equal(r.data.filter(d => d.current).length, 1);
  assert.ok(r.data.every(d => /^[a-f0-9]{16}$/.test(d.id)));
  const text = JSON.stringify(r.data);
  for (const b of [setupB, A, B]) assert.ok(!text.includes(b.jar.dkdev), 'secret du cookie jamais renvoyé');
});

test('oublier un appareil : mot de passe exigé ; ensuite il n’est plus reconnu et il est déconnecté aussitôt', async () => {
  const id = (await req(A, 'GET', '/api/devices')).data.find(d => /Chrome/.test(d.ua)).id;
  assert.equal((await req(A, 'POST', `/api/devices/${id}/forget`, {})).status, 403);
  assert.equal((await req(A, 'POST', `/api/devices/${id}/forget`, { current: 'mauvaismotdepasse' })).status, 403);
  assert.equal((await req(B, 'GET', '/api/overview')).status, 200, 'B encore connecté');
  assert.equal((await req(A, 'POST', `/api/devices/${id}/forget`, { current: PW })).status, 200);
  assert.equal((await req(B, 'GET', '/api/overview')).status, 401, 'B déconnecté aussitôt');
  const list = (await req(A, 'GET', '/api/devices')).data;
  assert.ok(!list.some(d => /Chrome/.test(d.ua)), 'B n’est plus dans la liste');
  assert.ok((await req(A, 'GET', '/api/log')).data.some(e => /appareil oublié/.test(e.action)));
});

test('cet appareil ne s’oublie pas d’ici (se déconnecter à la place) ; identifiant inconnu ou invalide refusé', async () => {
  const mine = (await req(A, 'GET', '/api/devices')).data.find(d => d.current).id;
  assert.equal((await req(A, 'POST', `/api/devices/${mine}/forget`, { current: PW })).status, 400);
  assert.equal((await req(A, 'POST', '/api/devices/0123456789abcdef/forget', { current: PW })).status, 404);
  assert.equal((await req(A, 'POST', '/api/devices/pas-un-id/forget', { current: PW })).status, 404);
});

test('oublier tous les autres : seul celui-ci reste, les autres sont déconnectés', async () => {
  assert.equal((await req(setupB, 'GET', '/api/overview')).status, 200);
  assert.equal((await req(A, 'POST', '/api/devices/forget-others', { current: 'mauvaismotdepasse' })).status, 403);
  assert.equal((await req(A, 'POST', '/api/devices/forget-others', { current: PW })).status, 200);
  const list = (await req(A, 'GET', '/api/devices')).data;
  assert.equal(list.length, 1); assert.equal(list[0].current, true);
  assert.equal((await req(setupB, 'GET', '/api/overview')).status, 401, 'déconnecté');
  assert.equal((await req(A, 'GET', '/api/overview')).status, 200, 'moi, toujours connecté');
});

test('sans être connecté : ni la liste, ni l’oubli', async () => {
  const anon = browser('10.4.0.1', FIREFOX);
  assert.equal((await req(anon, 'GET', '/api/devices')).status, 401);
  assert.equal((await req(anon, 'POST', '/api/devices/forget-others', { current: PW })).status, 401);
});

test('5 mauvais mots de passe depuis un appareil reconnu : il est oublié ET déconnecté (une session volée ne continue pas)', async () => {
  const C = browser('10.3.0.1', CHROME);
  assert.equal((await login(C)).status, 200);
  for (let i = 0; i < 5; i++) assert.equal((await req(C, 'POST', '/api/devices/forget-others', { current: 'mauvais' + i })).status, 403);
  assert.equal((await req(C, 'GET', '/api/overview')).status, 401, 'session fermée');
  assert.ok(!(await req(A, 'GET', '/api/devices')).data.some(d => d.ip === '10.3.0.1'), 'appareil oublié');
  assert.equal((await req(A, 'GET', '/api/overview')).status, 200, 'les autres restent connectés');
});
