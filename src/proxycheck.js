'use strict';
/* Reverse proxy non reconnu (audit 2, point 1). Avec DOMAIN, si le proxy n'est pas dans TRUST_PROXY, Dockage voit tous les
   visiteurs avec l'adresse du proxy : un inconnu peut alors faire bloquer cette adresse (donc vous) par de mauvais mots
   de passe. On le détecte UNIQUEMENT lors d'une connexion réussie : l'adresse vue est alors celle de votre propre proxy.
   (Sur une simple visite, un intrus pourrait se faire passer pour un proxy et se faire recommander.) */
const { untrustedProxy } = require('./net');
const { record } = require('./store');

let seen = null;   // { ip, line, at } : dernier proxy non reconnu vu lors d'une connexion réussie (jusqu'au redémarrage)

function noteLogin(req) {
  const ip = untrustedProxy(req);
  if (!ip || seen?.ip === ip) return;
  seen = { ip, line: `TRUST_PROXY=${ip}`, at: Date.now() };
  console.log(`ATTENTION : reverse proxy non reconnu (${ip}). Tous les visiteurs semblent venir de lui : un inconnu peut le faire bloquer.\n`
    + `  Ajoutez dans .env la ligne ${seen.line} puis relancez Dockage (docker compose up -d).`);
  record('proxy non reconnu : ajoutez ' + seen.line + ' dans .env', '', ip, 'err');
}

const info = () => seen;

module.exports = { noteLogin, info };
