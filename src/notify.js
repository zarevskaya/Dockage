'use strict';
/* Alertes : Gotify (serveur de notifications auto-hébergé, application Android) et e-mail, comme dans CometSSH.
   Réglages dans db.notify :
     { gotify: { enabled, url, secret },                                                 secret = jeton chiffré
       email: { enabled, host, port, security, user, from, to: [], secret },             secret = mot de passe chiffré
       events: { login, blocked, updates, interrupted } }
   Évènements : connexion depuis un nouvel appareil, adresse ou appareil bloqué, mises à jour automatiques de la nuit
   (résumé), mise à jour interrompue trouvée au démarrage. alert() n'échoue jamais (au pire : une ligne au journal). */
const https = require('https');
const { db, save, record } = require('./store');
const secrets = require('./secrets');
const { sendMail, validAddress } = require('./smtp');
const { resolveTarget, pinnedLookup } = require('./net');

const EVENTS = ['login', 'blocked', 'available', 'updates', 'interrupted', 'disks', 'cve', 'health', 'agentOffline'];
const SECURITY = ['auto', 'tls', 'starttls', 'none'];   // auto : TLS ou STARTTLS, détecté à l'envoi
const DEFAULT_EVENTS = { login: true, blocked: true, available: true, updates: true, interrupted: true, disks: true, cve: true, health: true, agentOffline: true };

const cfg = () => db.notify || {};
const events = () => ({ ...DEFAULT_EVENTS, ...(cfg().events || {}) });
const gotifyCfg = () => cfg().gotify || { enabled: false, url: '' };
const emailCfg = () => cfg().email || { enabled: false, host: '', port: 587, security: 'auto', user: '', from: '', to: [] };
const ntfyCfg = () => cfg().ntfy || { enabled: false, url: '' };
const discordCfg = () => cfg().discord || { enabled: false };
const telegramCfg = () => cfg().telegram || { enabled: false, chatId: '' };
const webhookCfg = () => cfg().webhook || { enabled: false, url: '' };
const token = () => secrets.open(gotifyCfg().secret, 'gotify') || '';
const mailPass = () => secrets.open(emailCfg().secret, 'email') || '';
const ntfyToken = () => secrets.open(ntfyCfg().secret, 'ntfy') || '';
const discordUrl = () => secrets.open(discordCfg().secret, 'discord') || '';
const telegramToken = () => secrets.open(telegramCfg().secret, 'telegram') || '';
const webhookToken = () => secrets.open(webhookCfg().secret, 'webhook') || '';
const gotifyActive = () => !!(gotifyCfg().enabled && gotifyCfg().url && token());
const emailActive = () => { const e = emailCfg(); return !!(e.enabled && e.host && e.port && e.from && e.to?.length && (!e.user || mailPass())); };
const ntfyActive = () => !!(ntfyCfg().enabled && ntfyCfg().url);
const discordActive = () => !!(discordCfg().enabled && discordUrl());
const telegramActive = () => !!(telegramCfg().enabled && telegramCfg().chatId && telegramToken());
const webhookActive = () => !!(webhookCfg().enabled && webhookCfg().url);

/* ---------- Validation ---------- */
const NOT_HTTPS = 'Gotify doit être en HTTPS (adresse en https://) : sans chiffrement, le jeton et vos alertes passeraient en clair sur le réseau';
const NO_KEY = 'Pour enregistrer un jeton ou un mot de passe, ajoutez d’abord une clé SECRET_KEY dans le fichier .env de Dockage (créée par : openssl rand -hex 32), puis docker compose up -d';
function cleanUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 500) return null;
  let u; try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return null;
  return u.href.replace(/\/+$/, '');
}
const validToken = t => typeof t === 'string' && /^[\x21-\x7e]{1,200}$/.test(t);
const validPass = p => typeof p === 'string' && p.length >= 1 && p.length <= 200 && !/[\x00-\x1f\x7f]/.test(p);
const validHost = h => typeof h === 'string' && h.length <= 253 && /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(h);
const bad = (field, message) => Object.assign(new Error(message), { status: 400, field });

