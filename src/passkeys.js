'use strict';
/* Support Passkeys / WebAuthn léger (sans dépendance externe, via node:crypto).
   Permet d'enregistrer une clé de sécurité / biométrie (ES256 P-256 ou Ed25519)
   et de l'utiliser pour s'authentifier en complément du mot de passe / TOTP. */
const crypto = require('crypto');
const { db, save } = require('./store');

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const challenges = new Map(); // id -> { challenge, type, expiresAt }

function ensure() {
  if (!Array.isArray(db.passkeys)) db.passkeys = [];
  return db.passkeys;
}

function pruneChallenges() {
  const now = Date.now();
  for (const [k, v] of challenges) if (now > v.expiresAt) challenges.delete(k);
}

function createChallenge(type) {
  pruneChallenges();
  const id = crypto.randomBytes(12).toString('hex');
  const challenge = crypto.randomBytes(32).toString('base64url');
  challenges.set(id, { challenge, type, expiresAt: Date.now() + CHALLENGE_TTL_MS });
  return { id, challenge };
}

function consumeChallenge(id, expectedType) {
  pruneChallenges();
  const rec = challenges.get(id);
  if (!rec || rec.type !== expectedType) return null;
  challenges.delete(id);
  return rec.challenge;
}

function list() {
  return ensure().map(p => ({
    id: p.id,
    name: p.name,
    credId: p.credId.slice(0, 12) + '…',
    createdAt: p.createdAt,
    lastUsedAt: p.lastUsedAt || 0,
  }));
}

function registerStart({ rpId, userName }) {
  const { id, challenge } = createChallenge('register');
  return {
    challengeId: id,
    publicKey: {
      challenge,
      rp: { name: 'Dockage', id: rpId },
      user: {
        id: crypto.createHash('sha256').update(String(userName || 'admin')).digest('base64url').slice(0, 32),
        name: String(userName || 'admin'),
        displayName: String(userName || 'admin'),
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },  // ES256
        { type: 'public-key', alg: -257 }, // RS256
      ],
      authenticatorSelection: { userVerification: 'preferred', residentKey: 'preferred' },
      timeout: 60000,
      attestation: 'none',
    },
  };
}

function registerFinish({ challengeId, name, credId, publicKeySpki, clientDataJSON }) {
  const expected = consumeChallenge(challengeId, 'register');
  if (!expected) throw Object.assign(new Error('Défi WebAuthn expiré ou invalide'), { status: 400 });
  if (!credId || !publicKeySpki || !clientDataJSON) {
    throw Object.assign(new Error('Réponse WebAuthn incomplète'), { status: 400 });
  }
  const cd = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8'));
  if (cd.type !== 'webauthn.create' || cd.challenge !== expected) {
    throw Object.assign(new Error('Défi WebAuthn invalide'), { status: 400 });
  }
  // Valide que la clé publique SPKI est importable par node:crypto
  const spkiBuf = Buffer.from(publicKeySpki, 'base64url');
  crypto.createPublicKey({ key: spkiBuf, format: 'der', type: 'spki' });

  const arr = ensure();
  if (arr.length >= 16) throw Object.assign(new Error('Maximum 16 passkeys atteints'), { status: 400 });
  const entry = {
    id: crypto.randomBytes(8).toString('hex'),
    name: String(name || 'Passkey').trim().slice(0, 64),
    credId: String(credId),
    publicKeySpki: String(publicKeySpki),
    createdAt: Date.now(),
    lastUsedAt: 0,
  };
  arr.push(entry);
  save();
  return { id: entry.id, name: entry.name, createdAt: entry.createdAt };
}

function remove(id) {
  const arr = ensure();
  const idx = arr.findIndex(p => p.id === id);
  if (idx < 0) return false;
  arr.splice(idx, 1);
  save();
  return true;
}

function authStart({ rpId }) {
  const arr = ensure();
  if (!arr.length) throw Object.assign(new Error('Aucune passkey enregistrée'), { status: 404 });
  const { id, challenge } = createChallenge('auth');
  return {
    challengeId: id,
    publicKey: {
      challenge,
      rpId,
      allowCredentials: arr.map(p => ({ type: 'public-key', id: p.credId })),
      userVerification: 'preferred',
      timeout: 60000,
    },
  };
}

function authFinish({ challengeId, credId, authenticatorData, clientDataJSON, signature }) {
  const expected = consumeChallenge(challengeId, 'auth');
  if (!expected) throw Object.assign(new Error('Défi WebAuthn expiré ou invalide'), { status: 400 });
  const entry = ensure().find(p => p.credId === credId);
  if (!entry) throw Object.assign(new Error('Passkey inconnue'), { status: 401 });

  const cdBuf = Buffer.from(clientDataJSON, 'base64url');
  const cd = JSON.parse(cdBuf.toString('utf8'));
  if (cd.type !== 'webauthn.get' || cd.challenge !== expected) {
    throw Object.assign(new Error('Défi WebAuthn invalide'), { status: 401 });
  }
  const authDataBuf = Buffer.from(authenticatorData, 'base64url');
  // Bit 0 (UP = User Present) obligatoire
  if (authDataBuf.length < 37 || (authDataBuf[32] & 0x01) === 0) {
    throw Object.assign(new Error('Présence utilisateur non confirmée'), { status: 401 });
  }
  const hash = crypto.createHash('sha256').update(cdBuf).digest();
  const signedData = Buffer.concat([authDataBuf, hash]);
  const pubKey = crypto.createPublicKey({
    key: Buffer.from(entry.publicKeySpki, 'base64url'),
    format: 'der',
    type: 'spki',
  });
  const sigBuf = Buffer.from(signature, 'base64url');
  const valid = crypto.verify('sha256', signedData, pubKey, sigBuf);
  if (!valid) throw Object.assign(new Error('Signature Passkey invalide'), { status: 401 });

  entry.lastUsedAt = Date.now();
  save();
  return { id: entry.id, name: entry.name };
}

module.exports = { list, registerStart, registerFinish, remove, authStart, authFinish, hasAny: () => ensure().length > 0 };
