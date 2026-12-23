'use strict';
// Gestion des registres Docker privés (identifiants chiffrés dans db.registries).
const registries = require('../registries');
const { audit } = require('../store');

module.exports = router => {
  router.get('/api/registries', ({ send }) => send(200, registries.list()));

  router.post('/api/registries', ({ req, send, body }) => {
    try {
      const r = registries.upsert({ host: body.host, username: body.username, password: body.password });
      audit(req, 'registre enregistré', `${r.host} (${r.username})`, 'ok');
      send(200, r);
    } catch (e) { send(e.status || 400, { error: e.message }); }
  });

  router.delete(/^\/api\/registries\/([a-f0-9]{8,32})$/, ({ req, send, params: [id] }) => {
    const r = registries.remove(id);
    if (!r) return send(404, { error: 'Registre introuvable' });
    audit(req, 'registre supprimé', r.host, 'ok');
    send(200, {});
  });
};
