'use strict';
/* Règles des réglages du fichier .env. Chaque fonction renvoie { value } ou { error }. */
const { words, cidrList } = require('./util');

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}(:\d{1,5})?$/;

// DOMAIN : « https://docker.mondomaine.fr/ » est ramené à « docker.mondomaine.fr ».
function checkDomain(raw) {
  const value = String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (value && !DOMAIN_RE.test(value)) return { value, error: `DOMAIN invalide : « ${String(raw).trim()} ». Attendu : un nom comme docker.mondomaine.fr` };
  return { value };
}

// ALLOWED_HOSTS : noms supplémentaires acceptés sans DOMAIN (séparés par des virgules ou des espaces), sans http:// ni port.
const HOST_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
function checkHosts(raw) {
  const value = String(raw || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  const bad = value.find(h => !HOST_RE.test(h));
  if (bad) return { value, error: `ALLOWED_HOSTS invalide : « ${bad} ». Attendu : des noms comme nas.mondomaine.fr, séparés par des virgules (sans http:// ni port)` };
  return { value };
}

// TRUST_PROXY : vide, 1/0 (et synonymes), ou des adresses et plages.
const PROXY_ALL_WORDS = ['1', 'true', 'yes', 'oui'], PROXY_NONE_WORDS = ['0', 'false', 'no', 'non'];
function checkProxy(raw) {
  const value = String(raw || '').trim().toLowerCase();
  if (!value || PROXY_ALL_WORDS.includes(value) || PROXY_NONE_WORDS.includes(value)) return { value };
  try { cidrList(words(value), 'TRUST_PROXY'); } catch (e) { return { value, error: e.message }; }
  return { value };
}

// Heure « 04:00 » ou « 4h30 » → { h, m }.
function checkTime(raw, label) {
  const s = String(raw || '').trim().toLowerCase();
  const m = /^(\d{1,2})(?:[:h](\d{2})?)?$/.exec(s);
  if (!m || +m[1] > 23 || +(m[2] || 0) > 59) return { error: `${label} invalide : « ${s} ». Attendu : une heure comme 04:00` };
  return { value: { h: +m[1], m: +(m[2] || 0) } };
}

// Nombre entier entre min et max.
function checkInt(raw, label, min, max) {
  const s = String(raw ?? '').trim();
  if (!/^\d+$/.test(s) || +s < min || +s > max) return { error: `${label} invalide : « ${s} ». Attendu : un nombre entre ${min} et ${max}` };
  return { value: +s };
}

module.exports = { checkHosts, checkDomain, checkProxy, checkTime, checkInt, PROXY_ALL_WORDS, PROXY_NONE_WORDS };
