'use strict';
/* Fonds d'écran personnalisés (application + page de connexion) stockés dans data/.
   Validation stricte par signature d'octets (PNG, JPEG, WebP) : aucun SVG/HTML accepté. 10 Mo max. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA, db, save } = require('./store');

const MAX = 10 * 1024 * 1024;
const FILES = {
  app: path.join(DATA, 'fond-ecran'),
  login: path.join(DATA, 'fond-connexion'),
};

function metaMap() {
  if (!db.wallpapers || typeof db.wallpapers !== 'object' || Array.isArray(db.wallpapers)) {
    db.wallpapers = Object.create(null);
  }
  return db.wallpapers;
}

function fileOf(slot) {
  const f = FILES[slot];
  if (!f) throw Object.assign(new Error('Emplacement inconnu'), { status: 400 });
  return f;
}

function typeOf(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function decode(data) {
  if (typeof data !== 'string' || !data) return { error: 'Image manquante', status: 400 };
  if (data.length > Math.ceil(MAX / 3) * 4 + 4) return { error: 'Image trop lourde : 10 Mo au plus', status: 413 };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { error: 'Image illisible', status: 400 };
  const buf = Buffer.from(data, 'base64');
  if (buf.length > MAX) return { error: 'Image trop lourde : 10 Mo au plus', status: 413 };
  const type = typeOf(buf);
  if (!type) return { error: 'Format non pris en charge : choisissez une image JPEG, PNG ou WebP', status: 400 };
  return { type, buf };
}

function install(slot, { type, buf }) {
  const file = fileOf(slot);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, buf, { mode: 0o600 });
  fs.renameSync(tmp, file);
  const meta = { type, v: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16) };
  metaMap()[slot] = meta;
  save();
  return meta;
}

function remove(slot) {
  const file = fileOf(slot);
  fs.rmSync(file, { force: true });
  delete metaMap()[slot];
  save();
}

function current(slot) {
  const file = fileOf(slot);
  const m = metaMap()[slot];
  return m && m.type && m.v && fs.existsSync(file) ? { type: m.type, v: m.v } : null;
}

function serve(slot, req, res) {
  const m = current(slot);
  if (!m) { res.writeHead(404, { 'Cache-Control': 'no-store' }); res.end(); return; }
  const etag = `"${m.v}"`;
  const headers = {
    'Content-Type': m.type,
    'Cache-Control': slot === 'login' ? 'public, max-age=3600' : 'private, max-age=3600',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
  };
  if (String(req.headers['if-none-match'] || '').split(/\s*,\s*/).includes(etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const file = fileOf(slot);
  let size = 0;
  try { size = fs.statSync(file).size; } catch { res.writeHead(404, { 'Cache-Control': 'no-store' }); res.end(); return; }
  res.writeHead(200, { ...headers, 'Content-Length': size });
  if (req.method === 'HEAD') { res.end(); return; }
  const stream = fs.createReadStream(file);
  stream.on('error', () => { try { res.destroy(); } catch {} });
  stream.pipe(res);
}

module.exports = { MAX, typeOf, decode, install, remove, current, serve };
