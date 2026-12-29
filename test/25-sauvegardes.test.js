'use strict';
/* Sauvegarde automatique des réglages de Dockage (data/db.json et data/log.json) dans data/sauvegardes/ :
   à chaque nouvelle version (AVANT qu'elle touche au fichier), une fois par jour, ou à la demande. 7 gardées. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');
const { create } = require('../src/backup');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-sauv-'));
const names = dir => fs.existsSync(path.join(dir, 'sauvegardes')) ? fs.readdirSync(path.join(dir, 'sauvegardes')).filter(n => !n.startsWith('.')).sort() : [];
const DAY = 86400e3;

test('installation neuve (pas encore de réglages) : rien à sauvegarder', () => {
  const data = tmp();
  create({ data, codeId: () => 'v1' }).atStart();
  assert.deepEqual(names(data), []);
});

test('nouvelle version : copie exacte, protégée (lisible par Dockage seul) ; même version ensuite : pas de doublon', () => {
  const data = tmp();
  fs.writeFileSync(path.join(data, 'db.json'), '{"admin":{"user":"moi"}}');
  fs.writeFileSync(path.join(data, 'log.json'), '[]');
  let b = create({ data, codeId: () => 'v1', now: () => Date.parse('2026-12-14T10:00:00') });
  b.atStart();
  const [n] = names(data);
  assert.match(n, /^2026-12-14_10h00-nouvelle-version$/);
  const dir = path.join(data, 'sauvegardes', n);
  assert.equal(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'), '{"admin":{"user":"moi"}}');
  assert.equal(fs.readFileSync(path.join(dir, 'log.json'), 'utf8'), '[]');
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, 'db.json')).mode & 0o777, 0o600);
  b = create({ data, codeId: () => 'v1', now: () => Date.parse('2026-12-14T11:00:00') });
  b.atStart();
  assert.equal(names(data).length, 1, 'même version, moins d’un jour : rien de plus');
});

test('une fois par jour, seulement si les réglages ont changé', () => {
  const data = tmp(), db = path.join(data, 'db.json');
  fs.writeFileSync(db, '{"a":1}');
  let t = Date.parse('2026-12-14T10:00:00');
  const b = create({ data, codeId: () => 'v1', now: () => t });
  b.atStart();
  t += DAY + 60e3; b.daily();
  assert.equal(names(data).length, 1, 'rien n’a changé : pas de copie identique');
  fs.writeFileSync(db, '{"a":2}');
  t += 3600e3; b.daily();
  assert.equal(names(data).length, 2);
  assert.match(names(data)[1], /-quotidienne$/);
  fs.writeFileSync(db, '{"a":3}');
  t += 3600e3; b.daily();
  assert.equal(names(data).length, 2, 'moins d’un jour depuis la dernière : attendre');
});

test('7 gardées au plus ; les plus anciennes effacées ; rien d’autre n’est touché', () => {
  const data = tmp(), db = path.join(data, 'db.json');
  fs.mkdirSync(path.join(data, 'sauvegardes', 'mon-dossier-a-moi'), { recursive: true });
  let t = Date.parse('2026-12-01T10:00:00');
  const b = create({ data, codeId: () => 'v1', now: () => t });
  for (let i = 0; i < 10; i++) { fs.writeFileSync(db, `{"n":${i}}`); assert.equal(b.make('manuelle').ok, true); t += 3600e3; }
  const list = b.list();
  assert.equal(list.length, 7);
  assert.equal(fs.readFileSync(path.join(data, 'sauvegardes', list[0].name, 'db.json'), 'utf8'), '{"n":9}', 'la plus récente d’abord');
  assert.ok(fs.existsSync(path.join(data, 'sauvegardes', 'mon-dossier-a-moi')), 'dossier étranger intact');
  // Même minute : noms distincts, aucune copie écrasée.
  fs.writeFileSync(db, '{"n":"x"}'); b.make('manuelle'); fs.writeFileSync(db, '{"n":"y"}'); b.make('manuelle');
  assert.equal(new Set(b.list().map(x => x.name)).size, 7);
});

test('démarrage d’une nouvelle version : la copie est faite AVANT que Dockage réécrive ses réglages ; liste et sauvegarde à la demande', async () => {
  const dir = tmp(), data = path.join(dir, 'data'); fs.mkdirSync(data);
  const original = '{ "version": 1, "ancien": "réglage écrit par la version d’avant" }';   // Dockage le réécrit autrement au démarrage
  fs.writeFileSync(path.join(data, 'db.json'), original);
  const sock = path.join(dir, 'docker.sock'), fake = createFakeDocker(sock);
  const PORT = 4300 + Math.floor(Math.random() * 20), base = `http://127.0.0.1:${PORT}`;
  let cookie = '', proc;
  const req = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: body && JSON.stringify(body) });
    const sc = r.headers.getSetCookie().map(c => c.split(';')[0]); if (sc.length) cookie = sc.join('; ');
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  try {
    await fake.listen();
    proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
      env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: data, LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '' } });
    let out = '', code = '';
    await new Promise((ok, ko) => {
      const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
      proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
    });
    const [n] = names(data);
    assert.ok(n, 'sauvegarde faite au démarrage');
    assert.equal(fs.readFileSync(path.join(data, 'sauvegardes', n, 'db.json'), 'utf8'), original, 'copie de la version d’avant, intacte');
    assert.notEqual(fs.readFileSync(path.join(data, 'db.json'), 'utf8'), original, '(Dockage a bien réécrit le fichier ensuite)');
    assert.equal((await req('GET', '/api/backups')).status, 401);
    assert.equal((await req('POST', '/api/setup', { code, username: 'admin', password: 'unmotdepasselong' })).status, 200);
    let r = await req('GET', '/api/backups');
    assert.equal(r.status, 200);
    assert.equal(r.data.list.length, 1);
    assert.equal(r.data.list[0].kind, 'nouvelle-version');
    assert.ok(!JSON.stringify(r.data).includes('admin'), 'jamais le contenu');
    r = await req('POST', '/api/backups', {});
    assert.equal(r.status, 200);
    assert.equal((await req('GET', '/api/backups')).data.list.length, 2);
    assert.equal((await req('POST', '/api/backups', {})).status, 429, 'une par minute au plus');
  } finally { proc?.kill(); await fake.close(); }
});

test('sauvegarde portable chiffrée (.dockage-backup) : export, migration cross-SECRET_KEY dès la 1re installation, import sélectif et sans SECRET_KEY', async () => {
  const crypto = require('crypto');
  const { publicKey } = crypto.generateKeyPairSync('ed25519');
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const pubFp = crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');

  const startServer = async ({ secretKey = '', initialDb = null, portOffset = 0 } = {}) => {
    const dir = tmp(), data = path.join(dir, 'data'); fs.mkdirSync(data);
    if (initialDb) fs.writeFileSync(path.join(data, 'db.json'), JSON.stringify(initialDb));
    const sock = path.join(dir, 'docker.sock'), fake = createFakeDocker(sock);
    const PORT = 4340 + portOffset + Math.floor(Math.random() * 15), base = `http://127.0.0.1:${PORT}`;
    let cookie = '', proc;
    const req = async (method, url, body) => {
      const r = await fetch(base + url, {
        method,
        headers: { Origin: base, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const sc = r.headers.getSetCookie().map(c => c.split(';')[0]); if (sc.length) cookie = sc.join('; ');
      return { status: r.status, data: await r.json().catch(() => null) };
    };
    await fake.listen();
    proc = spawn(process.execPath, ['server.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: data, LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '', SECRET_KEY: secretKey },
    });
    let out = '', code = '';
    await new Promise((ok, ko) => {
      const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
      proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
    });
    return { req, code, close: async () => { proc?.kill(); await fake.close(); } };
  };

  const pass = 'MaPhraseDeSauvegardeUltraLongue!42';
  const adminPwA = 'MotDePasseServeurA!2026';
  const adminPwB = 'NouveauMotDePasseB!2026';

  const srvA = await startServer({
    secretKey: 'a'.repeat(64),
    portOffset: 0,
    initialDb: {
      version: 1,
      agents: {
        '1111222233334444': {
          id: '1111222233334444', name: 'streambox', publicKey: pubPem, fingerprint: pubFp,
          readOnly: true, hostname: 'streambox.lan', createdAt: 1700000000000,
        },
      },
    },
  });

  let exportedBundle = '';
  try {
    // 1. Non authentifié : refusé
    assert.equal((await srvA.req('POST', '/api/backups/export', { password: adminPwA, passphrase: pass })).status, 401);

    // 2. Installation serveur A + configuration complète (horaires, UI, accueil, Auto, Gotify)
    assert.equal((await srvA.req('POST', '/api/setup', { code: srvA.code, username: 'admin', password: adminPwA })).status, 200);
    assert.equal((await srvA.req('PUT', '/api/schedule', { checkHours: 12, autoTime: '03:15', autoDelay: 3 })).status, 200);
    assert.equal((await srvA.req('PUT', '/api/ui', { theme: 'ocean', mode: 'light', progress: 'neon' })).status, 200);
    assert.equal((await srvA.req('PUT', '/api/prefs', { startPage: 'serveurs' })).status, 200);
    assert.equal((await srvA.req('PUT', '/api/containers/jellyfin/auto', { auto: true })).status, 200);
    assert.equal((await srvA.req('PUT', '/api/notify', {
      current: adminPwA,
      gotify: { enabled: true, url: 'https://gotify.example.test', token: 'MonJetonGotifySecret99' },
      email: { enabled: false, host: '', port: 587, security: 'auto', user: '', from: '', to: [] },
      events: { login: true, blocked: true, updates: true, interrupted: true, disks: false },
    })).status, 200);

    // 3. Export : mauvais mot de passe → 403 ; phrase trop courte → 400 ; valide → 200
    assert.equal((await srvA.req('POST', '/api/backups/export', { password: 'faux', passphrase: pass })).status, 403);
    assert.equal((await srvA.req('POST', '/api/backups/export', { password: adminPwA, passphrase: 'court' })).status, 400);
    const exp = await srvA.req('POST', '/api/backups/export', { password: adminPwA, passphrase: pass });
    assert.equal(exp.status, 200);
    assert.match(exp.data.filename, /^dockage-backup-\d{4}-\d\d-\d\d_\d\dh\d\d\.dockage-backup$/);
    exportedBundle = exp.data.bundle;
    assert.equal(exp.data.summary.agents.length, 1);
    assert.equal(exp.data.summary.agents[0].name, 'streambox');
    assert.equal(exp.data.summary.autoCount, 1);
    assert.equal(exp.data.summary.notify.gotifyHasToken, true);
    // Vérifie le chiffrement : aucun secret ni nom en clair dans l'archive
    assert.ok(!exportedBundle.includes('MonJetonGotifySecret99'), 'jeton Gotify chiffré');
    assert.ok(!exportedBundle.includes('streambox'), 'serveurs chiffrés');
    assert.ok(!exportedBundle.includes(adminPwA), 'mot de passe jamais exporté');

    // 4. Aperçu : mauvaise phrase → 400 ; archive altérée (GCM tag) → 400 ; valide → 200 sans fuiter le jeton
    assert.equal((await srvA.req('POST', '/api/backups/preview', { bundle: exportedBundle, passphrase: 'mauvaise-phrase-passe' })).status, 400);
    const tampered = JSON.parse(exportedBundle);
    tampered.data = Buffer.from('altéré').toString('base64');
    assert.equal((await srvA.req('POST', '/api/backups/preview', { bundle: JSON.stringify(tampered), passphrase: pass })).status, 400);
    const prev = await srvA.req('POST', '/api/backups/preview', { bundle: exportedBundle, passphrase: pass });
    assert.equal(prev.status, 200);
    assert.ok(!JSON.stringify(prev.data).includes('MonJetonGotifySecret99'), 'aperçu ne renvoie jamais le jeton en clair');
  } finally { await srvA.close(); }

  // 5. Serveur B tout neuf avec une SECRET_KEY DIFFÉRENTE : aperçu + restauration dès la 1re installation
  const srvB = await startServer({ secretKey: 'b'.repeat(64), portOffset: 20 });
  try {
    assert.equal((await srvB.req('POST', '/api/setup/backup-preview', { code: 'FAUX-CODE-0000', bundle: exportedBundle, passphrase: pass })).status, 401);
    const sp = await srvB.req('POST', '/api/setup/backup-preview', { code: srvB.code, bundle: exportedBundle, passphrase: pass });
    assert.equal(sp.status, 200);
    assert.equal(sp.data.summary.agents[0].name, 'streambox');
    assert.equal(sp.data.summary.notify.needsSecretKey, false);

    // Mauvaise phrase lors de /api/setup : échec atomique (le compte n'est PAS créé)
    const badSetup = await srvB.req('POST', '/api/setup', {
      code: srvB.code, username: 'admin', password: adminPwB,
      backup: { bundle: exportedBundle, passphrase: 'mauvaise-phrase-passe', select: { agents: true } },
    });
    assert.equal(badSetup.status, 400);
    assert.equal((await srvB.req('GET', '/api/status')).data.setup, true, 'setup toujours en attente après échec archive');

    // Setup valide + restauration complète
    const okSetup = await srvB.req('POST', '/api/setup', {
      code: srvB.code, username: 'admin', password: adminPwB,
      backup: { bundle: exportedBundle, passphrase: pass, select: { agents: true, auto: true, schedule: true, ui: true, notify: true } },
    });
    assert.equal(okSetup.status, 200);
    assert.deepEqual(okSetup.data.warnings, []);
    assert.ok(okSetup.data.restored.length >= 4);

    // Vérifie chaque section restaurée sur Serveur B
    const ag = await srvB.req('GET', '/api/agents');
    assert.equal(ag.data.agents.length, 1);
    assert.equal(ag.data.agents[0].id, '1111222233334444');
    assert.equal(ag.data.agents[0].name, 'streambox');
    assert.equal(ag.data.agents[0].readOnlyPolicy, true);

    const uiRes = await srvB.req('GET', '/api/ui');
    assert.equal(uiRes.data.theme, 'ocean');
    assert.equal(uiRes.data.mode, 'light');
    assert.equal(uiRes.data.progress, 'neon');

    const ov = await srvB.req('GET', '/api/overview');
    assert.equal(ov.data.startPage, 'serveurs');
    assert.equal(ov.data.schedule.checkHours, 12);
    assert.equal(ov.data.schedule.autoTime, '03:15');
    assert.equal(ov.data.schedule.autoDelay, 3);

    const not = await srvB.req('GET', '/api/notify');
    assert.equal(not.data.gotify.enabled, true);
    assert.equal(not.data.gotify.url, 'https://gotify.example.test');
    assert.equal(not.data.gotify.hasToken, true, 'jeton Gotify re-scellé avec la nouvelle SECRET_KEY');
    assert.equal(not.data.gotify.readable, true, 'jeton lisible malgré le changement de SECRET_KEY');

    // Import sélectif après installation : mot de passe exigé, ne touche que les sections cochées
    assert.equal((await srvB.req('PUT', '/api/ui', { theme: 'ambre' })).status, 200);
    assert.equal((await srvB.req('POST', '/api/backups/import', { password: 'faux', bundle: exportedBundle, passphrase: pass, select: { ui: true } })).status, 403);
    const imp = await srvB.req('POST', '/api/backups/import', {
      password: adminPwB, bundle: exportedBundle, passphrase: pass,
      select: { agents: false, auto: false, schedule: false, ui: true, notify: false },
    });
    assert.equal(imp.status, 200);
    assert.deepEqual(imp.data.restored, ['apparence & accueil']);
    assert.equal((await srvB.req('GET', '/api/ui')).data.theme, 'ocean');
  } finally { await srvB.close(); }

  // 6. Serveur C sans SECRET_KEY : avertissement propre, le reste est bien restauré
  const srvC = await startServer({ secretKey: '', portOffset: 40 });
  try {
    const sp = await srvC.req('POST', '/api/setup/backup-preview', { code: srvC.code, bundle: exportedBundle, passphrase: pass });
    assert.equal(sp.status, 200);
    assert.equal(sp.data.summary.notify.needsSecretKey, true);
    const okSetup = await srvC.req('POST', '/api/setup', {
      code: srvC.code, username: 'admin', password: adminPwB,
      backup: { bundle: exportedBundle, passphrase: pass, select: { agents: true, auto: true, schedule: true, ui: true, notify: true } },
    });
    assert.equal(okSetup.status, 200);
    assert.ok(okSetup.data.warnings.some(w => /SECRET_KEY/.test(w)), 'avertissement SECRET_KEY renvoyé');
    assert.equal((await srvC.req('GET', '/api/agents')).data.agents.length, 1, 'serveurs restaurés même sans SECRET_KEY');
  } finally { await srvC.close(); }
});
