'use strict';
/* Routes Passkeys / WebAuthn durcies :
   - Enrôlement et suppression protégés par confirmation mot de passe (+ 2FA si active).
   - Authentification publique protégée par limits() + accountTurn(), création de session standard + cookie appareil. */
const passkeys = require('../passkeys');
const sessions = require('../sessions');
const devices = require('../devices');
const notify = require('../notify');
const proxycheck = require('../proxycheck');
const { isHttps, untrustedProxy } = require('../net');
const { db, save, audit } = require('../store');
const { limits, accountTurn, accountGood, confirmAdmin } = require('./auth');

const TOO_MANY = { error: 'Trop d’essais, réessayez dans 15 minutes' };
const BUSY_ACCOUNT = { error: 'Trop d’essais sur ce compte en ce moment : réessayez dans quelques secondes' };

function rpAndOrigin(req) {
  const host = String(req.headers.host || 'localhost').toLowerCase();
  const rpId = host.replace(/:\d+$/, '');
  const proto = isHttps(req) ? 'https' : 'http';
  return { rpId, origin: `${proto}://${host}` };
}

module.exports = router => {
  router.get('/api/passkeys', ({ send }) => send(200, { passkeys: passkeys.list() }));

  router.post('/api/passkeys/register/start', async ctx => {
    if (!await confirmAdmin(ctx)) return;
    const { rpId, origin } = rpAndOrigin(ctx.req);
    ctx.send(200, passkeys.registerStart({
      rpId,
      origin,
      userName: db.admin?.user || 'admin',
      requireUv: !!db.admin?.totp,
    }));
  });

  router.post('/api/passkeys/register/finish', ({ req, send, body }) => {
    try {
      const r = passkeys.registerFinish(body);
      audit(req, 'passkey ajoutée', r.name, 'ok');
      send(201, r);
    } catch (e) { send(e.status || 400, { error: e.message }); }
  });

  router.delete(/^\/api\/passkeys\/([a-f0-9]{16})$/, async ctx => {
    if (!await confirmAdmin(ctx)) return;
    const [id] = ctx.params;
    if (!passkeys.remove(id)) return ctx.send(404, { error: 'Passkey introuvable' });
    audit(ctx.req, 'passkey supprimée', id, 'ok');
    ctx.send(200, {});
  });

  router.post('/api/passkeys/auth/start', async ctx => {
    const { req, send } = ctx;
    const { dev, attempt, succeeded } = limits(req, ctx);
    if (!attempt()) return send(429, TOO_MANY);
    if (!dev && !await accountTurn()) { succeeded(); return send(429, BUSY_ACCOUNT); }
    succeeded();
    try {
      const { rpId, origin } = rpAndOrigin(req);
      send(200, passkeys.authStart({ rpId, origin, requireUv: !!db.admin?.totp }));
    } catch (e) { send(e.status || 400, { error: e.message }); }
  }, { public: true });

  router.post('/api/passkeys/auth/finish', async ctx => {
    const { req, send, body, ip } = ctx;
    const { dev, attempt, failed, succeeded } = limits(req, ctx);
    if (!attempt()) return send(429, TOO_MANY);
    if (!dev && !await accountTurn()) { succeeded(); return send(429, BUSY_ACCOUNT); }
    try {
      const r = passkeys.authFinish(body);
      succeeded();
      accountGood();
      const device = devices.remember(req, ip);
      save();
      audit(req, 'connexion (passkey)', `${db.admin?.user || 'admin'} · ${r.name}`, 'ok');
      proxycheck.noteLogin(req);
      if (!dev && !untrustedProxy(req)) {
        const ua = String(req.headers['user-agent'] || 'inconnu').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 160);
        notify.alert('login', {
          title: 'Nouvelle connexion (Passkey)',
          priority: 6,
          message: `Connexion à Dockage par Passkey (${r.name}) depuis un nouvel appareil.\nAdresse : ${ip}\nNavigateur : ${ua}`,
        });
      }
      send(200, { user: db.admin?.user, passkey: r.name }, {
        'Set-Cookie': [sessions.start(req, dev ? null : ip, device.key), device.cookie, sessions.staleCookie(req)].filter(Boolean),
      });
    } catch (e) {
      failed();
      audit(req, 'échec de connexion (passkey)', e.message || '', 'err');
      send(e.status || 401, { error: e.message || 'Authentification Passkey refusée' });
    }
  }, { public: true });
};
