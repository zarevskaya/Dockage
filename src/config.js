'use strict';
/* Configuration lue dans l'environnement (fichier .env). Toute valeur invalide arrête le démarrage avec un message clair :
   mieux vaut ne pas démarrer que démarrer avec une sécurité différente de celle voulue. */
const fs = require('fs'), os = require('os'), path = require('path');
const { fatal, words, cidrList, containerSubnets } = require('./util');
const { checkHosts, checkDomain, checkProxy, checkTime, checkInt, PROXY_ALL_WORDS, PROXY_NONE_WORDS } = require('./envcheck');

const env = process.env;
const ok = r => { if (r.error) fatal(r.error); return r.value; };

// DOMAIN=docker.mondomaine.fr : servi en HTTPS par un reverse proxy. Seul ce nom est accepté.
const DOMAIN = ok(checkDomain(env.DOMAIN));

/* Sans DOMAIN : noms acceptés en plus des adresses IP, de localhost et des noms locaux (protection contre le
   « DNS rebinding » : un site piégé qui ferait pointer son propre nom vers le NAS). */
const ALLOWED_HOSTS = ok(checkHosts(env.ALLOWED_HOSTS));

/* Proxys de confiance : seuls eux peuvent annoncer l'IP du visiteur (X-Forwarded-For) et le HTTPS.
   vide → avec DOMAIN : le serveur lui-même et le réseau Docker de Dockage (reconnus tout seuls) ; 1 → tous ; ou des plages. */
const proxySetting = ok(checkProxy(env.TRUST_PROXY));
const PROXY_ALL = PROXY_ALL_WORDS.includes(proxySetting);
const PROXY_NONE = PROXY_NONE_WORDS.includes(proxySetting);
const PROXY_AUTO = ['127.0.0.0/8', '::1',
  ...containerSubnets(os.networkInterfaces(), fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv'))];
const proxyRanges = PROXY_ALL || PROXY_NONE ? [] : proxySetting ? words(proxySetting) : DOMAIN ? PROXY_AUTO : [];
let PROXIES = null;
try { PROXIES = proxyRanges.length ? cidrList(proxyRanges, 'TRUST_PROXY') : null; } catch (e) { fatal(e.message); }

// Docker : prise (socket) montée dans le conteneur.
const DOCKER_SOCKET = env.DOCKER_SOCKET || '/var/run/docker.sock';

// Recherche des mises à jour toutes les CHECK_HOURS heures ; mises à jour automatiques chaque nuit à AUTO_UPDATE_TIME.
const CHECK_HOURS = ok(checkInt(env.CHECK_HOURS || '6', 'CHECK_HOURS', 1, 168));
const AUTO_UPDATE_TIME = ok(checkTime(env.AUTO_UPDATE_TIME || '04:00', 'AUTO_UPDATE_TIME'));
/* Délai de prudence des mises à jour automatiques, en jours (0 = aucun) : une nouvelle version n'est installée la nuit
   qu'après ce délai, compté depuis que Dockage l'a vue. Une image piégée est en général repérée et retirée avant. */
const AUTO_UPDATE_DELAY = ok(checkInt(env.AUTO_UPDATE_DELAY || '2', 'AUTO_UPDATE_DELAY', 0, 30));
// Disques : alerte au-delà de ce pourcentage ; dossier des disques sur le NAS (seulement pour l'affichage).
const DISK_ALERT = ok(checkInt(env.DISK_ALERT || '90', 'DISK_ALERT', 50, 99));
const DISKS_PATH = /^\/[A-Za-z0-9._\/-]{0,200}$/.test(env.DISKS_PATH || '') ? env.DISKS_PATH.replace(/\/+$/, '') || '/' : '/srv';

// Stacks Docker Compose : répertoires racines autorisés (séparés par « , » ou « : »), montés 1:1 dans le conteneur.
function parseStacksDirs(raw) {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,:]+/) : [];
  const out = [];
  for (const part of list) {
    if (typeof part !== 'string') continue;
    const p = part.trim().replace(/\/+$/, '');
    if (!p || !p.startsWith('/') || p.includes('\0') || p.split('/').includes('..') || p === '/') continue;
    if (!out.includes(p)) out.push(p);
  }
  return out.slice(0, 16);
}
const STACKS_DIRS = parseStacksDirs(env.STACKS_DIRS || '');

/* Clé de chiffrement des secrets des alertes (jeton Gotify, mot de passe d'e-mail), comme MASTER_KEY dans CometSSH.
   Facultative : sans elle, les alertes marchent mais aucun secret ne peut être enregistré. Gardée dans .env, à part du
   dossier data : une copie de data seule ne révèle pas ces secrets. Générée par : openssl rand -hex 32 */
const SECRET_KEY = env.SECRET_KEY || '';
if (SECRET_KEY && SECRET_KEY.length < 32) fatal('SECRET_KEY trop courte (32 caractères minimum). Pour en créer une : openssl rand -hex 32');

// Dossier des données (compte, réglages, journal). DATA_DIR ne sert qu'aux tests.
const DATA = path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data'));

module.exports = { SECRET_KEY, AUTO_UPDATE_DELAY, DISK_ALERT, DISKS_PATH, STACKS_DIRS, parseStacksDirs, ALLOWED_HOSTS, DOMAIN, PROXY_ALL, PROXIES, DOCKER_SOCKET, CHECK_HOURS, AUTO_UPDATE_TIME, DATA };
