'use strict';
/* Registres Docker privés (Docker Hub, GHCR, GitLab, Harbor, Forgejo…) :
   identifiants chiffrés dans db.registries via SECRET_KEY (AES-256-GCM), utilisés à la fois pour
   vérifier les mises à jour (src/registry.js) et télécharger les images (X-Registry-Auth dans src/docker.js). */
const crypto = require('crypto');
const { db, save } = require('./store');
const secrets = require('./secrets');

const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|localhost)(?::\d{1,5})?$/i;

function normalizeHost(raw) {
  let s = String(raw || '').trim().toLowerCase();
  s = s.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!s || s === 'index.docker.io' || s === 'registry-1.docker.io' || s === 'registry.hub.docker.com') return 'docker.io';
  return s;
}

function ensureList() {
  if (!Array.isArray(db.registries)) db.registries = [];
  return db.registries;
}

function list() {
  return {
    available: secrets.available(),
    list: ensureList().map(r => ({
      id: r.id,
      host: r.host,
      username: r.username,
      hasPassword: !!r.passwordEnc,
      createdAt: r.createdAt || 0,
    })),
  };
}

function upsert({ host, username, password }) {
  if (!secrets.available()) throw Object.assign(new Error('SECRET_KEY manquante dans .env : impossible de chiffrer les identifiants de registre.'), { status: 400 });
  const h = normalizeHost(host);
  if (!HOST_RE.test(h)) throw Object.assign(new Error('Adresse de registre invalide (ex. docker.io, ghcr.io, registry.exemple.fr:5000)'), { status: 400 });
  const user = String(username || '').trim().slice(0, 128);
  if (!user) throw Object.assign(new Error('Identifiant requis'), { status: 400 });
  const pass = typeof password === 'string' ? password : '';
  const arr = ensureList();
  const existing = arr.find(r => r.host === h);
  if (!existing && !pass) throw Object.assign(new Error('Mot de passe ou jeton requis'), { status: 400 });
  const passwordEnc = pass ? secrets.seal(pass, 'reg:' + h) : existing.passwordEnc;
  if (existing) {
    existing.username = user;
    existing.passwordEnc = passwordEnc;
    existing.updatedAt = Date.now();
    save();
    return { id: existing.id, host: existing.host, username: existing.username, hasPassword: true };
  }
  const entry = {
    id: crypto.randomBytes(8).toString('hex'),
    host: h,
    username: user,
    passwordEnc,
    createdAt: Date.now(),
  };
  arr.push(entry);
  save();
  return { id: entry.id, host: entry.host, username: entry.username, hasPassword: true };
}

function remove(id) {
  const arr = ensureList();
  const idx = arr.findIndex(r => r.id === id);
  if (idx < 0) return null;
  const [removed] = arr.splice(idx, 1);
  save();
  return removed;
}

function authFor(host) {
  const h = normalizeHost(host);
  const entry = ensureList().find(r => r.host === h);
  if (!entry || !entry.passwordEnc) return null;
  const password = secrets.open(entry.passwordEnc, 'reg:' + h);
  if (!password) return null;
  return {
    username: entry.username,
    password,
    serveraddress: h === 'docker.io' ? 'https://index.docker.io/v1/' : h,
  };
}

function hostFromRef(ref) {
  const s = String(ref || '').split('@')[0];
  const slash = s.indexOf('/');
  if (slash > 0) {
    const first = s.slice(0, slash);
    if (/[.:]/.test(first) || first === 'localhost') return normalizeHost(first);
  }
  return 'docker.io';
}

function dockerAuthHeader(ref) {
  const auth = authFor(hostFromRef(ref));
  if (!auth) return null;
  return Buffer.from(JSON.stringify(auth), 'utf8').toString('base64');
}

module.exports = { normalizeHost, list, upsert, remove, authFor, dockerAuthHeader };
