'use strict';
/* Tuile Disques : place libre de chaque disque du NAS (/srv montré en lecture seule dans /host/srv), alerte quand un
   disque se remplit. Les disques réseau sont ignorés (un partage qui ne répond plus bloquerait Dockage). */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');
const disks = require('../src/disks');

const MI = String.raw`2283 2101 0:415 / / rw,relatime master:878 - overlay overlay rw,lowerdir=/x
2284 2283 0:418 / /proc rw,nosuid - proc proc rw
2290 2283 8:17 /srv /host/srv ro,relatime - ext4 /dev/sda2 rw
2291 2290 8:33 / /host/srv/dev-disk-by-uuid-aaaa1111-bbbb ro,relatime - ext4 /dev/sdb1 rw
2292 2290 8:49 / /host/srv/dev-disk-by-label-Films\040HD ro,relatime - btrfs /dev/sdc1 rw
2293 2290 0:60 / /host/srv/remotemount/nas2 ro,relatime - nfs4 nas2:/data rw
2294 2290 0:61 / /host/srv/smb ro,relatime - cifs //pc/partage rw
2295 2290 0:62 / /host/srv/mergerfs/pool ro,relatime - fuse.mergerfs pool rw
2296 2283 0:63 / /host/srvx ro,relatime - ext4 /dev/sdd1 rw
2297 2290 0:64 / /host/srv/tmp ro,relatime - tmpfs tmpfs rw
`;

test('lecture des points de montage : disques sous /host/srv seulement, ni réseau, ni systèmes virtuels', () => {
  const list = disks.parseMountinfo(MI, '/host/srv');
  assert.deepEqual(list.map(m => m.mount), ['/host/srv', '/host/srv/dev-disk-by-uuid-aaaa1111-bbbb', '/host/srv/dev-disk-by-label-Films HD', '/host/srv/mergerfs/pool']);
  assert.equal(disks.parseMountinfo('', '/host/srv').length, 0);
  assert.equal(disks.parseMountinfo('n’importe quoi\n', '/host/srv').length, 0);
});

test('noms lisibles : disque système, étiquette, début de l’identifiant', () => {
  assert.equal(disks.nameOf('/host/srv', '/host/srv'), 'Disque système');
  assert.equal(disks.nameOf('/host/srv/dev-disk-by-label-Films HD', '/host/srv'), 'Films HD');
  assert.equal(disks.nameOf('/host/srv/dev-disk-by-uuid-aaaa1111-bbbb-cccc', '/host/srv'), 'Disque aaaa1111');
  assert.equal(disks.nameOf('/host/srv/mergerfs/pool', '/host/srv'), 'mergerfs/pool');
});

test('alerte : une fois quand un disque dépasse le seuil, puis seulement après être redescendu nettement', () => {
  const w = disks.watcher();
  const d = pct => [{ key: 'a', name: 'Disque a', pct, free: 1, size: 10 }];
  assert.deepEqual(w(d(80), 90), []);
  assert.deepEqual(w(d(91), 90).map(x => x.key), ['a'], 'dépasse : alerte');
  assert.deepEqual(w(d(95), 90), [], 'déjà signalé : pas de répétition');
  assert.deepEqual(w(d(89), 90), [], 'redescend à peine : toujours signalé');
  assert.deepEqual(w(d(87), 90), [], 'redescend nettement : réarmé');
  assert.deepEqual(w(d(92), 90).map(x => x.key), ['a'], 'redépasse : nouvelle alerte');
});

test('/api/disks : réservé aux personnes connectées ; taille, place libre et pourcentage de chaque disque', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-disques-'));
  const root = path.join(dir, 'srv'); fs.mkdirSync(root);
  const sock = path.join(dir, 'docker.sock'), fake = createFakeDocker(sock);
  const PORT = 4280 + Math.floor(Math.random() * 20), base = `http://127.0.0.1:${PORT}`;
  let cookie = '', proc;
  const req = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: body && JSON.stringify(body) });
    const sc = r.headers.getSetCookie().map(c => c.split(';')[0]); if (sc.length) cookie = sc.join('; ');
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  try {
    await fake.listen();
    proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
      env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: path.join(dir, 'data'), LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '', DISKS_ROOT_IN: root, DISKS_PATH: '/srv', DISK_ALERT: '85' } });
    let out = '', code = '';
    await new Promise((ok, ko) => {
      const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
      proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
    });
    assert.equal((await req('GET', '/api/disks')).status, 401);
    assert.equal((await req('POST', '/api/setup', { code, username: 'admin', password: 'unmotdepasselong' })).status, 200);
    const r = await req('GET', '/api/disks');
    assert.equal(r.status, 200);
    assert.equal(r.data.alert, 85);
    assert.equal(r.data.visible, true);
    assert.ok(r.data.list.length >= 1);
    const sys = r.data.list.find(d => d.path === '/srv');
    assert.ok(sys, 'chemin montré tel qu’il est sur le NAS (/srv), pas /host/srv');
    assert.ok(sys.size > 0 && sys.free >= 0 && sys.free <= sys.size && sys.pct >= 0 && sys.pct <= 100);
    assert.ok(!JSON.stringify(r.data).includes(root), 'jamais le chemin interne');
  } finally { proc?.kill(); await fake.close(); }
});

test('/srv pas montré (ancienne installation) : on le dit, sans erreur', async () => {
  const r = await disks.scan({ root: '/chemin/qui/n/existe/pas', nasPath: '/srv', mountinfo: '' });
  assert.equal(r.visible, false);
  for (const d of r.list) assert.ok(d.docker, 'seul le disque de Docker reste visible');
});

test('montage de /srv : lecture seule et « rslave » (pas de fuite de montage : Docker peut supprimer ses conteneurs)', () => {
  const compose = fs.readFileSync(path.join(__dirname, '..', 'docker-compose.yml'), 'utf8');
  assert.match(compose, /^\s*- \$\{DISKS_PATH:-\/srv\}:\/host\/srv:ro,rslave\s*$/m);
});

test('disque qui ne répond pas : abandonné au bout de 3 s, puis mis de côté (il ne bloque pas Dockage à chaque mesure)', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-bloque-'));
  const calls = [];
  const measure = p => { calls.push(p); return p === root ? new Promise(() => {}) : fs.promises.statfs(p); };   // ce disque ne répond jamais
  const keep = setInterval(() => {}, 500);   // le minuteur de Dockage ne retient pas le programme : on le fait ici
  t.after(() => clearInterval(keep));
  const t0 = Date.now();
  let r = await disks.scan({ root, nasPath: '/srv', mountinfo: '', measure });
  assert.ok(Date.now() - t0 < 5000, 'pas d’attente sans fin');
  assert.ok(!r.list.some(d => d.path === '/srv'), 'disque bloqué non affiché');
  const before = calls.filter(p => p === root).length;
  r = await disks.scan({ root, nasPath: '/srv', mountinfo: '', measure });
  assert.equal(calls.filter(p => p === root).length, before, 'pas remesuré tout de suite');
});
