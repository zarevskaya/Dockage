'use strict';
/* Support Passkeys / WebAuthn conforme (sans dépendance externe, via node:crypto).
   Sécurité :
   - Plafond strict de défis en attente (MAX_CHALLENGES = 64, TTL 5 min) contre le DoS mémoire.
   - Vérification de type, challenge, origin exacte, rpIdHash (SHA-256(rpId)), bit UP,
     bit UV (obligatoire si 2FA TOTP activée afin de ne jamais affaiblir le second facteur),
     et compteur de signatures monotone (signCount) contre le clonage d'authentificateur. */
const crypto = require('crypto');
const { db, save } = require('./store');

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_CHALLENGES = 64;
const challenges = new Map(); // id -> { challenge, type, rpId, origin, requireUv, expiresAt }

function ensure() {
  if (!Array.isArray(db.passkeys)) db.passkeys = [];
  return db.passkeys;
}

function pruneChallenges() {
  const now = Date.now();
  for (const [k, v] of challenges) if (now > v.expiresAt) challenges.delete(k);
  while (challenges.size >= MAX_CHALLENGES) {
    const oldest = challenges.keys().next().value;
    if (!oldest) break;
    challenges.delete(oldest);
  }
}

function createChallenge(type, { rpId, origin, requireUv = false }) {
  pruneChallenges();
  if (!rpId || !origin) throw Object.assign(new Error('Origine ou RP ID WebAuthn manquant'), { status: 400 });
  const id = crypto.randomBytes(12).toString('hex');
  const challenge = crypto.randomBytes(32).toString('base64url');
  challenges.set(id, { challenge, type, rpId, origin, requireUv: !!requireUv, expiresAt: Date.now() + CHALLENGE_TTL_MS });
  return { id, challenge };
}

function consumeChallenge(id, expectedType) {
  pruneChallenges();
  const rec = challenges.get(String(id || ''));
  if (!rec || rec.type !== expectedType) return null;
  challenges.delete(String(id || ''));
  return rec;
}

function verifyRpAndFlags(authDataBuf, rpId, requireUv) {
  if (!Buffer.isBuffer(authDataBuf) || authDataBuf.length < 37) {
    throw Object.assign(new Error('authenticatorData WebAuthn invalide'), { status: 401 });
  }
  const expectedRpHash = crypto.createHash('sha256').update(String(rpId), 'utf8').digest();
  const actualRpHash = authDataBuf.subarray(0, 32);
  if (!crypto.timingSafeEqual(expectedRpHash, actualRpHash)) {
    throw Object.assign(new Error('RP ID WebAuthn non concordant'), { status: 401 });
  }
  const flags = authDataBuf[32];
  if ((flags & 0x01) === 0) {
    throw Object.assign(new Error('Présence utilisateur (UP) non confirmée'), { status: 401 });
  }
  if (requireUv && (flags & 0x04) === 0) {
    throw Object.assign(new Error('Vérification utilisateur (PIN / biométrie) requise'), { status: 401 });
  }
  return authDataBuf.readUInt32BE(33);
}

function list() {
  return ensure().map(p => ({
    id: p.id,
    name: p.name,
    credId: String(p.credId || '').slice(0, 12) + '…',
    createdAt: p.createdAt,
    lastUsedAt: p.lastUsedAt || 0,
  }));
}

function registerStart({ rpId, origin, userName, requireUv = false }) {
  const { id, challenge } = createChallenge('register', { rpId, origin, requireUv });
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
        { type: 'public-key', alg: -7 },   // ES256 (P-256)
        { type: 'public-key', alg: -257 }, // RS256
      ],
      authenticatorSelection: {
        userVerification: requireUv ? 'required' : 'preferred',
        residentKey: 'preferred',
      },
      timeout: 60000,
      attestation: 'none',
    },
  };
}

