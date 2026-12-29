'use strict';
/* Audit, point 8 : double authentification (codes à 6 chiffres, norme TOTP RFC 6238) et codes de secours.
   Les codes sont calculés ici indépendamment de Dockage : le test vérifie qu'il suit bien la norme. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-2fa-'));
const DATA = path.join(dir, 'data');
const sock = path.join(dir, 'docker.sock');
const fake = createFakeDocker(sock);
const PORT = 4070 + Math.floor(Math.random() * 9);
const base = `http://127.0.0.1:${PORT}`;
const PW = 'unmotdepasselong';
let proc, code = '', cookie = '', ipN = 0;

// TOTP (RFC 6238) : HMAC-SHA1, pas de 30 s, 6 chiffres.
function totp(secret, offset = 0) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secret.replace(/=+$/, '')) bits += A.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = crypto.createHmac('sha1', key).update(msg).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
// Chaque appel vient d'une adresse différente (TRUST_PROXY=1) : la limite par adresse ne gêne pas les tests.
async function req(method, url, body, { keep = true, jar } = {}) {
  const c = jar ?? cookie;
  const res = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', 'X-Forwarded-For': `10.9.0.${++ipN % 250 + 1}`, ...(c && { Cookie: c }) }, body: body && JSON.stringify(body) });
  const sc = res.headers.get('set-cookie'); if (sc && keep) cookie = sc.split(';')[0];
  let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data, cookie: sc ? sc.split(';')[0] : null };
}
const login = (body) => req('POST', '/api/login', { username: 'admin', ...body }, { keep: false, jar: '' });
const waitNextStep = () => new Promise(ok => setTimeout(ok, 30000 - (Date.now() % 30000) + 200));

test.before(async () => {
  await fake.listen();
  proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: DATA, LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '1' } });
  let out = '';
  await new Promise((ok, ko) => {
    const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
    proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
    proc.stderr.on('data', d => { out += d; });
  });
  assert.equal((await req('POST', '/api/setup', { code, username: 'admin', password: PW })).status, 200);
});
test.after(async () => { proc?.kill(); await fake.close(); });

let secret, recovery;

test('activation : mot de passe exigé, puis un premier code juste ; 10 codes de secours donnés une fois', async () => {
  assert.equal((await req('GET', '/api/2fa')).data.enabled, false);
  assert.equal((await req('POST', '/api/2fa/start', { password: 'mauvaismotdepasse' })).status, 403);
  const s = await req('POST', '/api/2fa/start', { password: PW });
  assert.equal(s.status, 200);
  secret = s.data.secret;
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.match(s.data.uri, /^otpauth:\/\/totp\/Dockage:admin\?secret=[A-Z2-7]{32}&issuer=Dockage/);
  assert.equal((await req('POST', '/api/2fa/enable', { code: '000000' === totp(secret) ? '111111' : '000000' })).status, 400, 'mauvais code : pas activée');
  const e = await req('POST', '/api/2fa/enable', { code: totp(secret) });
  assert.equal(e.status, 200);
  recovery = e.data.recovery;
  assert.equal(recovery.length, 10);
  assert.match(recovery[0], /^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);
  assert.deepEqual((await req('GET', '/api/2fa')).data, { enabled: true, recoveryLeft: 10 });
  const db = JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8'));
  assert.ok(!JSON.stringify(db).includes(recovery[0]), 'les codes de secours ne sont pas gardés en clair');
});

test('connexion : le code est demandé sans dire si le mot de passe est bon', async () => {
  const good = await login({ password: PW }), bad = await login({ password: 'mauvaismotdepasse' });
  assert.equal(good.status, 401); assert.equal(bad.status, 401);
  assert.deepEqual(good.data, bad.data, 'même réponse, mot de passe bon ou faux');
  assert.equal(good.data.otp, true);
});

test('connexion : mot de passe + code juste → entrée ; même code rejoué → refusé ; mauvais code → refusé', async () => {
  await waitNextStep();   // un code neuf (celui de l'activation est déjà utilisé)
  const c = totp(secret);
  const ok = await login({ password: PW, otp: c });
  assert.equal(ok.status, 200, ok.data?.error);
  assert.ok(ok.cookie);
  assert.equal((await login({ password: PW, otp: c })).status, 401, 'un code ne sert qu’une fois');
  assert.equal((await login({ password: PW, otp: '123456' === totp(secret) ? '654321' : '123456' })).status, 401);
  const wrongPw = await login({ password: 'mauvaismotdepasse', otp: totp(secret) });
  assert.equal(wrongPw.status, 401);
});

test('code de secours : accepté une seule fois', async () => {
  const r = recovery[0].toLowerCase().replace(/-/g, ' ');   // saisi en minuscules, avec des espaces : accepté
  assert.equal((await login({ password: PW, otp: r })).status, 200);
  assert.equal((await login({ password: PW, otp: recovery[0] })).status, 401, 'déjà utilisé');
  assert.equal((await req('GET', '/api/2fa')).data.recoveryLeft, 9);
});

test('nouveaux codes de secours : mot de passe et code exigés ; les anciens ne marchent plus', async () => {
  assert.equal((await req('POST', '/api/2fa/recovery', { password: 'mauvaismotdepasse', code: recovery[1] })).status, 403);
  const r = await req('POST', '/api/2fa/recovery', { password: PW, code: recovery[1] });
  assert.equal(r.status, 200);
  assert.equal(r.data.recovery.length, 10);
  assert.equal((await login({ password: PW, otp: recovery[2] })).status, 401, 'ancien code : refusé');
  recovery = r.data.recovery;
});

test('désactivation : mot de passe et code exigés', async () => {
  assert.equal((await req('POST', '/api/2fa/disable', { password: PW, code: '' })).status, 403);
  assert.equal((await req('POST', '/api/2fa/disable', { password: PW, code: recovery[1] })).status, 200);
  assert.equal((await req('GET', '/api/2fa')).data.enabled, false);
  assert.equal((await login({ password: PW })).status, 200, 'plus de code demandé');
});

test('téléphone perdu : le fichier data/sans-2fa, déposé sur le NAS, désactive la double authentification', async () => {
  const s = await req('POST', '/api/2fa/start', { password: PW });
  await waitNextStep();
  assert.equal((await req('POST', '/api/2fa/enable', { code: totp(s.data.secret) })).status, 200);
  assert.equal((await login({ password: PW })).status, 401);
  fs.writeFileSync(path.join(DATA, 'sans-2fa'), '');
  assert.equal((await login({ password: 'mauvaismotdepasse' })).status, 401, 'il faut quand même le bon mot de passe');
  assert.ok(fs.existsSync(path.join(DATA, 'sans-2fa')), 'fichier gardé tant que le bon mot de passe n’a pas été donné');
  assert.equal((await login({ password: PW })).status, 200);
  assert.ok(!fs.existsSync(path.join(DATA, 'sans-2fa')), 'fichier supprimé une fois utilisé');
  assert.equal((await req('GET', '/api/2fa')).data.enabled, false);
});
