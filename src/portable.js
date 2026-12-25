'use strict';
/* Sauvegarde portable chiffrée (.dockage-backup) : export téléchargeable et réinjection (import)
   de tous les serveurs distants (clés Ed25519), conteneurs Auto, horaires, apparence, page d'accueil
   et alertes Gotify/SMTP — chiffrée en AES-256-GCM + scrypt (indépendante de SECRET_KEY pour migrer
   facilement vers un nouveau serveur). */
const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const { db, save } = require('./store');
const secrets = require('./secrets');
const settings = require('./settings');
const ui = require('./ui');
const notify = require('./notify');
const agents = require('./agents');
const backup = require('./backup');
const { NAME_RE } = require('./core');

const FORMAT = 'dockage-backup';
const VERSION = 1;
const AAD = Buffer.from(`${FORMAT}:v${VERSION}`);
const KDF = { N: 1 << 15, r: 8, p: 3 };
const MAX_BUNDLE_BYTES = 56 * 1024;
const MAX_PLAIN_BYTES = 512 * 1024;
const MAX_AGENTS = 64;
const MAX_AUTO = 500;
const PASSPHRASE_MIN = 10;

const APP_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version || '0.1.0'; }
  catch { return '0.1.0'; }
})();

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

function checkPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < PASSPHRASE_MIN || passphrase.length > 256) {
    throw bad(`Phrase de passe invalide (${PASSPHRASE_MIN} à 256 caractères requis)`);
  }
}

function deriveKey(passphrase, salt, params = KDF) {
  return require('./auth').scrypt(passphrase, salt, true, params);
}

function gunzipLimited(buf, max = MAX_PLAIN_BYTES) {
  return new Promise((resolve, reject) => {
    const gunzip = zlib.createGunzip({ maxOutputLength: max });
    const chunks = [];
    let size = 0;
    gunzip.on('data', c => {
      size += c.length;
      if (size > max) { gunzip.destroy(bad('Archive décompressée trop volumineuse')); return; }
      chunks.push(c);
    });
    gunzip.on('end', () => resolve(Buffer.concat(chunks)));
    gunzip.on('error', () => reject(bad('Archive corrompue ou illisible')));
    gunzip.end(buf);
  });
}

function buildPayload() {
  const agentsList = Object.values(db.agents || {})
    .filter(a => a && agents.AGENT_ID_RE.test(String(a.id || '')) && typeof a.publicKey === 'string')
    .slice(0, MAX_AGENTS)
    .map(a => ({
      id: a.id,
      name: String(a.name || '').slice(0, 48),
      publicKey: a.publicKey,
      fingerprint: String(a.fingerprint || ''),
      readOnly: !!a.readOnly,
      hostname: String(a.hostname || '').slice(0, 128),
      createdAt: Number.isFinite(a.createdAt) ? a.createdAt : Date.now(),
    }));

  const autoList = Object.keys(db.auto || {}).filter(n => db.auto[n] && NAME_RE.test(n)).slice(0, MAX_AUTO).sort();

  const curNotify = db.notify || {};
  const g = curNotify.gotify || {};
  const m = curNotify.email || {};
  const nt = curNotify.ntfy || {};
  const dc = curNotify.discord || {};
  const tg = curNotify.telegram || {};
  const wh = curNotify.webhook || {};
  const gotifyToken = g.secret ? (secrets.open(g.secret, 'gotify') || '') : '';
  const emailPass = m.secret ? (secrets.open(m.secret, 'email') || '') : '';
  const ntfyToken = nt.secret ? (secrets.open(nt.secret, 'ntfy') || '') : '';
  const discordUrl = dc.secret ? (secrets.open(dc.secret, 'discord') || '') : '';
  const telegramToken = tg.secret ? (secrets.open(tg.secret, 'telegram') || '') : '';
  const webhookToken = wh.secret ? (secrets.open(wh.secret, 'webhook') || '') : '';

  const notifySection = {
    gotify: { enabled: !!g.enabled, url: g.url || '', ...(gotifyToken ? { token: gotifyToken } : {}) },
    email: {
      enabled: !!m.enabled,
      host: m.host || '',
      port: Number.isInteger(m.port) ? m.port : 587,
      security: m.security || 'auto',
      user: m.user || '',
      from: m.from || '',
      to: Array.isArray(m.to) ? m.to.slice(0, 10) : [],
      ...(emailPass ? { pass: emailPass } : {}),
    },
    ntfy: { enabled: !!nt.enabled, url: nt.url || '', ...(ntfyToken ? { token: ntfyToken } : {}) },
    discord: { enabled: !!dc.enabled, ...(discordUrl ? { url: discordUrl } : {}) },
    telegram: { enabled: !!tg.enabled, chatId: tg.chatId || '', ...(telegramToken ? { token: telegramToken } : {}) },
    webhook: { enabled: !!wh.enabled, url: wh.url || '', ...(webhookToken ? { token: webhookToken } : {}) },
    events: notify.view().events,
  };

  const registriesList = (Array.isArray(db.registries) ? db.registries : []).slice(0, 32).map(r => {
    const pass = r.passwordEnc ? (secrets.open(r.passwordEnc, 'reg:' + r.host) || '') : '';
    return { host: r.host, username: r.username, ...(pass ? { password: pass } : {}) };
  }).filter(r => r.host && r.username);

  return {
    exportedAt: Date.now(),
    appVersion: APP_VERSION,
    sections: {
      agents: agentsList,
      auto: autoList,
      autoAgents: db.autoAgents && typeof db.autoAgents === 'object' ? db.autoAgents : {},
      pins: db.pins && typeof db.pins === 'object' ? db.pins : {},
      registries: registriesList,
      gitSync: Array.isArray(db.gitSync) ? db.gitSync.slice(0, 64) : [],
      schedule: {
        checkHours: settings.get().checkHours,
        autoTime: settings.forDisplay().autoTime,
        autoDelay: settings.get().autoDelay,
      },
      ui: ui.get(),
      startPage: ui.getStartPage(),
      notify: notifySection,
    },
  };
}

