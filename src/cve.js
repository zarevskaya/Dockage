'use strict';
/* Analyse de vulnérabilités CVE des images locales via un conteneur éphémère Trivy (aquasec/trivy:latest).
   - Opt-in (désactivé par défaut) : s'active dans Réglages › Mises à jour.
   - File séquentielle (1 image à la fois) pour préserver la RAM des NAS et Raspberry Pi.
   - Résultats enregistrés dans data/cve.json (mode 600, écriture atomique), indexés par ImageID.
   - Peut lever le délai de prudence lors des mises à jour automatiques si une CVE critique/haute est présente. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const docker = require('./docker');
const { DATA, db, save, record } = require('./store');
const { checkInt } = require('./envcheck');
const { IMG_ID_RE, SELF_LABEL } = require('./core');

const TRIVY_IMAGE = 'aquasec/trivy:latest';
const CACHE_VOLUME = 'dockage-trivy-cache';
const CVE_FILE = path.join(DATA, 'cve.json');
const MAX_VULNS = 200;
const MAX_OUTPUT = 32 * 1024 * 1024;
const SEV_RANK = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
const VALID_MIN_SEV = new Set(['CRITICAL', 'HIGH']);

const DEFAULTS = Object.freeze({
  enabled: false,
  intervalHours: 24,
  bypassDelay: true,
  minSeverity: 'HIGH',
});

const listeners = [];
const onChange = fn => listeners.push(fn);
const changed = () => { for (const fn of listeners) { try { fn(); } catch (e) { console.error('cve :', e.message); } } };

function getConfig() {
  const c = db.cve && typeof db.cve === 'object' ? db.cve : {};
  return {
    enabled: !!c.enabled,
    intervalHours: Number.isInteger(c.intervalHours) && c.intervalHours >= 6 && c.intervalHours <= 168 ? c.intervalHours : DEFAULTS.intervalHours,
    bypassDelay: c.bypassDelay === undefined ? DEFAULTS.bypassDelay : !!c.bypassDelay,
    minSeverity: VALID_MIN_SEV.has(c.minSeverity) ? c.minSeverity : DEFAULTS.minSeverity,
  };
}

function setConfig(body) {
  const cur = getConfig();
  const enabled = body?.enabled === undefined ? cur.enabled : !!body.enabled;
  const bypassDelay = body?.bypassDelay === undefined ? cur.bypassDelay : !!body.bypassDelay;
  let intervalHours = cur.intervalHours;
  if (body?.intervalHours !== undefined) {
    const r = typeof body.intervalHours === 'number' && Number.isInteger(body.intervalHours)
      ? checkInt(String(body.intervalHours), 'Fréquence d’analyse CVE (heures)', 6, 168)
      : { error: 'Fréquence d’analyse CVE (heures) : un nombre entier entre 6 et 168' };
    if (r.error) throw Object.assign(new Error(r.error), { status: 400 });
    intervalHours = r.value;
  }
  let minSeverity = cur.minSeverity;
  if (body?.minSeverity !== undefined) {
    const s = String(body.minSeverity).toUpperCase();
    if (!VALID_MIN_SEV.has(s)) throw Object.assign(new Error('Seuil de sévérité invalide (CRITICAL ou HIGH attendu)'), { status: 400 });
    minSeverity = s;
  }
  db.cve = { enabled, intervalHours, bypassDelay, minSeverity };
  save();
  changed();
  return status();
}

// ---------- Stockage data/cve.json ----------
function loadStore() {
  if (!fs.existsSync(CVE_FILE)) return { lastRun: 0, scans: Object.create(null) };
  try {
    const raw = JSON.parse(fs.readFileSync(CVE_FILE, 'utf8'));
    const scans = Object.assign(Object.create(null), raw?.scans && typeof raw.scans === 'object' ? raw.scans : {});
    return { lastRun: Number.isFinite(raw?.lastRun) ? raw.lastRun : 0, scans };
  } catch {
    return { lastRun: 0, scans: Object.create(null) };
  }
}

let store = loadStore();
function persist() {
  try {
    const data = JSON.stringify({ lastRun: store.lastRun, scans: store.scans });
    fs.writeFileSync(CVE_FILE + '.tmp', data, { mode: 0o600 });
    fs.renameSync(CVE_FILE + '.tmp', CVE_FILE);
  } catch (e) {
    console.error('cve persist :', e.message);
  }
}

// ---------- Analyse de la sortie JSON de Trivy ----------
function parseTrivyReport(text) {
  let doc;
  try { doc = JSON.parse(text); }
  catch (e) { throw new Error(`Sortie Trivy illisible (${e.message})`); }
  const results = Array.isArray(doc?.Results) ? doc.Results : [];
  const seen = new Set();
  const all = [];
  for (const res of results) {
    const target = typeof res?.Target === 'string' ? res.Target.slice(0, 120) : '';
    const list = Array.isArray(res?.Vulnerabilities) ? res.Vulnerabilities : [];
    for (const v of list) {
      const id = String(v?.VulnerabilityID || '').trim().slice(0, 40);
      const sev = String(v?.Severity || '').toUpperCase();
      if (!id || !(sev in SEV_RANK)) continue;
      const pkg = String(v?.PkgName || '').slice(0, 80);
      const installed = String(v?.InstalledVersion || '').slice(0, 80);
      const key = `${id}|${pkg}|${installed}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const fixed = typeof v?.FixedVersion === 'string' ? v.FixedVersion.trim().slice(0, 80) : '';
      const title = String(v?.Title || v?.Description || '').replace(/\s+/g, ' ').trim().slice(0, 180);
      all.push({ id, pkg, installed, fixed, severity: sev, title, target });
    }
  }
  const counts = { critical: 0, high: 0, medium: 0, low: 0, fixable: 0 };
  for (const v of all) {
    counts[v.severity.toLowerCase()]++;
    if (v.fixed) counts.fixable++;
  }
  all.sort((a, b) =>
    (SEV_RANK[a.severity] - SEV_RANK[b.severity])
    || ((b.fixed ? 1 : 0) - (a.fixed ? 1 : 0))
    || a.id.localeCompare(b.id));
  return { counts, vulns: all.slice(0, MAX_VULNS) };
}

// Lit un flux multiplexé Docker (entêtes 8 octets) et sépare stdout (1) et stderr (2) en Buffers.
async function readDemuxed(res) {
  let buf = Buffer.alloc(0);
  const out = [], err = [];
  let total = 0;
  for await (const chunk of res) {
    total += chunk.length;
    if (total > MAX_OUTPUT) { res.destroy(); throw new Error('Rapport Trivy trop volumineux (> 32 Mo)'); }
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 8) {
      const size = buf.readUInt32BE(4);
      if (buf.length < 8 + size) break;
      const stream = buf[0];
      const payload = buf.subarray(8, 8 + size);
      if (stream === 1) out.push(payload);
      else if (stream === 2) err.push(payload);
      buf = buf.subarray(8 + size);
    }
  }
  return {
    stdout: Buffer.concat(out).toString('utf8'),
    stderr: Buffer.concat(err).toString('utf8'),
  };
}

async function resolveHostSock() {
  try {
    const me = (await docker.containers()).find(c => c.Labels?.[SELF_LABEL]);
    if (me) {
      const info = await docker.inspect(me.Id);
      const m = (info.Mounts || []).find(x => x.Destination === '/var/run/docker.sock');
      if (m?.Source) return m.Source;
    }
  } catch {}
  return '/var/run/docker.sock';
}

async function runTrivyContainer(imageId) {
  if (!IMG_ID_RE.test(String(imageId || ''))) {
    throw new Error('Identifiant d’image invalide');
  }
  try {
    await docker.inspectImage(TRIVY_IMAGE);
  } catch (e) {
    if (e.status === 404) await docker.pull(TRIVY_IMAGE);
    else throw e;
  }
  const hostSock = await resolveHostSock();
  const name = `dockage-trivy-${crypto.randomBytes(4).toString('hex')}`;
  const body = {
    Image: TRIVY_IMAGE,
    Cmd: ['image', '--format', 'json', '--quiet', '--no-progress', '--severity', 'CRITICAL,HIGH,MEDIUM,LOW', '--scanners', 'vuln', imageId],
    Labels: { 'dockage.cve.scanner': 'true' },
    HostConfig: {
      AutoRemove: false,
      ReadonlyRootfs: true,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      Binds: [`${hostSock}:/var/run/docker.sock:ro`, `${CACHE_VOLUME}:/root/.cache`],
      Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=64m' },
      Memory: 1024 * 1024 * 1024,
      PidsLimit: 128,
    },
  };
  const created = await docker.create(name, body);
  try {
    await docker.start(created.Id);
    const waited = await docker.wait(created.Id, 300000);
    const logRes = await docker.logStream(created.Id, { tail: 'all', follow: false, timestamps: false });
    const { stdout, stderr } = await readDemuxed(logRes);
    const code = waited?.StatusCode ?? 0;
    if (code !== 0 || !stdout.trim()) {
      const msg = stderr.trim().split('\n').filter(Boolean).slice(-2).join(' · ') || `Trivy a quitté avec le code ${code}`;
      throw new Error(msg.slice(0, 300));
    }
    return parseTrivyReport(stdout);
  } finally {
    await docker.remove(created.Id, true).catch(() => {});
  }
}

// ---------- File d'attente séquentielle ----------
let running = false;
let current = null;       // { imageId, imageRef }
const queue = [];         // [{ imageId, imageRef, resolve, reject }]
let runnerFn = runTrivyContainer;

function enqueue(imageId, imageRef) {
  if (!IMG_ID_RE.test(String(imageId || ''))) return Promise.reject(new Error('Identifiant d’image invalide'));
  if (current?.imageId === imageId) return Promise.resolve(store.scans[imageId] || null);
  const existing = queue.find(q => q.imageId === imageId);
  if (existing) return existing.promise;
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  queue.push({ imageId, imageRef: String(imageRef || '').slice(0, 200), resolve, reject, promise });
  drain();
  return promise;
}

async function drain() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const item = queue.shift();
      current = { imageId: item.imageId, imageRef: item.imageRef };
      try {
        const parsed = await runnerFn(item.imageId, item.imageRef);
        const entry = {
          imageId: item.imageId,
          imageRef: item.imageRef,
          at: Date.now(),
          counts: parsed.counts,
          vulns: parsed.vulns,
          error: null,
        };
        store.scans[item.imageId] = entry;
        store.lastRun = entry.at;
        persist();
        item.resolve(entry);
      } catch (e) {
        const entry = {
          imageId: item.imageId,
          imageRef: item.imageRef,
          at: Date.now(),
          counts: null,
          vulns: [],
          error: String(e.message || 'Analyse CVE échouée').slice(0, 300),
        };
        store.scans[item.imageId] = entry;
        persist();
        item.resolve(entry);
      }
    }
  } finally {
    current = null;
    running = false;
  }
}

async function scanAll({ force = false } = {}) {
  const cfg = getConfig();
  if (!cfg.enabled && !force) return status();
  const list = await docker.containers();
  const unique = new Map();
  for (const c of list) {
    if (c.ImageID && IMG_ID_RE.test(c.ImageID) && !unique.has(c.ImageID)) {
      unique.set(c.ImageID, c.Image || '');
    }
  }
  // Nettoie les résultats d'images qui ne sont plus utilisées par aucun conteneur.
  let pruned = false;
  for (const id of Object.keys(store.scans)) {
    if (!unique.has(id)) { delete store.scans[id]; pruned = true; }
  }
  if (pruned) persist();

  const maxAge = cfg.intervalHours * 3600e3;
  const now = Date.now();
  const tasks = [];
  for (const [imageId, imageRef] of unique) {
    const prev = store.scans[imageId];
    if (!force && prev && !prev.error && now - prev.at < maxAge) continue;
    tasks.push(enqueue(imageId, imageRef));
  }
  if (tasks.length) {
    record('analyse CVE lancée', `${tasks.length} image${tasks.length > 1 ? 's' : ''}`);
    Promise.allSettled(tasks).then(() => {
      store.lastRun = Date.now();
      persist();
    });
  }
  return status();
}

function summaryFor(imageId) {
  if (!imageId) return null;
  const entry = store.scans[imageId];
  if (!entry) return null;
  return { at: entry.at, counts: entry.counts, error: entry.error || null };
}

function detailFor(imageId) {
  if (!imageId) return null;
  return store.scans[imageId] || null;
}

function shouldBypassDelay(imageId) {
  const cfg = getConfig();
  if (!cfg.enabled || !cfg.bypassDelay || !imageId) return false;
  const entry = store.scans[imageId];
  if (!entry?.counts) return false;
  if (cfg.minSeverity === 'CRITICAL') return entry.counts.critical > 0;
  return entry.counts.critical > 0 || entry.counts.high > 0;
}

function status() {
  const cfg = getConfig();
  const summary = { scanned: 0, critical: 0, high: 0, medium: 0, low: 0, fixable: 0 };
  for (const entry of Object.values(store.scans)) {
    if (!entry?.counts) continue;
    summary.scanned++;
    summary.critical += entry.counts.critical || 0;
    summary.high += entry.counts.high || 0;
    summary.medium += entry.counts.medium || 0;
    summary.low += entry.counts.low || 0;
    summary.fixable += entry.counts.fixable || 0;
  }
  return {
    ...cfg,
    running,
    current,
    queued: queue.length,
    lastRun: store.lastRun || 0,
    summary,
  };
}

// Pour les tests : injecter un scanner factice ou réinitialiser l'état en mémoire.
function _setRunner(fn) { runnerFn = fn || runTrivyContainer; }
function _resetForTests() {
  queue.length = 0;
  running = false;
  current = null;
  store = { lastRun: 0, scans: Object.create(null) };
  persist();
}

module.exports = {
  TRIVY_IMAGE,
  CACHE_VOLUME,
  getConfig,
  setConfig,
  onChange,
  parseTrivyReport,
  scanImage: enqueue,
  scanAll,
  summaryFor,
  detailFor,
  shouldBypassDelay,
  status,
  _setRunner,
  _resetForTests,
};
