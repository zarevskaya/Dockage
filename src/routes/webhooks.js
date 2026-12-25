'use strict';
/* Routes pour les webhooks entrants GitOps :
   - Gestion (authentifiée) : GET/POST/DELETE /api/webhooks
   - Déclenchement public (protégé par secret unique du hook) : POST /api/hooks/:id */
const webhooks = require('../webhooks');
const agents = require('../agents');
const { audit, record } = require('../store');

module.exports = router => {
  router.get('/api/webhooks', ({ send }) => send(200, { webhooks: webhooks.list() }));

  router.post('/api/webhooks', ({ req, send, body }) => {
    try {
      const r = webhooks.create({
        name: body.name,
        project: body.project,
        nodeId: body.nodeId || 'local',
        action: body.action || 'update',
      });
      audit(req, 'webhook créé', `${r.hook.name} (${r.hook.project})`, 'ok');
      send(201, r);
    } catch (e) { send(e.status || 400, { error: e.message }); }
  });

  router.delete(/^\/api\/webhooks\/([a-f0-9]{20})$/, ({ req, send, params: [id] }) => {
    const removed = webhooks.remove(id);
    if (!removed) return send(404, { error: 'Webhook introuvable' });
    audit(req, 'webhook supprimé', id, 'ok');
    send(200, {});
  });

  // Endpoint public déclenché par GitHub/GitLab/Forgejo/curl
  router.post(/^\/api\/hooks\/([a-f0-9]{20})$/, async ({ req, send, params: [id], q, ip }) => {
    const secret = String(req.headers['x-dockage-token'] || q.get('token') || '').trim();
    const hook = webhooks.findAndVerify(id, secret);
    if (!hook) {
      record('webhook refusé', id, ip, 'err');
      return send(403, { error: 'Webhook invalide ou secret incorrect' });
    }
    webhooks.markTriggered(id);
    try {
      let job;
      if (hook.nodeId && hook.nodeId !== 'local') {
        job = await agents.call(hook.nodeId, 'stacks.action', { project: hook.project, action: hook.action });
      } else {
        const { localStacks } = require('./stacks');
        job = await localStacks.action(hook.project, hook.action);
      }
      record('webhook déclenché', `${hook.name} → ${hook.project} (${hook.action})`, ip, 'ok');
      send(200, { ok: true, project: hook.project, action: hook.action, job });
    } catch (e) {
      record('webhook en échec', `${hook.name} : ${e.message}`, ip, 'err');
      send(e.status || 502, { error: e.message });
    }
  }, { public: true });
};