function summarizePayload(payload) {
  const s = payload.sections || {};
  const ags = Array.isArray(s.agents) ? s.agents : [];
  const auto = Array.isArray(s.auto) ? s.auto : [];
  const n = s.notify || {};
  const hasSecrets = !!(n.gotify?.token || n.email?.pass);
  return {
    exportedAt: payload.exportedAt || null,
    appVersion: payload.appVersion || '',
    agents: ags.map(a => ({ id: a.id, name: a.name, readOnly: !!a.readOnly, fingerprint: a.fingerprint || '' })),
    autoCount: auto.length,
    autoSample: auto.slice(0, 8),
    hasSchedule: !!s.schedule,
    schedule: s.schedule || null,
    hasUi: !!s.ui,
    startPage: s.startPage || 'conteneurs',
    notify: {
      gotifyEnabled: !!n.gotify?.enabled,
      gotifyUrl: n.gotify?.url || '',
      gotifyHasToken: !!n.gotify?.token,
      emailEnabled: !!n.email?.enabled,
      emailHost: n.email?.host || '',
      emailHasPass: !!n.email?.pass,
      needsSecretKey: hasSecrets && !secrets.available(),
    },
  };
}

async function exportBundle(passphrase) {
  checkPassphrase(passphrase);
  const payload = buildPayload();
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9 });
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = await deriveKey(passphrase, salt, KDF);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(AAD);
  const enc = Buffer.concat([cipher.update(gz), cipher.final()]);
  const tag = cipher.getAuthTag();

  const envelope = {
    format: FORMAT,
    version: VERSION,
    createdAt: payload.exportedAt,
    kdf: { alg: 'scrypt', ...KDF, salt: salt.toString('base64') },
    cipher: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: enc.toString('base64'),
  };

  const d = new Date(payload.exportedAt);
  const p2 = x => String(x).padStart(2, '0');
  const filename = `dockage-backup-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}h${p2(d.getMinutes())}.dockage-backup`;
  return { filename, bundle: JSON.stringify(envelope), summary: summarizePayload(payload) };
}

