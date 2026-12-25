'use strict';
/* Routes Passkeys / WebAuthn. */
const passkeys = require('../passkeys');
const sessions = require('../sessions');
const { db, audit } = require('../store');

const rpIdFrom = req => String(req.headers.host || 'localhost').toLowerCase().replace(/:\d+$/, '');

module.exports = router => {
  router.get('/api/passkeys', ({ send }) => send(200, { passkeys: passkeys.list() }));

  router.post('/api/passkeys/register/start', ({ req, send }) => {
    send(200, passkeys.registerStart({ rpId: rpIdFrom(req), userName: db.admin?.user || 'admin' }));
  });

  router.post('/api/passkeys/register/finish', ({ req, send, body }) => {
    try {
      const r = passkeys.registerFinish(body);
      audit(req, 'passkey ajoutée', r.name, 'ok');
      send(201, r);
    } catch (e) { send(e.status || 400, { error: e.message }); }
  });

  router.delete(/^\/api\/passkeys\/([a-f0-9]{16})$/, ({ req, send, params: [id] }) => {
    if (!passkeys.remove(id)) return send(404, { error: 'Passkey introuvable' });
    audit(req, 'passkey supprimée', id, 'ok');
    send(200, {});
  });

  router.post('/api/passkeys/auth/start', ({ req, send }) => {
    try { send(200, passkeys.authStart({ rpId: rpIdFrom(req) })); }
    catch (e) { send(e.status || 400, { error: e.message }); }
  }, { public: true });

  router.post('/api/passkeys/auth/finish', ({ req, send, body }) => {
    try {
      const r = passkeys.authFinish(body);
      const { cookie } = sessions.create(req, { remember: !!body.remember });
      audit(req, 'connexion (passkey)', r.name, 'ok');
      send(200, { user: db.admin?.user, passkey: r.name }, { 'Set-Cookie': cookie });
    } catch (e) { send(e.status || 401, { error: e.message }); }
  }, { public: true });
};
