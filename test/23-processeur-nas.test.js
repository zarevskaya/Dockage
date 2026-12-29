'use strict';
/* Processeur du NAS entier (pas seulement des conteneurs), cœur par cœur, d'après /proc/stat.
   Dans un conteneur Docker, /proc/stat donne les compteurs de toute la machine. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');
const hostcpu = require('../src/hostcpu');

const A = `cpu  100 0 100 800 0 0 0 0 0 0
cpu0 50 0 50 400 0 0 0 0 0 0
cpu1 50 0 50 400 0 0 0 0 0 0
intr 12345
ctxt 678
`;
// 2 secondes plus tard : cœur 0 très occupé (90 sur 100), cœur 1 presque au repos (10 sur 100, dont 20 d'attente disque).
const B = `cpu  200 0 100 880 20 0 0 0 0 0
cpu0 140 0 50 410 0 0 0 0 0 0
cpu1 60 0 50 470 20 0 0 0 0 0
intr 12399
`;

test('lecture de /proc/stat : total et chaque cœur ; l’attente disque compte comme repos', () => {
  const u = hostcpu.usage(hostcpu.parse(A), hostcpu.parse(B));
  assert.equal(u.cores.length, 2);
  assert.equal(u.cores[0], 90);
  assert.equal(u.cores[1], 10);
  assert.equal(u.total, 50);
});

test('fichier illisible, abîmé, compteur remis à zéro : jamais de valeur absurde', () => {
  assert.equal(hostcpu.parse(''), null);
  assert.equal(hostcpu.parse('n’importe quoi\n'), null);
  assert.equal(hostcpu.usage(null, hostcpu.parse(B)), null);
  assert.equal(hostcpu.usage(hostcpu.parse(B), hostcpu.parse(A)), null, 'compteurs qui reculent (redémarrage) : ignoré');
  const same = hostcpu.usage(hostcpu.parse(A), hostcpu.parse(A));
  assert.equal(same, null, 'aucun temps écoulé : pas de division par zéro');
  // Un cœur qui disparaît (mis hors ligne) : on garde ceux qui sont des deux côtés, sans planter.
  const u = hostcpu.usage(hostcpu.parse(A), hostcpu.parse(B.replace(/^cpu1 .*\n/m, '')));
  assert.equal(u.cores.length, 1);
  for (const v of [u.total, ...u.cores]) assert.ok(v >= 0 && v <= 100);
});

test('mémoire du NAS : utilisée = totale − disponible (le cache de fichiers, libérable, ne compte pas)', () => {
  const m = hostcpu.parseMem('MemTotal:       16000000 kB\nMemFree:          500000 kB\nMemAvailable:   12000000 kB\nBuffers: 1 kB\n');
  assert.deepEqual(m, { total: 16000000 * 1024, used: 4000000 * 1024 });
  assert.equal(hostcpu.parseMem(''), null);
  assert.equal(hostcpu.parseMem('MemTotal: 0 kB\nMemAvailable: 0 kB\n'), null);
  assert.equal(hostcpu.parseMem('MemTotal: 100 kB\nMemAvailable: 200 kB\n').used, 0, 'jamais négatif');
});

test('/api/host : réservé aux personnes connectées ; donne le nombre de cœurs et l’historique (0 à 100 %)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-cpu-'));
  const sock = path.join(dir, 'docker.sock'), fake = createFakeDocker(sock);
  const PORT = 4260 + Math.floor(Math.random() * 20), base = `http://127.0.0.1:${PORT}`;
  let cookie = '', proc;
  const req = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: body && JSON.stringify(body) });
    const sc = r.headers.getSetCookie().map(c => c.split(';')[0]); if (sc.length) cookie = sc.join('; ');
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  try {
    await fake.listen();
    proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
      env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: path.join(dir, 'data'), LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '' } });
    let out = '', code = '';
    await new Promise((ok, ko) => {
      const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
      proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
    });
    assert.equal((await req('GET', '/api/host')).status, 401);
    assert.equal((await req('POST', '/api/setup', { code, username: 'admin', password: 'unmotdepasselong' })).status, 200);
    await req('GET', '/api/host');
    await new Promise(r => setTimeout(r, 2200));
    const r = await req('GET', '/api/host');
    assert.equal(r.status, 200);
    const cores = (fs.readFileSync('/proc/stat', 'utf8').match(/^cpu\d+ /gm) || []).length;
    assert.equal(r.data.cores, cores);
    assert.ok(r.data.history.length >= 1, 'au moins un relevé');
    const last = r.data.history.at(-1);
    assert.equal(last.cores.length, cores);
    for (const v of [last.total, ...last.cores]) assert.ok(v >= 0 && v <= 100, `valeur ${v}`);
    const mt = +/MemTotal:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8'))[1] * 1024;
    assert.equal(r.data.memTotal, mt, 'mémoire totale du NAS');
    assert.ok(last.mem > 0 && last.mem <= mt, 'mémoire utilisée');
  } finally { proc?.kill(); await fake.close(); }
});