function validateAndSanitizePayload(raw) {
  if (!raw || typeof raw !== 'object' || !raw.sections || typeof raw.sections !== 'object') {
    throw bad('Contenu de l’archive invalide');
  }
  const s = raw.sections;
  const out = {
    exportedAt: Number.isFinite(raw.exportedAt) ? raw.exportedAt : Date.now(),
    appVersion: String(raw.appVersion || '').slice(0, 32),
    sections: {
      agents: [],
      auto: [],
      schedule: null,
      ui: null,
      startPage: 'conteneurs',
      notify: null,
    },
  };

  // Serveurs distants (vérifie chaque clé Ed25519 cryptographiquement)
  if (Array.isArray(s.agents)) {
    const seenIds = new Set();
    for (const a of s.agents.slice(0, MAX_AGENTS)) {
      if (!a || typeof a !== 'object') continue;
      const id = String(a.id || '');
      const name = String(a.name || '').trim();
      const pubPem = String(a.publicKey || '');
      if (!agents.AGENT_ID_RE.test(id) || !agents.AGENT_NAME_RE.test(name) || seenIds.has(id)) continue;
      let fp = '';
      try {
        const pubKey = crypto.createPublicKey(pubPem);
        if (pubKey.asymmetricKeyType !== 'ed25519') continue;
        const der = pubKey.export({ type: 'spki', format: 'der' });
        fp = crypto.createHash('sha256').update(der).digest('hex');
      } catch { continue; }
      seenIds.add(id);
      out.sections.agents.push({
        id,
        name,
        publicKey: pubPem,
        fingerprint: fp,
        readOnly: !!a.readOnly,
        hostname: String(a.hostname || '').slice(0, 128),
        createdAt: Number.isFinite(a.createdAt) ? a.createdAt : Date.now(),
      });
    }
  }

  // Conteneurs Auto
  if (Array.isArray(s.auto)) {
    const seen = new Set();
    for (const n of s.auto.slice(0, MAX_AUTO)) {
      if (typeof n === 'string' && NAME_RE.test(n) && !seen.has(n)) {
        seen.add(n);
        out.sections.auto.push(n);
      }
    }
  }

  // Horaires
  if (s.schedule && typeof s.schedule === 'object') {
    const sc = {};
    if (Number.isInteger(s.schedule.checkHours) && s.schedule.checkHours >= 1 && s.schedule.checkHours <= 168) sc.checkHours = s.schedule.checkHours;
    if (typeof s.schedule.autoTime === 'string' && /^([01]?\d|2[0-3]):[0-5]\d$/.test(s.schedule.autoTime)) sc.autoTime = s.schedule.autoTime;
    if (Number.isInteger(s.schedule.autoDelay) && s.schedule.autoDelay >= 0 && s.schedule.autoDelay <= 30) sc.autoDelay = s.schedule.autoDelay;
    if (Object.keys(sc).length) out.sections.schedule = sc;
  }

  // Apparence & page d'accueil
  if (s.ui && typeof s.ui === 'object') {
    const cleaned = {};
    for (const [k, v] of Object.entries(s.ui)) {
      try { Object.assign(cleaned, ui.clean({ [k]: v })); } catch {}
    }
    if (Object.keys(cleaned).length) out.sections.ui = cleaned;
  }
  if (typeof s.startPage === 'string' && ui.START_PAGES.includes(s.startPage)) {
    out.sections.startPage = s.startPage;
  }

  // Alertes, registres, épinglages, autoAgents & gitSync
  if (s.notify && typeof s.notify === 'object') {
    out.sections.notify = s.notify;
  }
  if (s.autoAgents && typeof s.autoAgents === 'object' && !Array.isArray(s.autoAgents)) {
    out.sections.autoAgents = s.autoAgents;
  }
  if (s.pins && typeof s.pins === 'object' && !Array.isArray(s.pins)) {
    out.sections.pins = s.pins;
  }
  if (Array.isArray(s.registries)) {
    out.sections.registries = s.registries.slice(0, 32);
  }
  if (Array.isArray(s.gitSync)) {
    out.sections.gitSync = s.gitSync.slice(0, 64);
  }

  return out;
}

