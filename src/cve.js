'use strict';
/* Configuration, alertes Gotify/e-mail et scanner CVE côté serveur central.
   S'appuie sur src/cve-scanner.js (partagé avec agent/agent.js). */
const path = require('node:path');
const { DATA, db, save, record } = require('./store');
const { checkInt } = require('./envcheck');
const notify = require('./notify');
const { TRIVY_IMAGE, CACHE_VOLUME, parseTrivyReport, createCveScanner } = require('./cve-scanner');

const CVE_FILE = path.join(DATA, 'cve.json');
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

const scanner = createCveScanner({
  file: CVE_FILE,
  onBatchStart: n => record('analyse CVE lancée', `${n} image${n > 1 ? 's' : ''}`),
  onScanDone: entry => {
    maybeAlertCve({ nodeId: 'local', nodeLabel: 'Local', imageId: entry.imageId, imageRef: entry.imageRef, entry });
  },
});

function maybeAlertCve({ nodeId = 'local', nodeLabel = 'Local', imageId, imageRef, entry } = {}) {
  const cfg = getConfig();
  if (!cfg.enabled || !imageId || !entry?.counts) return false;
  const crit = entry.counts.critical || 0;
  const high = entry.counts.high || 0;
  const urgent = cfg.minSeverity === 'CRITICAL' ? crit > 0 : (crit > 0 || high > 0);
  if (!urgent) return false;

  const vulns = Array.isArray(entry.vulns) ? entry.vulns : [];
  const topIds = vulns
    .filter(v => v.severity === 'CRITICAL' || (cfg.minSeverity !== 'CRITICAL' && v.severity === 'HIGH'))
    .slice(0, 5)
    .map(v => v.id);
  const sig = `${crit}:${high}:${topIds.join(',')}`;
  const key = `${nodeId}:${imageId}`;
  if (scanner.getAlerted(key) === sig) return false;
  scanner.setAlerted(key, sig);

  const parts = [];
  if (crit) parts.push(`${crit} critique${crit > 1 ? 's' : ''}`);
  if (high) parts.push(`${high} haute${high > 1 ? 's' : ''}`);
  const title = `Failles CVE sur ${imageRef || imageId.slice(7, 19)} (${parts.join(', ')})`;
  const lines = [
    `Serveur : ${nodeLabel}`,
    `Image : ${imageRef || imageId}`,
    `Failles : ${parts.join(', ')}${entry.counts.fixable ? ` (${entry.counts.fixable} corrigibles)` : ''}`,
  ];
  if (topIds.length) lines.push(`Principales CVE : ${topIds.join(', ')}`);
  lines.push('Ouvrez le tiroir du conteneur › onglet Sécurité pour voir le détail et patcher si une mise à jour est disponible.');
  void notify.alert('cve', { title, message: lines.join('\n'), priority: crit > 0 ? 8 : 6 });
  return true;
}

async function scanAll({ force = false } = {}) {
  const cfg = getConfig();
  if (!cfg.enabled && !force) return status();
  await scanner.scanAll({ force, intervalHours: cfg.intervalHours });
  return status();
}

function shouldBypassDelay(imageId) {
  const cfg = getConfig();
  if (!cfg.enabled || !cfg.bypassDelay || !imageId) return false;
  const entry = scanner.detailFor(imageId);
  if (!entry?.counts) return false;
  if (cfg.minSeverity === 'CRITICAL') return entry.counts.critical > 0;
  return entry.counts.critical > 0 || entry.counts.high > 0;
}

function status() {
  return { ...getConfig(), ...scanner.status() };
}

module.exports = {
  TRIVY_IMAGE,
  CACHE_VOLUME,
  getConfig,
  setConfig,
  onChange,
  parseTrivyReport,
  scanImage: scanner.scanImage,
  scanAll,
  summaryFor: scanner.summaryFor,
  detailFor: scanner.detailFor,
  shouldBypassDelay,
  maybeAlertCve,
  status,
  _setRunner: scanner._setRunner,
  _resetForTests: scanner._resetForTests,
};
