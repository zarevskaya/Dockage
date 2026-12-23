'use strict';
/* Version publiée d'une image sur son registre (Docker Hub, ghcr.io, lscr.io…), sans la télécharger.
   On demande seulement l'empreinte (« digest ») de l'étiquette : une requête HEAD, qui ne compte pas
   dans la limite de téléchargements de Docker Hub. Accès anonyme : images publiques seulement. */
const http = require('http');
const https = require('https');
const { splitRef } = require('./docker');
const { isReservedIp, isPrivateIp, resolveTarget, pinnedLookup } = require('./net');
let registries = null;
try { registries = require('./registries'); } catch {}

const ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
].join(', ');

// « nginx » → registre docker.io, dépôt library/nginx. Le premier morceau est un registre s'il contient « . » ou « : », ou vaut localhost.
function parseRef(ref) {
  const { repo, tag, digest } = splitRef(ref);
  const parts = repo.split('/');
  let host = 'docker.io', path = repo;
  if (parts.length > 1 && (/[.:]/.test(parts[0]) || parts[0] === 'localhost')) { host = parts[0]; path = parts.slice(1).join('/'); }
  if (host === 'docker.io' || host === 'index.docker.io' || host === 'registry-1.docker.io' || host === 'registry.hub.docker.com') {
    host = 'docker.io';
    if (!path.includes('/')) path = 'library/' + path;
  }
  return { host, path, tag, digest };
}
// Adresse de l'API du registre. Un registre local (localhost, 127.0.0.1) parle en HTTP simple, comme Docker l'accepte.
const baseUrl = host => {
  if (host === 'docker.io') return 'https://registry-1.docker.io';
  const local = /^(localhost|127\.\d+\.\d+\.\d+)(:\d+)?$/.test(host);
  return `${local ? 'http' : 'https'}://${host}`;
};

// « Bearer realm="…",service="…",scope="…" » → { realm, service, scope }
function parseChallenge(h) {
  const out = {};
  for (const m of String(h || '').matchAll(/(\w+)="([^"]*)"/g)) out[m[1]] = m[2];
  return /^bearer/i.test(String(h || '').trim()) ? out : null;
}

const isLocalBaseHost = host => host === 'localhost' || isPrivateIp(host);

/* Point 4 de l'audit : c'est le registre qui indique où demander l'autorisation (« realm ») et il peut rediriger. Un registre
   piégé pourrait ainsi faire appeler par Dockage n'importe quelle adresse (un service du réseau local, les métadonnées
   d'un hébergeur…). On n'accepte qu'une adresse en HTTPS ; seul un registre local (en HTTP, sur le NAS) peut indiquer
   une adresse HTTP, et seulement sur sa propre adresse exacte (même hôte, même port). Un registre public ne peut pas non
   plus renvoyer vers une adresse privée/locale (127/8, 10/8, 192.168/16, 172.16/12, 100.64/10, fc00::/7). */
function realmAllowed(target, base) {
  let u, b;
  try { u = new URL(target); b = new URL(base); } catch { return false; }
  if (u.username || u.password) return false;
  if (isReservedIp(u.hostname)) return false;
  if (!isLocalBaseHost(b.hostname) && (u.hostname === 'localhost' || isPrivateIp(u.hostname))) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && b.protocol === 'http:' && u.host === b.host;
}

// Requête HTTP/HTTPS avec résolution DNS épinglée (évite tout DNS rebinding TOCTOU entre la vérification et la connexion).
function pinnedRequest(u, addrs, { method = 'GET', headers = {}, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: (u.pathname || '/') + (u.search || ''),
      method,
      headers,
      lookup: pinnedLookup(addrs),
      autoSelectFamily: true,
    }, res => {
      const status = res.statusCode || 0;
      resolve({ status, ok: status >= 200 && status < 300, headers: res.headers, res });
    });
    req.setTimeout(timeout, () => req.destroy(new Error('délai dépassé')));
    req.on('error', reject);
    req.end();
  });
}

const dnsCache = new Map(); // hostname -> { target, until }
const DNS_TTL_MS = 15000;
const DNS_CACHE_MAX = 100;
async function cachedResolve(hostname) {
  const key = String(hostname || '').toLowerCase();
  const hit = dnsCache.get(key);
  if (hit && hit.until > Date.now()) return hit.target;
  const target = await resolveTarget(hostname);
  if (!target.error) {
    const now = Date.now();
    for (const [k, v] of dnsCache) if (v.until <= now) dnsCache.delete(k);
    while (dnsCache.size >= DNS_CACHE_MAX) dnsCache.delete(dnsCache.keys().next().value);
    dnsCache.set(key, { target, until: now + DNS_TTL_MS });
  }
  return target;
}

