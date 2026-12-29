'use strict';
/* Tests d'intégration HTTP de bout en bout (durcissement post-audit v0.11.5) :
   - WebAuthn / Passkeys complet (mot de passe requis, vérification origin + rpIdHash + signCount, session créée)
   - Jetons API (PAT) : mot de passe requis, portées read/operate, blocage routes admin, rate-limit Bearer
   - Édition de conteneur (POST /api/containers/:id/edit) : préservation/fusion Env + recréation valide
   - Webhooks entrants : mot de passe requis, refus ?token= en URL, X-Dockage-Token en en-tête
   - STACKS_DIRS : mot de passe requis sur PUT /api/stacks/dirs
   - Continuité de session self-update par empreinte SHA-256 sans sid en clair */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createFakeDocker } = require('./fake-docker');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-audit-e2e-'));
const sock = path.join(dir, 'docker.sock');
const fake = createFakeDocker(sock);
const PORT = 4420 + Math.floor(Math.random() * 40);
const base = `http://127.0.0.1:${PORT}`;
const PW = 'MotDePasseTresSolide_2026!';
let proc, setupCode = '', adminCookie = '', webId = '';

async function http(method, url, { body, cookie = adminCookie, origin = base, headers = {} } = {}) {
  const h = {
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(origin ? { Origin: origin } : {}),
    ...(cookie ? { Cookie: cookie } : {}),
    ...headers,
  };
  const res = await fetch(base + url, {
    method,
    redirect: 'manual',
    headers: h,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  let data = null;
  try { data = await res.json(); } catch {}
  return { status: res.status, data, setCookies, headers: res.headers };
}

function buildAuthData(rpId, flags, signCount) {
  const rpHash = crypto.createHash('sha256').update(rpId, 'utf8').digest();
  const buf = Buffer.alloc(37);
  rpHash.copy(buf, 0);
  buf[32] = flags;
  buf.writeUInt32BE(signCount, 33);
  return buf;
}

test.before(async () => {
  await fake.listen();
  fake.addImage('nginx:latest', { config: { Env: ['NGINX_PORT=80'] } });
  fake.addImage('dockage:local', { local: true });
  const c = fake.run('app-web', {
    Image: 'nginx:latest',
    Env: ['EXISTING_SECRET=keep_me', 'OLD_VAR=remove_me', 'NGINX_PORT=80'],
  });
  webId = c.Id;
  fake.run('dockage', { Image: 'dockage:local', Labels: { 'dockage.self': 'true' } });

  proc = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      DOCKER_SOCKET: sock,
      DATA_DIR: path.join(dir, 'data'),
      LISTEN_PORT: String(PORT),
      NO_SCHEDULER: '1',
      DOCKAGE_TEST_TIMING: '1',
      DOMAIN: '',
      TRUST_PROXY: '',
      SECRET_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    },
  });
  let out = '';
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Démarrage trop long : ' + out)), 8000);
    proc.stdout.on('data', d => {
      out += d;
      const m = /Code d'installation : (\S+)/.exec(out);
      if (m) setupCode = m[1];
      if (setupCode && /joignable/.test(out)) { clearTimeout(t); resolve(); }
    });
    proc.stderr.on('data', d => { out += d; });
  });

  const setupRes = await http('POST', '/api/setup', {
    cookie: '',
    body: { code: setupCode, username: 'admin', password: PW },
  });
  assert.equal(setupRes.status, 200);
  adminCookie = setupRes.setCookies.map(c => c.split(';')[0]).join('; ');
  assert.ok(adminCookie.includes('dsid='));
});

