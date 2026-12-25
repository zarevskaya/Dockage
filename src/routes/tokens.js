'use strict';
/* Routes API pour les jetons d'accès personnels (PAT) : création et révocation exigent mot de passe + 2FA. */
const tokens = require('../tokens');
const { audit } = require('../store');
const { confirmAdmin } = require('./auth');

module.exports = router => {
  router.get('/api/tokens', ({ send }) => send(200, { tokens: tokens.list() }));

  router.post('/api/tokens', async ctx => {
    if (!await confirmAdmin(ctx)) return;
    try {
      const r = tokens.create({
        name: ctx.body.name,
        scope: ctx.body.scope || 'operate',
        expiresInDays: ctx.body.expiresInDays,
      });
      audit(ctx.req, 'jeton API créé', `${r.meta.name} (${r.meta.scope})`, 'ok');
      ctx.send(201, r);
    } catch (e) { ctx.send(e.status || 400, { error: e.message }); }
  });

  router.delete(/^\/api\/tokens\/([a-f0-9]{16})$/, async ctx => {
    if (!await confirmAdmin(ctx)) return;
    const [id] = ctx.params;
    const removed = tokens.revoke(id);
    if (!removed) return ctx.send(404, { error: 'Jeton introuvable' });
    audit(ctx.req, 'jeton API révoqué', id, 'ok');
    ctx.send(200, {});
  });
};
