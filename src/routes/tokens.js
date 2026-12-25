'use strict';
/* Routes API pour les jetons d'accès personnels (PAT). */
const tokens = require('../tokens');
const auth = require('../auth');
const { db, audit } = require('../store');
const { limits } = require('./auth');

module.exports = router => {
  router.get('/api/tokens', ({ send }) => send(200, { tokens: tokens.list() }));

  router.post('/api/tokens', async ctx => {
    const { req, send, body } = ctx;
    const { attempt, failed, succeeded } = limits(req, ctx);
    if (!attempt()) return send(429, { error: 'Trop d’essais, réessayez dans 15 minutes' });
    let ok;
    try { ok = await auth.checkAdmin(db.admin.user, body.password); }
    catch (e) { succeeded(); if (!e.busy) throw e; return send(503, { error: e.message }); }
    if (!ok) { failed(); return send(403, { error: 'Mot de passe de Dockage incorrect' }); }
    succeeded();
    try {
      const r = tokens.create({ name: body.name, expiresInDays: body.expiresInDays });
      audit(req, 'jeton API créé', r.meta.name, 'ok');
      send(201, r);
    } catch (e) { send(e.status || 400, { error: e.message }); }
  });

  router.delete(/^\/api\/tokens\/([a-f0-9]{16})$/, ({ req, send, params: [id] }) => {
    const removed = tokens.revoke(id);
    if (!removed) return send(404, { error: 'Jeton introuvable' });
    audit(req, 'jeton API révoqué', id, 'ok');
    send(200, {});
  });
};
