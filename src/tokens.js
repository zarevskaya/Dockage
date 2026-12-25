'use strict';
/* Jetons d'accès personnels (API / PAT) pour automatiser Dockage (scripts, Home Assistant, CI/CD).
   - Seul le hash SHA-256 est conservé dans db.tokens.
   - Portées ('scope') : 'read' (GET/HEAD uniquement) ou 'operate' (exploitation conteneurs/stacks, sans accès aux
     routes d'administration du compte, 2FA, passkeys, sauvegardes, alertes, STACKS_DIRS, tokens ou webhooks).
   - Format : dk_<28 octets base64url>. Authentification via Authorization: Bearer dk_... */
const crypto = require('crypto');
const { db, save, saveDeferred } = require('./store');

const MAX_TOKENS = 32;
const VALID_SCOPES = new Set(['read', 'operate']);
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
    scope: VALID_SCOPES.has(t.scope) ? t.scope : 'operate',
    createdAt: t.createdAt,
    lastUsedAt: t.lastUsedAt || 0,
    expiresAt: t.expiresAt || 0,
  }));
}

function create({ name, scope = 'operate', expiresInDays = 0 } = {}) {
  const arr = ensure();
  const cleanName = String(name || '').trim().slice(0, 64);
  if (!cleanName) throw Object.assign(new Error('Nom du jeton requis'), { status: 400 });
  if (!VALID_SCOPES.has(scope)) throw Object.assign(new Error('Portée invalide (read ou operate)'), { status: 400 });
  if (arr.length >= MAX_TOKENS) throw Object.assign(new Error(`Limite atteinte (${MAX_TOKENS} jetons max)`), { status: 400 });

  const id = crypto.randomBytes(8).toString('hex');
  const raw = 'dk_' + crypto.randomBytes(28).toString('base64url');
  const days = Number(expiresInDays);
  const expiresAt = Number.isFinite(days) && days > 0 ? Date.now() + Math.min(3650, days) * 86400e3 : 0;
  const entry = {
    id,
    name: cleanName,
    prefix: raw.slice(0, 7) + '…' + raw.slice(-4),
    scope,
    hash: sha256(raw),
    createdAt: Date.now(),
    lastUsedAt: 0,
    expiresAt,
  };
  arr.push(entry);
  save();
  return {
    token: raw,
    meta: {
      id: entry.id,
      name: entry.name,
      prefix: entry.prefix,
      scope: entry.scope,
      createdAt: entry.createdAt,
      expiresAt: entry.expiresAt,
    },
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

const hasBearerHeader = req => /^Bearer\s+/i.test(String(req?.headers?.authorization || ''));

function verifyRequest(req) {
  const auth = String(req?.headers?.authorization || '');
  if (!auth.startsWith('Bearer dk_')) return null;
  const raw = auth.slice(7).trim();
  if (raw.length < 20 || raw.length > 128) return null;
  const h = Buffer.from(sha256(raw), 'hex');
  const now = Date.now();
  let matched = null;
  for (const t of ensure()) {
    if (t.expiresAt && now > t.expiresAt) continue;
    const th = Buffer.from(String(t.hash || ''), 'hex');
    if (th.length === h.length && crypto.timingSafeEqual(h, th)) {
      matched = t;
    }
  }
  if (!matched) return null;
  matched.lastUsedAt = now;
  saveDeferred(10000);
  return {
    id: matched.id,
    name: matched.name,
    scope: VALID_SCOPES.has(matched.scope) ? matched.scope : 'operate',
  };
}

// Routes réservées exclusivement à une session web interactive administrateur (interdites aux PAT).
const ADMIN_ONLY_RE = /^\/api\/(password|2fa(\/|$)|devices(\/|$)|tokens(\/|$)|passkeys(\/|$)|backups(\/|$)|notify(\/|$)|self-update(\/|$)|stacks\/dirs(\/|$)|webhooks(\/|$)|agents\/(enroll|self-update)|setup(\/|$))/;
const isRouteAllowedForToken = (tokenInfo, method, path) => {
  if (!tokenInfo) return false;
  if (ADMIN_ONLY_RE.test(path)) return false;
  if (tokenInfo.scope === 'read' && method !== 'GET' && method !== 'HEAD') return false;
  return true;
};

module.exports = { list, create, revoke, hasBearerHeader, verifyRequest, isRouteAllowedForToken };
