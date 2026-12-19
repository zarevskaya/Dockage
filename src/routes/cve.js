'use strict';
// Analyse de vulnérabilités CVE (Trivy) : configuration, lancement global ou unitaire et rapport détaillé.
const docker = require('../docker');
const cve = require('../cve');
const core = require('../core');
const { db, audit } = require('../store');
const { nodeOf, fail } = require('./containers');

const ID = '([a-f0-9]{12,64})';

module.exports = router => {
  router.get('/api/cve', ({ send }) => {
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
    if (nodeOf(q)) return send(400, { error: 'L’analyse CVE est disponible uniquement sur le serveur local.' });
    if (!cve.getConfig().enabled) return send(400, { error: 'Activez d’abord l’analyse CVE dans Réglages › Mises à jour.' });
    try {
      const st = await cve.scanAll({ force: true });
      audit(req, 'analyse CVE globale demandée', '');
      send(200, st);
    } catch (e) { fail(send, e); }
  });

  router.post(new RegExp(`^/api/containers/${ID}/cve/scan$`), async ({ req, send, params: [id], q }) => {
    if (nodeOf(q)) return send(400, { error: 'L’analyse CVE est disponible uniquement sur le serveur local.' });
    if (!cve.getConfig().enabled) return send(400, { error: 'Activez d’abord l’analyse CVE dans Réglages › Mises à jour.' });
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
    if (nodeOf(q)) return send(400, { error: 'L’analyse CVE est disponible uniquement sur le serveur local.' });
    try {
      const info = await docker.inspect(id);
      const imageId = info.Image;
      const name = (info.Name || '').replace(/^\//, '');
      const detail = cve.detailFor(imageId);
      const st = cve.status();
      send(200, {
        enabled: st.enabled,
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
