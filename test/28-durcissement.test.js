'use strict';
/* Durcissement sécurité & fiabilité :
   - SSRF registres (realmAllowed + remoteDigest vers IP réservées dont fd00:ec2::254) ;
   - resolveTarget fail-closed sur erreur DNS, clientIp (validation IP + ::ffff:), sameOrigin (:443/:80 et casse) ;
   - AES-256-GCM : tag complet 16 octets exigé, AAD strict (v2:), rétrocompatibilité anciens chiffrés ;
   - Secret TOTP chiffré + codes de secours HMAC quand SECRET_KEY est présent, changement de mot de passe exigeant la 2FA ;
   - Sessions (staleCookie HTTPS, touch sur session expirée), db.auto sans prototype, 413 Connection: close, compose/dockerignore. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');

const ROOT = path.join(__dirname, '..');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-hard-mod-'));   // jamais le vrai dossier data/
const KEY = 'b1c2d3e4f5a60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const PW = 'unmotdepasselong';

function totp(secret) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secret.replace(/=+$/, '')) bits += A.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = crypto.createHmac('sha1', key).update(msg).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}

/* ---------- 1. Registre & réseau ---------- */
test('registre : realmAllowed et remoteDigest refusent les IP réservées (169.254.169.254, fd00:ec2::254, 0.0.0.0) et privées depuis un registre public', async () => {
  const { realmAllowed, remoteDigest } = require('../src/registry');
  assert.equal(realmAllowed('https://169.254.169.254/latest/meta-data', 'https://ghcr.io'), false);
  assert.equal(realmAllowed('https://[fd00:ec2::254]/latest/meta-data', 'https://ghcr.io'), false);
  assert.equal(realmAllowed('https://0.0.0.0/token', 'https://ghcr.io'), false);
  assert.equal(realmAllowed('https://192.168.1.20/token', 'https://ghcr.io'), false, 'registre public → IP LAN refusée');
  assert.equal(realmAllowed('https://127.0.0.1:8443/token', 'https://registry-1.docker.io'), false, 'registre public → loopback refusé');
  assert.equal(realmAllowed('https://100.100.100.200/token', 'https://ghcr.io'), false, 'registre public → CGNAT/IMDS refusé');
  await assert.rejects(remoteDigest('169.254.169.254/app:1'), /refusée/);
});

test('réseau : isReservedIp, resolveTarget fail-closed, clientIp et sameOrigin normalisés', async () => {
  const { isReservedIp, resolveTarget, sameOrigin, staleCookie } = {
    ...require('../src/net'),
    ...require('../src/sessions'),
  };
  assert.equal(isReservedIp('169.254.169.254'), true);
  assert.equal(isReservedIp('::ffff:169.254.169.254'), true);
  assert.equal(isReservedIp('fd00:ec2::254'), true);
  assert.equal(isReservedIp('192.168.1.20'), false);

  const missing = await resolveTarget('domaine-qui-nexiste-pas-du-tout.invalid');
  assert.ok(missing.error, 'erreur DNS : refusé (fail-closed)');
  assert.equal(missing.dnsError, true);

  assert.equal(sameOrigin({ headers: { origin: 'https://docker.example.com', host: 'DOCKER.EXAMPLE.COM:443' } }), true);
  assert.equal(sameOrigin({ headers: { origin: 'http://nas.local', host: 'nas.local:80' } }), true);
  assert.equal(sameOrigin({ headers: { origin: 'https://evil.example.com', host: 'docker.example.com' } }), false);

  // staleCookie : efface un ancien dsid sur requête HTTPS
  assert.match(staleCookie({ socket: { encrypted: true }, headers: { cookie: 'dsid=abc' } }) || '', /^dsid=;.*Max-Age=0/);
  assert.equal(staleCookie({ socket: { encrypted: false }, headers: { cookie: 'dsid=abc' } }), null);
});

/* ---------- 2. Crypto : tag 16 octets + AAD + rétrocompatibilité ---------- */
test('secrets : AAD strict (v2:), tag tronqué refusé, anciens chiffrés toujours lisibles', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-sec-'));
  const script = `
    const assert = require('node:assert'), crypto = require('crypto');
    const secrets = require('./src/secrets');
    const { db } = require('./src/store');
    const g = secrets.seal('mon-jeton', 'gotify');
    assert.ok(g.startsWith('v2:'));
    assert.equal(secrets.open(g, 'gotify'), 'mon-jeton');
    assert.equal(secrets.open(g, 'email'), null, 'échange vers un autre usage refusé (AAD)');
    assert.equal(secrets.open(g), null, 'ouverture sans AAD refusée sur v2');
    // Tag tronqué (4 octets au lieu de 16) : refusé
    const raw = Buffer.from(g.slice(3), 'base64');
    assert.equal(secrets.open('v2:' + raw.subarray(0, 16).toString('base64'), 'gotify'), null);
    // Ancien chiffré sans v2: (compatibilité db.json existant)
    const k = crypto.scryptSync(process.env.SECRET_KEY, Buffer.from(db.secretSalt, 'base64'), 32);
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', k, iv);
    const enc = Buffer.concat([c.update('ancien-secret', 'utf8'), c.final()]);
    const legacy = Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
    assert.equal(secrets.open(legacy, 'gotify'), 'ancien-secret');
    // HMAC codes de secours
    const h = secrets.hmac('dockage-recovery:ABCD');
    assert.ok(h.startsWith('h:') && h.length === 66);
  `;
  const r = require('child_process').spawnSync(process.execPath, ['-e', script], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dir, SECRET_KEY: KEY },
    encoding: 'utf8',
  });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

