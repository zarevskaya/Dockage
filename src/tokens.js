'use strict';
/* Jetons d'accès personnels (API / PAT) pour automatiser Dockage (scripts, Home Assistant, CI/CD).
   - Seul le hash SHA-256 est conservé dans db.tokens.
   - Format : dk_<32 octets base64url> (préfixe visible dk_... + 4 derniers caractères).
   - Authentification via l'en-tête HTTP : Authorization: Bearer dk_... */
const crypto = require('crypto');
const { db, save } = require('./store');

const MAX_TOKENS = 32;
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');

function ensure() {
  if (!Array.isArray(db.tokens)) db.tokens = [];
  return db.tokens;
}

function list() {
  return ensure().map(t => ({
    id: t.id,
    name: t.name,
    prefix: t.prefix,
    createdAt: t.createdAt,
    lastUsedAt: t.lastUsedAt || 0,
    expiresAt: t.expiresAt || 0,
  }));
}

function create({ name, expiresInDays = 0 } = {}) {
  const arr = ensure();
  const cleanName = String(name || '').trim().slice(0, 64);
  if (!cleanName) throw Object.assign(new Error('Nom du jeton requis'), { status: 400 });
  if (arr.length >= MAX_TOKENS) throw Object.assign(new Error(`Limite atteinte (${MAX_TOKENS} jetons max)`), { status: 400 });

  const id = crypto.randomBytes(8).toString('hex');
  const raw = 'dk_' + crypto.randomBytes(28).toString('base64url');
  const days = Number(expiresInDays);
  const expiresAt = Number.isFinite(days) && days > 0 ? Date.now() + Math.min(3650, days) * 86400e3 : 0;
  const entry = {
    id,
    name: cleanName,
    prefix: raw.slice(0, 7) + '…' + raw.slice(-4),
    hash: sha256(raw),
    createdAt: Date.now(),
    lastUsedAt: 0,
    expiresAt,
  };
  arr.push(entry);
  save();
  return {
    token: raw,
    meta: { id: entry.id, name: entry.name, prefix: entry.prefix, createdAt: entry.createdAt, expiresAt: entry.expiresAt },
  };
}

function revoke(id) {
  const arr = ensure();
  const idx = arr.findIndex(t => t.id === id);
  if (idx < 0) return false;
  arr.splice(idx, 1);
  save();
  return true;
}

function verifyRequest(req) {
  const auth = String(req.headers.authorization || '');
  if (!auth.startsWith('Bearer dk_')) return null;
  const raw = auth.slice(7).trim();
  if (raw.length < 20 || raw.length > 128) return null;
  const h = Buffer.from(sha256(raw), 'hex');
  const now = Date.now();
  for (const t of ensure()) {
    if (t.expiresAt && now > t.expiresAt) continue;
    const th = Buffer.from(String(t.hash || ''), 'hex');
    if (th.length === h.length && crypto.timingSafeEqual(h, th)) {
      t.lastUsedAt = now;
      return { id: t.id, name: t.name };
    }
  }
  return null;
}

module.exports = { list, create, revoke, verifyRequest };
