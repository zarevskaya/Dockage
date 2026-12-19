'use strict';
/* Chiffrement des secrets des alertes (jeton Gotify, mot de passe d'e-mail) : AES-256-GCM, clé dérivée de SECRET_KEY (.env)
   et d'un sel propre à l'installation (db.secretSalt). Comme les identifiants dans CometSSH. Sans SECRET_KEY : aucun secret
   ne peut être enregistré (available() est faux). Si SECRET_KEY change, les anciens secrets deviennent illisibles : il faut
   les saisir à nouveau (open() renvoie alors null). */
const crypto = require('crypto');
const { SECRET_KEY } = require('./config');
const { db, save } = require('./store');

let KEY = null;
function key() {
  if (!SECRET_KEY) return null;
  if (!KEY) {
    if (!db.secretSalt) { db.secretSalt = crypto.randomBytes(16).toString('base64'); save(); }
    KEY = crypto.scryptSync(SECRET_KEY, Buffer.from(db.secretSalt, 'base64'), 32);
  }
  return KEY;
}
const available = () => !!SECRET_KEY;

function seal(text, aad) {
  const k = key(); if (!k) throw Object.assign(new Error('SECRET_KEY manquante'), { noKey: true });
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', k, iv, { authTagLength: 16 });
  if (aad) c.setAAD(Buffer.from(String(aad)));
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  const raw = Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
  return aad ? 'v2:' + raw : raw;
}
function open(sealed, aad) {
  const k = key(); if (!k || typeof sealed !== 'string' || !sealed) return null;
  try {
    const v2 = sealed.startsWith('v2:');
    if (v2 && !aad) return null;
    const b = Buffer.from(v2 ? sealed.slice(3) : sealed, 'base64');
    if (b.length < 28) return null;   // IV (12) + tag GCM complet (16) obligatoires
    const d = crypto.createDecipheriv('aes-256-gcm', k, b.subarray(0, 12), { authTagLength: 16 });
    if (v2) d.setAAD(Buffer.from(String(aad)));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { return null; }
}
function hmac(text) {
  const k = key(); if (!k) return null;
  return 'h:' + crypto.createHmac('sha256', k).update(String(text)).digest('hex');
}

module.exports = { available, seal, open, hmac };
