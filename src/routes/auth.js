'use strict';
// Statut public, première installation, connexion, déconnexion et changement de mot de passe.
const { RULES, validPassword } = require('../util');
const fs = require('fs'), path = require('path');
const { DATA, db, save, audit, record } = require('../store');
const auth = require('../auth');
const sessions = require('../sessions');
const proxycheck = require('../proxycheck');
const devices = require('../devices');
const notify = require('../notify');
const portable = require('../portable');
const { untrustedProxy } = require('../net');

const TOO_MANY = { error: 'Trop d’essais, réessayez dans 15 minutes' };
// Transmis par un proxy non reconnu : c'est sans doute l'adresse du proxy qui est bloquée (voir proxycheck.js).
const TOO_MANY_PROXY = { error: 'Trop d’essais, réessayez dans 15 minutes. Si cela vous arrive sans raison : votre reverse proxy n’est sans doute pas reconnu, tous les visiteurs partagent son adresse. Voir TRUST_PROXY dans le fichier .env de Dockage.' };

/* Limite propre au COMPTE, en plus de celle par adresse (point 2 de l'audit) : un attaquant qui change d'adresse à chaque
   essai est freiné quand même. Au-delà de 10 essais ratés en 15 minutes, une vérification toutes les 2 secondes au plus,
   et 5 essais en attente au plus (les suivants sont refusés tout de suite). Le vrai propriétaire entre toujours, un peu
   plus lentement ; une connexion réussie remet le compteur à zéro. */
const ACCOUNT_FREE = 10, ACCOUNT_GAP = 2000, ACCOUNT_WAIT_MAX = 5, ACCOUNT_WINDOW = 15 * 60e3;
const BUSY_ACCOUNT = { error: 'Trop d’essais sur ce compte en ce moment : réessayez dans quelques secondes' };
let accountTries = { n: 0, since: 0 }, accountNext = 0, accountWaiting = 0;
async function accountTurn() {
  const now = Date.now();
  if (now - accountTries.since > ACCOUNT_WINDOW) accountTries = { n: 0, since: now };
  accountTries.n++;
  if (accountTries.n <= ACCOUNT_FREE) return true;
  if (accountTries.n === ACCOUNT_FREE + 1) {
    record('connexions ralenties', 'nombreux échecs sur le compte', '', 'err');
    notify.blocked('Plus de 10 essais ratés sur le compte en 15 minutes, depuis plusieurs adresses : connexions ralenties');
  }
  if (accountWaiting >= ACCOUNT_WAIT_MAX) { accountTries.n--; return false; }
  const at = Math.max(now, accountNext); accountNext = at + ACCOUNT_GAP;
  accountWaiting++;
  try { await new Promise(r => setTimeout(r, at - now)); } finally { accountWaiting--; }
  return true;
}
const accountGood = () => { accountTries = { n: 0, since: Date.now() }; accountNext = 0; };

/* Limites d'une requête : un appareil connu (cookie, voir devices.js) a son propre compteur et échappe à la limite par
   adresse ; les autres sont limités par adresse (5 essais, puis 15 minutes de blocage). */
function limits(req, ctx) {
  const dev = devices.known(req);
  return dev ? { dev, attempt: () => devices.attempt(dev), failed: () => devices.failed(dev, ctx.ip), succeeded: () => devices.succeeded(dev) }
    : { dev: null, attempt: ctx.attempt, failed: ctx.failed, succeeded: ctx.succeeded };
}

/* Double authentification (point 8 de l'audit). */
const ASK_CODE = { error: 'Saisissez le code de votre application d’authentification', otp: true };
const WRONG_2FA = { error: 'Identifiant, mot de passe ou code incorrect', otp: true };
// Téléphone perdu sans code de secours : « docker exec dockage touch data/sans-2fa » sur le serveur, puis connexion avec
// le bon mot de passe. Il faut avoir la main sur le serveur : un attaquant venu du réseau ne peut pas s'en servir.
const RESET_FILE = path.join(DATA, 'sans-2fa');
const pendingTotp = new Map();   // session → { secret, until } : activation en cours (10 minutes)
sessions.onEnd(sid => pendingTotp.delete(sid));   // session fermée : l'activation commencée est oubliée