/* ---------- 3. Intégration serveur : TOTP chiffré, /api/password + 2FA, db.auto, 413, clientIp ---------- */
test('serveur : TOTP chiffré, codes HMAC, 2FA exigée sur /api/password, db.auto sain et 413 ferme la connexion', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-hard-'));
  const DATA = path.join(dir, 'data'), sock = path.join(dir, 'docker.sock');
  const fake = createFakeDocker(sock);
  await fake.listen();
  fake.addImage('nginx:latest');
  fake.run('constructor', { Image: 'nginx:latest' });

  const PORT = 4230 + Math.floor(Math.random() * 20);
  const base = `http://127.0.0.1:${PORT}`;
  const proc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: DATA, LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '1', SECRET_KEY: KEY },
  });
  let out = '', code = '';
  try {
    await new Promise((ok, ko) => {
      const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
      proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
      proc.stderr.on('data', d => { out += d; });
    });
    assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/, 'code sans caractères ambigus 0/O/1/I');

    let cookie = '';
    const req = async (method, url, body, extra = {}) => {
      const res = await fetch(base + url, {
        method,
        headers: { Origin: base, ...(body !== undefined && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }), ...extra },
        body: typeof body === 'string' ? body : body !== undefined ? JSON.stringify(body) : undefined,
      });
      const sc = res.headers.getSetCookie().find(c => c.startsWith('dsid='));
      if (sc) cookie = sc.split(';')[0];
      return { status: res.status, data: await res.json().catch(() => null), headers: res.headers };
    };

    assert.equal((await req('POST', '/api/setup', { code, username: 'admin', password: PW })).status, 200);

    // db.auto sans prototype : un conteneur nommé « constructor » ne doit pas être « auto: true »
    const ov = await req('GET', '/api/overview');
    assert.equal(ov.status, 200);
    assert.equal(ov.data.containers.find(c => c.name === 'constructor').auto, false);

    // Corps trop gros → 413 + Connection: close
    const big = await req('POST', '/api/password', 'x'.repeat(70000), { 'Content-Type': 'application/json' });
    assert.equal(big.status, 413);
    assert.equal(big.headers.get('connection'), 'close');

    // X-Forwarded-For invalide ignoré (repli sur IP directe)
    await req('POST', '/api/containers/constructor/update', {}, { 'X-Forwarded-For': 'pas-une-ip' });
    const logs = (await req('GET', '/api/log')).data;
    assert.equal(logs[0].ip, '127.0.0.1');

    // Activer la 2FA : secret chiffré dans db.json, codes de secours en HMAC (h:...)
    const s = await req('POST', '/api/2fa/start', { password: PW });
    assert.equal(s.status, 200);
    const en = await req('POST', '/api/2fa/enable', { code: totp(s.data.secret) });
    assert.equal(en.status, 200);
    const disk = fs.readFileSync(path.join(DATA, 'db.json'), 'utf8');
    assert.ok(!disk.includes(s.data.secret), 'secret TOTP chiffré sur le disque');
    const parsed = JSON.parse(disk);
    assert.ok(parsed.admin.totp.sealed?.startsWith('v2:'), 'TOTP scellé avec AAD v2');
    assert.ok(parsed.admin.recovery.every(h => h.startsWith('h:')), 'codes de secours en HMAC');

    // Changement de mot de passe : 2FA exigée (403 sans code, 200 avec code de secours)
    const no2fa = await req('POST', '/api/password', { current: PW, password: 'nouveaumotdepasse123' });
    assert.equal(no2fa.status, 403);
    const with2fa = await req('POST', '/api/password', { current: PW, password: 'nouveaumotdepasse123', code: en.data.recovery[0] });
    assert.equal(with2fa.status, 200);
  } finally {
    proc.kill();
    await new Promise(r => proc.exitCode !== null ? r() : (proc.once('exit', r), setTimeout(r, 1500)));
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------- 4. Déploiement Docker ---------- */
test('Docker : tmpfs noexec,nosuid,nodev et .dockerignore complet', () => {
  const compose = fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
  assert.match(compose, /\/tmp:size=16m,mode=1777,noexec,nosuid,nodev/);
  const ignore = fs.readFileSync(path.join(ROOT, '.dockerignore'), 'utf8');
  assert.match(ignore, /^\.env\.\*$/m);
  assert.match(ignore, /^\.git$/m);
});
