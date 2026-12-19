'use strict';
/* Sauvegarde automatique des réglages de Dockage : data/db.json (compte, double authentification, appareils, alertes,
   horaires, conteneurs « Auto », suivi des mises à jour) et data/log.json (journal), copiés dans data/sauvegardes/.
   - à chaque nouvelle version de Dockage, AVANT qu'elle relise et réécrive ses réglages (appelé tout au début de store.js) ;
   - une fois par jour si les réglages ont changé ;
   - à la demande (Réglages › Dockage).
   Les 7 plus récentes sont gardées. Mêmes protections que l'original : dossier 700, fichiers 600 (Dockage seul).
   Les copies ne sont jamais montrées ni téléchargeables depuis la page : on les remet en place sur le NAS. */
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const KEEP = 7, DAY = 86400e3;
const KINDS = ['nouvelle-version', 'quotidienne', 'manuelle'];
const NAME = /^(\d{4})-(\d\d)-(\d\d)_(\d\d)h(\d\d)(?:-(\d+))?-(nouvelle-version|quotidienne|manuelle)$/;
const FILES = ['db.json', 'log.json'];

// Empreinte du code de Dockage : elle change à chaque nouvelle version (docker compose build).
function codeOf(root = path.join(__dirname, '..')) {
  const h = crypto.createHash('sha256');
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else { h.update(path.relative(root, p)); h.update(fs.readFileSync(p)); }
  } };
  for (const d of ['src', 'public']) { try { walk(path.join(root, d)); } catch {} }
  try { h.update(fs.readFileSync(path.join(root, 'package.json'))); } catch {}
  return h.digest('hex');
}

function create({ data, keep = KEEP, codeId = codeOf, now = Date.now }) {
  const dir = path.join(data, 'sauvegardes'), stamp = path.join(dir, '.version');
  const read = f => { try { return fs.readFileSync(f); } catch { return null; } };

  function list() {
    let names = [];
    try { names = fs.readdirSync(dir); } catch {}
    return names.map(n => [n, NAME.exec(n)]).filter(([, m]) => m)
      .map(([name, m]) => ({ name, kind: m[7], at: new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]).getTime(), n: +(m[6] || 1),
        size: FILES.reduce((a, f) => { try { return a + fs.statSync(path.join(dir, name, f)).size; } catch { return a; } }, 0) }))
      .sort((a, b) => b.at - a.at || b.n - a.n)
      .map(({ n, ...x }) => x);
  }

  // Copie dans un dossier provisoire, puis renommage : jamais de sauvegarde à moitié écrite.
  function make(kind) {
    if (!KINDS.includes(kind)) throw new Error('sorte de sauvegarde inconnue');
    const db = read(path.join(data, 'db.json'));
    if (!db) return { ok: false, reason: 'rien' };
    const last = list()[0];
    if (last && db.equals(read(path.join(dir, last.name, 'db.json')) || Buffer.alloc(0))) return { ok: false, reason: 'identique' };
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const d = new Date(now()), p2 = x => String(x).padStart(2, '0');
    const base = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}h${p2(d.getMinutes())}`;
    let name = `${base}-${kind}`;
    for (let i = 2; fs.existsSync(path.join(dir, name)) || list().some(x => x.name === name); i++) name = `${base}-${i}-${kind}`;
    const tmp = path.join(dir, `.en-cours-${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(tmp, { mode: 0o700 });
    try {
      for (const f of FILES) { const c = f === 'db.json' ? db : read(path.join(data, f)); if (c) fs.writeFileSync(path.join(tmp, f), c, { mode: 0o600 }); }
      fs.renameSync(tmp, path.join(dir, name));
    } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
    // Les plus anciennes au-delà de 7 : seulement nos propres dossiers (nom reconnu), jamais autre chose.
    for (const old of list().slice(keep)) fs.rmSync(path.join(dir, old.name), { recursive: true, force: true });
    return { ok: true, name };
  }

  function daily() {
    const last = list()[0];
    if (last && now() - last.at < DAY) return { ok: false, reason: 'pas encore' };
    return make('quotidienne');
  }

  // Au démarrage, avant tout : nouvelle version → copie ; sinon, la copie du jour si elle manque.
  function atStart() {
    if (!read(path.join(data, 'db.json'))) return { ok: false, reason: 'rien' };
    const id = codeId(), before = String(read(stamp) || '');
    let r = { ok: false };
    if (id !== before) {
      r = make('nouvelle-version');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(stamp, id, { mode: 0o600 });
    } else r = daily();
    return r;
  }

  return { list, make, daily, atStart };
}

// Instance de Dockage (data/ de config.js), utilisée par store.js, main.js et la page Réglages.
let main = null;
const get = () => main ??= create({ data: require('./config').DATA });
function watch() { setInterval(() => { try { get().daily(); } catch (e) { console.error('sauvegarde :', e.message); } }, 3600e3).unref(); }

module.exports = { create, codeOf, get, watch, NAME };
