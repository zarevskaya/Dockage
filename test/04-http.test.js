'use strict';
// Le serveur complet, sur le faux Docker : installation, connexion, protections, liste, actions, mise à jour, nettoyage.
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-http-'));
const sock = path.join(dir, 'docker.sock');
const fake = createFakeDocker(sock);
const PORT = 3990 + Math.floor(Math.random() * 9);
const base = `http://127.0.0.1:${PORT}`;
let proc, code = '', cookie = '';

async function req(method, url, body, headers = {}) {
  const res = await fetch(base + url, { method, redirect: 'manual', headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), Origin: base, ...(cookie && { Cookie: cookie }), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data, headers: res.headers };
}

test.before(async () => {
  await fake.listen();
  fake.addImage('nginx:latest');
  fake.addImage('maison:latest', { local: true });
  fake.run('web', { Image: 'nginx:latest', Labels: { 'com.docker.compose.project': 'site' } });
  fake.run('dockage', { Image: 'maison:latest', Labels: { 'dockage.self': 'true' } });
  fake.addImage('vieille:1');   // utilisée par personne
  proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: path.join(dir, 'data'), LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOCKAGE_TEST_TIMING: '1', DOMAIN: '', TRUST_PROXY: '' } });
  let out = '';
  await new Promise((ok, ko) => {
    const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
    proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
    proc.stderr.on('data', d => { out += d; });
  });
});
test.after(async () => { proc?.kill(); await fake.close(); });

test('sans session : l’API est fermée, la page s’affiche', async () => {
  assert.equal((await req('GET', '/api/overview')).status, 401);
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await req('GET', '/api/status')).data.setup, true);
});

test('installation : code obligatoire, puis compte créé et session ouverte', async () => {
  assert.equal((await req('POST', '/api/setup', { code: 'AAAA-BBBB-CCCC', username: 'admin', password: 'unmotdepasselong' })).status, 401);
  assert.equal((await req('POST', '/api/setup', { code, username: 'admin', password: 'court' })).status, 400);
  const r = await req('POST', '/api/setup', { code, username: 'admin', password: 'unmotdepasselong' });
  assert.equal(r.status, 200);
  assert.ok(cookie.startsWith('dsid='));
  assert.equal((await req('POST', '/api/setup', { code, username: 'x', password: 'unmotdepasselong' })).status, 409, 'une seule installation');
});

test('requête venue d’un autre site : refusée', async () => {
  const r = await req('POST', '/api/containers/' + fake.findContainer('web').Id + '/stop', {}, { Origin: 'http://pirate.example' });
  assert.equal(r.status, 403);
  assert.equal(fake.findContainer('web').State.Running, true);
});

test('liste des conteneurs, groupés par projet compose', async () => {
  const r = await req('GET', '/api/overview');
  assert.equal(r.status, 200);
  const web = r.data.containers.find(c => c.name === 'web');
  assert.equal(web.project, 'site');
  assert.equal(web.state, 'running');
  assert.equal(r.data.containers.find(c => c.name === 'dockage').self, true);
  assert.equal(r.data.host.name, 'nas-test');
  assert.deepEqual(r.data.schedule, { autoDelay: 2, checkHours: 6, autoTime: '04:00', custom: false });
});

test('arrêter, démarrer ; Dockage ne peut pas s’arrêter lui-même', async () => {
  const id = fake.findContainer('web').Id;
  assert.equal((await req('POST', `/api/containers/${id}/stop`, {})).status, 200);
  assert.equal(fake.findContainer('web').State.Running, false);
  assert.equal((await req('POST', `/api/containers/${id}/start`, {})).status, 200);
  assert.equal(fake.findContainer('web').State.Running, true);
  assert.equal((await req('POST', `/api/containers/${fake.findContainer('dockage').Id}/stop`, {})).status, 409);
  assert.equal((await req('POST', `/api/containers/pas-un-id/stop`, {})).status, 404);
});

test('détails : les valeurs des variables d’environnement ne sortent pas', async () => {
  const c = fake.findContainer('web'); c.Config.Env.push('DB_PASSWORD=secret123');
  const r = await req('GET', `/api/containers/${c.Id}`);
  assert.ok(r.data.env.includes('DB_PASSWORD'));
  assert.ok(!JSON.stringify(r.data).includes('secret123'));
});

test('journaux en direct', async () => {
  const id = fake.findContainer('web').Id;
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/containers/${id}/logs`, { headers: { Cookie: cookie }, signal: ctrl.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  const reader = res.body.getReader(); let text = '';
  while (!text.includes('tic')) text += new TextDecoder().decode((await reader.read()).value);
  ctrl.abort();
  assert.match(text, /"l":"prêt"/);
});

test('consommation', async () => {
  const r = await req('GET', '/api/stats');
  const s = r.data[fake.findContainer('web').Id];
  assert.equal(s.length, 1);
  assert.equal(Math.round(s[0].cpu), 40);   // (1e9 / 10e9) × 4 cœurs × 100
  assert.equal(s[0].mem, 100e6);
});

test('mise à jour par l’interface, suivie jusqu’au bout', async () => {
  const old = fake.findContainer('web').Id;
  fake.publish('nginx:latest');
  const r = await req('POST', '/api/containers/web/update', {});
  assert.equal(r.status, 200);
  let job;
  for (let i = 0; i < 100; i++) { job = (await req('GET', '/api/jobs')).data.find(j => j.id === r.data.job); if (job.state === 'ok' || job.state === 'err') break; await new Promise(ok => setTimeout(ok, 50)); }
  assert.equal(job.state, 'ok', job.error);
  assert.notEqual(fake.findContainer('web').Id, old);
  assert.equal((await req('POST', '/api/containers/..%2F..%2Fetc/update', {})).status, 400);
});

test('mise à jour automatique : réglage gardé', async () => {
  assert.deepEqual((await req('PUT', '/api/containers/web/auto', { auto: true })).data, { auto: true });
  assert.equal((await req('GET', '/api/overview')).data.containers.find(c => c.name === 'web').auto, true);
});

test('nettoyage : seules les images inutilisées sont proposées et supprimées', async () => {
  const r = await req('GET', '/api/images/unused');
  const tags = r.data.flatMap(i => i.tags);
  assert.ok(tags.includes('vieille:1'));
  assert.ok(!tags.includes('nginx:latest'), 'image utilisée : pas proposée');
  assert.ok(r.data.some(i => !i.tags.length && i.origin === 'web'), 'l’image remplacée par la mise à jour dit d’où elle vient');
  const used = fake.findImage('nginx:latest').Id;
  const p = await req('POST', '/api/images/prune', { ids: [...r.data.map(i => i.id), used] });
  assert.equal(p.data.removed, r.data.length);
  assert.ok(fake.images.has(used), 'une image utilisée envoyée par erreur est épargnée');
  assert.ok(!fake.findImage('vieille:1'));
});

test('journal d’activité', async () => {
  const r = await req('GET', '/api/log');
  const actions = r.data.map(l => l.action);
  for (const a of ['compte créé', 'arrêt', 'démarrage', 'mise à jour', 'nettoyage des images']) assert.ok(actions.includes(a), a);
});

test('connexion : mauvais mot de passe refusé, bon accepté ; déconnexion', async () => {
  await req('POST', '/api/logout', {});
  cookie = '';
  assert.equal((await req('POST', '/api/login', { username: 'admin', password: 'mauvaismotdepasse' })).status, 401);
  assert.equal((await req('POST', '/api/login', { username: 'admin', password: 'unmotdepasselong' })).status, 200);
  assert.equal((await req('GET', '/api/overview')).status, 200);
});
