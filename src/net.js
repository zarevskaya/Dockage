'use strict';
// Qui parle : IP réelle (derrière le reverse proxy), HTTPS, bon domaine, bonne origine.
const net = require('net'), dns = require('dns').promises;
const { ipFamily, cidrList } = require('./util');
const { DOMAIN, PROXY_ALL, PROXIES, ALLOWED_HOSTS } = require('./config');

const cleanIp = ip => String(ip || '').trim().replace(/^::ffff:/, '');
const directIp = req => cleanIp(req.socket?.remoteAddress);
const fromProxy = req => {
  if (PROXY_ALL) return true;
  const ip = directIp(req);
  return !!PROXIES && !!ip && PROXIES.check(ip, ipFamily(ip));
};
const clientIp = req => {
  if (!fromProxy(req)) return directIp(req);
  const hops = String(req.headers['x-forwarded-for'] || '').split(',').map(cleanIp).filter(x => net.isIP(x));
  return hops.at(-1) || directIp(req);              // la dernière entrée est celle ajoutée par notre proxy
};
const hostOf = req => String(req.headers.host || '').toLowerCase();
const onDomain = req => !!DOMAIN && (hostOf(req) === DOMAIN || hostOf(req) === DOMAIN + ':443');
const isHttps = req => onDomain(req) || !!req.socket?.encrypted
  || (fromProxy(req) && String(req.headers['x-forwarded-proto'] || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean).at(-1) === 'https');

/* Avec DOMAIN, seul ce nom est servi. Sans DOMAIN : adresses IP, localhost, noms locaux et ALLOWED_HOSTS seulement.
   Un site piégé qui fait pointer son propre nom vers l'IP du NAS (« DNS rebinding ») est donc refusé : ses pages
   envoient son nom (evil.example.com) dans l'en-tête Host, et personne ne peut acheter un nom local. */
const LOCAL_SUFFIXES = ['.local', '.lan', '.home', '.internal', '.home.arpa', '.localdomain'];
function localHost(raw) {
  if (!raw) return false;                                             // en-tête Host vide ou absent : refusé (hors /healthz)
  if (/^\[[0-9a-f:.]+\](:\d{1,5})?$/.test(raw)) return true;           // IPv6 : [fd00::20]:3088
  const m = /^([a-z0-9.-]+?)\.?(:\d{1,5})?$/.exec(raw);
  if (!m) return false;
  const name = m[1];
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name)) return true;              // IPv4
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(name)) return false;
  return !name.includes('.') || LOCAL_SUFFIXES.some(s => name.endsWith(s)) || ALLOWED_HOSTS.includes(name);
}
const hostAllowed = req => DOMAIN ? onDomain(req) : localHost(hostOf(req));

// L'origine annoncée par le navigateur doit être la nôtre (protection contre les requêtes venues d'autres sites).
function sameOrigin(req) {
  const o = req.headers.origin;
  if (o) {
    try {
      const u = new URL(o);
      const reqHost = hostOf(req).replace(u.protocol === 'https:' ? /:443$/ : /:80$/, '');
      if (u.host.toLowerCase() !== reqHost) return false;
      if (DOMAIN) return u.protocol === 'https:';
      return req.socket ? u.protocol === (isHttps(req) ? 'https:' : 'http:') : (u.protocol === 'https:' || u.protocol === 'http:');
    }
    catch { return false; }
  }
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none';
}

/* Avec DOMAIN : la requête a été transmise par un proxy (en-têtes X-Forwarded-…) qui n'est pas reconnu (TRUST_PROXY).
   Renvoie l'adresse de ce proxy, sinon null. */
function untrustedProxy(req) {
  if (!DOMAIN || fromProxy(req)) return null;
  const h = req.headers;
  return h['x-forwarded-for'] || h['x-forwarded-proto'] || h['x-real-ip'] || h.forwarded ? directIp(req) || null : null;
}

/* Alertes et registres : jamais vers une adresse réservée (lien local dont les métadonnées cloud 169.254.169.254
   et fd00:ec2::254, multidiffusion…). resolveTarget() renvoie { ip, family } pour que l'appelant se connecte directement
   à l'IP vérifiée (pas de seconde résolution DNS / DNS rebinding), ou { error } en cas de refus ou d'échec DNS. */
const DENY = cidrList(['0.0.0.0/8', '169.254.0.0/16', '224.0.0.0/4', '255.255.255.255', 'fe80::/10', 'ff00::/8', '::', 'fd00:ec2::254', '64:ff9b::/96'], 'interne');
const PRIVATE = cidrList(['10.0.0.0/8', '127.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '192.0.0.0/24', '198.18.0.0/15', '::1', 'fc00::/7', '64:ff9b::/96'], 'privé');
function isReservedIp(raw) {
  const ip = cleanIp(String(raw || '').replace(/^\[|\]$/g, '').toLowerCase());
  return !!net.isIP(ip) && DENY.check(ip, ipFamily(ip));
}
function isPrivateIp(raw) {
  const ip = cleanIp(String(raw || '').replace(/^\[|\]$/g, '').toLowerCase());
  return !!net.isIP(ip) && PRIVATE.check(ip, ipFamily(ip));
}
const TRANSIENT_DNS = new Set(['EAI_AGAIN', 'ETIMEDOUT', 'ESERVFAIL', 'EREFUSED']);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function lookupIps(name) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let lastErr = null;
    try {
      const res = await dns.lookup(name, { all: true });
      if (res?.length) return res.map(a => cleanIp(a.address));
    } catch (e) { lastErr = e; }
    // Alpine/musl : getaddrinfo() A+AAAA échoue parfois si AAAA expire → repli IPv4 puis resolve4.
    try {
      const res4 = await dns.lookup(name, { all: true, family: 4 });
      if (res4?.length) return res4.map(a => cleanIp(a.address));
    } catch (e) { lastErr = lastErr || e; }
    if (name.includes('.')) {
      try {
        const res4 = await dns.resolve4(name);
        if (res4?.length) return res4.map(cleanIp);
      } catch (e) { lastErr = lastErr || e; }
    }
    if (attempt === 0 && TRANSIENT_DNS.has(lastErr?.code)) {
      await sleep(300);
      continue;
    }
    break;
  }
  return null;
}
async function resolveTarget(host) {
  const name = cleanIp(String(host || '').replace(/^\[|\]$/g, '').toLowerCase());
  if (!name) return { error: 'adresse vide' };
  const ips = net.isIP(name) ? [name] : await lookupIps(name);
  if (!ips || !ips.length) return { error: 'adresse introuvable', dnsError: true };
  const bad = ips.find(ip => DENY.check(ip, ipFamily(ip)));
  if (bad) return { error: `adresse réservée (${bad} : lien local, métadonnées cloud…), refusée par sécurité` };
  const addrs = ips.map(ip => ({ address: ip, family: ipFamily(ip) === 'ipv6' ? 6 : 4 }));
  return { ip: addrs[0].address, family: addrs[0].family, addrs };
}
// Fonction lookup figée sur les adresses déjà vérifiées : évite un second appel DNS tout en gardant le repli IPv6 → IPv4.
const pinnedLookup = addrs => (h, o, cb) => {
  if (typeof o === 'function') { cb = o; o = {}; }
  if (o && o.all) return cb(null, addrs);
  const pick = (o?.family ? addrs.find(a => a.family === o.family) : null) || addrs[0];
  cb(null, pick.address, pick.family);
};
module.exports = { resolveTarget, pinnedLookup, isReservedIp, isPrivateIp, localHost, untrustedProxy, clientIp, isHttps, hostAllowed, sameOrigin };
