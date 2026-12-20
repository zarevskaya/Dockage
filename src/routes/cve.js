'use strict';
// Analyse de vulnérabilités CVE (Trivy) : configuration, lancement global ou unitaire (local et agents distants) et rapport détaillé.
const docker = require('../docker');
const cve = require('../cve');
const core = require('../core');
const agents = require('../agents');
const { db, audit } = require('../store');
const { nodeOf, fail, failNode } = require('./containers');

const ID = '([a-f0-9]{12,64})';
const VALID_SEV = new Set(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']);

function sanitizeRemoteScan(s) {
  if (!s || typeof s !== 'object') return null;
  const cnt = s.counts && typeof s.counts === 'object' ? {
    critical: Math.max(0, Number(s.counts.critical) || 0),
    high: Math.max(0, Number(s.counts.high) || 0),
    medium: Math.max(0, Number(s.counts.medium) || 0),
    low: Math.max(0, Number(s.counts.low) || 0),
    fixable: Math.max(0, Number(s.counts.fixable) || 0),
  } : null;
  const vulns = Array.isArray(s.vulns)
    ? s.vulns.slice(0, 200)
      .filter(v => v && typeof v === 'object' && VALID_SEV.has(String(v.severity || '').toUpperCase()))
      .map(v => ({
        id: String(v.id || '').slice(0, 40),
        pkg: String(v.pkg || '').slice(0, 80),
        installed: String(v.installed || '').slice(0, 80),
        fixed: String(v.fixed || '').slice(0, 80),
        severity: String(v.severity).toUpperCase(),
        title: String(v.title || '').slice(0, 180),
        target: String(v.target || '').slice(0, 120),
      }))
    : [];
  return {
    imageId: typeof s.imageId === 'string' ? s.imageId.slice(0, 100) : '',
    imageRef: typeof s.imageRef === 'string' ? s.imageRef.slice(0, 200) : '',
    at: Number.isFinite(s.at) ? s.at : 0,
    counts: cnt,
    vulns,
    error: s.error ? String(s.error).slice(0, 500) : null,
  };
}

module.exports = router => {
  router.get('/api/cve', async ({ send, q }) => {
    const node = nodeOf(q);
    if (node && node !== 'all') {
      try {
        const remote = await agents.call(node, 'cve.status');
        return send(200, { ...cve.getConfig(), ...remote });
      } catch (e) { return failNode(send, e); }
    }
    send(200, cve.status());
  });

  router.put('/api/cve/config', ({ req, send, body }) => {
    try {
      const st = cve.setConfig(body);
      audit(
        req,
        st.enabled ? 'analyse CVE activée' : 'analyse CVE désactivée',
        st.enabled ? `toutes les ${st.intervalHours} h, bypass délai ${st.bypassDelay ? st.minSeverity : 'non'}` : '',
        'ok',
      );
      send(200, st);
    } catch (e) {
      if (e.status !== 400) throw e;
      send(400, { error: e.message });
    }
  });

  router.post('/api/cve/scan', async ({ req, send, q }) => {
    const cfg = cve.getConfig();
    if (!cfg.enabled) return send(400, { error: 'Activez d’abord l’analyse CVE dans Réglages › Mises à jour.' });
    const node = nodeOf(q);
    if (node === 'all') {
      const online = agents.listAgents().filter(a => a.online && !a.readOnly);
      const tasks = [
        cve.scanAll({ force: true }).then(
          () => ({ id: 'local', name: agents.getLocalName(), ok: true }),
          e => ({ id: 'local', name: agents.getLocalName(), ok: false, error: e.message }),
        ),
        ...online.map(a => agents.call(a.id, 'cve.scanAll', { force: true, intervalHours: cfg.intervalHours }).then(
          () => ({ id: a.id, name: a.name, ok: true }),
          e => ({ id: a.id, name: a.name, ok: false, error: e.message }),
        )),
      ];
      const results = await Promise.all(tasks);
      audit(req, 'analyse CVE globale demandée (multi-serveurs)', results.filter(r => r.ok).map(r => r.name).join(', '));
      return send(200, { ...cve.status(), results });
    }
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'cve.scanAll', { force: true, intervalHours: cfg.intervalHours });
        audit(req, 'analyse CVE globale demandée', `[${a?.name || node}]`);
        return send(200, { ...cfg, ...r });
      } catch (e) { return failNode(send, e); }
    }
    try {
      const st = await cve.scanAll({ force: true });
      audit(req, 'analyse CVE globale demandée', '');
      send(200, st);
    } catch (e) { fail(send, e); }
  });

  router.post(new RegExp(`^/api/containers/${ID}/cve/scan$`), async ({ req, send, params: [id], q }) => {
    if (!cve.getConfig().enabled) return send(400, { error: 'Activez d’abord l’analyse CVE dans Réglages › Mises à jour.' });
    const node = nodeOf(q);
    if (node && node !== 'all') {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'cve.scanImage', { id });
        audit(req, 'analyse CVE demandée', `[${a?.name || node}] ${id.slice(0, 12)}`);
        return send(200, r);
      } catch (e) { return failNode(send, e); }
    }
    try {
      const info = await docker.inspect(id);
      const imageId = info.Image;
      const imageRef = info.Config?.Image || '';
      const name = (info.Name || '').replace(/^\//, '');
      cve.scanImage(imageId, imageRef).catch(() => {});
      audit(req, 'analyse CVE demandée', name || id.slice(0, 12));
      send(200, { started: true, imageId, status: cve.status() });
    } catch (e) { fail(send, e); }
  });

  router.get(new RegExp(`^/api/containers/${ID}/cve$`), async ({ send, params: [id], q }) => {
    const node = nodeOf(q);
    const cfg = cve.getConfig();
    if (node && node !== 'all') {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'cve.detail', { id });
        const scan = sanitizeRemoteScan(r?.scan);
        if (scan?.counts && r.imageId) {
          cve.maybeAlertCve({ nodeId: node, nodeLabel: a?.name || node, imageId: r.imageId, imageRef: r.imageRef, entry: scan });
        }
        return send(200, {
          enabled: cfg.enabled,
          readOnly: !!a?.readOnly,
          scanning: !!r?.scanning,
          imageId: typeof r?.imageId === 'string' ? r.imageId.slice(0, 100) : '',
          imageRef: typeof r?.imageRef === 'string' ? r.imageRef.slice(0, 200) : '',
          updateAvailable: !!r?.updateAvailable,
          self: !!r?.self,
          scan,
        });
      } catch (e) { return failNode(send, e); }
    }
    try {
      const info = await docker.inspect(id);
      const imageId = info.Image;
      const name = (info.Name || '').replace(/^\//, '');
      const detail = cve.detailFor(imageId);
      const st = cve.status();
      send(200, {
        enabled: st.enabled,
        readOnly: false,
        scanning: st.running && st.current?.imageId === imageId,
        imageId,
        imageRef: info.Config?.Image || '',
        updateAvailable: db.checks?.[name]?.state === 'update',
        self: !!info.Config?.Labels?.[core.SELF_LABEL],
        scan: detail,
      });
    } catch (e) { fail(send, e); }
  });
};