// Vérifie et enregistre les réglages venus de la page. Lance { status: 400, field } si quelque chose ne va pas.
function setConfig(body) {
  const g = body?.gotify || {}, m = body?.email || {}, ev = body?.events || {};
  const cur = cfg();
  // Gotify
  const gotify = { enabled: g.enabled === true, url: '', secret: cur.gotify?.secret };
  if (g.url) {
    if (typeof g.url === 'string' && /^http:\/\//i.test(g.url.trim())) throw bad('gotify.url', NOT_HTTPS);
    gotify.url = cleanUrl(g.url);
    if (!gotify.url) throw bad('gotify.url', 'Adresse de Gotify invalide : attendu https://gotify.mondomaine.fr (sans identifiants ni paramètres)');
  }
  if (g.token !== undefined) {
    if (g.token === '') delete gotify.secret;
    else if (!validToken(g.token)) throw bad('gotify.token', 'Jeton Gotify invalide');
    else if (!secrets.available()) throw bad('gotify.token', NO_KEY);
    else gotify.secret = secrets.seal(g.token, 'gotify');
  }
  if (gotify.enabled && !gotify.url) throw bad('gotify.url', 'Indiquez l’adresse de Gotify');
  if (gotify.enabled && !gotify.secret) throw bad('gotify.token', 'Indiquez le jeton de l’application Gotify');
  // E-mail
  const email = { enabled: m.enabled === true, host: '', port: 587, security: 'auto', user: '', from: '', to: [], secret: cur.email?.secret };
  if (m.host) { if (!validHost(m.host)) throw bad('email.host', 'Serveur d’envoi invalide : un nom comme smtp.gmail.com'); email.host = m.host.toLowerCase(); }
  if (m.port !== undefined) { if (!Number.isInteger(m.port) || m.port < 1 || m.port > 65535) throw bad('email.port', 'Port invalide (465 ou 587 le plus souvent)'); email.port = m.port; }
  if (m.security !== undefined) { if (!SECURITY.includes(m.security)) throw bad('email.security', 'Chiffrement invalide'); email.security = m.security; }
  if (m.user !== undefined) { if (typeof m.user !== 'string' || m.user.length > 200 || /[\x00-\x1f\x7f]/.test(m.user)) throw bad('email.user', 'Identifiant invalide'); email.user = m.user.trim(); }
  if (m.from) { if (!validAddress(m.from)) throw bad('email.from', 'Adresse d’expédition invalide'); email.from = m.from; }
  if (m.to !== undefined) {
    const list = Array.isArray(m.to) ? m.to : String(m.to).split(/[\s,;]+/).filter(Boolean);
    if (list.length > 10 || list.some(a => !validAddress(a))) throw bad('email.to', 'Destinataire invalide (10 adresses au plus, séparées par des virgules)');
    email.to = list;
  }
  if (m.pass !== undefined) {
    if (m.pass === '') delete email.secret;
    else if (!validPass(m.pass)) throw bad('email.pass', 'Mot de passe invalide');
    else if (!secrets.available()) throw bad('email.pass', NO_KEY);
    else email.secret = secrets.seal(m.pass, 'email');
  }
  if (!email.user) delete email.secret;                    // sans identifiant, pas de mot de passe gardé
  if (email.enabled && (!email.host || !email.from || !email.to.length)) throw bad(!email.host ? 'email.host' : !email.from ? 'email.from' : 'email.to', 'Indiquez le serveur d’envoi, l’expéditeur et au moins un destinataire');
  if (email.enabled && email.user && !email.secret) throw bad('email.pass', 'Indiquez le mot de passe du compte d’envoi');
  // ntfy
  const nt = body?.ntfy;
  const ntfy = nt ? { enabled: nt.enabled === true, url: '', secret: cur.ntfy?.secret } : (cur.ntfy || { enabled: false, url: '' });
  if (nt) {
    if (nt.url) {
      ntfy.url = cleanUrl(nt.url);
      if (!ntfy.url) throw bad('ntfy.url', 'Adresse ntfy invalide : attendu https://ntfy.sh/mon-sujet');
    }
    if (nt.token !== undefined) {
      if (nt.token === '') delete ntfy.secret;
      else if (!validToken(nt.token)) throw bad('ntfy.token', 'Jeton ntfy invalide');
      else if (!secrets.available()) throw bad('ntfy.token', NO_KEY);
      else ntfy.secret = secrets.seal(nt.token, 'ntfy');
    }
    if (ntfy.enabled && !ntfy.url) throw bad('ntfy.url', 'Indiquez l’URL complète du sujet ntfy (ex. https://ntfy.sh/mon-sujet)');
  }
  // Discord
  const dc = body?.discord;
  const discord = dc ? { enabled: dc.enabled === true, secret: cur.discord?.secret } : (cur.discord || { enabled: false });
  if (dc) {
    if (dc.url !== undefined) {
      if (dc.url === '') delete discord.secret;
      else {
        const u = cleanUrl(dc.url);
        if (!u || !/^https:\/\/(?:discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)\/api\/webhooks\//i.test(u)) {
          throw bad('discord.url', 'Webhook Discord invalide (attendu https://discord.com/api/webhooks/…)');
        }
        if (!secrets.available()) throw bad('discord.url', NO_KEY);
        discord.secret = secrets.seal(u, 'discord');
      }
    }
    if (discord.enabled && !discord.secret) throw bad('discord.url', 'Indiquez l’URL du webhook Discord');
  }
  // Telegram
  const tg = body?.telegram;
  const telegram = tg ? { enabled: tg.enabled === true, chatId: '', secret: cur.telegram?.secret } : (cur.telegram || { enabled: false, chatId: '' });
  if (tg) {
    if (tg.chatId !== undefined) {
      const cid = String(tg.chatId || '').trim();
      if (cid && !/^-?\d{4,20}$/.test(cid)) throw bad('telegram.chatId', 'Chat ID Telegram invalide (chiffres uniquement)');
      telegram.chatId = cid;
    }
    if (tg.token !== undefined) {
      if (tg.token === '') delete telegram.secret;
      else if (!validToken(tg.token)) throw bad('telegram.token', 'Jeton de bot Telegram invalide');
      else if (!secrets.available()) throw bad('telegram.token', NO_KEY);
      else telegram.secret = secrets.seal(tg.token, 'telegram');
    }
    if (telegram.enabled && (!telegram.chatId || !telegram.secret)) throw bad(!telegram.chatId ? 'telegram.chatId' : 'telegram.token', 'Indiquez le jeton du bot et le Chat ID Telegram');
  }
  // Webhook générique
  const wh = body?.webhook;
  const webhook = wh ? { enabled: wh.enabled === true, url: '', secret: cur.webhook?.secret } : (cur.webhook || { enabled: false, url: '' });
  if (wh) {
    if (wh.url) {
      webhook.url = cleanUrl(wh.url);
      if (!webhook.url) throw bad('webhook.url', 'Adresse Webhook invalide (https:// obligatoire)');
    }
    if (wh.token !== undefined) {
      if (wh.token === '') delete webhook.secret;
      else if (!validToken(wh.token)) throw bad('webhook.token', 'Jeton Bearer Webhook invalide');
      else if (!secrets.available()) throw bad('webhook.token', NO_KEY);
      else webhook.secret = secrets.seal(wh.token, 'webhook');
    }
    if (webhook.enabled && !webhook.url) throw bad('webhook.url', 'Indiquez l’URL HTTPS du webhook');
  }
  // Évènements
  const evOut = { ...DEFAULT_EVENTS };
  for (const k of EVENTS) if (typeof ev[k] === 'boolean') evOut[k] = ev[k];
  if (!gotify.secret) delete gotify.secret;
  if (!email.secret) delete email.secret;
  if (!ntfy.secret) delete ntfy.secret;
  if (!discord.secret) delete discord.secret;
  if (!telegram.secret) delete telegram.secret;
  if (!webhook.secret) delete webhook.secret;
  db.notify = { gotify, email, ntfy, discord, telegram, webhook, events: evOut };
  save();
}

// Ce que voit la page : jamais les secrets, seulement s'ils sont là.
function view() {
  const g = gotifyCfg(), e = emailCfg(), n = ntfyCfg(), d = discordCfg(), t = telegramCfg(), w = webhookCfg();
  return {
    secretKey: secrets.available(),
    gotify: { enabled: !!g.enabled, url: g.url || '', hasToken: !!g.secret, readable: !g.secret || !!token() },
    email: { enabled: !!e.enabled, host: e.host || '', port: e.port || 587, security: e.security || 'auto', user: e.user || '', from: e.from || '', to: e.to || [],
      hasPassword: !!e.secret, readable: !e.secret || !!mailPass() },
    ntfy: { enabled: !!n.enabled, url: n.url || '', hasToken: !!n.secret, readable: !n.secret || !!ntfyToken() },
    discord: { enabled: !!d.enabled, hasUrl: !!d.secret, readable: !d.secret || !!discordUrl() },
    telegram: { enabled: !!t.enabled, chatId: t.chatId || '', hasToken: !!t.secret, readable: !t.secret || !!telegramToken() },
    webhook: { enabled: !!w.enabled, url: w.url || '', hasToken: !!w.secret, readable: !w.secret || !!webhookToken() },
    events: events(),
  };
}

/* ---------- Canaux ---------- */
function postJsonPinned(u, addrs, headers, body, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(body, 'utf8');
    const req = https.request({
      hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method: 'POST',
      lookup: pinnedLookup(addrs), autoSelectFamily: true,
      headers: { ...headers, 'Content-Length': data.length },
    }, res => {
      res.resume();   // vide le corps pour libérer la connexion aussitôt
      resolve({ status: res.statusCode || 0 });
    });
    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error('délai dépassé'), { name: 'TimeoutError' })));
    req.on('error', reject);
    req.end(data);
  });
}

