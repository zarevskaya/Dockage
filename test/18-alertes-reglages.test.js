'use strict';
/* Alertes Gotify et e-mail, partie réglages (comme CometSSH). Sécurité :
   - jeton Gotify et mot de passe d'e-mail chiffrés avec SECRET_KEY (.env), jamais renvoyés au navigateur ;
   - mot de passe de Dockage exigé pour modifier (sinon un intrus connecté couperait les alertes en silence) ;
   - Gotify en HTTPS seulement, redirections refusées ; adresses réservées refusées ; e-mail sans mot de passe en clair ;
   - essais limités (pas un outil pour sonder le réseau). */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');
const { certificat, fauxGotify, fauxSmtp } = require('./fake-notify');

const PW = 'unmotdepasselong', TOKEN = 'JetonGotify_Secret42', MAILPASS = 'MotDePasseMail_Secret42';
const KEY = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2';
let cert, gotify, gotifyHttp, gotifyRedir, smtp;

// Démarre un Dockage (avec ou sans SECRET_KEY), crée le compte, renvoie { req, stop, data }.
let nextPort = 4160 + Math.floor(Math.random() * 20);
async function dockage(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-alertes-'));
  const sock = path.join(dir, 'docker.sock'), data = path.join(dir, 'data');
  const fake = createFakeDocker(sock); await fake.listen();
  const port = nextPort++;   // deux Dockage peuvent tourner ensemble ici : jamais le même port (sinon on parle au mauvais)
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: data, LISTEN_PORT: String(port), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '',
      NODE_EXTRA_CA_CERTS: cert.cert, SECRET_KEY: KEY, ...extraEnv } });
  let out = '', code = '', cookie = '';
  const exited = new Promise(ok => proc.once('exit', c => ok(c)));
  await Promise.race([
    new Promise((ok, ko) => {
      const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
      proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
      proc.stderr.on('data', d => { out += d; });
    }),
    exited.then(c => { throw Object.assign(new Error('arrêt au démarrage'), { exitCode: c, out }); })])
    .catch(async e => { proc.kill(); await fake.close(); throw e; });   // sans cela, le faux Docker resterait ouvert
  const req = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: body && JSON.stringify(body) });
    const sc = r.headers.getSetCookie().find(c => c.startsWith('dsid=')); if (sc) cookie = sc.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  assert.equal((await req('POST', '/api/setup', { code, username: 'admin', password: PW })).status, 200);
  return { req, data, out: () => out, stop: async () => { proc.kill(); await exited; await fake.close(); } };
}

const SANS = { enabled: false, url: '' };
const MAIL_OFF = { enabled: false, host: '', port: 587, security: 'auto', user: '', from: '', to: [] };
const EVENTS = { login: true, blocked: true, available: true, updates: true, interrupted: true, disks: true, cve: true, health: true, agentOffline: true };
const body = (o = {}) => ({ current: PW, gotify: { ...SANS }, email: { ...MAIL_OFF }, events: { ...EVENTS }, ...o });
let app, lastTest = 0;
const essai = async channel => {   // un essai toutes les 3 s au plus (voulu)
  const w = lastTest + 3200 - Date.now(); if (w > 0) await new Promise(r => setTimeout(r, w));
  lastTest = Date.now();
  return app.req('POST', '/api/notify/test', { channel });
};

test.before(async () => {
  cert = certificat();
  gotify = await fauxGotify({ tls: cert });
  gotifyHttp = await fauxGotify();
  gotifyRedir = await fauxGotify({ tls: cert, redirectTo: `http://127.0.0.1:${gotifyHttp.address().port}/message` });
  smtp = await fauxSmtp();
  app = await dockage();
});
test.after(async () => { await app?.stop(); for (const s of [gotify, gotifyHttp, gotifyRedir, smtp]) s?.close(); fs.rmSync(cert.dir, { recursive: true, force: true }); });