test.after(async () => {
  proc?.kill();
  await fake.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('STACKS_DIRS : modification refusée sans mot de passe, acceptée avec mot de passe', async () => {
  const noPw = await http('PUT', '/api/stacks/dirs', { body: { dirs: ['/opt/stacks'] } });
  assert.equal(noPw.status, 403);

  const ok = await http('PUT', '/api/stacks/dirs', { body: { dirs: ['/opt/stacks'], password: PW } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data.dirs, ['/opt/stacks']);
});

test('Édition conteneur (POST /api/containers/:id/edit) : préserve les secrets existants, fusionne Env et applique limites', async () => {
  const editRes = await http('POST', `/api/containers/${webId}/edit`, {
    body: {
      restart: 'unless-stopped',
      memLimitMb: 256,
      env: ['NEW_FLAG=enabled', '-OLD_VAR'],
    },
  });
  assert.equal(editRes.status, 200);
  assert.ok(editRes.data.newId);
  assert.notEqual(editRes.data.newId, webId);

  const rawInspect = await http('GET', `/api/containers/${editRes.data.newId}?raw=1`);
  assert.equal(rawInspect.status, 200);
  const env = rawInspect.data.Config.Env || [];
  assert.ok(env.includes('EXISTING_SECRET=keep_me'), 'variable existante préservée');
  assert.ok(env.includes('NEW_FLAG=enabled'), 'nouvelle variable ajoutée');
  assert.ok(!env.some(e => e.startsWith('OLD_VAR=')), 'variable -OLD_VAR supprimée');
  assert.equal(rawInspect.data.HostConfig.RestartPolicy.Name, 'unless-stopped');
  assert.equal(rawInspect.data.HostConfig.Memory, 256 * 1024 * 1024);
  webId = editRes.data.newId;
});

test('WebAuthn / Passkeys : enrôlement protégé, vérification origin + rpIdHash + signCount, connexion complète', async () => {
  // 1. Refusé sans mot de passe
  const badReg = await http('POST', '/api/passkeys/register/start', { body: {} });
  assert.equal(badReg.status, 403);

  // 2. Début d'enrôlement avec mot de passe
  const startReg = await http('POST', '/api/passkeys/register/start', { body: { password: PW } });
  assert.equal(startReg.status, 200);
  assert.equal(startReg.data.publicKey.rp.id, '127.0.0.1');

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spkiB64u = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const credId = crypto.randomBytes(24).toString('base64url');

  // 3. Origine usurpée refusée
  const evilCd = Buffer.from(JSON.stringify({
    type: 'webauthn.create',
    challenge: startReg.data.publicKey.challenge,
    origin: 'https://evil.example.com',
  })).toString('base64url');
  const badOrigin = await http('POST', '/api/passkeys/register/finish', {
    body: { challengeId: startReg.data.challengeId, name: 'Evil', credId, publicKeySpki: spkiB64u, clientDataJSON: evilCd },
  });
  assert.equal(badOrigin.status, 400);

  // 4. Enrôlement légitime avec authenticatorData valide (signCount = 1)
  const startReg2 = await http('POST', '/api/passkeys/register/start', { body: { password: PW } });
  const goodRegCd = Buffer.from(JSON.stringify({
    type: 'webauthn.create',
    challenge: startReg2.data.publicKey.challenge,
    origin: base,
  })).toString('base64url');
  const regAuthData = buildAuthData('127.0.0.1', 0x05, 1).toString('base64url');
  const finReg = await http('POST', '/api/passkeys/register/finish', {
    body: {
      challengeId: startReg2.data.challengeId,
      name: 'YubiKey Test',
      credId,
      publicKeySpki: spkiB64u,
      authenticatorData: regAuthData,
      clientDataJSON: goodRegCd,
    },
  });
  assert.equal(finReg.status, 201);
  const pkId = finReg.data.id;

  // /api/status annonce désormais passkeys: true
  const st = await http('GET', '/api/status', { cookie: '' });
  assert.equal(st.data.passkeys, true);

  // 5. Mauvais rpIdHash refusé à l'authentification
  const auth1 = await http('POST', '/api/passkeys/auth/start', { cookie: '', body: {} });
  assert.equal(auth1.status, 200);
  const badRpBuf = buildAuthData('other.domain.tld', 0x05, 2);
  const cd1Buf = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: auth1.data.publicKey.challenge, origin: base }));
  const sig1 = crypto.sign('sha256', Buffer.concat([badRpBuf, crypto.createHash('sha256').update(cd1Buf).digest()]), privateKey);
  const badRpRes = await http('POST', '/api/passkeys/auth/finish', {
    cookie: '',
    body: {
      challengeId: auth1.data.challengeId,
      credId,
      authenticatorData: badRpBuf.toString('base64url'),
      clientDataJSON: cd1Buf.toString('base64url'),
      signature: sig1.toString('base64url'),
    },
  });
  assert.equal(badRpRes.status, 401);

  // 6. Authentification valide (signCount = 2) -> ouvre une vraie session cookie
  const auth2 = await http('POST', '/api/passkeys/auth/start', { cookie: '', body: {} });
  const goodAuthBuf = buildAuthData('127.0.0.1', 0x05, 2);
  const cd2Buf = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: auth2.data.publicKey.challenge, origin: base }));
  const sig2 = crypto.sign('sha256', Buffer.concat([goodAuthBuf, crypto.createHash('sha256').update(cd2Buf).digest()]), privateKey);
  const okAuth = await http('POST', '/api/passkeys/auth/finish', {
    cookie: '',
    body: {
      challengeId: auth2.data.challengeId,
      credId,
      authenticatorData: goodAuthBuf.toString('base64url'),
      clientDataJSON: cd2Buf.toString('base64url'),
      signature: sig2.toString('base64url'),
    },
  });
  assert.equal(okAuth.status, 200);
  const pkCookie = okAuth.setCookies.map(c => c.split(';')[0]).join('; ');
  assert.ok(pkCookie.includes('dsid='));
  const ovWithPk = await http('GET', '/api/overview', { cookie: pkCookie });
  assert.equal(ovWithPk.status, 200);

  // 7. Compteur non croissant (signCount = 2 rejoué) refusé (anti-clonage)
  const auth3 = await http('POST', '/api/passkeys/auth/start', { cookie: '', body: {} });
  const replayBuf = buildAuthData('127.0.0.1', 0x05, 2);
  const cd3Buf = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: auth3.data.publicKey.challenge, origin: base }));
  const sig3 = crypto.sign('sha256', Buffer.concat([replayBuf, crypto.createHash('sha256').update(cd3Buf).digest()]), privateKey);
  const replayRes = await http('POST', '/api/passkeys/auth/finish', {
    cookie: '',
    body: {
      challengeId: auth3.data.challengeId,
      credId,
      authenticatorData: replayBuf.toString('base64url'),
      clientDataJSON: cd3Buf.toString('base64url'),
      signature: sig3.toString('base64url'),
    },
  });
  assert.equal(replayRes.status, 401);

  // 8. Suppression acceptée avec mot de passe
  assert.equal((await http('DELETE', `/api/passkeys/${pkId}`, { body: { password: PW } })).status, 200);
});

