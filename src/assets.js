'use strict';
/* Fichiers de l'interface : lus et compressés une seule fois au démarrage, puis servis depuis la mémoire.
   L'ETag permet au navigateur de garder sa copie : un rechargement ne coûte qu'un « 304 Not Modified ». */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');
const { version: APP_VERSION } = require('../package.json');
const { RULES, fatal } = require('./util');

const ROOT = path.resolve(__dirname, '..');
const FILES = {
  '/': ['public/index.html', 'text/html'],
  '/style.css': ['public/style.css', 'text/css'],
  '/icon.svg': ['public/icon.svg', 'image/svg+xml'],
  '/theme.js': ['public/theme.js', 'text/javascript'],   // thème retenu, remis avant le premier affichage
  '/manifest.webmanifest': ['public/manifest.webmanifest', 'application/manifest+json'],
  '/qrcode.js': ['node_modules/qrcode-generator/dist/qrcode.js', 'text/javascript'],   // QR code de la double authentification
  '/vendor/codemirror.js': ['public/vendor/codemirror.js', 'text/javascript'],        // éditeur YAML / .env (lazy-load)
  '/vendor/xterm.js': ['node_modules/@xterm/xterm/lib/xterm.js', 'text/javascript'],  // console interactive (lazy-load)
  '/vendor/xterm-fit.js': ['node_modules/@xterm/addon-fit/lib/addon-fit.js', 'text/javascript'],
  '/vendor/xterm.css': ['node_modules/@xterm/xterm/css/xterm.css', 'text/css'],
  '/fonts/geist.woff2': ['node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2', 'font/woff2'],
  '/fonts/geist-mono.woff2': ['node_modules/@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2', 'font/woff2'],
};

/* L'interface est écrite en plusieurs fichiers (public/js/, lus dans l'ordre de leur numéro) mais servie en un seul,
   sans outil de construction. Elle reçoit en tête les règles du serveur : une seule définition des deux côtés. */
function bundle() {
  const dir = path.join(ROOT, 'public/js');
  const files = fs.readdirSync(dir)
    .filter(f => /^\d+-[\w-]+\.js$/.test(f))
    .sort((a, b) => (parseInt(a, 10) - parseInt(b, 10)) || a.localeCompare(b));
  const parts = files.map(f => fs.readFileSync(path.join(dir, f), 'utf8'));
  // Tous les fichiers partagent la même portée : deux « function x » se remplaceraient sans bruit. Mieux vaut ne pas démarrer.
  const seen = new Map();
  parts.forEach((src, i) => {
    for (const [, name] of src.matchAll(/^(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) {
      if (seen.has(name)) fatal(`public/js : « ${name} » est défini dans ${seen.get(name)} et dans ${files[i]}. Renommez l’un des deux.`);
      seen.set(name, files[i]);
    }
  });
  const rules = { username: RULES.username.source, usernameHelp: RULES.usernameHelp, passwordMin: RULES.passwordMin };
  return Buffer.from(`'use strict';\nconst APP_VERSION = ${JSON.stringify(APP_VERSION)};\nconst RULES = ${JSON.stringify(rules)};\n` + parts.join('\n'));
}

const assets = new Map([...Object.entries(FILES), ['/app.js', [bundle, 'text/javascript']]].map(([url, [file, type]]) => {
  const raw = typeof file === 'function' ? file() : fs.readFileSync(path.join(ROOT, file));
  const font = type.startsWith('font/');
  const a = {
    type: font ? type : type + '; charset=utf-8',
    cache: font ? 'public, max-age=604800, immutable' : 'no-cache',
    etag: '"' + crypto.createHash('sha256').update(raw).digest('base64url').slice(0, 22) + '"',
    raw, br: font ? null : zlib.brotliCompressSync(raw), gzip: font ? null : zlib.gzipSync(raw, { level: 9 }),
  };
  return [url, a];
}));

// Sert le fichier si l'URL en est un ; renvoie false sinon.
function serveAsset(req, res, url) {
  const a = assets.get(url);
  if (!a || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
  const headers = { 'Content-Type': a.type, 'Cache-Control': a.cache, ETag: a.etag, Vary: 'Accept-Encoding' };
  if (String(req.headers['if-none-match'] || '').split(/\s*,\s*/).includes(a.etag)) { res.writeHead(304, headers); res.end(); return true; }
  const accept = String(req.headers['accept-encoding'] || '');
  const [body, enc] = a.br && /\bbr\b/.test(accept) ? [a.br, 'br'] : a.gzip && /\bgzip\b/.test(accept) ? [a.gzip, 'gzip'] : [a.raw, null];
  res.writeHead(200, { ...headers, 'Content-Length': body.length, ...(enc && { 'Content-Encoding': enc }) });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

module.exports = { serveAsset };