test('au départ : rien d’actif, toutes les alertes cochées, la clé SECRET_KEY est vue', async () => {
  const r = (await app.req('GET', '/api/notify')).data;
  assert.equal(r.secretKey, true);
  assert.equal(r.gotify.enabled, false); assert.equal(r.gotify.hasToken, false);
  assert.equal(r.email.enabled, false); assert.equal(r.email.hasPassword, false);
  assert.deepEqual(r.events, EVENTS);
});

test('modifier exige le mot de passe de Dockage (403, sans déconnecter)', async () => {
  assert.equal((await app.req('PUT', '/api/notify', body({ current: undefined }))).status, 403);
  assert.equal((await app.req('PUT', '/api/notify', body({ current: 'mauvaismotdepasse' }))).status, 403);
  assert.equal((await app.req('GET', '/api/notify')).status, 200, 'toujours connecté');
});

test('Gotify : http:// refusé ; adresse avec identifiants refusée ; adresse e-mail invalide refusée', async () => {
  let r = await app.req('PUT', '/api/notify', body({ gotify: { enabled: true, url: `http://127.0.0.1:${gotifyHttp.address().port}`, token: TOKEN } }));
  assert.equal(r.status, 400); assert.match(r.data.error, /HTTPS/); assert.equal(r.data.field, 'gotify.url');
  r = await app.req('PUT', '/api/notify', body({ gotify: { enabled: true, url: 'https://moi:secret@localhost', token: TOKEN } }));
  assert.equal(r.status, 400);
  for (const bad of ['pas-une-adresse', 'a@b.fr\r\nBcc: espion@evil.com', 'x@y']) {
    r = await app.req('PUT', '/api/notify', body({ email: { ...MAIL_OFF, enabled: true, host: '127.0.0.1', port: 25, security: 'none', from: 'dockage@exemple.fr', to: [bad] } }));
    assert.equal(r.status, 400, bad); assert.equal(r.data.field, 'email.to');
  }
  assert.equal(gotifyHttp.requests.length, 0, 'rien n’est parti en clair');
});

test('Gotify en HTTPS : enregistré ; jeton chiffré sur le disque, jamais renvoyé ; essai reçu avec le jeton', async () => {
  const url = `https://localhost:${gotify.address().port}`;
  const r = await app.req('PUT', '/api/notify', body({ gotify: { enabled: true, url, token: TOKEN } }));
  assert.equal(r.status, 200, r.data?.error);
  const disk = fs.readFileSync(path.join(app.data, 'db.json'), 'utf8');
  assert.ok(!disk.includes(TOKEN), 'jeton absent en clair du disque');
  const g = (await app.req('GET', '/api/notify')).data;
  assert.equal(g.gotify.hasToken, true);
  assert.ok(!JSON.stringify(g).includes(TOKEN), 'jeton jamais renvoyé au navigateur');
  const t = await essai('gotify');
  assert.equal(t.status, 200, t.data?.error);
  const last = gotify.requests.at(-1);
  assert.equal(last.path, '/message'); assert.equal(last.token, TOKEN); assert.equal(last.ua, 'Dockage');
  assert.match(last.body.title, /Dockage/);
});

test('jeton gardé si on ne le renvoie pas ; effacé si on envoie un jeton vide', async () => {
  const url = `https://localhost:${gotify.address().port}`;
  assert.equal((await app.req('PUT', '/api/notify', body({ gotify: { enabled: true, url } }))).status, 200);
  assert.equal((await app.req('GET', '/api/notify')).data.gotify.hasToken, true);
  assert.equal((await app.req('PUT', '/api/notify', body({ gotify: { enabled: false, url, token: '' } }))).status, 200);
  assert.equal((await app.req('GET', '/api/notify')).data.gotify.hasToken, false);
});

test('Gotify qui redirige (par exemple vers http://) : refusé, le jeton ne part pas ailleurs', async () => {
  const before = gotifyHttp.requests.length;
  assert.equal((await app.req('PUT', '/api/notify', body({ gotify: { enabled: true, url: `https://localhost:${gotifyRedir.address().port}`, token: TOKEN } }))).status, 200);
  const t = await essai('gotify');
  assert.equal(t.status, 502); assert.match(t.data.error, /redirection/);
  assert.equal(gotifyHttp.requests.length, before, 'rien reçu sur le serveur http');
});