test('Jetons API (PAT) : portées read/operate, interdiction des routes admin et révocation protégée', async () => {
  // Réouvre une session propre (les tests négatifs WebAuthn précédents ont incrémenté le compteur d'échecs de l'appareil)
  const relogin = await http('POST', '/api/login', { cookie: '', body: { username: 'admin', password: PW } });
  assert.equal(relogin.status, 200);
  adminCookie = relogin.setCookies.map(c => c.split(';')[0]).join('; ');

  assert.equal((await http('POST', '/api/tokens', { body: { name: 'NoPW' } })).status, 403);

  const readTok = await http('POST', '/api/tokens', { body: { name: 'HA Read', scope: 'read', password: PW } });
  assert.equal(readTok.status, 201);
  const opTok = await http('POST', '/api/tokens', { body: { name: 'CI Operate', scope: 'operate', password: PW } });
  assert.equal(opTok.status, 201);

  // Jeton read : lecture OK sans cookie ni Origin, écriture refusée (403)
  const r1 = await http('GET', '/api/images', {
    cookie: '',
    origin: '',
    headers: { Authorization: `Bearer ${readTok.data.token}` },
  });
  assert.equal(r1.status, 200);

  const rWrite = await http('POST', `/api/containers/${webId}/restart`, {
    cookie: '',
    origin: '',
    headers: { Authorization: `Bearer ${readTok.data.token}` },
    body: {},
  });
  assert.equal(rWrite.status, 403);

  // Jeton operate : exploitation OK, mais routes admin/sécurité interdites (403)
  const opOk = await http('POST', `/api/containers/${webId}/restart`, {
    cookie: '',
    origin: '',
    headers: { Authorization: `Bearer ${opTok.data.token}` },
    body: {},
  });
  assert.equal(opOk.status, 200);

  for (const forbidden of ['/api/tokens', '/api/passkeys', '/api/webhooks', '/api/notify']) {
    const res = await http('GET', forbidden, {
      cookie: '',
      origin: '',
      headers: { Authorization: `Bearer ${opTok.data.token}` },
    });
    assert.equal(res.status, 403, `PAT bloqué sur ${forbidden}`);
  }
  const dirAttempt = await http('PUT', '/api/stacks/dirs', {
    cookie: '',
    origin: '',
    headers: { Authorization: `Bearer ${opTok.data.token}` },
    body: { dirs: ['/'], password: PW },
  });
  assert.equal(dirAttempt.status, 403);

  // Révocation protégée par mot de passe
  assert.equal((await http('DELETE', `/api/tokens/${readTok.data.meta.id}`, { body: {} })).status, 403);
  assert.equal((await http('DELETE', `/api/tokens/${readTok.data.meta.id}`, { body: { password: PW } })).status, 200);
});

