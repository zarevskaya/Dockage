'use strict';
/* Audit 2, point 3 : Dockage doit pouvoir recevoir les correctifs de sécurité de Node.js et d'Alpine.
   « docker compose up -d --build » réutilise l'image de base déjà présente : il faut « build --pull ». Et Dockage
   rappelle de le faire quand son image a plus de 30 jours. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('les instructions téléchargent la dernière image de base (--pull), partout', () => {
  for (const f of ['README.md', 'public/js/09-reglages.js', 'public/js/05-tiroir.js']) {
    assert.doesNotMatch(read(f), /up -d --build/, `${f} : plus de « up -d --build » seul`);
  }
  for (const f of ['README.md', 'public/js/05-tiroir.js']) {
    assert.match(read(f), /docker compose build --pull/, `${f} : « build --pull » présent`);
  }
  assert.match(read('public/js/09-reglages.js'), /docker compose pull/, 'public/js/09-reglages.js : « docker compose pull » présent');
});

test('le Dockerfile applique les derniers correctifs d’Alpine', () => {
  assert.match(read('Dockerfile'), /apk upgrade --no-cache/);
});

test('src/self-update.js se charge sans accès en écriture à data/ (ReadonlyRootfs du helper)', () => {
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath, ['-e', "const m = require('./src/self-update'); if (typeof m.runSelfUpdate !== 'function') process.exit(2);"], {
    cwd: root,
    env: { ...process.env, DATA_DIR: '/proc/dockage-nonexistent-ro-data' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, `self-update.js ne doit pas exiger data/ en écriture : ${r.stderr || r.stdout}`);
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-soi-'));
const sock = path.join(dir, 'docker.sock');
const fake = createFakeDocker(sock);
const PORT = 4120 + Math.floor(Math.random() * 9);
const base = `http://127.0.0.1:${PORT}`;
let proc, code = '', cookie = '';
async function req(method, url, body) {
  const r = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: body && JSON.stringify(body) });
  const sc = r.headers.getSetCookie().find(c => c.startsWith('dsid=')); if (sc) cookie = sc.split(';')[0];
  return { status: r.status, data: await r.json().catch(() => null) };
}

test('l’âge de l’image de Dockage et sa version de Node sont donnés ; « ancienne » au-delà de 30 jours', async () => {
  await fake.listen();
  proc = spawn(process.execPath, ['server.js'], { cwd: root,
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: path.join(dir, 'data'), LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '' } });
  try {
    let out = '';
    await new Promise((ok, ko) => {
      const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
      proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
    });
    assert.equal((await req('POST', '/api/setup', { code, username: 'admin', password: 'unmotdepasselong' })).status, 200);

    // Pas de conteneur Dockage trouvé (lancé hors Docker) : seulement la version de Node.
    let s = (await req('GET', '/api/self')).data;
    assert.equal(s.node, process.version);
    assert.equal(s.imageAge, null);
    assert.equal(s.old, false);
    assert.equal(s.dir, null);

    const id = fake.addImage('dockage-dockage:latest', { local: true });
    fake.images.get(id).Created = new Date(Date.now() - 45 * 86400e3).toISOString();   // comme le vrai Docker
    fake.run('dockage', { Image: 'dockage-dockage:latest', Labels: { 'dockage.self': 'true', 'com.docker.compose.project.working_dir': '/srv/dev-disk-by-uuid-1234/appdata/dockage' } });
    s = (await req('GET', '/api/self')).data;
    assert.equal(s.imageAge, 45);
    assert.equal(s.dir, '/srv/dev-disk-by-uuid-1234/appdata/dockage', 'dossier sur le NAS, pour la commande cd');
    assert.equal(s.old, true);

    fake.images.get(id).Created = new Date(Date.now() - 3 * 86400e3).toISOString();
    s = (await req('GET', '/api/self')).data;
    assert.equal(s.imageAge, 3);
    assert.equal(s.old, false);

    // /api/self-update/status renvoie la vraie erreur du helper (lastLogs renvoie un tableau, pas une chaîne).
    const helper = fake.run('dockage-self-updater-deadbeef', {
      Image: 'dockage-dockage:latest',
      Labels: { 'dockage.self.updater': 'true' },
    });
    helper.State = { ...helper.State, Status: 'exited', Running: false, ExitCode: 1 };
    helper.logs = ['[self-update] Remplacement de dockage…', '[self-update] ERREUR : Docker injoignable (EACCES)'];
    const st = await req('GET', `/api/self-update/status?helper=${helper.Id}&passive=1`);
    assert.equal(st.status, 200);
    assert.equal(st.data.state, 'failed');
    assert.equal(st.data.code, 1);
    assert.match(st.data.error, /Docker injoignable \(EACCES\)/);
  } finally { proc.kill(); await fake.close(); }
});
