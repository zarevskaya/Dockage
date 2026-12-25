'use strict';
/* Routes pour les webhooks entrants GitOps :
   - Gestion (authentifiée + mot de passe / 2FA) : GET/POST/DELETE /api/webhooks
   - Déclenchement public (rate-limité + secret par en-tête X-Dockage-Token ou Authorization: Bearer, jamais en URL) : POST /api/hooks/:id */
const webhooks = require('../webhooks');
const agents = require('../agents');
const { audit, record } = require('../store');
const { confirmAdmin } = require('./auth');

const TOO_MANY = { error: 'Trop d’essais, réessayez dans 15 minutes' };

function extractHookSecret(req) {
  const direct = String(req.headers['x-dockage-token'] || '').trim();
  if (direct) return direct;
  const auth = String(req.headers.authorization || '').trim();
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  return '';
}

module.exports = router => {
  router.get('/api/webhooks', ({ send }) => send(200, { webhooks: webhooks.list() }));

  router.post('/api/webhooks', async ctx => {
    if (!await confirmAdmin(ctx)) return;
    try {
      const r = webhooks.create({
        name: ctx.body.name,
        project: ctx.body.project,
        nodeId: ctx.body.nodeId || 'local',
        action: ctx.body.action || 'update',
      });
      audit(ctx.req, 'webhook créé', `${r.hook.name} (${r.hook.project})`, 'ok');
      ctx.send(201, r);
    } catch (e) { ctx.send(e.status || 400, { error: e.message }); }
  });

  router.delete(/^\/api\/webhooks\/([a-f0-9]{20})$/, async ctx => {
    if (!await confirmAdmin(ctx)) return;
    const [id] = ctx.params;
    const removed = webhooks.remove(id);
    if (!removed) return ctx.send(404, { error: 'Webhook introuvable' });
    audit(ctx.req, 'webhook supprimé', id, 'ok');
    ctx.send(200, {});
  });

  // Endpoint public déclenché par CI/CD / curl (secret requis dans l'en-tête HTTP, jamais dans la query-string)
  router.post(/^\/api\/hooks\/([a-f0-9]{20})$/, async ({ req, send, params: [id], q, ip, attempt, failed, succeeded }) => {
    if (!attempt()) return send(429, TOO_MANY);
    if (q.get('token')) {
      succeeded();
      return send(400, { error: 'Pour protéger votre secret des journaux HTTP, transmettez-le dans l’en-tête X-Dockage-Token (et non dans l’URL).' });
    }
    const secret = extractHookSecret(req);
    const hook = webhooks.findAndVerify(id, secret);
    if (!hook) {
      failed();
      record('webhook refusé', id, ip, 'err');
      return send(403, { error: 'Webhook invalide ou secret incorrect' });
    }
    succeeded();
    if (!webhooks.checkCooldown(hook)) {
      return send(429, { error: 'Ce webhook vient d’être déclenché : patientez quelques secondes.' });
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
