'use strict';
/* Audit, point 7 : une mise à jour interrompue (coupure de courant, Dockage arrêté au mauvais moment) laisse un conteneur
   « nom-dockage-ancien ». Dockage doit le signaler et proposer : remettre l'ancien en place, ou garder la nouvelle version. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-interrompue-'));
const sock = path.join(dir, 'docker.sock');
const fake = createFakeDocker(sock);
const PORT = 4050 + Math.floor(Math.random() * 9);
const base = `http://127.0.0.1:${PORT}`;
let proc, code = '', cookie = '';

async function req(method, url, body) {
  const res = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: body && JSON.stringify(body) });
  const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data };
}
const interrupted = async () => (await req('GET', '/api/overview')).data.interrupted;

// Simule une coupure : l'ancien conteneur arrêté et renommé ; avec ou sans le nouveau.
function crash(name, { withNew = false, newRunning = true } = {}) {
  fake.containers.clear(); fake.images.clear(); fake.remote.clear();
  fake.addImage('nginx:latest');
  const old = fake.run(name, { Image: 'nginx:latest', HostConfig: { RestartPolicy: { Name: 'unless-stopped' } } });
  old.State = { ...old.State, Status: 'exited', Running: false };
  old.Name = `/${name}-dockage-ancien`;
  let neu = null;
  if (withNew) { neu = fake.addContainer(name, { Image: 'nginx:latest' }); if (newRunning) fake.start(neu); }
  return { old, neu };
}

test.before(async () => {
  await fake.listen();
  proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: path.join(dir, 'data'), LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOCKAGE_TEST_TIMING: '1', DOMAIN: '', TRUST_PROXY: '' } });
  let out = '';
  await new Promise((ok, ko) => {
    const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
    proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
  });
  assert.equal((await req('POST', '/api/setup', { code, username: 'admin', password: 'unmotdepasselong' })).status, 200);
});
test.after(async () => { proc?.kill(); await fake.close(); });

test('coupure avant la création du nouveau : signalée, puis l’ancien est remis en place et redémarré', async () => {
  const { old } = crash('web');
  assert.deepEqual((await interrupted()).map(i => [i.name, i.current]), [['web', null]]);
  const r = await req('POST', '/api/interrupted/web/restore', {});
  assert.equal(r.status, 200, r.data?.error);
  const now = fake.findContainer('web');
  assert.equal(now.Id, old.Id, 'c’est bien l’ancien conteneur');
  assert.equal(now.State.Running, true);
  assert.deepEqual(await interrupted(), []);
});

test('coupure après la création du nouveau : « remettre l’ancien » supprime le nouveau', async () => {
  const { old, neu } = crash('web', { withNew: true, newRunning: false });
  const list = await interrupted();
  assert.equal(list[0].current.state, 'created');
  assert.equal((await req('POST', '/api/interrupted/web/restore', {})).status, 200);
  assert.equal(fake.findContainer('web').Id, old.Id);
  assert.ok(!fake.containers.has(neu.Id), 'le nouveau, inachevé, est supprimé');
  assert.equal(fake.containers.size, 1);
});

test('« garder la nouvelle version » : l’ancien est supprimé, le nouveau reste', async () => {
  const { old, neu } = crash('web', { withNew: true });
  assert.equal((await req('POST', '/api/interrupted/web/keep', {})).status, 200);
  assert.equal(fake.findContainer('web').Id, neu.Id);
  assert.ok(!fake.containers.has(old.Id));
  assert.deepEqual(await interrupted(), []);
});

test('« garder » refusé s’il n’y a pas de nouveau conteneur en marche ; noms invalides refusés', async () => {
  crash('web');
  assert.equal((await req('POST', '/api/interrupted/web/keep', {})).status, 409);
  assert.ok(fake.findContainer('web-dockage-ancien'), 'rien n’a été supprimé');
  assert.equal((await req('POST', '/api/interrupted/autre/restore', {})).status, 404);
  assert.equal((await req('POST', '/api/interrupted/..%2Fx/restore', {})).status, 400);
});

test('pendant une mise à jour normale (en cours), rien n’est signalé ni touché', async () => {
  fake.containers.clear(); fake.images.clear(); fake.remote.clear();
  fake.addImage('nginx:latest');
  fake.run('web', { Image: 'nginx:latest' });
  fake.publish('nginx:latest');
  fake.slow = 150;
  try {
    await req('POST', '/api/containers/web/update', {});
    let seen = false;
    for (let i = 0; i < 80 && !seen; i++) { seen = !!fake.findContainer('web-dockage-ancien'); if (!seen) await new Promise(ok => setTimeout(ok, 25)); }
    assert.ok(seen, 'la mise à jour est bien au milieu (conteneur « ancien » présent)');
    assert.deepEqual(await interrupted(), [], 'pas de fausse alerte');
    assert.equal((await req('POST', '/api/interrupted/web/restore', {})).status, 409, 'action refusée pendant la mise à jour');
  } finally { fake.slow = 0; }
  for (let i = 0; i < 100; i++) { const j = (await req('GET', '/api/jobs')).data[0]; if (j.state === 'ok' || j.state === 'err') break; await new Promise(ok => setTimeout(ok, 50)); }
});