// Requête vers le registre : redirections suivies une à une (3 au plus), chacune vérifiée (protocole + IP épinglée).
async function safeFetch(url, opts, base) {
  let curOpts = opts || {};
  const b = new URL(base);
  const baseIsLocal = isLocalBaseHost(b.hostname);
  for (let hop = 0; hop <= 3; hop++) {
    const u = new URL(url);
    if (!realmAllowed(url, base)) throw new Error(`adresse refusée vers ${u.origin}`);
    const target = await cachedResolve(u.hostname);
    if (target.error) {
      if (target.dnsError) throw Object.assign(new Error(`registre injoignable (DNS : ${u.hostname})`), { retryable: true, dnsError: true });
      throw new Error(`adresse refusée (${target.error})`);
    }
    if (!baseIsLocal && target.addrs.some(a => isPrivateIp(a.address))) {
      throw new Error('adresse privée refusée depuis un registre public');
    }
    let r;
    try {
      r = await pinnedRequest(u, target.addrs, curOpts);
    } catch (e) {
      dnsCache.delete(u.hostname.toLowerCase());
      throw e;
    }
    const loc = r.headers.location;
    if (r.status < 300 || r.status >= 400 || !loc) return r;
    r.res.resume();
    const next = new URL(loc, url).toString();
    if (!realmAllowed(next, base)) throw new Error(`redirection refusée vers ${new URL(next).origin} (seulement HTTPS)`);
    if (new URL(next).origin !== u.origin && curOpts?.headers) {
      const headers = { ...curOpts.headers };
      delete headers.Authorization; delete headers.authorization;
      curOpts = { ...curOpts, headers };
    }
    url = next;
  }
  throw new Error('trop de redirections');
}

// Corps JSON de 64 Ko au plus : un registre ne peut pas remplir la mémoire de Dockage.
async function readJsonLimited(r, max = 65536) {
  if (+r.headers['content-length'] > max) { r.res.destroy(); throw new Error('réponse du registre trop grande'); }
  const chunks = []; let size = 0;
  for await (const c of r.res) {
    size += c.length;
    if (size > max) { r.res.destroy(); throw new Error('réponse du registre trop grande'); }
    chunks.push(Buffer.from(c));
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('réponse du registre illisible'); }
}

const tokens = new Map();   // « hôte|dépôt » → { token, until }
const TOKENS_MAX = 200;
function rememberToken(key, token, until) {
  const now = Date.now();
  for (const [k, v] of tokens) if (v.until <= now) tokens.delete(k);
  while (tokens.size >= TOKENS_MAX) tokens.delete(tokens.keys().next().value);
  tokens.set(key, { token, until });
}
async function getToken(challenge, path, base, { forceRefresh = false, cred = null } = {}) {
  if (!realmAllowed(challenge.realm, base)) {
    let shown = challenge.realm; try { shown = new URL(challenge.realm).origin; } catch {}
    throw new Error(`adresse d’autorisation refusée : ${String(shown).slice(0, 100)} (seulement HTTPS)`);
  }
  const key = `${challenge.realm}|${path}|${cred?.username || ''}`;
  if (forceRefresh) tokens.delete(key);
  const t = tokens.get(key);
  if (t && t.until > Date.now()) return t.token;
  const url = new URL(challenge.realm);
  if (challenge.service) url.searchParams.set('service', challenge.service);
  url.searchParams.set('scope', challenge.scope || `repository:${path}:pull`);
  const headers = cred ? { Authorization: 'Basic ' + Buffer.from(`${cred.username}:${cred.password}`).toString('base64') } : {};
  const r = await safeFetch(url.toString(), { headers }, base);
  if (!r.ok) {
    r.res.resume();
    const err = new Error(`autorisation refusée par le registre (${r.status})`);
    if (r.status >= 500) err.retryable = true;
    throw err;
  }
  const j = await readJsonLimited(r);
  const token = j.token || j.access_token;
  if (!token) throw new Error('le registre n’a pas donné d’autorisation');
  rememberToken(key, token, Date.now() + Math.max(30, (j.expires_in || 60) - 10) * 1000);
  return token;
}

const RETRY_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);
const isRetryable = e => !!(e && (e.retryable || RETRY_CODES.has(e.code) || /délai dépassé/i.test(e.message || '')));
const waitMs = ms => new Promise(r => setTimeout(r, ms));