function registerFinish({ challengeId, name, credId, publicKeySpki, clientDataJSON, authenticatorData }) {
  const rec = consumeChallenge(challengeId, 'register');
  if (!rec) throw Object.assign(new Error('Défi WebAuthn expiré ou invalide'), { status: 400 });
  if (!credId || !publicKeySpki || !clientDataJSON) {
    throw Object.assign(new Error('Réponse WebAuthn incomplète'), { status: 400 });
  }
  const cleanCredId = String(credId).trim();
  if (!/^[A-Za-z0-9_-]{16,512}$/.test(cleanCredId)) {
    throw Object.assign(new Error('Identifiant de passkey invalide'), { status: 400 });
  }
  let cd;
  try { cd = JSON.parse(Buffer.from(String(clientDataJSON), 'base64url').toString('utf8')); }
  catch { throw Object.assign(new Error('clientDataJSON illisible'), { status: 400 }); }
  if (cd.type !== 'webauthn.create' || cd.challenge !== rec.challenge || cd.origin !== rec.origin) {
    throw Object.assign(new Error('Défi ou origine WebAuthn invalide'), { status: 400 });
  }

  let initialSignCount = 0;
  if (authenticatorData) {
    const authDataBuf = Buffer.from(String(authenticatorData), 'base64url');
    initialSignCount = verifyRpAndFlags(authDataBuf, rec.rpId, rec.requireUv);
  }

  // Valide que la clé publique SPKI est importable par node:crypto
  try {
    const spkiBuf = Buffer.from(String(publicKeySpki), 'base64url');
    crypto.createPublicKey({ key: spkiBuf, format: 'der', type: 'spki' });
  } catch {
    throw Object.assign(new Error('Clé publique SPKI WebAuthn invalide'), { status: 400 });
  }

  const arr = ensure();
  if (arr.length >= 16) throw Object.assign(new Error('Maximum 16 passkeys atteints'), { status: 400 });
  if (arr.some(p => p.credId === cleanCredId)) {
    throw Object.assign(new Error('Cette passkey est déjà enregistrée'), { status: 409 });
  }
  const entry = {
    id: crypto.randomBytes(8).toString('hex'),
    name: String(name || 'Passkey').trim().slice(0, 64) || 'Passkey',
    credId: cleanCredId,
    publicKeySpki: String(publicKeySpki),
    signCount: initialSignCount,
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

function authStart({ rpId, origin, requireUv = false }) {
  const arr = ensure();
  if (!arr.length) throw Object.assign(new Error('Aucune passkey enregistrée'), { status: 404 });
  const { id, challenge } = createChallenge('auth', { rpId, origin, requireUv });
  return {
    challengeId: id,
    publicKey: {
      challenge,
      rpId,
      allowCredentials: arr.map(p => ({ type: 'public-key', id: p.credId })),
      userVerification: requireUv ? 'required' : 'preferred',
      timeout: 60000,
    },
  };
}

function authFinish({ challengeId, credId, authenticatorData, clientDataJSON, signature }) {
  const rec = consumeChallenge(challengeId, 'auth');
  if (!rec) throw Object.assign(new Error('Défi WebAuthn expiré ou invalide'), { status: 400 });
  if (!credId || !authenticatorData || !clientDataJSON || !signature) {
    throw Object.assign(new Error('Assertion WebAuthn incomplète'), { status: 400 });
  }
  const entry = ensure().find(p => p.credId === String(credId));
  if (!entry) throw Object.assign(new Error('Passkey inconnue'), { status: 401 });

  const cdBuf = Buffer.from(String(clientDataJSON), 'base64url');
  let cd;
  try { cd = JSON.parse(cdBuf.toString('utf8')); }
  catch { throw Object.assign(new Error('clientDataJSON illisible'), { status: 401 }); }
  if (cd.type !== 'webauthn.get' || cd.challenge !== rec.challenge || cd.origin !== rec.origin) {
    throw Object.assign(new Error('Défi ou origine WebAuthn invalide'), { status: 401 });
  }

  const authDataBuf = Buffer.from(String(authenticatorData), 'base64url');
  const nextCount = verifyRpAndFlags(authDataBuf, rec.rpId, rec.requireUv);

  const prevCount = Number(entry.signCount) || 0;
  if ((prevCount > 0 || nextCount > 0) && nextCount <= prevCount) {
    throw Object.assign(new Error('Compteur de signature Passkey anormal (clonage suspecté)'), { status: 401 });
  }

  const hash = crypto.createHash('sha256').update(cdBuf).digest();
  const signedData = Buffer.concat([authDataBuf, hash]);
  let valid = false;
  try {
    const pubKey = crypto.createPublicKey({
      key: Buffer.from(entry.publicKeySpki, 'base64url'),
      format: 'der',
      type: 'spki',
    });
    const sigBuf = Buffer.from(String(signature), 'base64url');
    valid = crypto.verify('sha256', signedData, pubKey, sigBuf);
  } catch { valid = false; }
  if (!valid) throw Object.assign(new Error('Signature Passkey invalide'), { status: 401 });

  if (nextCount > 0) entry.signCount = nextCount;
  entry.lastUsedAt = Date.now();
  save();
  return { id: entry.id, name: entry.name };
}

module.exports = {
  list,
  registerStart,
  registerFinish,
  remove,
  authStart,
  authFinish,
  hasAny: () => ensure().length > 0,
};