async function gotify({ title, message, priority = 5 }, override = null) {
  const cur = gotifyCfg();
  let url = cur.url, tok = token();
  if (override && typeof override === 'object') {
    if (override.url) {
      if (typeof override.url === 'string' && /^http:\/\//i.test(override.url.trim())) return { ok: false, error: NOT_HTTPS };
      url = cleanUrl(override.url);
      if (!url) return { ok: false, error: 'Adresse de Gotify invalide : attendu https://gotify.mondomaine.fr (sans identifiants ni paramètres)' };
    }
    if (override.token) {
      if (!validToken(override.token)) return { ok: false, error: 'Jeton Gotify invalide' };
      tok = override.token;
    } else if (url !== cur.url) {
      tok = '';
    }
  }
  if (!url || !tok) return { ok: false, error: cur.secret && !tok && url === cur.url ? 'jeton illisible (SECRET_KEY a changé ?) : saisissez-le à nouveau' : 'Gotify n’est pas configuré' };
  if (!/^https:\/\//i.test(url)) return { ok: false, error: NOT_HTTPS };
  const u = new URL(url + '/message');
  const target = await resolveTarget(u.hostname);
  if (target.error) return { ok: false, error: `Gotify : ${target.error}` };
  try {
    // Pas de redirection (https.request ne les suit pas) ; jeton en en-tête (absent des journaux d'un proxy).
    // User-Agent explicite : sans lui, certains reverse proxies anti-bot (Cosmos, WAF…) répondent 403.
    const r = await postJsonPinned(u, target.addrs,
      { 'Content-Type': 'application/json', 'User-Agent': 'Dockage', 'X-Gotify-Key': tok },
      JSON.stringify({ title: 'Dockage : ' + title, message, priority }));
    if (r.status >= 200 && r.status < 300) return { ok: true };
    if (r.status >= 300 && r.status < 400)
      return { ok: false, error: 'Gotify a répondu par une redirection, refusée par sécurité : indiquez l’adresse exacte de Gotify, en https://' };
    if (r.status === 401 || r.status === 403) return { ok: false, error: 'jeton refusé par Gotify : utilisez le jeton d’une « Application » (pas celui d’un client)' };
    if (r.status === 404) return { ok: false, error: 'adresse incorrecte : Gotify ne répond pas à cet endroit (sans /message à la fin)' };
    return { ok: false, error: `Gotify a répondu ${r.status}` };
  } catch (e) {
    const why = e.name === 'TimeoutError' ? 'délai dépassé' : (e.code || e.cause?.code) === 'ENOTFOUND' ? 'adresse introuvable'
      : (e.code || e.cause?.code) === 'ECONNREFUSED' ? 'connexion refusée' : /certificate|self.signed|SSL/i.test(e.cause?.message || e.message) ? 'certificat HTTPS refusé' : (e.cause?.message || e.message);
    return { ok: false, error: `Gotify injoignable (${why})` };
  }
}

async function mail({ title, message }, override = null) {
  const cur = emailCfg();
  let e = cur, pass = mailPass();
  if (override && typeof override === 'object') {
    const host = override.host ? String(override.host).trim().toLowerCase() : cur.host;
    if (host && !validHost(host)) return { ok: false, error: 'Serveur d’envoi invalide : un nom comme smtp.gmail.com' };
    const port = override.port !== undefined ? Number(override.port) : cur.port;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'Port invalide (465 ou 587 le plus souvent)' };
    const security = override.security !== undefined ? override.security : cur.security;
    if (!SECURITY.includes(security)) return { ok: false, error: 'Chiffrement invalide' };
    const user = override.user !== undefined ? String(override.user).trim() : cur.user;
    const from = override.from ? String(override.from).trim() : cur.from;
    if (from && !validAddress(from)) return { ok: false, error: 'Adresse d’expédition invalide' };
    const to = override.to !== undefined
      ? (Array.isArray(override.to) ? override.to : String(override.to).split(/[\s,;]+/).filter(Boolean))
      : cur.to;
    if (to.length > 10 || to.some(a => !validAddress(a))) return { ok: false, error: 'Destinataire invalide (10 adresses au plus, séparées par des virgules)' };
    e = { ...cur, host, port, security, user, from, to };
    if (override.pass) {
      if (!validPass(override.pass)) return { ok: false, error: 'Mot de passe invalide' };
      pass = override.pass;
    } else if (e.host !== cur.host || e.user !== cur.user) {
      pass = '';
    }
  }
  if (!e.host || !e.from || !e.to?.length) return { ok: false, error: 'L’e-mail n’est pas configuré' };
  if (e.user && !pass) return { ok: false, error: cur.secret && e.host === cur.host && e.user === cur.user ? 'mot de passe illisible (SECRET_KEY a changé ?) : saisissez-le à nouveau' : 'Indiquez le mot de passe du compte d’envoi' };
  const target = await resolveTarget(e.host);
  if (target.error) return { ok: false, error: `serveur d’envoi : ${target.error}` };
  return sendMail({ host: e.host, lookup: pinnedLookup(target.addrs), port: e.port, security: e.security, user: e.user, pass, from: e.from, to: e.to,
    subject: '[Dockage] ' + title,
    text: `${message}\n\n--\nDockage · pour changer ces alertes : Réglages › Alertes.` });
}

async function sendNtfy({ title, message, priority = 5 }, override = null) {
  const cur = ntfyCfg();
  const url = override?.url ? cleanUrl(override.url) : cur.url;
  const tok = override?.token ? override.token : (url === cur.url ? ntfyToken() : '');
  if (!url) return { ok: false, error: 'ntfy n’est pas configuré' };
  const u = new URL(url);
  const target = await resolveTarget(u.hostname);
  if (target.error) return { ok: false, error: `ntfy : ${target.error}` };
  try {
    const prio = priority >= 7 ? '4' : priority <= 3 ? '2' : '3';
    const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'User-Agent': 'Dockage', Title: `Dockage : ${title}`.replace(/[\r\n]/g, ' '), Priority: prio };
    if (tok) {
      if (!validToken(tok)) return { ok: false, error: 'Jeton ntfy invalide' };
      headers.Authorization = 'Bearer ' + tok;
    }
    const r = await postJsonPinned(u, target.addrs, headers, String(message || ''));
    return r.status >= 200 && r.status < 300 ? { ok: true } : { ok: false, error: `ntfy a répondu ${r.status}` };
  } catch (e) { return { ok: false, error: `ntfy injoignable (${e.message})` }; }
}

