'use strict';
/* Audit, point 1 : un journal en direct ouvert doit se couper quand sa session se termine
   (déconnexion, ou changement de mot de passe qui ferme les autres sessions). */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-session-'));
const sock = path.join(dir, 'docker.sock');
const fake = createFakeDocker(sock);
const PORT = 4010 + Math.floor(Math.random() * 9);
const base = `http://127.0.0.1:${PORT}`;
let proc, code = '';
const PW = 'unmotdepasselong', PW2 = 'unautremotdepasse';

async function req(cookie, method, url, body) {
  const res = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: body && JSON.stringify(body) });
  const sc = res.headers.get('set-cookie');
  return { status: res.status, cookie: sc ? sc.split(';')[0] : cookie };
}
// Ouvre un journal en direct ; renvoie une promesse résolue quand le flux se termine (ou 'ouvert' après « ms »).
async function openLogs(cookie, ms = 3000) {
  const res = await fetch(`${base}/api/containers/${fake.findContainer('web').Id}/logs`, { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  await reader.read();
  return Promise.race([
    (async () => { try { while (!(await reader.read()).done); } catch {} return 'coupé'; })(),
    new Promise(ok => setTimeout(() => { reader.cancel().catch(() => {}); ok('ouvert'); }, ms)),
  ]);
}

test.before(async () => {
  await fake.listen();
  fake.addImage('nginx:latest');
  fake.run('web', { Image: 'nginx:latest' });
  proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: path.join(dir, 'data'), LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '' } });
  let out = '';
  await new Promise((ok, ko) => {
    const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
    proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
  });
  assert.equal((await req('', 'POST', '/api/setup', { code, username: 'admin', password: PW })).status, 200);
});
test.after(async () => { proc?.kill(); await fake.close(); });

test('déconnexion : le journal ouvert par cette session est coupé', async () => {
  const { cookie } = await req('', 'POST', '/api/login', { username: 'admin', password: PW });
  const flux = openLogs(cookie);
  await new Promise(ok => setTimeout(ok, 300));
  await req(cookie, 'POST', '/api/logout', {});
  assert.equal(await flux, 'coupé');
});

test('changement de mot de passe : les journaux des autres sessions sont coupés, pas ceux de la session courante', async () => {
  const a = (await req('', 'POST', '/api/login', { username: 'admin', password: PW })).cookie;
  const b = (await req('', 'POST', '/api/login', { username: 'admin', password: PW })).cookie;
  const fluxA = openLogs(a), fluxB = openLogs(b);
  await new Promise(ok => setTimeout(ok, 300));
  assert.equal((await req(a, 'POST', '/api/password', { current: PW, password: PW2 })).status, 200);
  assert.equal(await fluxB, 'coupé', 'session fermée : journal coupé');
  assert.equal(await fluxA, 'ouvert', 'session courante : journal gardé');
});

test('sans session valable, pas de journal', async () => {
  const res = await fetch(`${base}/api/containers/${fake.findContainer('web').Id}/logs`, { headers: { Cookie: 'dsid=' + 'a'.repeat(64) } });
  assert.equal(res.status, 401);
});

/* Audit, point 5 : le nombre de lignes demandé est borné (entier de 1 à 5 000, sinon 300 par défaut). */
test('nombre de lignes du journal borné', async () => {
  const { cookie } = await req('', 'POST', '/api/login', { username: 'admin', password: PW2 });
  const id = fake.findContainer('web').Id;
  const asked = async tail => {
    fake.calls.length = 0;
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/containers/${id}/logs?tail=${encodeURIComponent(tail)}`, { headers: { Cookie: cookie }, signal: ctrl.signal });
    await res.body.getReader().read();
    ctrl.abort();
    const call = fake.calls.find(c => c.includes('/logs?'));
    return new URLSearchParams(call.split('?')[1]).get('tail');
  };
  assert.equal(await asked('50'), '50');
  assert.equal(await asked('-1'), '300', 'négatif : valeur par défaut (pas « tout le journal »)');
  assert.equal(await asked('0'), '300');
  assert.equal(await asked('999999'), '5000', 'plafonné');
  assert.equal(await asked('all'), '300');
  assert.equal(await asked('1e9'), '300');
  assert.equal(await asked('12.5'), '300');
});

/* Audit, bug caché de l'étape 1 : 20 journaux ouverts au plus, même si les demandes arrivent toutes en même temps ;
   et les places sont rendues quand les journaux se ferment (aucune fuite). */
test('20 journaux au plus, même demandés tous en même temps ; places rendues ensuite', async () => {
  const { cookie } = await req('', 'POST', '/api/login', { username: 'admin', password: PW2 });
  const id = fake.findContainer('web').Id;
  await new Promise(ok => setTimeout(ok, 300));   // les journaux des tests précédents sont refermés
  const burst = async n => {
    const ctrls = Array.from({ length: n }, () => new AbortController());
    const res = await Promise.all(ctrls.map(c => fetch(`${base}/api/containers/${id}/logs`, { headers: { Cookie: cookie }, signal: c.signal })));
    const codes = res.map(r => r.status);
    for (const c of ctrls) c.abort();
    await new Promise(ok => setTimeout(ok, 300));
    return codes;
  };
  const first = await burst(25);
  assert.equal(first.filter(c => c === 200).length, 20, `ouverts : ${first.filter(c => c === 200).length}`);
  assert.equal(first.filter(c => c === 429).length, 5);
  const again = await burst(20);
  assert.equal(again.filter(c => c === 200).length, 20, 'toutes les places sont rendues après fermeture');
});

/* Bug caché (étape 5) : le navigateur abandonne pendant que Dockage attend Docker. Le journal ne doit pas rester ouvert
   côté Docker, et la place doit être rendue. */
test('demande abandonnée pendant l’attente de Docker : rien ne reste ouvert, la place est rendue', async () => {
  const { cookie } = await req('', 'POST', '/api/login', { username: 'admin', password: PW2 });
  const id = fake.findContainer('web').Id;
  fake.slow = 400;
  try {
    const ctrls = Array.from({ length: 20 }, () => new AbortController());
    const pending = ctrls.map(c => fetch(`${base}/api/containers/${id}/logs`, { headers: { Cookie: cookie }, signal: c.signal }).catch(() => null));
    await new Promise(ok => setTimeout(ok, 150));
    for (const c of ctrls) c.abort();          // abandon pendant que Docker « réfléchit »
    await Promise.all(pending);
    await new Promise(ok => setTimeout(ok, 1500));
  } finally { fake.slow = 0; }
  const ctrl = new AbortController();
  const r = await fetch(`${base}/api/containers/${id}/logs`, { headers: { Cookie: cookie }, signal: ctrl.signal });
  ctrl.abort();
  assert.equal(r.status, 200, 'les 20 places ont été rendues');
});