test('adresse réservée (métadonnées cloud 169.254.169.254) : refusée à l’envoi', async () => {
  assert.equal((await app.req('PUT', '/api/notify', body({ gotify: { enabled: true, url: 'https://169.254.169.254', token: TOKEN } }))).status, 200);
  const t = await essai('gotify');
  assert.equal(t.status, 502); assert.match(t.data.error, /réservée/);
});

test('e-mail : essai reçu, sujet [Dockage] ; mot de passe chiffré, jamais renvoyé ; jamais envoyé sans chiffrement', async () => {
  let r = await app.req('PUT', '/api/notify', body({ email: { enabled: true, host: '127.0.0.1', port: smtp.address().port, security: 'none', user: '', from: 'dockage@exemple.fr', to: ['moi@exemple.fr'] } }));
  assert.equal(r.status, 200, r.data?.error);
  let t = await essai('email');
  assert.equal(t.status, 200, t.data?.error);
  assert.match(smtp.messages.at(-1), /Subject: \[Dockage\]/);
  r = await app.req('PUT', '/api/notify', body({ email: { enabled: true, host: '127.0.0.1', port: smtp.address().port, security: 'none', user: 'moi', pass: MAILPASS, from: 'dockage@exemple.fr', to: ['moi@exemple.fr'] } }));
  assert.equal(r.status, 200, r.data?.error);
  assert.ok(!fs.readFileSync(path.join(app.data, 'db.json'), 'utf8').includes(MAILPASS), 'mot de passe absent en clair du disque');
  const g = (await app.req('GET', '/api/notify')).data;
  assert.equal(g.email.hasPassword, true);
  assert.ok(!JSON.stringify(g).includes(MAILPASS));
  const n = smtp.messages.length;
  t = await essai('email');
  assert.equal(t.status, 502); assert.match(t.data.error, /sans chiffrement/);
  assert.equal(smtp.messages.length, n);
});

test('essais limités : deux essais coup sur coup, le second est refusé', async () => {
  await essai('email');
  const r = await app.req('POST', '/api/notify/test', { channel: 'email' });
  assert.equal(r.status, 429);
});

test('sans SECRET_KEY : enregistrer un jeton ou un mot de passe est refusé avec la marche à suivre', async () => {
  const other = await dockage({ SECRET_KEY: '' });
  try {
    assert.equal((await other.req('GET', '/api/notify')).data.secretKey, false);
    const r = await other.req('PUT', '/api/notify', body({ gotify: { enabled: true, url: `https://localhost:${gotify.address().port}`, token: TOKEN } }));
    assert.equal(r.status, 400); assert.match(r.data.error, /SECRET_KEY/);
    // Sans secret (e-mail sans identifiant, relais local) : accepté.
    const ok = await other.req('PUT', '/api/notify', body({ email: { enabled: true, host: '127.0.0.1', port: smtp.address().port, security: 'none', user: '', from: 'dockage@exemple.fr', to: ['moi@exemple.fr'] } }));
    assert.equal(ok.status, 200, ok.data?.error);
  } finally { await other.stop(); }
});

test('essai Gotify avant enregistrement : utilise les valeurs saisies (sans écraser la config)', async () => {
  const url = `https://localhost:${gotify.address().port}`;
  const w = lastTest + 3200 - Date.now(); if (w > 0) await new Promise(r => setTimeout(r, w));
  lastTest = Date.now();
  const t = await app.req('POST', '/api/notify/test', { channel: 'gotify', gotify: { url, token: 'JetonEssaiNonEnregistre' } });
  assert.equal(t.status, 200, t.data?.error);
  const last = gotify.requests.at(-1);
  assert.equal(last.token, 'JetonEssaiNonEnregistre');
  assert.equal(last.ua, 'Dockage');
});

test('SECRET_KEY trop courte : Dockage refuse de démarrer, avec un message clair', async () => {
  await assert.rejects(dockage({ SECRET_KEY: 'tropcourte' }), e => /SECRET_KEY/.test(e.out || e.message));
});