async function sendDiscord({ title, message }, override = null) {
  const url = override?.url ? cleanUrl(override.url) : discordUrl();
  if (!url || !/^https:\/\/(?:discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)\/api\/webhooks\//i.test(url)) {
    return { ok: false, error: 'Webhook Discord non configuré ou invalide' };
  }
  const u = new URL(url);
  const target = await resolveTarget(u.hostname);
  if (target.error) return { ok: false, error: `Discord : ${target.error}` };
  try {
    const r = await postJsonPinned(u, target.addrs,
      { 'Content-Type': 'application/json', 'User-Agent': 'Dockage' },
      JSON.stringify({ username: 'Dockage', embeds: [{ title: String(title || 'Dockage').slice(0, 256), description: String(message || '').slice(0, 4000), color: 0x8b7bff }] }));
    return r.status >= 200 && r.status < 300 ? { ok: true } : { ok: false, error: `Discord a répondu ${r.status}` };
  } catch (e) { return { ok: false, error: `Discord injoignable (${e.message})` }; }
}

async function sendTelegram({ title, message }, override = null) {
  const cur = telegramCfg();
  const chatId = override?.chatId ? String(override.chatId).trim() : cur.chatId;
  const tok = override?.token ? String(override.token).trim() : (chatId === cur.chatId ? telegramToken() : '');
  if (!chatId || !tok) return { ok: false, error: 'Telegram n’est pas configuré' };
  if (!/^-?\d{4,20}$/.test(chatId) || !validToken(tok)) return { ok: false, error: 'Paramètres Telegram invalides' };
  const u = new URL(`https://api.telegram.org/bot${encodeURIComponent(tok)}/sendMessage`);
  const target = await resolveTarget(u.hostname);
  if (target.error) return { ok: false, error: `Telegram : ${target.error}` };
  try {
    const r = await postJsonPinned(u, target.addrs,
      { 'Content-Type': 'application/json', 'User-Agent': 'Dockage' },
      JSON.stringify({ chat_id: chatId, text: `Dockage — ${title}\n\n${message}` }));
    return r.status >= 200 && r.status < 300 ? { ok: true } : { ok: false, error: `Telegram a répondu ${r.status}` };
  } catch (e) { return { ok: false, error: `Telegram injoignable (${e.message})` }; }
}

