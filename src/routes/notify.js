'use strict';
// Réglages des alertes (Gotify, e-mail) : lecture, modification (mot de passe exigé), essai.
const notify = require('../notify');
const auth = require('../auth');
const { db, audit } = require('../store');
const { limits } = require('./auth');

let lastTest = 0;
const TEST_GAP = 3000;   // un essai toutes les 3 s au plus : l'essai n'est pas un outil pour sonder le réseau

module.exports = router => {
  router.get('/api/notify', ({ send }) => send(200, notify.view()));

  router.put('/api/notify', async ctx => {
    const { req, send, body } = ctx, { attempt, failed, succeeded } = limits(req, ctx);
    if (!attempt()) return send(429, { error: 'Trop d’essais, réessayez dans 15 minutes' });
    let ok;
    try { ok = await auth.checkAdmin(db.admin.user, body.current); }
    catch (e) { succeeded(); if (!e.busy) throw e; return send(503, { error: e.message }); }
    // 403 et non 401 : 401 voudrait dire « session terminée » et ramènerait à l'écran de connexion.
    if (!ok) { failed(); return send(403, { error: 'Mot de passe de Dockage incorrect', field: 'current' }); }
    succeeded();
    try { notify.setConfig(body); }
    catch (e) { if (e.status !== 400) throw e; return send(400, { error: e.message, field: e.field }); }
    const v = notify.view();
    audit(req, 'alertes modifiées', `Gotify ${v.gotify.enabled ? 'activé' : 'désactivé'}, e-mail ${v.email.enabled ? 'activé' : 'désactivé'}`, 'ok');
    send(200, v);
  });

  router.post('/api/notify/test', async ({ req, send, body }) => {
    if (!['gotify', 'email'].includes(body.channel)) return send(400, { error: 'Canal inconnu' });
    if (Date.now() - lastTest < TEST_GAP) return send(429, { error: 'Patientez quelques secondes entre deux essais' });
    lastTest = Date.now();
    const override = body.channel === 'gotify' ? body.gotify : body.email;
    const r = await notify.sendTest(body.channel, override);
    audit(req, 'essai d’alerte', `${body.channel === 'gotify' ? 'Gotify' : 'e-mail'} : ${r.ok ? 'envoyé' : r.error}`, r.ok ? 'ok' : 'err');
    send(r.ok ? 200 : 502, r.ok ? {} : { error: r.error });
  });
};
