'use strict';
/* Audit 2, point 5 : un échec de connexion ne doit pas écrire dans le journal ce qui a été tapé comme identifiant
   (on y tape parfois son mot de passe par erreur). Seulement : le bon identifiant, ou « identifiant inconnu ». */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-journal-'));
const DATA = path.join(dir, 'data');
const sock = path.join(dir, 'docker.sock');
const fake = createFakeDocker(sock);
const PORT = 4140 + Math.floor(Math.random() * 9);
const base = `http://127.0.0.1:${PORT}`;
let proc, code = '', ipN = 0;
const post = (url, body) => fetch(base + url, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', 'X-Forwarded-For': `10.5.0.${++ipN}` }, body: JSON.stringify(body) });

test.before(async () => {
  await fake.listen();
  proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: DATA, LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '1' } });
  let out = '';
  await new Promise((ok, ko) => {
    const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
    proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
  });
  assert.equal((await post('/api/setup', { code, username: 'admin', password: 'unmotdepasselong' })).status, 200);
});
test.after(async () => { proc?.kill(); await fake.close(); });

test('mot de passe tapé dans la case « Identifiant » : jamais écrit dans le journal', async () => {
  assert.equal((await post('/api/login', { username: 'MonVraiMotDePasse!', password: 'x' })).status, 401);
  assert.equal((await post('/api/login', { username: 'Admin', password: 'mauvais' })).status, 401);
  await new Promise(ok => setTimeout(ok, 1500));   // le journal est écrit par lots, après 1 seconde
  const log = fs.readFileSync(path.join(DATA, 'log.json'), 'utf8');
  assert.doesNotMatch(log, /MonVraiMotDePasse/, 'saisie absente du journal');
  const fails = JSON.parse(log).filter(e => e.action === 'échec de connexion').map(e => e.target);
  assert.deepEqual(fails.sort(), ['admin', 'identifiant inconnu']);
});