module.exports = Object.assign(router => {
  router.get('/api/status', ({ req, send }) => send(200, {
    setup: auth.setup.pending(),
    loggedIn: sessions.authed(req),
    user: sessions.authed(req) ? db.admin?.user : undefined,
    passkeys: !auth.setup.pending() && require('../passkeys').hasAny(),
  }), { public: true });

  let setupInProgress = false;
  router.post('/api/setup', async ctx => {
    const { req, send, body, ip } = ctx;
    if (!auth.setup.pending()) return send(409, { error: 'L’installation est déjà terminée' });
    if (setupInProgress) return send(409, { error: 'Installation déjà en cours' });
    const { attempt, failed, succeeded } = limits(req, ctx);
    if (!attempt()) return send(429, TOO_MANY);
    if (!auth.setup.check(body.code)) {
      failed(); audit(req, 'code d’installation refusé', '', 'err');
      return send(401, { error: 'Code d’installation incorrect. Il est affiché dans les journaux du conteneur (docker logs dockage).' });
    }
    const user = String(body.username || '').trim();
    if (!RULES.username.test(user)) { succeeded(); return send(400, { error: RULES.usernameHelp }); }
    if (!validPassword(body.password)) { succeeded(); return send(400, { error: `Mot de passe : ${RULES.passwordMin} caractères minimum` }); }
    setupInProgress = true;
    try {
      const hasBackup = !!(body.backup && typeof body.backup === 'object' && body.backup.bundle);
      if (hasBackup) {
        try { await portable.inspectBundle(body.backup.bundle, body.backup.passphrase); }
        catch (e) { failed(); return send(e.busy ? 503 : (e.status || 400), { error: e.message }); }
      }
      db.admin = { user, ...await auth.hashPassword(body.password) };
      auth.setup.done(); save();
      let restoreResult = null;
      if (hasBackup) {
        restoreResult = await portable.applyBundle(body.backup.bundle, body.backup.passphrase, body.backup.select || {});
        audit(req, 'compte créé et sauvegarde restaurée', `${user} · ${restoreResult.restored.join(', ')}`, 'ok');
      } else {
        audit(req, 'compte créé', user, 'ok');
      }
      succeeded();
      const device = devices.remember(req, ip); save();
      return send(200, restoreResult ? { restored: restoreResult.restored, warnings: restoreResult.warnings } : {}, {
        'Set-Cookie': [sessions.start(req, ip, device.key), device.cookie, sessions.staleCookie(req)].filter(Boolean),
      });
    } finally {
      setupInProgress = false;
    }
  }, { public: true, maxBody: 96 * 1024 });

  router.post('/api/login', async ctx => {
    const { req, send, body, ip } = ctx;
    if (auth.setup.pending()) return send(409, { error: 'Installation à terminer', setup: true });
    const { dev, attempt, failed, succeeded } = limits(req, ctx);
    if (!attempt()) return send(429, untrustedProxy(req) ? TOO_MANY_PROXY : TOO_MANY);
    const has2fa = !!db.admin.totp, reset = has2fa && fs.existsSync(RESET_FILE);
    /* Double authentification active, sans code : on le demande SANS vérifier le mot de passe. La réponse est la même que
       le mot de passe soit bon ou faux : elle ne confirme pas un mot de passe deviné. Rien n'est compté. */
    if (has2fa && !reset && !body.otp) { succeeded(); return send(401, ASK_CODE); }
    const known = !!dev;
    if (!known && !await accountTurn()) { succeeded(); return send(429, BUSY_ACCOUNT); }   // refusé sans examen : l'adresse n'est pas pénalisée
    let good;
    try { good = await auth.checkAdmin(body.username, body.password); }
    catch (e) { if (!e.busy) throw e; succeeded(); if (!known) accountTries.n--; return send(503, { error: e.message }); }
    if (!good) {
      // Jamais la saisie elle-même : on tape parfois son mot de passe dans la case « Identifiant » par erreur.
      const who = String(body.username || '').toLowerCase() === db.admin.user.toLowerCase() ? db.admin.user : 'identifiant inconnu';
      failed(); audit(req, 'échec de connexion', who, 'err');
      // Avec la double authentification : même message que pour un mauvais code (le code n'est pas examiné ni consommé).
      return send(401, has2fa && !reset ? WRONG_2FA : { error: 'Identifiant ou mot de passe incorrect' });
    }
    if (reset) {
      delete db.admin.totp; delete db.admin.recovery; delete db.admin.totpLast;
      try { fs.unlinkSync(RESET_FILE); } catch {}
      audit(req, 'double authentification désactivée (fichier data/sans-2fa)', db.admin.user, 'err');
    } else if (has2fa) {
      const how = auth.checkSecondFactor(body.otp);
      if (!how) { failed(); audit(req, 'code de double authentification refusé', db.admin.user, 'err'); save(); return send(401, WRONG_2FA); }
      if (how === 'recovery') audit(req, 'code de secours utilisé', `${db.admin.recovery.length} restant(s)`);
    }
    succeeded(); accountGood();
    const device = devices.remember(req, ip); save();
    audit(req, 'connexion', db.admin.user);
    proxycheck.noteLogin(req);
    // Alerte : connexion depuis un appareil que Dockage ne connaissait pas (navigateur abrégé, rien de secret).
    if (!dev) {
      const ua = String(req.headers['user-agent'] || 'inconnu').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 160);
      notify.alert('login', { title: 'Nouvelle connexion', priority: 6,
        message: `Connexion à Dockage depuis un nouvel appareil.\nAdresse : ${ip}\nNavigateur : ${ua}\n\nSi ce n’est pas vous : changez tout de suite votre mot de passe (Réglages › Compte), cela déconnecte les autres appareils.` });
    }
    // Entrée par un appareil connu : l'adresse reste bloquée si elle l'était (elle peut être partagée avec un attaquant).
    return send(200, {}, { 'Set-Cookie': [sessions.start(req, dev ? null : ip, device.key), device.cookie, sessions.staleCookie(req)].filter(Boolean) });
  }, { public: true });

  /* ---------- Double authentification ---------- */
  router.get('/api/2fa', ({ send }) => send(200, { enabled: !!db.admin.totp, recoveryLeft: db.admin.totp ? (db.admin.recovery || []).length : 0 }));

  // Vérifie le mot de passe (et le code si demandé) ; envoie la réponse d'erreur et renvoie false si ça ne va pas.
  async function confirm(ctx, needCode) {
    const { send, body } = ctx, { attempt, failed, succeeded } = limits(ctx.req, ctx);
    if (!attempt()) { send(429, TOO_MANY); return false; }
    let ok;
    try { ok = await auth.checkAdmin(db.admin.user, body.password); }
    catch (e) { succeeded(); if (!e.busy) throw e; send(503, { error: e.message }); return false; }
    // 403 et non 401 : 401 voudrait dire « session terminée » et ramènerait la page à l'écran de connexion.
    if (!ok) { failed(); send(403, { error: 'Mot de passe incorrect' }); return false; }
    if (needCode && !auth.checkSecondFactor(body.code)) { failed(); save(); send(403, { error: 'Code incorrect' }); return false; }
    succeeded();
    return true;
  }

  router.post('/api/2fa/start', async ctx => {
    if (db.admin.totp) return ctx.send(409, { error: 'La double authentification est déjà active' });
    if (!await confirm(ctx, false)) return;
    const secret = auth.newTotpSecret();
    pendingTotp.set(ctx.sid, { secret, until: Date.now() + 10 * 60e3 });
    const label = encodeURIComponent('Dockage:' + db.admin.user).replace('%3A', ':');
    ctx.send(200, { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=Dockage&algorithm=SHA1&digits=6&period=30` });
  });

  router.post('/api/2fa/enable', ctx => {
    const { req, send, body, sid } = ctx;
    if (db.admin.totp) return send(409, { error: 'La double authentification est déjà active' });
    const p = pendingTotp.get(sid);
    if (!p || p.until < Date.now()) { pendingTotp.delete(sid); return send(410, { error: 'Activation expirée : recommencez' }); }
    const { attempt, failed, succeeded } = limits(req, ctx);
    if (!attempt()) return send(429, TOO_MANY);
    const step = auth.totpStep(p.secret, body.code);
    if (step === null) { failed(); return send(400, { error: 'Code incorrect : vérifiez l’heure du téléphone et réessayez' }); }
    succeeded();
    pendingTotp.delete(sid);
    db.admin.totp = auth.saveTotpSecret(p.secret);
    db.admin.totpLast = step;
    const recovery = auth.issueRecoveryCodes();
    save();
    sessions.endOthers(sid);   // une session volée avant l'activation est fermée
    audit(req, 'double authentification activée', db.admin.user, 'ok');
    send(200, { recovery });
  });

  router.post('/api/2fa/recovery', async ctx => {
    if (!db.admin.totp) return ctx.send(409, { error: 'La double authentification n’est pas active' });
    if (!await confirm(ctx, true)) return;
    const recovery = auth.issueRecoveryCodes(); save();
    audit(ctx.req, 'nouveaux codes de secours', db.admin.user, 'ok');
    ctx.send(200, { recovery });
  });

  router.post('/api/2fa/disable', async ctx => {
    if (!db.admin.totp) return ctx.send(200, {});
    if (!await confirm(ctx, true)) return;
    delete db.admin.totp; delete db.admin.recovery; delete db.admin.totpLast; save();
    audit(ctx.req, 'double authentification désactivée', db.admin.user, 'err');
    ctx.send(200, {});
  });

  /* ---------- Appareils reconnus (Réglages › Sécurité) ---------- */
  router.get('/api/devices', ({ req, send }) => send(200, devices.list(req)));

  // Mot de passe exigé : sinon un intrus connecté pourrait déconnecter vos autres appareils. 403 : pas « session terminée ».
  async function checkPassword(ctx) {
    const { attempt, failed, succeeded } = limits(ctx.req, ctx);
    if (!attempt()) { ctx.send(429, TOO_MANY); return false; }
    let ok;
    try { ok = await auth.checkAdmin(db.admin.user, ctx.body.current); }
    catch (e) { succeeded(); if (!e.busy) throw e; ctx.send(503, { error: e.message }); return false; }
    if (!ok) { failed(); ctx.send(403, { error: 'Mot de passe de Dockage incorrect' }); return false; }
    succeeded(); return true;
  }

  router.post(/^\/api\/devices\/([^/]+)\/forget$/, async ctx => {
    const { req, send, params: [id] } = ctx;
    const key = devices.keyOf(id);
    if (!key) return send(404, { error: 'Appareil inconnu' });
    if (key === devices.known(req)) return send(400, { error: 'C’est l’appareil que vous utilisez : pour en sortir, déconnectez-vous.' });
    if (!await checkPassword(ctx)) return;
    const d = devices.list(req).find(x => x.id === id);
    devices.forget(key); save();
    sessions.endDevices([key]);
    audit(req, 'appareil oublié (et déconnecté)', `${d?.ua?.slice(0, 60) || 'appareil'} · ${d?.ip || ''}`, 'ok');
    send(200, {});
  });

  router.post('/api/devices/forget-others', async ctx => {
    if (!await checkPassword(ctx)) return;
    const gone = devices.forgetOthers(ctx.req); save();
    sessions.endDevices(gone);
    audit(ctx.req, 'autres appareils oubliés (et déconnectés)', `${gone.length}`, 'ok');
    ctx.send(200, {});
  });

  router.post('/api/logout', ({ req, send, sid }) => {
    sessions.end(sid);
    return send(200, {}, { 'Set-Cookie': sessions.clearCookie(req) });
  });

  // Nouveau mot de passe : l'actuel est redemandé (+ code 2FA si active) ; les autres sessions sont fermées.
  router.post('/api/password', async ctx => {
    const { req, send, body, sid } = ctx, { attempt, failed, succeeded } = limits(req, ctx);
    if (!attempt()) return send(429, TOO_MANY);
    let ok;
    try { ok = await auth.checkAdmin(db.admin.user, body.current); }
    catch (e) { succeeded(); if (!e.busy) throw e; return send(503, { error: e.message }); }
    if (!ok) { failed(); return send(403, { error: 'Mot de passe actuel incorrect' }); }
    if (db.admin.totp && !auth.checkSecondFactor(body.code)) { failed(); save(); return send(403, { error: 'Code de double authentification incorrect' }); }
    succeeded();
    if (!validPassword(body.password)) return send(400, { error: `Nouveau mot de passe : ${RULES.passwordMin} caractères minimum` });
    Object.assign(db.admin, await auth.hashPassword(body.password));
    devices.forgetOthers(req); save();   // un appareil volé n'est plus reconnu (ses sessions : fermées juste après)
    sessions.endOthers(sid);
    audit(req, 'mot de passe changé', db.admin.user, 'ok');
    send(200, {});
  });
}, {
  limits,
  accountTurn,
  accountGood,
  async confirmAdmin(ctx, { passwordField = 'password', codeField = 'code', require2fa = true } = {}) {
    const { req, send, body } = ctx;
    const { attempt, failed, succeeded } = limits(req, ctx);
    if (!attempt()) { send(429, TOO_MANY); return false; }
    let ok;
    try { ok = await auth.checkAdmin(db.admin?.user, body?.[passwordField]); }
    catch (e) { succeeded(); if (!e.busy) throw e; send(503, { error: e.message }); return false; }
    if (!ok) { failed(); send(403, { error: 'Mot de passe de Dockage incorrect' }); return false; }
    if (require2fa && db.admin?.totp) {
      if (!auth.checkSecondFactor(body?.[codeField])) {
        failed(); save();
        send(403, { error: 'Code de double authentification incorrect' });
        return false;
      }
      save();
    }
    succeeded();
    return true;
  },
});