test('Webhooks GitOps : création protégée, secret interdit en URL (?token=), exigé en en-tête', async () => {
  assert.equal((await http('POST', '/api/webhooks', { body: { name: 'Hook', project: 'demo' } })).status, 403);
  const created = await http('POST', '/api/webhooks', {
    body: { name: 'Hook', project: 'demo', password: PW },
  });
  assert.equal(created.status, 201);
  const { hook, secret } = created.data;

  // Secret passé dans l'URL -> refusé 400 (anti-fuite logs proxy)
  const queryAttempt = await http('POST', `/api/hooks/${hook.id}?token=${encodeURIComponent(secret)}`, {
    cookie: '',
    origin: '',
    body: {},
  });
  assert.equal(queryAttempt.status, 400);

  // Mauvais secret en en-tête -> 403
  const badSecret = await http('POST', `/api/hooks/${hook.id}`, {
    cookie: '',
    origin: '',
    headers: { 'X-Dockage-Token': 'mauvais' },
    body: {},
  });
  assert.equal(badSecret.status, 403);

  // Bon secret en en-tête -> authentifié (404 car stack 'demo' absente sur disque, mais le hook est accepté et compté)
  const goodSecret = await http('POST', `/api/hooks/${hook.id}`, {
    cookie: '',
    origin: '',
    headers: { 'X-Dockage-Token': secret },
    body: {},
  });
  assert.equal(goodSecret.status, 404);

  // Appel immédiat suivant -> bloqué par le cooldown 10 s (429)
  const cooldownRes = await http('POST', `/api/hooks/${hook.id}`, {
    cookie: '',
    origin: '',
    headers: { 'X-Dockage-Token': secret },
    body: {},
  });
  assert.equal(cooldownRes.status, 429);

  assert.equal((await http('DELETE', `/api/webhooks/${hook.id}`, { body: { password: PW } })).status, 200);
});

test('Sessions self-update : snapshot ne contient jamais le sid en clair et restaure une seule fois par hash', () => {
  const sessions = require('../src/sessions');
  const fakeReq = { headers: { host: '127.0.0.1:3000' }, socket: {} };
  const setCookie = sessions.start(fakeReq, '127.0.0.1', 'devkey');
  const sid = /dsid=([a-f0-9]{64})/.exec(setCookie)[1];

  const snap = sessions.snapshot(sid);
  assert.ok(snap);
  assert.equal(snap.sid, undefined, 'aucun sid en clair dans le snapshot');
  assert.match(snap.sidHash, /^[a-f0-9]{64}$/);
  assert.notEqual(snap.sidHash, sid);

  sessions.end(sid);
  assert.equal(sessions.authed({ headers: { cookie: `dsid=${sid}` }, socket: {} }), false);

  assert.equal(sessions.restore(snap), true);
  assert.equal(sessions.authed({ headers: { cookie: `dsid=${sid}` }, socket: {} }), true);
});