async function inspectBundle(rawBundle, passphrase) {
  if (typeof passphrase !== 'string' || !passphrase.length || passphrase.length > 256) {
    throw bad('Saisissez la phrase de passe de la sauvegarde');
  }
  let env;
  if (typeof rawBundle === 'string') {
    if (Buffer.byteLength(rawBundle, 'utf8') > MAX_BUNDLE_BYTES) throw bad('Archive trop volumineuse (56 Ko maximum)');
    try { env = JSON.parse(rawBundle); } catch { throw bad('Fichier de sauvegarde invalide (JSON illisible)'); }
  } else if (rawBundle && typeof rawBundle === 'object') {
    if (Buffer.byteLength(JSON.stringify(rawBundle), 'utf8') > MAX_BUNDLE_BYTES) throw bad('Archive trop volumineuse (56 Ko maximum)');
    env = rawBundle;
  } else {
    throw bad('Archive de sauvegarde manquante');
  }

  if (env.format !== FORMAT || env.version !== VERSION || env.cipher !== 'aes-256-gcm') {
    throw bad('Format d’archive non reconnu (fichier .dockage-backup v1 attendu)');
  }
  const kdf = env.kdf || {};
  if (kdf.alg !== 'scrypt' || kdf.N !== KDF.N || kdf.r !== KDF.r || kdf.p !== KDF.p || typeof kdf.salt !== 'string') {
    throw bad('Paramètres de chiffrement non pris en charge');
  }

  let salt, iv, tag, enc;
  try {
    salt = Buffer.from(kdf.salt, 'base64');
    iv = Buffer.from(String(env.iv || ''), 'base64');
    tag = Buffer.from(String(env.tag || ''), 'base64');
    enc = Buffer.from(String(env.data || ''), 'base64');
  } catch { throw bad('Archive corrompue'); }
  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16 || !enc.length) {
    throw bad('Archive incomplète ou corrompue');
  }

  const key = await deriveKey(passphrase, salt, KDF);
  let gz;
  try {
    const dec = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    dec.setAAD(AAD);
    dec.setAuthTag(tag);
    gz = Buffer.concat([dec.update(enc), dec.final()]);
  } catch {
    throw bad('Phrase de passe incorrecte ou archive modifiée');
  }

  const plainBuf = await gunzipLimited(gz);
  let parsed;
  try { parsed = JSON.parse(plainBuf.toString('utf8')); }
  catch { throw bad('Contenu de l’archive illisible'); }

  const payload = validateAndSanitizePayload(parsed);
  return { payload, summary: summarizePayload(payload) };
}

