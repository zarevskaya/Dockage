'use strict';
/* Horaires réglables dans l'interface (choix de l'utilisateur) : recherche des mises à jour, heure de la nuit, délai de
   prudence. Le .env donne les valeurs de départ ; ce qui est choisi dans l'interface est gardé (data/db.json) et passe
   avant ; « revenir aux valeurs du .env » l'efface. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-horaires-'));
const DATA = path.join(dir, 'data');
const sock = path.join(dir, 'docker.sock');
const fake = createFakeDocker(sock);
const PORT = 4150 + Math.floor(Math.random() * 9);
const base = `http://127.0.0.1:${PORT}`;
const PW = 'unmotdepasselong';
let proc, cookie = '';

async function req(method, url, body) {
  const r = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: body && JSON.stringify(body) });
  const sc = r.headers.getSetCookie().find(c => c.startsWith('dsid=')); if (sc) cookie = sc.split(';')[0];
  return { status: r.status, data: await r.json().catch(() => null) };
}
async function startServer() {
  proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: DATA, LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '',
      CHECK_HOURS: '6', AUTO_UPDATE_TIME: '04:00', AUTO_UPDATE_DELAY: '2' } });
  let out = '', code = '';
  await new Promise((ok, ko) => {
    const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
    proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (/joignable/.test(out)) { clearTimeout(t); ok(); } });
  });
  if (code) assert.equal((await req('POST', '/api/setup', { code, username: 'admin', password: PW })).status, 200);
  else assert.equal((await req('POST', '/api/login', { username: 'admin', password: PW })).status, 200);
}
const schedule = async () => (await req('GET', '/api/overview')).data.schedule;

test.before(async () => { await fake.listen(); await startServer(); });
test.after(async () => { proc?.kill(); await fake.close(); });

test('au départ : les valeurs du .env', async () => {
  assert.deepEqual(await schedule(), { autoDelay: 2, checkHours: 6, autoTime: '04:00', custom: false });
});

test('valeurs invalides : refusées, rien ne change', async () => {
  for (const bad of [{ checkHours: 0 }, { checkHours: 200 }, { checkHours: '6; rm -rf' }, { checkHours: 2.5 }, { autoTime: '25:00' },
    { autoTime: '04:61' }, { autoTime: 'minuit' }, { autoDelay: 31 }, { autoDelay: -1 }, { autoDelay: null }]) {
    const r = await req('PUT', '/api/schedule', { checkHours: 6, autoTime: '04:00', autoDelay: 2, ...bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.ok(r.data.error);
  }
  assert.equal((await schedule()).custom, false);
});

test('réglés dans l’interface : appliqués, notés dans le journal, gardés après un redémarrage', async () => {
  const r = await req('PUT', '/api/schedule', { checkHours: 12, autoTime: '3:30', autoDelay: 5 });
  assert.equal(r.status, 200, r.data?.error);
  assert.deepEqual(await schedule(), { autoDelay: 5, checkHours: 12, autoTime: '03:30', custom: true });
  assert.ok((await req('GET', '/api/log')).data.some(e => /horaires modifiés/.test(e.action)));
  proc.kill(); await new Promise(ok => proc.once('exit', ok)); cookie = '';
  await startServer();
  assert.deepEqual(await schedule(), { autoDelay: 5, checkHours: 12, autoTime: '03:30', custom: true });
});

test('« revenir aux valeurs du .env »', async () => {
  assert.equal((await req('POST', '/api/schedule/reset', {})).status, 200);
  assert.deepEqual(await schedule(), { autoDelay: 2, checkHours: 6, autoTime: '04:00', custom: false });
});

test('sans connexion : interdit', async () => {
  const saved = cookie; cookie = '';
  assert.equal((await req('PUT', '/api/schedule', { checkHours: 1, autoTime: '01:00', autoDelay: 0 })).status, 401);
  cookie = saved;
});
