'use strict';
// Compte administrateur (mot de passe haché avec scrypt) et code de première installation.
const crypto = require('crypto');
const { sameSecret } = require('./util');
const { db } = require('./store');
const secrets = require('./secrets');

/* scrypt (N=2^15, r=8, p=3 : équivalent OWASP, 32 Mo de mémoire). Au plus 2 calculs à la fois et 16 en attente :
   une avalanche d'essais de connexion ne peut pas figer le serveur. */
const KDF = { N: 1 << 15, r: 8, p: 3 };
const ACTIVE_MAX = 2, WAITING_MAX = 16;
let active = 0;
const waiting = [];
const BUSY = Object.assign(new Error('Trop de connexions en cours : réessayez dans quelques secondes'), { busy: true });
function turn(mayRefuse) {
  if (active < ACTIVE_MAX) { active++; return Promise.resolve(); }
  if (mayRefuse && waiting.length >= WAITING_MAX) return Promise.reject(BUSY);
  return new Promise(ok => waiting.push(ok));
}
function release() { const next = waiting.shift(); if (next) next(); else active--; }
async function scrypt(pw, salt, mayRefuse = true, kdf = KDF) {
  await turn(mayRefuse);
  try { return await new Promise((ok, ko) => crypto.scrypt(pw, salt, 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 64 * 1024 * 1024 }, (e, k) => e ? ko(e) : ok(k))); }
  finally { release(); }
}
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return { salt: salt.toString('base64'), hash: (await scrypt(String(pw), salt, false)).toString('base64') };
}
async function checkAdmin(user, pw) {
  const a = db.admin;
  if (!a) return false;
  const key = await scrypt(String(pw), Buffer.from(a.salt, 'base64'));   // calculé même si l'identifiant est faux
  const userOk = sameSecret(String(user).toLowerCase(), a.user.toLowerCase());
  return crypto.timingSafeEqual(key, Buffer.from(a.hash, 'base64')) && userOk;
}

/* Première installation : tant qu'aucun compte n'existe, un code affiché dans les journaux du conteneur protège
   la création du compte (quelqu'un d'autre sur le réseau ne peut pas la faire à votre place). */
const SETUP_ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // 32 caractères sans ambiguïté (0/O/1/I absents), tirage uniforme
let setupCode = null;
function newSetupCode() {
  let raw = '';
  for (let i = 0; i < 12; i++) raw += SETUP_ALPH[crypto.randomInt(SETUP_ALPH.length)];
  setupCode = raw.match(/.{4}/g).join('-');
  console.log(`\n  Première installation : ouvrez Dockage dans votre navigateur.\n  Code d'installation : ${setupCode}\n`);
}
if (!db.admin) newSetupCode();
const setup = {
  pending: () => !!setupCode,
  check: code => !!setupCode && sameSecret(String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), setupCode.replace(/-/g, '')),
  done: () => { setupCode = null; },
};

/* ---------- Double authentification : codes à 6 chiffres (TOTP, RFC 6238) et codes de secours ----------
   Le secret est gardé dans data/db.json (dossier lisible seulement par Dockage) : quelqu'un qui peut le lire a déjà la
   main sur le serveur. Les codes de secours, eux, ne sont gardés que sous forme d'empreinte. */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) {
  let bits = '', out = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}
function unbase32(str) {
  let bits = '';
  for (const c of str) bits += B32.indexOf(c).toString(2).padStart(5, '0');
  return Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
}
function hotp(secret, counter) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(msg).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
// Pas de temps accepté (±30 s de tolérance), ou null. « after » : un code déjà utilisé ne peut pas resservir.
function totpStep(secret, code, after = -1) {
  code = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return null;
  const now = Math.floor(Date.now() / 30000);
  for (const step of [now - 1, now, now + 1])
    if (step > after && crypto.timingSafeEqual(Buffer.from(hotp(secret, step)), Buffer.from(code))) return step;
  return null;
}
const newTotpSecret = () => base32(crypto.randomBytes(20));
// Si SECRET_KEY est configurée, le secret TOTP est chiffré (AES-256-GCM + AAD) ; sinon gardé en clair dans data/db.json (0600).
const saveTotpSecret = secret => secrets.available() ? { sealed: secrets.seal(secret, 'totp') } : { secret };
const readTotpSecret = totp => totp?.sealed ? secrets.open(totp.sealed, 'totp') : (totp?.secret || null);
const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const legacyRecoveryHash = c => crypto.createHash('sha256').update('dockage:' + c).digest('hex');
const recoveryHash = c => secrets.available() ? secrets.hmac('dockage-recovery:' + c) : legacyRecoveryHash(c);
// 10 codes de 80 bits (XXXX-XXXX-XXXX-XXXX) ; seules leurs empreintes (HMAC si SECRET_KEY présente) sont gardées.
function issueRecoveryCodes() {
  const codes = Array.from({ length: 10 }, () => base32(crypto.randomBytes(10)).slice(0, 16).match(/.{4}/g).join('-'));
  db.admin.recovery = codes.map(c => recoveryHash(normCode(c)));
  return codes;
}
// Code de l'application ou code de secours (consommé). Renvoie 'totp', 'recovery' ou null. À l'appelant d'enregistrer.
function checkSecondFactor(code) {
  const a = db.admin;
  if (!a?.totp) return null;
  const secret = readTotpSecret(a.totp);
  if (secret) {
    const step = totpStep(secret, code, a.totpLast ?? -1);
    if (step !== null) { a.totpLast = step; return 'totp'; }
  }
  const n = normCode(code);
  if (n.length !== 16) return null;
  const list = a.recovery || [];
  const keyed = secrets.available() ? secrets.hmac('dockage-recovery:' + n) : null;
  const legacy = legacyRecoveryHash(n);
  // Comparaison temps constant sur toute la liste (accepte les codes HMAC et les anciens codes SHA-256).
  let found = -1;
  for (let i = 0; i < list.length; i++) {
    const h = list[i];
    const expected = typeof h === 'string' && h.startsWith('h:') ? keyed : legacy;
    if (expected && sameSecret(h, expected) && found < 0) found = i;
  }
  if (found >= 0) { a.recovery.splice(found, 1); return 'recovery'; }
  return null;
}

module.exports = { scrypt, hashPassword, checkAdmin, setup, totpStep, newTotpSecret, saveTotpSecret, issueRecoveryCodes, checkSecondFactor };
