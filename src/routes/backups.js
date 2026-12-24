'use strict';
/* Export et réinjection (import) d'archives de sauvegarde chiffrées (.dockage-backup) :
   - Export / aperçu / restauration dans Réglages › Dockage (mot de passe + 2FA exigés pour exporter ou réinjecter).
   - Aperçu à la première installation (protégé par le code d'installation, avant création du compte). */
const auth = require('../auth');
const portable = require('../portable');
const { db, save, audit } = require('../store');
const { limits } = require('./auth');

const TOO_MANY = { error: 'Trop d’essais, réessayez dans 15 minutes' };

async function confirmAdmin(ctx) {
  const { req, send, body } = ctx;
  const { attempt, failed, succeeded } = limits(req, ctx);
  if (!attempt()) { send(429, TOO_MANY); return false; }
  let ok;
  try { ok = await auth.checkAdmin(db.admin.user, body.password); }
  catch (e) { succeeded(); if (!e.busy) throw e; send(503, { error: e.message }); return false; }
  if (!ok) { failed(); send(403, { error: 'Mot de passe de Dockage incorrect' }); return false; }
  if (db.admin.totp) {
    if (!auth.checkSecondFactor(body.code)) {
      failed();
      send(403, { error: 'Code de double authentification incorrect' });
      return false;
    }
    save();
  }
  succeeded();
  return true;
}

module.exports = router => {
  router.post('/api/backups/export', async ctx => {
    if (!await confirmAdmin(ctx)) return;
    try {
      const out = await portable.exportBundle(ctx.body.passphrase);
      audit(ctx.req, 'sauvegarde chiffrée exportée', `${out.summary.agents.length} serveur(s), ${out.summary.autoCount} auto`, 'ok');
      ctx.send(200, out);
    } catch (e) {
      ctx.send(e.status || 400, { error: e.message });
    }
  });

  router.post('/api/backups/preview', async ctx => {
    const { attempt, failed, succeeded } = limits(ctx.req, ctx);
    if (!attempt()) return ctx.send(429, TOO_MANY);
    try {
      const { summary } = await portable.inspectBundle(ctx.body.bundle, ctx.body.passphrase);
      succeeded();
      ctx.send(200, { summary });
    } catch (e) {
      failed();
      ctx.send(e.busy ? 503 : (e.status || 400), { error: e.message });
    }
  }, { maxBody: 96 * 1024 });

  router.post('/api/backups/import', async ctx => {
    if (!await confirmAdmin(ctx)) return;
    try {
      const res = await portable.applyBundle(ctx.body.bundle, ctx.body.passphrase, ctx.body.select || {});
      audit(ctx.req, 'sauvegarde chiffrée restaurée', res.restored.join(', ') || 'aucune section', 'ok');
      ctx.send(200, res);
    } catch (e) {
      ctx.send(e.busy ? 503 : (e.status || 400), { error: e.message });
    }
  }, { maxBody: 96 * 1024 });

  // Aperçu d'une archive chiffrée dès l'écran de première installation (code d'installation obligatoire).
  router.post('/api/setup/backup-preview', async ctx => {
    const { req, send, body } = ctx;
    if (!auth.setup.pending()) return send(409, { error: 'L’installation est déjà terminée' });
    const { attempt, failed, succeeded } = limits(req, ctx);
    if (!attempt()) return send(429, TOO_MANY);
    if (!auth.setup.check(body.code)) {
      failed(); audit(req, 'code d’installation refusé', '', 'err');
      return send(401, { error: 'Code d’installation incorrect. Il est affiché dans les journaux du conteneur (docker logs dockage).' });
    }
    try {
      const { summary } = await portable.inspectBundle(body.bundle, body.passphrase);
      succeeded();
      send(200, { summary });
    } catch (e) {
      failed();
      send(e.busy ? 503 : (e.status || 400), { error: e.message });
    }
  }, { public: true, maxBody: 96 * 1024 });
};
