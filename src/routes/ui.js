'use strict';
// Apparence : lisible avant la connexion (l'écran de connexion prend les couleurs choisies), modifiable une fois connecté.
const ui = require('../ui');
const wallpaper = require('../wallpaper');
const { audit } = require('../store');

const WP_BODY_MAX = Math.ceil(wallpaper.MAX / 3) * 4 + 4096;

module.exports = router => {
  router.get('/api/ui', ({ send }) => send(200, ui.get()), { public: true });
  router.put('/api/ui', ({ req, send, body }) => {
    let r;
    try { r = ui.set(body); } catch (e) { if (e.status !== 400) throw e; return send(400, { error: e.message }); }
    audit(req, 'apparence modifiée', `thème ${r.theme}, mode ${r.mode}, ambiance ${r.bg}, densité ${r.density}, fond ${r.anim}`, 'ok');
    send(200, r);
  });

  // Fonds d'écran personnalisés (application + écran de connexion)
  router.get('/api/ui/wallpaper', ({ req, res }) => wallpaper.serve('app', req, res));
  router.put('/api/ui/wallpaper', ({ req, send, body }) => {
    const dec = wallpaper.decode(body?.data);
    if (dec.error) return send(dec.status || 400, { error: dec.error });
    wallpaper.install('app', dec);
    audit(req, 'fond d’écran modifié', 'application', 'ok');
    send(200, ui.get());
  }, { maxBody: WP_BODY_MAX });
  router.delete('/api/ui/wallpaper', ({ req, send }) => {
    wallpaper.remove('app');
    audit(req, 'fond d’écran supprimé', 'application', 'ok');
    send(200, ui.get());
  });

  router.get('/api/ui/login-wallpaper', ({ req, res }) => wallpaper.serve('login', req, res), { public: true });
  router.put('/api/ui/login-wallpaper', ({ req, send, body }) => {
    const dec = wallpaper.decode(body?.data);
    if (dec.error) return send(dec.status || 400, { error: dec.error });
    wallpaper.install('login', dec);
    audit(req, 'fond d’écran modifié', 'connexion', 'ok');
    send(200, ui.get());
  }, { maxBody: WP_BODY_MAX });
  router.delete('/api/ui/login-wallpaper', ({ req, send }) => {
    wallpaper.remove('login');
    audit(req, 'fond d’écran supprimé', 'connexion', 'ok');
    send(200, ui.get());
  });

  // Préférences de confort (authentifiées uniquement) : onglet ouvert après connexion.
  router.get('/api/prefs', ({ send }) => send(200, { startPage: ui.getStartPage() }));
  router.put('/api/prefs', ({ req, send, body }) => {
    let startPage;
    try { startPage = ui.setStartPage(body?.startPage); } catch (e) { if (e.status !== 400) throw e; return send(400, { error: e.message }); }
    audit(req, 'page d’accueil modifiée', startPage === 'last' ? 'dernière page ouverte' : startPage, 'ok');
    send(200, { startPage });
  });
};