async function sendWebhook({ title, message, priority = 5 }, override = null) {
  const cur = webhookCfg();
  const url = override?.url ? cleanUrl(override.url) : cur.url;
  const tok = override?.token ? override.token : (url === cur.url ? webhookToken() : '');
  if (!url) return { ok: false, error: 'Webhook n’est pas configuré' };
  const u = new URL(url);
  const target = await resolveTarget(u.hostname);
  if (target.error) return { ok: false, error: `Webhook : ${target.error}` };
  try {
    const headers = { 'Content-Type': 'application/json', 'User-Agent': 'Dockage' };
    if (tok) {
      if (!validToken(tok)) return { ok: false, error: 'Jeton Webhook invalide' };
      headers.Authorization = 'Bearer ' + tok;
    }
    const r = await postJsonPinned(u, target.addrs, headers,
      JSON.stringify({ app: 'Dockage', title, message, priority, timestamp: new Date().toISOString() }));
    return r.status >= 200 && r.status < 300 ? { ok: true } : { ok: false, error: `Webhook a répondu ${r.status}` };
  } catch (e) { return { ok: false, error: `Webhook injoignable (${e.message})` }; }
}

const CHANNELS = [
  { id: 'gotify', label: 'Gotify', on: gotifyActive, send: gotify },
  { id: 'email', label: 'e-mail', on: emailActive, send: mail },
  { id: 'ntfy', label: 'ntfy', on: ntfyActive, send: sendNtfy },
  { id: 'discord', label: 'Discord', on: discordActive, send: sendDiscord },
  { id: 'telegram', label: 'Telegram', on: telegramActive, send: sendTelegram },
  { id: 'webhook', label: 'Webhook', on: webhookActive, send: sendWebhook },
];