async function remoteDigestOnce(ref) {
  const { host, path, tag, digest } = parseRef(ref);
  if (digest) return digest;
  const base = baseUrl(host);
  const url = `${base}/v2/${path}/manifests/${encodeURIComponent(tag)}`;
  const cred = registries?.authFor ? registries.authFor(host) : null;
  // Seul l'en-tête compte : le corps éventuel (GET) est abandonné sans être lu.
  const ask = async (method, authHeader) => {
    const r = await safeFetch(url, { method, headers: { Accept: ACCEPT, ...(authHeader && { Authorization: authHeader }) } }, base);
    r.res.resume();
    return r;
  };
  let res = await ask('HEAD');
  if (res.status === 401) {
    const www = String(res.headers['www-authenticate'] || '');
    const ch = parseChallenge(www);
    if (ch?.realm) {
      const cacheKey = `${ch.realm}|${path}|${cred?.username || ''}`;
      const cached = tokens.has(cacheKey);
      let token = await getToken(ch, path, base, { cred });
      res = await ask('HEAD', 'Bearer ' + token);
      // Jeton mis en cache expiré prématurément : on le renouvelle une fois.
      if (res.status === 401 && cached) {
        token = await getToken(ch, path, base, { forceRefresh: true, cred });
        res = await ask('HEAD', 'Bearer ' + token);
      }
      if (res.ok && !res.headers['docker-content-digest']) res = await ask('GET', 'Bearer ' + token);
    } else if (/^basic/i.test(www.trim()) && cred) {
      const basic = 'Basic ' + Buffer.from(`${cred.username}:${cred.password}`).toString('base64');
      res = await ask('HEAD', basic);
      if (res.ok && !res.headers['docker-content-digest']) res = await ask('GET', basic);
    } else {
      throw new Error('image privée ou registre qui demande un identifiant');
    }
  } else if (res.ok && !res.headers['docker-content-digest']) res = await ask('GET');
  if (res.status === 401 || res.status === 403) throw new Error('image privée : accès refusé par le registre');
  if (res.status === 404) throw new Error(`étiquette « ${tag} » introuvable sur le registre`);
  if (res.status === 429) throw new Error('trop de demandes au registre pour le moment, nouvel essai plus tard');
  if (!res.ok) {
    const err = new Error(`le registre a répondu ${res.status}`);
    if (res.status >= 500) err.retryable = true;
    throw err;
  }
  const d = res.headers['docker-content-digest'];
  if (!d) throw new Error('le registre n’indique pas la version de l’image');
  return d;
}

/* Empreinte de l'étiquette sur le registre (« sha256:… »). Lève une erreur lisible si on ne peut pas la connaître
   (image privée, registre injoignable, étiquette supprimée). Retente jusqu'à 2 fois en cas d'incident réseau/DNS passager. */
async function remoteDigest(ref, { retries = 2, baseDelay = 500 } = {}) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try { return await remoteDigestOnce(ref); }
    catch (e) {
      lastErr = e;
      if (i < retries && isRetryable(e)) {
        await waitMs(baseDelay * (i + 1));
        continue;
      }
      throw e;
    }
  }
  throw lastErr;
}

/* Récupère le digest du sous-manifest correspondant à la plateforme locale (os/arch/variant)
   quand un registre renvoie un index multi-architecture mais que Docker a stocké l'empreinte
   spécifique à la plateforme dans RepoDigests. */
async function remotePlatformDigest(ref, os, arch, variant = '') {
  const { host, path, tag, digest } = parseRef(ref);
  if (digest || !os || !arch) return null;
  const base = baseUrl(host);
  const url = `${base}/v2/${path}/manifests/${encodeURIComponent(tag)}`;
  const cred = registries?.authFor ? registries.authFor(host) : null;
  const askGet = async (authHeader) => safeFetch(
    url,
    { method: 'GET', headers: { Accept: ACCEPT, ...(authHeader && { Authorization: authHeader }) } },
    base,
  );
  let res = await askGet();
  if (res.status === 401) {
    res.res.resume();
    const www = String(res.headers['www-authenticate'] || '');
    const ch = parseChallenge(www);
    if (ch?.realm) {
      const token = await getToken(ch, path, base, { cred });
      res = await askGet('Bearer ' + token);
    } else if (/^basic/i.test(www.trim()) && cred) {
      res = await askGet('Basic ' + Buffer.from(`${cred.username}:${cred.password}`).toString('base64'));
    } else {
      return null;
    }
  }
  if (!res.ok) {
    res.res.resume();
    return null;
  }
  const body = await readJsonLimited(res, 256 * 1024);
  if (!Array.isArray(body?.manifests)) return null;
  const wantOs = String(os).toLowerCase();
  const wantArch = String(arch).toLowerCase();
  const wantVar = String(variant || '').toLowerCase();
  const match = body.manifests.find(m => {
    const p = m?.platform;
    if (!p || !m.digest) return false;
    if (String(p.os || '').toLowerCase() !== wantOs) return false;
    if (String(p.architecture || '').toLowerCase() !== wantArch) return false;
    if (wantVar && p.variant && String(p.variant).toLowerCase() !== wantVar) return false;
    return true;
  });
  return match?.digest || null;
}

module.exports = { parseRef, parseChallenge, remoteDigest, remotePlatformDigest, baseUrl, realmAllowed };
