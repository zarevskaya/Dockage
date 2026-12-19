'use strict';
/* Appareils connus (audit 2, point 2). À chaque connexion réussie, le navigateur reçoit un cookie secret de 30 jours
   (256 bits aléatoires ; seule son empreinte est gardée dans db.json). Contrairement à une adresse IP, il ne se partage
   pas (proxy, box) et ne s'imite pas. Un appareil connu :
   - passe le frein du compte et n'est jamais bloqué par les mauvais essais des AUTRES : vous gardez toujours l'accès ;
   - a son propre compteur : 5 échecs et il est oublié (un ordinateur volé ne peut pas essayer sans limite).
   Le cookie seul ne fait pas entrer : il faut toujours le mot de passe (et le code). */
const crypto = require('crypto');
const { isHttps } = require('./net');
const { db, save, record } = require('./store');

const DAYS = 30, MAX = 20, FAILS_MAX = 5;
const AGE = DAYS * 86400;
const nameFor = req => isHttps(req) ? '__Host-dkdev' : 'dkdev';
const hash = t => crypto.createHash('sha256').update('dockage-appareil:' + t).digest('hex');
const fresh = d => !!d && Date.now() - d.seen < AGE * 1000;

if (db.knownIps) { delete db.knownIps; save(); }   // ancienne façon (adresses IP) : abandonnée
db.devices = Object.assign(Object.create(null), db.devices || {});

function tokenOf(req) {
  const name = nameFor(req);
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      const v = part.slice(i + 1).trim();
      return /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null;
    }
  }
  return null;
}
const cookie = (req, value) => `${nameFor(req)}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${AGE}${isHttps(req) ? '; Secure' : ''}`;

// Empreinte de l'appareil s'il est connu, sinon null.
function known(req) {
  const t = tokenOf(req); if (!t) return null;
  const k = hash(t);
  return fresh(db.devices[k]) ? k : null;
}

/* Chaque essai réserve sa place dès son arrivée (avant le calcul du mot de passe) : 20 essais envoyés en même temps ne
   passent pas entre les gouttes. Puis exactement un appel : failed() ou succeeded(). */
const inflight = new Map();   // empreinte → essais en cours
const release = key => { const n = (inflight.get(key) || 1) - 1; if (n > 0) inflight.set(key, n); else inflight.delete(key); };
function attempt(key) {
  const d = db.devices[key];
  if (!d || d.fails + (inflight.get(key) || 0) >= FAILS_MAX) return false;
  inflight.set(key, (inflight.get(key) || 0) + 1);
  return true;
}
const succeeded = key => release(key);
// Échec depuis un appareil connu ; au 5e, il est oublié.
function failed(key, ip) {
  release(key);
  const d = db.devices[key]; if (!d) return;
  if (++d.fails >= FAILS_MAX) {
    delete db.devices[key]; record('appareil oublié (et déconnecté) après 5 échecs', '', ip, 'err');
    require('./sessions').endDevices([key]);   // une session volée ne peut pas continuer à deviner
    require('./notify').blocked(`Un appareil connu a été oublié après 5 essais ratés (adresse ${ip})`);
  }
  save();
}

/* Connexion réussie : l'appareil est (re)connu pour 30 jours. Renvoie { cookie, key } (en-tête Set-Cookie et empreinte).
   Pour la liste des appareils : navigateur (abrégé), adresse, date de première et de dernière connexion.
   À l'appelant d'enregistrer. */
function remember(req, ip = '') {
  let t = tokenOf(req);
  if (!t || !fresh(db.devices[hash(t)])) t = crypto.randomBytes(32).toString('base64url');
  const now = Date.now(), key = hash(t), prev = db.devices[key];
  const ua = String(req.headers['user-agent'] || '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 200);
  const list = Object.entries({ ...db.devices, [key]: { seen: now, fails: 0, first: prev?.first || now, ip: String(ip).slice(0, 64), ua } })
    .filter(([, d]) => fresh(d)).sort((a, b) => b[1].seen - a[1].seen).slice(0, MAX);
  db.devices = Object.assign(Object.create(null), Object.fromEntries(list));
  return { cookie: cookie(req, t), key };
}

/* Liste pour la page : un identifiant court (16 premiers caractères de l'empreinte, jamais le secret du cookie). */
const shortId = k => k.slice(0, 16);
function list(req) {
  const mine = known(req);
  return Object.entries(db.devices).filter(([, d]) => fresh(d)).sort((a, b) => b[1].seen - a[1].seen)
    .map(([k, d]) => ({ id: shortId(k), current: k === mine, ua: d.ua || '', ip: d.ip || '', first: d.first || null, seen: d.seen }));
}
// Empreinte complète d'après l'identifiant court, ou null. À l'appelant d'enregistrer après forget().
const keyOf = id => /^[a-f0-9]{16}$/.test(String(id)) ? Object.keys(db.devices).find(k => shortId(k) === id) || null : null;
function forget(key) { delete db.devices[key]; inflight.delete(key); }

// Tous les appareils sont oubliés, sauf celui de cette requête. À l'appelant d'enregistrer.
function forgetOthers(req) {
  const k = known(req);
  const others = Object.keys(db.devices).filter(x => x !== k);
  db.devices = Object.assign(Object.create(null), k ? { [k]: db.devices[k] } : {});
  return others;
}

module.exports = { known, attempt, failed, succeeded, remember, forgetOthers, list, keyOf, forget };