// Message d'essai sur un canal, avec les réglages saisis (ou ceux enregistrés).
const sendTest = (channel, override = null) => {
  const ch = CHANNELS.find(c => c.id === channel);
  if (!ch) return Promise.resolve({ ok: false, error: 'Canal de notification inconnu' });
  return ch.send({ title: 'Essai', message: 'Ceci est une alerte d’essai de Dockage. Si vous la lisez, tout fonctionne.' }, override);
};

// Alerte sur chaque canal actif, si l'évènement est coché. Un échec est noté au journal, au plus une fois par heure et par canal.
const lastFail = {};
async function alert(event, msg) {
  try {
    if (!events()[event]) return;
    await Promise.all(CHANNELS.filter(c => c.on()).map(async c => {
      const r = await c.send(msg);
      if (!r.ok && Date.now() - (lastFail[c.id] || 0) > 3600e3) { lastFail[c.id] = Date.now(); record('alerte non envoyée', `${c.label} : ${r.error}`, '', 'err'); }
    }));
  } catch (e) { record('alerte non envoyée', e.message, '', 'err'); }
}

/* Alertes de sécurité répétables (adresses bloquées…) : au plus une par quart d'heure. Les suivantes sont comptées
   (mémoire bornée : le nombre et les 10 dernières) et envoyées en un résumé à la fin du quart d'heure, même si
   l'attaque s'est arrêtée entre-temps. Un attaquant ne peut ni vous inonder de messages, ni faire grossir la mémoire. */
