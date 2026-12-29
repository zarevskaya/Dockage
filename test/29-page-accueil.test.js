'use strict';
// Option de confort : choisir sur quel onglet arriver après connexion (Réglages › Compte › À la connexion).
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');

const ROOT = path.join(__dirname, '..');

test('/api/prefs : authentifié, valeurs validées, enregistré dans db.json et renvoyé dans /api/overview', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-prefs-'));
  const DATA = path.join(dir, 'data'), sock = path.join(dir, 'docker.sock');
  const fake = createFakeDocker(sock);
  await fake.listen();
  const PORT = 4360 + Math.floor(Math.random() * 20), base = `http://127.0.0.1:${PORT}`;
  const proc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: DATA, LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '' },
  });
  let out = '', code = '', cookie = '';
  const req = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { Origin: base, ...(body !== undefined && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = r.headers.getSetCookie().find(c => c.startsWith('dsid=')); if (sc) cookie = sc.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  try {
    await new Promise((ok, ko) => {
      const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
      proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
    });
    assert.equal((await req('GET', '/api/prefs')).status, 401);
    assert.equal((await req('PUT', '/api/prefs', { startPage: 'activite' })).status, 401);
    assert.equal((await req('POST', '/api/setup', { code, username: 'admin', password: 'unmotdepasselong' })).status, 200);

    assert.deepEqual((await req('GET', '/api/prefs')).data, { startPage: 'conteneurs' });
    assert.equal((await req('GET', '/api/overview')).data.startPage, 'conteneurs');

    assert.equal((await req('PUT', '/api/prefs', { startPage: 'inconnu' })).status, 400);
    assert.equal((await req('PUT', '/api/prefs', { startPage: 'nettoyage' })).status, 200);
    assert.deepEqual((await req('GET', '/api/prefs')).data, { startPage: 'nettoyage' });
    assert.equal((await req('GET', '/api/overview')).data.startPage, 'nettoyage');
    assert.equal((await req('PUT', '/api/prefs', { startPage: 'last' })).status, 200);
    const db = JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8'));
    assert.equal(db.startPage, 'last');
  } finally {
    const exited = new Promise(r => proc.once('exit', r));
    proc.kill();
    await Promise.race([exited, new Promise(r => setTimeout(r, 2000))]);
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('garde-fou : les choix de page d’accueil concordent entre serveur et interface', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-prefs-mod-'));
  process.env.DATA_DIR = tmp;
  const ui = require('../src/ui');
  const appli = fs.readFileSync(path.join(ROOT, 'public', 'js', '03-appli.js'), 'utf8');
  const reglages = fs.readFileSync(path.join(ROOT, 'public', 'js', '09-reglages.js'), 'utf8');
  for (const p of ui.START_PAGES) {
    assert.ok(appli.includes(`'${p}'`), `03-appli.js connaît ${p}`);
    assert.ok(reglages.includes(`'${p}'`), `09-reglages.js propose ${p}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});
