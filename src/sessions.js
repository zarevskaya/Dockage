'use strict';
/* Sessions web : cookie, durée maximale et inactivité, blocage après échecs, ménage régulier. */
const crypto = require('crypto');
const { record } = require('./store');
const { isHttps } = require('./net');

const sessions = new Map();      // sid → { at, seen }
const fails = new Map();         // ip  → { n, until }
const MAX_HOURS = 12, IDLE_MIN = 60;

function expired(s, now = Date.now()) {
  if (!s) return 'absente';
  if (now >= s.at + MAX_HOURS * 36e5) return 'expirée';
  if (now - s.seen >= IDLE_MIN * 6e4) return 'inactive';
  return null;
}

// En HTTPS, le préfixe __Host- garantit un cookie limité à ce site exact (ni sous-domaine, ni HTTP).
const cookieName = req => isHttps(req) ? '__Host-dsid' : 'dsid';
const cookie = (req, value, maxAge) =>
  `${cookieName(req)}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
// Passage en HTTPS : efface l'ancien cookie HTTP « dsid » s'il traîne encore dans le navigateur.
const staleCookie = req => isHttps(req) && /(?:^|;\s*)dsid=/.test(req.headers.cookie || '')
  ? 'dsid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' : null;
const clearCookie = req => { const s = staleCookie(req); return s ? [cookie(req, '', 0), s] : cookie(req, '', 0); };
function token(req) {
  const jar = new Map();
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='), k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (i > 0 && !jar.has(k) && /^[a-f0-9]{64}$/.test(v)) jar.set(k, v);
  }
  return isHttps(req) ? jar.get('__Host-dsid') : jar.get('dsid') ?? jar.get('__Host-dsid');
}
const sidHashOf = sid => crypto.createHash('sha256').update('dockage-self-sid:' + String(sid || '')).digest('hex');
let pendingRestore = null; // { sidHash, at, device, until }

const authed = req => {
  const sid = token(req);
  if (sid && pendingRestore) {
    if (Date.now() > pendingRestore.until) {
      pendingRestore = null;
    } else if (crypto.timingSafeEqual(Buffer.from(sidHashOf(sid), 'hex'), Buffer.from(pendingRestore.sidHash, 'hex'))) {
      const pr = pendingRestore;
      pendingRestore = null;
      const now = Date.now();
      const s = { at: Number(pr.at) || now, seen: now, device: pr.device || null };
      if (!expired(s, now)) sessions.set(sid, s);
    }
  }
  return !expired(sessions.get(sid));
};
const alive = sid => !!sid && !expired(sessions.get(sid));
const touch = sid => { const s = sessions.get(sid); if (s && !expired(s)) s.seen = Date.now(); };
const snapshot = sid => {
  const s = sessions.get(sid);
  if (!s || expired(s) || !/^[a-f0-9]{64}$/.test(String(sid || ''))) return null;
  // Ne retourne JAMAIS le sid en clair : uniquement son empreinte SHA-256 salée.
  return { sidHash: sidHashOf(sid), at: s.at, device: s.device || null };
};
const restore = snap => {
  if (!snap || typeof snap.sidHash !== 'string' || !/^[a-f0-9]{64}$/.test(snap.sidHash)) return false;
  pendingRestore = {
    sidHash: snap.sidHash,
    at: Number(snap.at) || Date.now(),
    device: snap.device || null,
    until: Date.now() + 5 * 60 * 1000,
  };
  return true;
};

// Ouvre une session ; renvoie l'en-tête Set-Cookie.
// device : empreinte de l'appareil (voir devices.js), pour pouvoir le déconnecter quand on l'oublie.
function start(req, ip, device = null) {
  const sid = crypto.randomBytes(32).toString('hex'), now = Date.now();
  fails.delete(ip);
  sessions.set(sid, { at: now, seen: now, device });
  return cookie(req, sid, MAX_HOURS * 3600);
}
/* Fin d'une session (déconnexion, expiration, mot de passe changé) : les modules abonnés ferment ce qui en dépend
   (journaux en direct). Sans cela, un flux ouvert continuerait après la fin de la session (point 1 de l'audit). */
const endHooks = [];
const onEnd = fn => endHooks.push(fn);
function end(sid) {
  if (!sessions.delete(sid)) return;
  for (const fn of endHooks) { try { fn(sid); } catch (e) { console.error('fin de session :', e.message); } }
}
const endOthers = keep => { for (const sid of [...sessions.keys()]) if (sid !== keep) end(sid); };
// Ferme toutes les sessions ouvertes depuis ces appareils (empreintes).
const endDevices = keys => { const set = new Set(keys); for (const [sid, s] of [...sessions]) if (s.device && set.has(s.device)) end(sid); };

/* Blocage : 5 échecs en 15 minutes par adresse. L'essai est compté dès son arrivée (avant le calcul du mot de passe) :
   des essais envoyés en même temps ne passent pas entre les gouttes. Un essai réussi est rendu. */
const FAILS_MAX = 10000;
const blockedNow = ip => { const f = fails.get(ip); return !!f && f.until > Date.now() && f.n >= 5; };
function count1(ip) {
  const now = Date.now();
  let f = fails.get(ip);
  if (!f || f.until < now) {
    if (!f && fails.size >= FAILS_MAX) {
      for (const [k, v] of fails) if (v.until < now) fails.delete(k);
      while (fails.size >= FAILS_MAX) fails.delete(fails.keys().next().value);
    }
    f = { n: 0, until: now + 9e5 };
  }
  f.n++; fails.set(ip, f);
  return f;
}
function limiter(ip) {
  let reserved = false;
  return {
    limited: () => blockedNow(ip),
    attempt: () => { if (blockedNow(ip)) return false; count1(ip); reserved = true; return true; },
    failed: () => {
      const f = reserved ? fails.get(ip) : count1(ip);
      reserved = false;
      if (f && f.n >= 5 && !f.logged) {
        f.logged = true; record('adresse bloquée 15 minutes', '', ip, 'err');
        require('./notify').blocked(`Adresse ${ip} bloquée 15 minutes après 5 essais ratés`);
      }
    },
    succeeded: () => {
      const f = fails.get(ip);
      if (reserved && f && f.n > 0) { f.n--; if (f.n === 0 && !f.logged) fails.delete(ip); }
      reserved = false;
    },
  };
}

setInterval(() => {
  const now = Date.now();
  for (const [sid, s] of [...sessions]) if (expired(s, now)) end(sid);
  for (const [ip, f] of fails) if (f.until < now) fails.delete(ip);
}, 20000).unref();

module.exports = { token, authed, alive, touch, snapshot, restore, start, end, endOthers, endDevices, onEnd, clearCookie, staleCookie, limiter };
