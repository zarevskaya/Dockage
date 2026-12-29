'use strict';
/* Analyse de vulnérabilités CVE (Trivy) : parsing JSON, configuration, file d'attente,
   bypass du délai de prudence lors des mises à jour nocturnes et routes HTTP. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-cve-'));
process.env.DOCKER_SOCKET = path.join(dir, 'docker.sock');
process.env.DATA_DIR = path.join(dir, 'data');
process.env.AUTO_UPDATE_DELAY = '2';

const { createFakeDocker, createFakeRegistry } = require('./fake-docker');
const cve = require('../src/cve');
const scheduler = require('../src/scheduler');
const jobs = require('../src/jobs');
const { db } = require('../src/store');

const fake = createFakeDocker(process.env.DOCKER_SOCKET);
const reg = createFakeRegistry();
let host, queued = [];
const realQueue = jobs.queueUpdate;

test.before(async () => {
  await fake.listen();
  host = await reg.listen();
  jobs.queueUpdate = name => queued.push(name);
});
test.after(async () => {
  cve._setRunner(null);
  jobs.queueUpdate = realQueue;
  await reg.close();
  await fake.close();
});

test('parseTrivyReport : compte, déduplique, trie par sévérité puis correctif', () => {
  const sample = JSON.stringify({
    Results: [
      {
        Target: 'alpine 3.20',
        Vulnerabilities: [
          { VulnerabilityID: 'CVE-2025-0001', PkgName: 'zlib', InstalledVersion: '1.0', FixedVersion: '', Severity: 'LOW', Title: 'Minor' },
          { VulnerabilityID: 'CVE-2025-0002', PkgName: 'openssl', InstalledVersion: '3.0.1', FixedVersion: '3.0.2', Severity: 'HIGH', Title: 'TLS flaw' },
          { VulnerabilityID: 'CVE-2025-0002', PkgName: 'openssl', InstalledVersion: '3.0.1', FixedVersion: '3.0.2', Severity: 'HIGH', Title: 'Duplicate' },
          { VulnerabilityID: 'CVE-2025-0003', PkgName: 'glibc', InstalledVersion: '2.38', FixedVersion: '2.39', Severity: 'CRITICAL', Title: 'RCE' },
          { VulnerabilityID: 'CVE-2025-0004', PkgName: 'curl', InstalledVersion: '8.0', FixedVersion: '', Severity: 'CRITICAL', Title: 'Unfixed crit' },
          { VulnerabilityID: 'CVE-2025-0005', PkgName: 'busybox', InstalledVersion: '1.36', FixedVersion: '1.37', Severity: 'MEDIUM', Title: 'Med' },
        ],
      },
    ],
  });
  const r = cve.parseTrivyReport(sample);
  assert.deepEqual(r.counts, { critical: 2, high: 1, medium: 1, low: 1, fixable: 3 });
  assert.equal(r.vulns.length, 5);
  assert.equal(r.vulns[0].id, 'CVE-2025-0003', 'critique corrigible en premier');
  assert.equal(r.vulns[1].id, 'CVE-2025-0004', 'critique non corrigible en second');
  assert.equal(r.vulns[2].id, 'CVE-2025-0002', 'haute ensuite');
  assert.deepEqual(cve.parseTrivyReport('{}').counts, { critical: 0, high: 0, medium: 0, low: 0, fixable: 0 });
  assert.throws(() => cve.parseTrivyReport('not json'), /illisible/);
});

test('formatTrivyError : retire le préfixe verbeux et conserve toujours la cause finale', () => {
  const { formatTrivyError } = require('../src/cve-scanner');
  const stderr = [
    '2026-12-20T10:50:25Z\tFATAL\tFatal error\trun error: init error: DB error: failed to download vulnerability DB: OCI artifact error: failed to download vulnerability DB: failed to download artifact from mirror.gcr.io/aquasec/trivy-db:2: OCI repository error: 1 error occurred:',
    '\t* Get "https://mirror.gcr.io/v2/aquasec/trivy-db/manifests/2": dial tcp: lookup mirror.gcr.io: i/o timeout',
  ].join('\n');
  const msg = formatTrivyError(stderr, 1);
  assert.ok(!msg.startsWith('2026-12-20'), 'timestamp retiré');
  assert.match(msg, /lookup mirror\.gcr\.io: i\/o timeout/, 'cause réseau finale préservée');

  const huge = '2026-12-20T10:50:25Z FATAL Fatal error ' + 'x'.repeat(600) + '\n* ROOT_CAUSE_END';
  const trimmed = formatTrivyError(huge, 1);
  assert.ok(trimmed.length <= 500, 'borné à 500 caractères');
  assert.ok(trimmed.startsWith('…'), 'tronqué par le début');
  assert.ok(trimmed.endsWith('ROOT_CAUSE_END'), 'cause finale conservée même si très long');

  assert.equal(formatTrivyError('', 137), 'Trivy a quitté avec le code 137');
});

test('TRIVY_TEMPLATE : template Go inline compact et compatible avec parseTrivyReport', () => {
  const { TRIVY_TEMPLATE, MAX_OUTPUT } = require('../src/cve-scanner');
  assert.ok(!TRIVY_TEMPLATE.startsWith('@'), 'template inline (ne commence pas par @)');
  for (const field of ['Target', 'Vulnerabilities', 'VulnerabilityID', 'PkgName', 'InstalledVersion', 'FixedVersion', 'Severity', 'Title']) {
    assert.ok(TRIVY_TEMPLATE.includes(`"${field}"`), `champ ${field} présent dans le template`);
  }
  assert.ok(TRIVY_TEMPLATE.includes('toJson'), 'échappement JSON via toJson');
  assert.ok(TRIVY_TEMPLATE.includes('trunc 200'), 'troncature des descriptions longues');
  assert.ok(MAX_OUTPUT >= 64 * 1024 * 1024, 'plafond de sortie relevé à au moins 64 Mo');
});

test('configuration CVE : désactivée par défaut, validation stricte des champs', () => {
  const def = cve.getConfig();
  assert.equal(def.enabled, false);
  assert.equal(def.intervalHours, 24);
  assert.equal(def.bypassDelay, true);
  assert.equal(def.minSeverity, 'HIGH');

  assert.throws(() => cve.setConfig({ intervalHours: 2 }), err => err.status === 400);
  assert.throws(() => cve.setConfig({ intervalHours: 999 }), err => err.status === 400);
  assert.throws(() => cve.setConfig({ minSeverity: 'LOW' }), err => err.status === 400);

  const st = cve.setConfig({ enabled: true, intervalHours: 12, bypassDelay: true, minSeverity: 'HIGH' });
  assert.equal(st.enabled, true);
  assert.equal(st.intervalHours, 12);
  assert.equal(st.minSeverity, 'HIGH');
});

test('bypass du délai de prudence la nuit en cas de CVE au-dessus du seuil', async () => {
  cve._resetForTests();
  const img = fake.addImage(`${host}/web:1`, { digest: 'sha256:old-web' });
  fake.run('web', { Image: `${host}/web:1` });
  db.auto.web = true;
  reg.tags.set('web:1', 'sha256:new-web');

  // 1. Pas encore scanné : attend le délai de prudence (2 j)
  queued = [];
  await scheduler.nightly();
  assert.deepEqual(queued, [], 'sans CVE détectée, le délai de prudence s’applique');

  // 2. Scan avec 1 CVE HIGH -> bypassDelay avec minSeverity=HIGH -> mise à jour immédiate !
  cve._setRunner(async () => ({
    counts: { critical: 0, high: 1, medium: 0, low: 0, fixable: 1 },
    vulns: [{ id: 'CVE-2025-9999', pkg: 'openssl', installed: '3.0', fixed: '3.1', severity: 'HIGH', title: 'High bug', target: '' }],
  }));
  await cve.scanImage(img, `${host}/web:1`);
  assert.equal(cve.shouldBypassDelay(img), true);

  queued = [];
  await scheduler.nightly();
  assert.deepEqual(queued, ['web'], 'CVE HIGH : délai de prudence ignoré');

  // 3. Si minSeverity passe à CRITICAL, une simple HIGH ne déclenche plus le bypass
  cve.setConfig({ enabled: true, intervalHours: 24, bypassDelay: true, minSeverity: 'CRITICAL' });
  assert.equal(cve.shouldBypassDelay(img), false);
  queued = [];
  await scheduler.nightly();
  assert.deepEqual(queued, [], 'seuil CRITICAL : une CVE HIGH attend le délai de prudence');
});

test('alertes Gotify/e-mail CVE : déclenchée une seule fois par signature, sans inondation', async () => {
  const notify = require('../src/notify');
  const sent = [];
  const origAlert = notify.alert;
  notify.alert = (event, msg) => { sent.push({ event, msg }); };
  try {
    cve._resetForTests();
    cve.setConfig({ enabled: true, intervalHours: 24, bypassDelay: true, minSeverity: 'HIGH' });
    const img2 = fake.addImage(`${host}/api:1`, { digest: 'sha256:api-old' });
    cve._setRunner(async () => ({
      counts: { critical: 1, high: 0, medium: 0, low: 0, fixable: 1 },
      vulns: [{ id: 'CVE-2025-4242', pkg: 'openssl', installed: '3.0', fixed: '3.1', severity: 'CRITICAL', title: 'Crit flaw', target: '' }],
    }));

    await cve.scanImage(img2, `${host}/api:1`);
    assert.equal(sent.length, 1, 'alerte envoyée à la première détection');
    assert.equal(sent[0].event, 'cve');
    assert.equal(sent[0].msg.priority, 8);
    assert.match(sent[0].msg.message, /CVE-2025-4242/);

    // Re-scan identique : pas de seconde alerte (anti-inondation)
    await cve.scanImage(img2, `${host}/api:1`);
    assert.equal(sent.length, 1, 'pas de doublon si la signature CVE n’a pas changé');

    // Alerte pour un agent distant avec un autre nodeId : bien envoyée
    const okRemote = cve.maybeAlertCve({
      nodeId: 'agent-1',
      nodeLabel: 'streambox',
      imageId: img2,
      imageRef: `${host}/api:1`,
      entry: {
        counts: { critical: 1, high: 0, medium: 0, low: 0, fixable: 1 },
        vulns: [{ id: 'CVE-2025-4242', severity: 'CRITICAL' }],
      },
    });
    assert.equal(okRemote, true);
    assert.equal(sent.length, 2);
    assert.match(sent[1].msg.message, /Serveur : streambox/);
  } finally {
    notify.alert = origAlert;
  }
});