async function applyBundle(rawBundle, passphrase, select = {}) {
  const { payload } = await inspectBundle(rawBundle, passphrase);
  const pick = {
    agents: select.agents !== false,
    auto: select.auto !== false,
    schedule: select.schedule !== false,
    ui: select.ui !== false,
    notify: select.notify !== false,
  };

  // Sauvegarde locale de sécurité automatique avant toute réinjection
  try { backup.get().make('manuelle'); } catch {}

  const restored = [];
  const warnings = [];
  const s = payload.sections;

  if (pick.agents) {
    const keepIds = new Set(s.agents.map(a => a.id));
    for (const oldId of Object.keys(db.agents || {})) {
      if (!keepIds.has(oldId)) {
        try { agents.revokeAgent(oldId); } catch {}
      }
    }
    db.agents = Object.assign(Object.create(null), db.agents || {});
    for (const a of s.agents) {
      const existing = db.agents[a.id] || {};
      db.agents[a.id] = {
        ...existing,
        id: a.id,
        name: a.name,
        publicKey: a.publicKey,
        fingerprint: a.fingerprint,
        readOnly: !!a.readOnly,
        hostname: a.hostname || existing.hostname || '',
        createdAt: a.createdAt || existing.createdAt || Date.now(),
        lastSeen: existing.lastSeen || null,
      };
    }
    save();
    restored.push(`serveurs (${s.agents.length})`);
  }

  if (pick.auto) {
    db.auto = Object.create(null);
    for (const name of s.auto) db.auto[name] = true;
    if (s.autoAgents && typeof s.autoAgents === 'object') {
      const nextAa = Object.create(null);
      for (const [nid, map] of Object.entries(s.autoAgents)) {
        if (!agents.AGENT_ID_RE.test(nid) || !map || typeof map !== 'object') continue;
        nextAa[nid] = Object.create(null);
        for (const [cname, on] of Object.entries(map)) {
          if (on && NAME_RE.test(cname)) nextAa[nid][cname] = true;
        }
      }
      db.autoAgents = nextAa;
    }
    if (s.pins && typeof s.pins === 'object') {
      const pinsMod = require('./pins');
      for (const [nid, map] of Object.entries(s.pins)) {
        if ((nid !== 'local' && !agents.AGENT_ID_RE.test(nid)) || !map || typeof map !== 'object') continue;
        for (const [cname, p] of Object.entries(map)) {
          if (NAME_RE.test(cname) && p && pinsMod.VALID_MODES.has(p.mode)) {
            try { pinsMod.setPin(cname, { mode: p.mode, note: p.note || '' }, nid); } catch {}
          }
        }
      }
    }
    if (Array.isArray(s.registries) && s.registries.length) {
      if (secrets.available()) {
        const regMod = require('./registries');
        for (const r of s.registries) {
          if (r && r.host && r.username && r.password) {
            try { regMod.upsert({ host: r.host, username: r.username, password: r.password }); } catch {}
          }
        }
      } else {
        warnings.push('SECRET_KEY absente : les identifiants de registres privés n’ont pas pu être restaurés.');
      }
    }
    if (Array.isArray(s.gitSync) && s.gitSync.length) {
      const gsMod = require('./git-sync');
      for (const g of s.gitSync) {
        if (g && g.project && g.repoUrl) {
          try { gsMod.upsert(g); } catch {}
        }
      }
    }
    save();
    restored.push(`conteneurs Auto (${s.auto.length})`);
  }

  if (pick.schedule && s.schedule) {
    settings.set(s.schedule);
    restored.push('horaires');
  }

  if (pick.ui) {
    if (s.ui) ui.set(s.ui);
    if (s.startPage) ui.setStartPage(s.startPage);
    restored.push('apparence & accueil');
  }

  if (pick.notify && s.notify) {
    const n = s.notify;
    const g = n.gotify || {};
    const m = n.email || {};
    const hasKey = secrets.available();
    const gotifyBody = { enabled: !!g.enabled && (!g.token || hasKey), url: g.url || '' };
    if (g.token) {
      if (hasKey) gotifyBody.token = g.token;
      else warnings.push('SECRET_KEY absente dans .env : le jeton Gotify n’a pas pu être réinjecté (ajoutez SECRET_KEY puis saisissez-le dans Réglages › Alertes).');
    } else {
      gotifyBody.token = '';
    }
    const emailBody = {
      enabled: !!m.enabled && (!m.pass || hasKey),
      host: m.host || '',
      port: Number.isInteger(m.port) ? m.port : 587,
      security: m.security || 'auto',
      user: m.user || '',
      from: m.from || '',
      to: Array.isArray(m.to) ? m.to : [],
    };
    if (m.pass) {
      if (hasKey) emailBody.pass = m.pass;
      else warnings.push('SECRET_KEY absente dans .env : le mot de passe e-mail n’a pas pu être réinjecté.');
    } else {
      emailBody.pass = '';
    }
    if (emailBody.enabled && emailBody.user && !emailBody.pass) emailBody.enabled = false;
    if (gotifyBody.enabled && (!gotifyBody.url || !gotifyBody.token)) gotifyBody.enabled = false;
    try {
      const extra = {};
      if (n.ntfy && typeof n.ntfy === 'object') extra.ntfy = { enabled: !!n.ntfy.enabled && (!n.ntfy.token || hasKey), url: n.ntfy.url || '', ...(n.ntfy.token && hasKey ? { token: n.ntfy.token } : {}) };
      if (n.discord && typeof n.discord === 'object') extra.discord = { enabled: !!n.discord.enabled && (!!n.discord.url && hasKey), ...(n.discord.url && hasKey ? { url: n.discord.url } : {}) };
      if (n.telegram && typeof n.telegram === 'object') extra.telegram = { enabled: !!n.telegram.enabled && (!!n.telegram.token && hasKey), chatId: n.telegram.chatId || '', ...(n.telegram.token && hasKey ? { token: n.telegram.token } : {}) };
      if (n.webhook && typeof n.webhook === 'object') extra.webhook = { enabled: !!n.webhook.enabled, url: n.webhook.url || '', ...(n.webhook.token && hasKey ? { token: n.webhook.token } : {}) };
      notify.setConfig({ gotify: gotifyBody, email: emailBody, ...extra, events: n.events || {} });
      restored.push('alertes');
    } catch (e) {
      warnings.push(`Alertes non restaurées (${e.message})`);
    }
  }

  return { restored, warnings };
}

module.exports = { exportBundle, inspectBundle, applyBundle, FORMAT, VERSION, PASSPHRASE_MIN };