let lastBlocked = 0, held = { count: 0, last: [] }, flushTimer = null;
function sendBlocked(count, list) {
  const message = count === 1 ? list[0]
    : `${count} évènements depuis la dernière alerte. Les derniers :\n- ${list.join('\n- ')}`;
  api.alert('blocked', { title: 'Essais de connexion refusés', message: message + '\n\nSi ce n’est pas vous, quelqu’un essaie d’entrer dans Dockage.', priority: 7 });
}
function flushBlocked() {
  flushTimer = null;
  if (!held.count) return;
  const { count, last } = held; held = { count: 0, last: [] };
  lastBlocked = Date.now();
  sendBlocked(count, last);
  flushTimer = setTimeout(flushBlocked, api.quietMs); flushTimer.unref?.();
}
function blocked(text) {
  if (Date.now() - lastBlocked >= api.quietMs && !flushTimer) {
    lastBlocked = Date.now();
    sendBlocked(1, [text]);
    flushTimer = setTimeout(flushBlocked, api.quietMs); flushTimer.unref?.();
    return;
  }
  held.count++;
  held.last.push(text); if (held.last.length > 10) held.last.shift();
}
const heldSize = () => held.last.length;

// api.alert (et non alert) : remplaçable dans les tests ; quietMs : le quart d'heure, raccourci dans les tests.
const api = module.exports = { EVENTS, SECURITY, setConfig, view, sendTest, alert, blocked, heldSize, quietMs: 15 * 60e3, gotifyActive, emailActive };
