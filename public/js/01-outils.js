/* Outils communs : création d'éléments (sans innerHTML : les noms et journaux viennent des conteneurs, on ne les
   interprète jamais comme du HTML), appels à l'API, formats, notifications, confirmations. */

// h('div.classe#nom', { onclick, ... }, enfants…) → élément (« #nom » donne son id à l'élément)
function h(tag, attrs, ...kids) {
  const [head, id] = tag.split('#');
  const [name, ...cls] = head.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  if (id) el.id = id;
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className += (el.className ? ' ' : '') + v;
    else if (k === 'style') el.style.cssText = v;
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}
function add(el, kids) {
  for (const k of kids.flat(Infinity)) if (k !== null && k !== undefined && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
const SVGNS = 'http://www.w3.org/2000/svg';
function icon(name, cls = '') {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('class', ('i ' + cls).trim());
  s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS(SVGNS, 'use');
  u.setAttribute('href', '#i-' + name);
  s.append(u);
  return s;
}
const $ = (sel, root = document) => root.querySelector(sel);
const clear = el => { el.replaceChildren(); return el; };
// Vide puis remplit un élément. Les valeurs vides (null, undefined, false) sont ignorées : ajoutées telles quelles,
// le navigateur écrirait « null » à l'écran.
const fill = (el, ...kids) => add(clear(el), kids);

// Cible un serveur distant (?node=...) ou l'agrégation multi-serveurs (?node=all) sur les routes Docker.
function nodeUrl(url, explicitNode) {
  const node = explicitNode !== undefined ? explicitNode : (typeof S !== 'undefined' ? S.node : null);
  if (!node || node === 'local') return url;
  if (!/^\/api\/(overview|stats|host|disks|containers\/|stacks(\/|$)|networks(\/|$)|volumes(\/|$)|updates\/|jobs|images(\/|$)|cve(\/|$))/.test(url)) return url;
  return url + (url.includes('?') ? '&' : '?') + 'node=' + encodeURIComponent(node);
}

// Charge un script ou stylesheet local à la demande (lazy-load, respecte CSP script-src 'self').
const VENDOR_LOADED = new Map();
function loadScriptOnce(src) {
  if (VENDOR_LOADED.has(src)) return VENDOR_LOADED.get(src);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => { VENDOR_LOADED.delete(src); reject(new Error(`Impossible de charger ${src}`)); };
    document.head.append(s);
  });
  VENDOR_LOADED.set(src, p);
  return p;
}
function loadCssOnce(href) {
  if (VENDOR_LOADED.has(href)) return VENDOR_LOADED.get(href);
  const p = new Promise(resolve => {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    l.onload = () => resolve();
    l.onerror = () => { VENDOR_LOADED.delete(href); resolve(); };
    document.head.append(l);
  });
  VENDOR_LOADED.set(href, p);
  return p;
}
const SENSITIVE_ENV_RE = /(PASS|PASSWORD|TOKEN|SECRET|KEY|AUTH|WEBHOOK|DSN|PRIVATE|CREDENTIAL)/i;
function maskSensitiveEnvText(text) {
  return String(text || '').split('\n').map(line => {
    const m = /^(\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*)(.+)$/.exec(line);
    if (!m || !SENSITIVE_ENV_RE.test(m[2])) return line;
    return `${m[1]}••••••••`;
  }).join('\n');
}

// Appel à l'API. Une session expirée renvoie à l'écran de connexion.
async function api(method, url, body, opts) {
  const target = nodeUrl(url, opts?.node);
  const res = await fetch(target, {
    method, credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (res.status === 401 && !url.startsWith('/api/login') && !url.startsWith('/api/setup') && !url.startsWith('/api/password')) { showAuth(); throw new Error('Session terminée'); }
  if (!res.ok) throw Object.assign(new Error(data.error || `Erreur ${res.status}`), { status: res.status, data });
  return data;
}

// Bouton occupé pendant une action asynchrone.
async function busy(btn, fn) {
  if (!btn) return fn();
  btn.classList.add('busy'); btn.disabled = true;
  try { return await fn(); } finally { btn.classList.remove('busy'); btn.disabled = false; }
}

/* ---------- Formats ---------- */
function bytes(n, d = 1) {
  if (!n && n !== 0) return '—';
  const u = ['o', 'Ko', 'Mo', 'Go', 'To']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i && n < 100 ? d : 0).replace('.', ',')} ${u[i]}`;
}
const pct = n => n === null || n === undefined ? '—' : `${n < 10 ? n.toFixed(1).replace('.', ',') : Math.round(n)} %`;
function ago(t) {
  if (!t) return 'jamais';
  const s = Math.round((Date.now() - (typeof t === 'number' && t < 1e12 ? t * 1000 : new Date(t).getTime())) / 1000);
  if (s < 45) return 'à l’instant';
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  const j = Math.round(s / 86400);
  return j === 1 ? 'hier' : `il y a ${j} jours`;
}
const dateTime = t => new Date(t).toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const timeOnly = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
/* Processeur : Docker compte 100 % par cœur (8 cœurs = 800 % au maximum). On affiche la part du processeur entier,
   de 0 à 100 %, comme le Gestionnaire des tâches. */
const cpuCores = () => S.overview?.host?.cpus || 1;
const cpuShare = (v, cores) => v === null || v === undefined ? v : v / (cores || cpuCores());
const pctCpu = (v, cores) => pct(cpuShare(v, cores));
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

// Avancement d'un job de mise à jour (0..100 %), avec repli sur les étapes textuelles pour les anciens agents.
function jobPct(j) {
  if (!j) return 0;
  if (j.state === 'ok') return 100;
  if (j.state === 'queued') return 0;
  if (Number.isFinite(j.progress)) return Math.max(0, Math.min(100, Math.round(j.progress)));
  const last = j.steps?.at(-1)?.text || '';
  if (/Suppression|Rebranchement/i.test(last)) return 96;
  if (/Démarrage/i.test(last)) return 86;
  if (/Création/i.test(last)) return 78;
  if (/Arrêt/i.test(last)) return 70;
  if (/Extracting/i.test(last)) return 52;
  if (/Downloading|Téléchargement/i.test(last)) return 28;
  return 10;
}
function jobPhase(j) {
  if (!j) return '';
  if (j.phase) return j.phase;
  if (j.state === 'queued') return 'En attente…';
  return j.steps?.at(-1)?.text || 'Mise à jour en cours…';
}
function progressBar(p, cls = '', pfx = null) {
  const v = Math.max(0, Math.min(100, Math.round(Number(p) || 0)));
  const active = (v > 0 && v < 100) || !!pfx;
  const parts = ['pbar', ...String(cls || '').trim().split(/[\s.]+/).filter(Boolean), ...(active ? ['active'] : [])];
  return h('div.' + parts.join('.'), {
    role: 'progressbar',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-valuenow': String(v),
    ...(pfx ? { 'data-pfx': pfx } : {}),
  }, h('i', { style: `width:${v}%` }));
}
// Met à jour une barre de progression en place (sans détruire le DOM → transition CSS fluide et zéro clignotement).
function updateProgressBar(el, p, cls = null) {
  if (!el) return;
  const v = Math.max(0, Math.min(100, Math.round(Number(p) || 0)));
  const active = (v > 0 && v < 100) || !!el.getAttribute?.('data-pfx');
  el.setAttribute?.('aria-valuenow', String(v));
  el.classList?.toggle?.('active', active);
  if (cls !== null) {
    const tokens = new Set(String(cls || '').trim().split(/[\s.]+/).filter(Boolean));
    for (const c of ['ok', 'warn', 'indeterminate', 'lg']) el.classList?.toggle?.(c, tokens.has(c));
  }
  const bar = el.querySelector?.('i') || el.firstChild;
  if (bar?.style) bar.style.width = `${v}%`;
}
let cveHighPct = 0;
function cvePctMonotonic(cur) {
  if (!cur?.running) { cveHighPct = 0; return { done: 0, tot: 1, pctVal: 0 }; }
  const tot = Math.max(1, cur.batchTotal || ((cur.batchDone || 0) + (cur.queued || 0) + 1));
  const done = Math.min(tot, cur.batchDone || 0);
  const raw = Math.max(5, Math.min(99, Math.round(((done + 0.35) / tot) * 100)));
  cveHighPct = Math.max(cveHighPct, raw);
  return { done, tot, pctVal: cveHighPct };
}

/* ---------- Notifications ---------- */
function toast(text, kind = 'info', ms = 4500) {
  const t = h('div.toast.' + kind, icon(kind === 'ok' ? 'check' : kind === 'err' ? 'alert' : 'sparkles'), h('div', text));
  $('#toasts').append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
}

/* ---------- Confirmation ---------- */
function confirmBox({ title, text, ok = 'Confirmer', danger = false }) {
  return new Promise(resolve => {
    const done = v => { m.remove(); document.removeEventListener('keydown', key); resolve(v); };
    const key = e => { if (e.key === 'Escape') done(false); };
    const yes = h('button.btn' + (danger ? '.danger' : '.primary'), { onclick: () => done(true) }, ok);
    const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) done(false); } },
      h('div.box.glass', h('h3', title), h('p', text), h('div.acts', h('button.btn.ghost', { onclick: () => done(false) }, 'Annuler'), yes)));
    document.body.append(m);
    document.addEventListener('keydown', key);
    yes.focus();
  });
}

/* ---------- Petits graphiques (courbes SVG) ---------- */
function sparkline(values, { max, height = 24, fill = true, id = 'g' + Math.random().toString(36).slice(2) } = {}) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', `0 0 100 ${height}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  const v = values.filter(x => x !== null && x !== undefined);
  if (v.length < 2) return svg;
  const top = Math.max(max ?? 0, ...v) || 1;
  const pts = v.map((y, i) => [(i / (v.length - 1)) * 100, height - 1.5 - (y / top) * (height - 3)]);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(2) + ' ' + p[1].toFixed(2)).join(' ');
  svg.innerHTML = `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="sv" stop-color="#8b7bff" stop-opacity=".35"/><stop offset="1" class="sc" stop-color="#2fd4f0" stop-opacity="0"/></linearGradient>`
    + `<linearGradient id="${id}s" x1="0" y1="0" x2="1" y2="0"><stop offset="0" class="sv" stop-color="#8b7bff"/><stop offset="1" class="sc" stop-color="#2fd4f0"/></linearGradient></defs>`
    + (fill ? `<path d="${line} L100 ${height} L0 ${height} Z" fill="url(#${id})"/>` : '')
    + `<path d="${line}" fill="none" stroke="url(#${id}s)" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
  return svg;
}

/* ---------- Apparence (Réglages › Apparence ; voir src/ui.js et public/theme.js) ---------- */
const UI_THEMES = [['auto', 'Du thème (auto)', 'var(--v)', 'var(--c)'], ['violet', 'Violet', '#8b7bff', '#2fd4f0'], ['ocean', 'Bleu ciel', '#3b82f6', '#22d3ee'], ['emerald', 'Émeraude', '#3fa37c', '#8fd9c4'],
  ['cyan', 'Turquoise', '#06b6d4', '#67e8f9'], ['indigo', 'Indigo', '#6366f1', '#a5b4fc'], ['amber', 'Ambre', '#e8962e', '#f5cf6b'],
  ['rose', 'Corail', '#f43f5e', '#fb923c'], ['slate', 'Graphite', '#9aa1ad', '#d6d9df']];
const UI_THEME_ALIASES = { foret: 'emerald', ambre: 'amber', graphite: 'slate' };
const normUiTheme = v => (typeof v === 'string' && Object.hasOwn(UI_THEME_ALIASES, v)) ? UI_THEME_ALIASES[v] : v;
const UI_SILENT_ANIMS = ['aucune', 'halo', 'aurore'];
// Animations de fond : clé, nom, description (socle commun aux 3 applications).
const UI_ANIMS = [['aucune', 'Aucune', 'Fond fixe, sans mouvement.'], ['halo', 'Halo', 'Les reflets d’origine, qui respirent doucement.'],
  ['aurore', 'Aurore', 'De grandes nappes de couleur qui dérivent lentement.'], ['vagues', 'Vagues', 'Des bandes de lumière qui glissent en biais.'],
  ['grille', 'Grille', 'La grille du fond qui défile doucement.'], ['particules', 'Particules', 'Des points qui dérivent et se relient, comme des machines connectées.'],
  ['ciel', 'Ciel étoilé', 'Étoiles qui scintillent et étoiles filantes.'], ['lucioles', 'Lucioles', 'De petites lumières qui montent et clignotent doucement.'],
  ['pluie', 'Pluie de caractères', 'Des colonnes de caractères qui tombent, façon terminal.'],
  ['prisme', 'Prisme', 'Faisceaux lumineux doux qui glissent en diagonale.'], ['neige', 'Neige', 'Flocons légers qui dérivent doucement.']];
// Thèmes visuels (Sombre + déclinaison Claire) : [id, label, desc, darkBg, darkCard, darkAcc, lightBg, lightCard, lightAcc]
const UI_BGS = [
  ['graphite', 'Graphite', 'Ardoise équilibrée d’origine.', '#08080c', '#12121b', '#8b7bff', '#f5f5f9', '#ffffff', '#5a48d8'],
  ['noir', 'OLED Noir pur', 'Contraste maximal.', '#000000', '#0b0b0c', '#8b7bff', '#ffffff', '#fafafa', '#5a48d8'],
  ['nuit', 'Nuit polaire', 'Bleu nocturne profond.', '#070b14', '#101829', '#3b82f6', '#edf2f9', '#ffffff', '#1d4ed8'],
  ['moka', 'Moka Café', 'Brun chaud & crème.', '#140f0c', '#251c17', '#d4915e', '#f6f0e9', '#fffbf6', '#9a5828'],
  ['catppuccin', 'Catppuccin', 'Mocha sombre / Latte clair.', '#181825', '#262738', '#cba6f7', '#eff1f5', '#ffffff', '#8839ef'],
  ['gruvbox', 'Gruvbox', 'Terreux & ambré.', '#1d2021', '#32302f', '#fabd2f', '#fbf1c7', '#fdf6d7', '#b57614'],
  ['nord', 'Nord', 'Arctique & glacier.', '#242933', '#353c4a', '#88c0d0', '#eceff4', '#f8fafc', '#4c6d96'],
  ['tokyo', 'Tokyo Night', 'Néon nocturne / Jour.', '#16161e', '#222436', '#7aa2f7', '#e1e2e7', '#f4f5f9', '#2e7de9'],
  ['dracula', 'Dracula', 'Violet & magenta.', '#21222c', '#313444', '#bd93f9', '#f6f5fa', '#ffffff', '#7c3aed'],
  ['rose-pine', 'Rosé Pine', 'Velours & aube rosée.', '#15131f', '#26233a', '#ebbcba', '#faf4ed', '#fffaf3', '#b4637a'],
  ['forest', 'Everforest', 'Vert forêt organique.', '#1a2023', '#2b3438', '#a7c080', '#fdf6e3', '#fffbf0', '#6e9438'],
];
// Effets de la barre de progression des mises à jour.
const UI_PROGRESS = [['aucun', 'Sobre', 'Dégradé simple aux couleurs du thème, sans animation.'],
  ['shimmer', 'Reflet glissant', 'Un éclat lumineux doux qui parcourt la barre.'],
  ['pulse', 'Pointe lumineuse', 'Une lueur qui respire au bout de la progression.'],
  ['rayures', 'Rayures animées', 'Fines bandes obliques qui avancent en continu.'],
  ['flux', 'Dégradé fluide', 'Les couleurs du thème qui ondulent doucement.'],
  ['neon', 'Reflet + pointe', 'Reflet glissant et pointe lumineuse combinés.']];
const UI_DENSITIES = [['comfortable', 'Confort'], ['compact', 'Compact']];
const UI_SURFACES = [
  ['default', 'Neutre', '#0f172a'], ['accent', 'Assortie accent', 'var(--v)'], ['navy', 'Bleu nuit', '#0c2340'],
  ['indigo', 'Indigo', '#1e1b4b'], ['emerald', 'Émeraude', '#06332a'], ['amber', 'Ambre chaud', '#35220a'],
  ['rose', 'Bordeaux', '#381220'], ['carbon', 'Carbone', '#09090b'],
];
const UI_BG_PRESETS = [
  ['none', 'Uni', 'none', ''],
  ['aurora', 'Aurore', 'radial-gradient(ellipse at 25% 0%,rgba(var(--amb-rgb),.32),transparent 70%),radial-gradient(ellipse at 85% 20%,rgba(var(--amb2-rgb),.22),transparent 70%)', ''],
  ['mesh', 'Halo', 'radial-gradient(circle at 20% 20%,rgba(var(--amb-rgb),.30),transparent 55%),radial-gradient(circle at 80% 80%,rgba(var(--amb2-rgb),.24),transparent 55%)', ''],
  ['sunset', 'Crépuscule', 'radial-gradient(circle at 20% 15%,rgba(251,146,60,.45),transparent 60%),radial-gradient(circle at 82% 30%,rgba(244,63,94,.4),transparent 60%),radial-gradient(circle at 50% 95%,rgba(99,102,241,.35),transparent 65%)', ''],
  ['ocean', 'Abysse', 'radial-gradient(circle at 18% 20%,rgba(6,182,212,.45),transparent 60%),radial-gradient(circle at 82% 80%,rgba(16,185,129,.35),transparent 60%),radial-gradient(circle at 50% 50%,rgba(37,99,235,.35),transparent 65%)', ''],
  ['forest', 'Forêt', 'radial-gradient(circle at 25% 15%,rgba(16,185,129,.42),transparent 62%),radial-gradient(circle at 80% 85%,rgba(132,204,22,.28),transparent 60%)', ''],
  ['cosmos', 'Cosmos', 'radial-gradient(1.5px 1.5px at 30% 35%,rgba(var(--fg-rgb),.75),transparent),radial-gradient(1.2px 1.2px at 72% 28%,rgba(var(--fg-rgb),.65),transparent),radial-gradient(circle at 25% 20%,rgba(139,92,246,.48),transparent 60%),radial-gradient(circle at 80% 85%,rgba(56,189,248,.35),transparent 60%)', ''],
  ['grid', 'Trame', 'linear-gradient(to right,rgba(148,163,184,.25) 1px,transparent 1px),linear-gradient(to bottom,rgba(148,163,184,.25) 1px,transparent 1px)', '12px 12px'],
  ['dots', 'Points', 'radial-gradient(rgba(148,163,184,.4) 1px,transparent 1px),radial-gradient(ellipse at 50% 0%,rgba(var(--amb-rgb),.28),transparent 70%)', '10px 10px,100% 100%'],
];
const UI_ITEM_COLORS = [
  ['accent', 'Assortie à l’accent', 'var(--v)'], ['amber', 'Ambre', '#fbbf24'], ['sky', 'Bleu', '#38bdf8'],
  ['violet', 'Violet', '#a78bfa'], ['emerald', 'Émeraude', '#34d399'], ['cyan', 'Turquoise', '#22d3ee'],
  ['rose', 'Corail', '#fb7185'], ['slate', 'Ardoise', '#94a3b8'],
];
const UI_VIEWS = [['tableau', 'Tableau'], ['cartes', 'Grille / Cartes']];

// Préférence d'animations sur cet appareil ('auto' = suivre prefers-reduced-motion, 'always' = toujours animer).
const uiMotionAlways = () => { try { return localStorage.getItem('dockage.motion') === 'always'; } catch { return false; } };
function setUiMotion(mode) {
  const always = mode === 'always';
  try { localStorage.setItem('dockage.motion', always ? 'always' : 'auto'); } catch {}
  const root = document.documentElement;
  if (root) {
    if (always) root.dataset.motion = 'always';
    else delete root.dataset.motion;
  }
  applyUi(UI.now);
}

const brandName = () => UI.now.appName || 'Dockage';
const brandSub = fallback => UI.now.subtitle || fallback;
const wpUrl = (slot, v) => `${slot === 'login' ? '/api/ui/login-wallpaper' : '/api/ui/wallpaper'}${v ? `?v=${encodeURIComponent(v)}` : ''}`;

// screen : écran affiché ('app' ou 'login') ; la page de connexion a ses propres réglages (animation, accent, fond, halos).
const UI = {
  now: {
    theme: 'auto', mode: 'dark', bg: 'graphite', surface: 'default', bgPreset: 'none', itemColor: 'accent',
    density: 'comfortable', defaultView: 'tableau', glass: null, anim: 'aucune', uiGlow: true,
    wpDim: 35, wpBlur: 4, hasWallpaper: false, wallpaperV: '',
    loginAnim: 'meme', loginTheme: 'meme', loginBgPreset: 'meme', loginGlow: true, loginGlass: null,
    loginWpDim: 35, loginWpBlur: 4, hasLoginWallpaper: false, loginWallpaperV: '',
    appName: '', subtitle: '', progress: 'aucun', antiCoilWhine: false,
  },
  media: null,
  screen: 'app',
};

function syncPresetBackdrop(preset) {
  const existing = $('#bgpreset');
  if (!preset || preset === 'none') { existing?.remove(); return; }
  const el = existing || h('div#bgpreset', { 'aria-hidden': 'true' });
  el.dataset.preset = preset;
  if (!existing && document.body) document.body.prepend?.(el) ?? document.body.append(el);
}

function syncWallpaperBackdrop(login) {
  const has = login ? UI.now.hasLoginWallpaper : UI.now.hasWallpaper;
  const ver = login ? UI.now.loginWallpaperV : UI.now.wallpaperV;
  const dim = login ? UI.now.loginWpDim : UI.now.wpDim;
  const blur = UI.now.antiCoilWhine ? 0 : (login ? UI.now.loginWpBlur : UI.now.wpBlur);
  const existing = $('#bgwp');
  if (!has) { existing?.remove(); return; }
  const wrap = existing || h('div#bgwp', { 'aria-hidden': 'true' }, h('div.bgwp-img'), h('div.bgwp-dim'));
  if (!existing && document.body) document.body.prepend?.(wrap) ?? document.body.append(wrap);
  const img = wrap.querySelector?.('.bgwp-img');
  const veil = wrap.querySelector?.('.bgwp-dim');
  if (img) {
    img.style.backgroundImage = `url("${wpUrl(login ? 'login' : 'app', ver)}")`;
    img.style.filter = blur ? `blur(${blur}px)` : '';
    img.style.transform = blur ? `scale(${(1 + blur * 0.008).toFixed(3)})` : '';
  }
  if (veil) veil.style.opacity = String(dim / 100);
}

function syncBrandText() {
  const n = brandName();
  const bn = $('#brand-name'); if (bn) bn.textContent = n;
  const bs = $('#brand-sub'); if (bs) bs.textContent = brandSub('Gestion des conteneurs');
  const mb = $('#mobile-brand-name'); if (mb) mb.textContent = n;
  const ln = $('#login-brand-name'); if (ln) ln.textContent = n;
  const ls = $('#login-brand-sub'); if (ls) ls.textContent = brandSub('Vos conteneurs, à jour, sans effort.');
  if (typeof S !== 'undefined' && S.page && typeof PAGES !== 'undefined' && PAGES[S.page]) {
    document.title = `${PAGES[S.page].title} · ${n}`;
  } else if (UI.screen === 'login') {
    document.title = n;
  }
}

// Applique le thème et le mode (« auto » : celui de l'appareil, suivi en direct), et le retient pour le prochain chargement.
function applyUi(ui) {
  if (!ui) return;
  const intIn = (v, min, max, def) => Number.isInteger(v) && v >= min && v <= max ? v : def;
  const normT = normUiTheme(ui.theme);
  const normLT = ui.loginTheme === 'meme' ? 'meme' : normUiTheme(ui.loginTheme);
  UI.now = {
    theme: normT === 'auto' || UI_THEMES.some(t => t[0] === normT) ? normT : 'auto',
    mode: ['dark', 'light', 'auto'].includes(ui.mode) ? ui.mode : 'dark',
    bg: UI_BGS.some(b => b[0] === ui.bg) ? ui.bg : 'graphite',
    surface: UI_SURFACES.some(s => s[0] === ui.surface) ? ui.surface : 'default',
    bgPreset: UI_BG_PRESETS.some(p => p[0] === ui.bgPreset) ? ui.bgPreset : 'none',
    itemColor: UI_ITEM_COLORS.some(c => c[0] === ui.itemColor) ? ui.itemColor : 'accent',
    density: ['comfortable', 'compact'].includes(ui.density) ? ui.density : 'comfortable',
    defaultView: UI_VIEWS.some(v => v[0] === ui.defaultView) ? ui.defaultView : 'tableau',
    glass: Number.isInteger(ui.glass) && ui.glass >= 0 && ui.glass <= 100 ? ui.glass : null,
    anim: UI_ANIMS.some(a => a[0] === ui.anim) ? ui.anim : 'aucune',
    uiGlow: ui.uiGlow !== false,
    wpDim: intIn(ui.wpDim, 0, 80, 35),
    wpBlur: intIn(ui.wpBlur, 0, 24, 4),
    hasWallpaper: !!ui.hasWallpaper,
    wallpaperV: typeof ui.wallpaperV === 'string' ? ui.wallpaperV : '',
    loginAnim: UI_ANIMS.some(a => a[0] === ui.loginAnim) ? ui.loginAnim : 'meme',
    loginTheme: UI_THEMES.some(t => t[0] === normLT) ? normLT : 'meme',
    loginBgPreset: UI_BG_PRESETS.some(p => p[0] === ui.loginBgPreset) ? ui.loginBgPreset : 'meme',
    loginGlow: ui.loginGlow !== false,
    loginGlass: Number.isInteger(ui.loginGlass) && ui.loginGlass >= 0 && ui.loginGlass <= 100 ? ui.loginGlass : null,
    loginWpDim: intIn(ui.loginWpDim, 0, 80, 35),
    loginWpBlur: intIn(ui.loginWpBlur, 0, 24, 4),
    hasLoginWallpaper: !!ui.hasLoginWallpaper,
    loginWallpaperV: typeof ui.loginWallpaperV === 'string' ? ui.loginWallpaperV : '',
    appName: typeof ui.appName === 'string' ? ui.appName.trim().slice(0, 48) : '',
    subtitle: typeof ui.subtitle === 'string' ? ui.subtitle.trim().slice(0, 64) : '',
    progress: UI_PROGRESS.some(p => p[0] === ui.progress) ? ui.progress : 'aucun',
    antiCoilWhine: ui.antiCoilWhine === true,
  };
  try { localStorage.setItem('dockage.ui', JSON.stringify(UI.now)); } catch {}
  const root = document.documentElement; if (!root) return;
  const login = UI.screen === 'login';
  const acw = UI.now.antiCoilWhine;
  root.dataset.accent = login && UI.now.loginTheme !== 'meme' ? UI.now.loginTheme : UI.now.theme;
  root.dataset.bg = UI.now.bg;
  root.dataset.surface = UI.now.surface;
  const effBgPreset = login && UI.now.loginBgPreset !== 'meme' ? UI.now.loginBgPreset : UI.now.bgPreset;
  root.dataset.bgPreset = effBgPreset;
  root.dataset.itemColor = UI.now.itemColor;
  root.dataset.density = UI.now.density;
  root.dataset.progress = acw ? 'aucun' : UI.now.progress;
  const rawAnim = login && UI.now.loginAnim !== 'meme' ? UI.now.loginAnim : UI.now.anim;
  const anim = acw && !UI_SILENT_ANIMS.includes(rawAnim) ? 'aucune' : rawAnim;
  root.dataset.anim = anim;
  root.dataset.glow = login && !UI.now.loginGlow ? 'off' : 'on';
  root.dataset.uiGlow = UI.now.uiGlow ? 'on' : 'off';
  if (acw) root.dataset.antiCoilWhine = 'on'; else delete root.dataset.antiCoilWhine;
  if (uiMotionAlways() && !acw) root.dataset.motion = 'always'; else delete root.dataset.motion;
  if (UI.now.glass === null) root.style?.removeProperty('--glass-a'); else root.style?.setProperty('--glass-a', String(UI.now.glass / 100));
  if (UI.now.loginGlass === null) { delete root.dataset.loginGlass; root.style?.removeProperty('--login-glass-a'); }
  else { root.dataset.loginGlass = '1'; root.style?.setProperty('--login-glass-a', String(UI.now.loginGlass / 100)); }
  if (!UI.media && window.matchMedia) { UI.media = window.matchMedia('(prefers-color-scheme: light)'); UI.media.addEventListener?.('change', () => applyUi(UI.now)); }
  const light = UI.now.mode === 'light' || (UI.now.mode === 'auto' && !!UI.media?.matches);
  root.dataset.mode = light ? 'light' : 'dark';
  const modeBtn = $('#side-mode');
  if (modeBtn) {
    const lbl = light ? 'Passer en mode sombre' : 'Passer en mode clair';
    modeBtn.title = lbl;
    modeBtn.setAttribute('aria-label', lbl);
    fill(modeBtn, icon(light ? 'moon' : 'sun'));
  }
  syncPresetBackdrop(effBgPreset);
  syncWallpaperBackdrop(login);
  bgFx(anim, light);
  syncBrandText();
  const bgObj = UI_BGS.find(b => b[0] === UI.now.bg) || UI_BGS[0];
  document.querySelector?.('meta[name="theme-color"]')?.setAttribute('content', light ? bgObj[6] : bgObj[3]);
  document.querySelector?.('meta[name="color-scheme"]')?.setAttribute('content', light ? 'light' : 'dark');
}
/* Animations dessinées en fond (#bgfx) : particules, et celles reprises de CometSSH (ciel étoilé, lucioles, pluie de
   caractères). Une scène = fonction (largeur, hauteur, clair) → draw(g, t, dt, couleurs). Aux couleurs de l'accent ;
   en mode clair, encre foncée au lieu du blanc. ~30 images par seconde au plus, en pause quand l'onglet est caché ;
   rien si l'appareil demande moins d'animations. */
const rnd = (a, b) => a + Math.random() * (b - a);
const BG_SCENES = {
  particules(w, ht) {
    const dots = Array.from({ length: Math.max(30, Math.min(90, Math.round(w * ht / 18000))) },
      () => ({ x: Math.random() * w, y: Math.random() * ht, vx: (Math.random() - .5) * .25, vy: (Math.random() - .5) * .25, r: 1 + Math.random() * 1.2 }));
    return (g, t, dt, pal) => {
      for (const d of dots) {
        d.x = (d.x + d.vx * dt / 33 + w) % w; d.y = (d.y + d.vy * dt / 33 + ht) % ht;
        g.fillStyle = `rgba(${pal.acc},.55)`; g.beginPath(); g.arc(d.x, d.y, d.r, 0, 6.283); g.fill();
      }
      for (let i = 0; i < dots.length; i++) for (let j = i + 1; j < dots.length; j++) {
        const a = dots[i], b = dots[j], dd = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
        if (dd < 12000) { g.strokeStyle = `rgba(${pal.acc},${(.16 * (1 - dd / 12000)).toFixed(3)})`; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
      }
    };
  },
  // Étoiles qui scintillent et dérivent, étoiles filantes de temps en temps (comme CometSSH).
  ciel(w, ht, light) {
    const P = light ? { div: 16000, max: 90, a0: .10, a1: .38, meteor: 20000, ma: .4 } : { div: 9000, max: 200, a0: .18, a1: .7, meteor: 6500, ma: .75 };
    const kinds = ['white', 'white', 'white', 'acc', 'blue'];
    const stars = Array.from({ length: Math.min(P.max, Math.round(w * ht / P.div)) }, () => ({ x: Math.random() * w, y: Math.random() * ht,
      z: Math.random() ** 2, r: .35 + Math.random() * .9, phase: Math.random() * 6.3, speed: .3 + Math.random() * 1.2, kind: kinds[Math.random() * kinds.length | 0] }));
    let meteors = [];
    return (g, t, dt, pal) => {
      for (const s of stars) {
        s.x -= dt * .0035 * (.15 + s.z);
        if (s.x < -2) { s.x = w + 2; s.y = Math.random() * ht; }
        const a = (P.a0 + P.a1 * s.z) * (.55 + .45 * Math.sin(t * .001 * s.speed + s.phase)), r = s.r * (.6 + s.z * .8);
        g.fillStyle = `rgba(${pal[s.kind]},${a})`; g.beginPath(); g.arc(s.x, s.y, r, 0, 6.283); g.fill();
      }
      if (Math.random() < dt / P.meteor) {
        const sp = .45 + Math.random() * .3, an = .35 + Math.random() * .3;
        meteors.push({ x: w * (.3 + Math.random() * .8), y: ht * Math.random() * .45, vx: -Math.cos(an) * sp, vy: Math.sin(an) * sp, age: 0, life: 900 + Math.random() * 600 });
      }
      for (const m of meteors) {
        m.age += dt;
        const p = m.age / m.life, a = Math.sin(Math.PI * p) * P.ma, n = Math.hypot(m.vx, m.vy), len = 110 + 60 * Math.sin(Math.PI * p);
        const x = m.x + m.vx * m.age, y = m.y + m.vy * m.age, tx = x - m.vx / n * len, ty = y - m.vy / n * len, gr = g.createLinearGradient(x, y, tx, ty);
        gr.addColorStop(0, `rgba(${pal.white},${a})`); gr.addColorStop(.3, `rgba(${pal.acc},${a * .45})`); gr.addColorStop(1, `rgba(${pal.acc},0)`);
        g.strokeStyle = gr; g.lineWidth = 1.3; g.lineCap = 'round'; g.beginPath(); g.moveTo(x, y); g.lineTo(tx, ty); g.stroke();
      }
      meteors = meteors.filter(m => m.age < m.life);
    };
  },
  // Petites lumières qui montent en ondulant et clignotent doucement.
  lucioles(w, ht, light) {
    const make = (y = Math.random() * ht) => ({ x: Math.random() * w, y, vy: -rnd(.006, .02), ph: Math.random() * 6.3, wob: rnd(.0004, .0011), amp: rnd(.1, .35),
      r: rnd(.9, 2), bs: rnd(.6, 1.6), kind: Math.random() < .7 ? 'acc' : 'white' });
    const flies = Array.from({ length: Math.min(light ? 38 : 75, Math.max(10, Math.round(w * ht / (light ? 28000 : 15000)))) }, () => make());
    return (g, t, dt, pal) => {
      for (const f of flies) {
        f.y += f.vy * dt; f.x += Math.sin(t * f.wob + f.ph) * f.amp * dt * .05;
        if (f.y < -12) Object.assign(f, make(ht + 12));
        const a = (.15 + .85 * Math.max(0, Math.sin(t * .001 * f.bs + f.ph))) * (light ? .5 : .9);
        g.fillStyle = `rgba(${pal[f.kind]},${a * .14})`; g.beginPath(); g.arc(f.x, f.y, f.r * 6, 0, 6.283); g.fill();
        g.fillStyle = `rgba(${pal[f.kind]},${a})`; g.beginPath(); g.arc(f.x, f.y, f.r, 0, 6.283); g.fill();
      }
    };
  },
  // Colonnes de caractères qui tombent, façon terminal : tête claire, traîne qui s'efface.
  pluie(w, ht, light) {
    const fs = 14, colW = Math.round(fs * 1.35), CH = '0123456789abcdef$#{}[]<>/|=+-*:;~', A = light ? .3 : .5;
    const pick = () => CH[Math.random() * CH.length | 0];
    const col = x => ({ x, y: -Math.random() * ht, sp: rnd(.04, .1), len: Math.round(rnd(8, 22)), chars: Array.from({ length: 24 }, pick) });
    const cols = [];
    for (let x = colW / 2; x < w; x += colW) if (Math.random() < .5) cols.push(col(x));
    return (g, t, dt, pal) => {
      g.font = `${fs}px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`; g.textAlign = 'center';
      for (const c of cols) {
        c.y += c.sp * dt;
        if (c.y - c.len * fs > ht) Object.assign(c, col(c.x), { y: -rnd(0, ht * .4) });
        if (Math.random() < dt / 300) c.chars[Math.random() * c.chars.length | 0] = pick();
        for (let j = 0; j < c.len; j++) {
          const y = c.y - j * fs;
          if (y < -fs || y > ht + fs) continue;
          g.fillStyle = j ? `rgba(${pal.acc},${(1 - j / c.len) * A})` : `rgba(${pal.white},${Math.min(1, A * 1.5)})`;
          g.fillText(c.chars[(j + Math.floor(c.y / fs)) % c.chars.length], c.x, y);
        }
      }
    };
  },
  // Faisceaux lumineux doux qui balaient lentement en diagonale.
  prisme(w, ht, light) {
    const beams = Array.from({ length: 5 }, (_, i) => ({
      x: (i + 0.5) * (w / 5), width: rnd(120, 260), speed: rnd(.008, .018) * (i % 2 ? 1 : -1),
      phase: Math.random() * 6.3, kind: i % 2 ? 'acc' : 'blue',
    }));
    return (g, t, dt, pal) => {
      g.save();
      g.translate(w / 2, ht / 2);
      g.rotate(-0.32);
      g.translate(-w / 2, -ht / 2);
      for (const b of beams) {
        b.x += b.speed * dt;
        if (b.x < -b.width) b.x = w + b.width;
        if (b.x > w + b.width) b.x = -b.width;
        const a = (light ? .08 : .14) * (.55 + .45 * Math.sin(t * .0006 + b.phase));
        const gr = g.createLinearGradient(b.x - b.width / 2, 0, b.x + b.width / 2, 0);
        gr.addColorStop(0, `rgba(${pal[b.kind]},0)`);
        gr.addColorStop(.5, `rgba(${pal[b.kind]},${a.toFixed(3)})`);
        gr.addColorStop(1, `rgba(${pal[b.kind]},0)`);
        g.fillStyle = gr;
        g.fillRect(b.x - b.width / 2, -ht * 0.5, b.width, ht * 2);
      }
      g.restore();
    };
  },
  // Flocons légers qui tombent en dérivant doucement.
  neige(w, ht, light) {
    const make = (y = Math.random() * ht) => ({
      x: Math.random() * w, y, r: rnd(.8, 2.4), vy: rnd(.015, .042),
      ph: Math.random() * 6.3, drift: rnd(.0004, .001), amp: rnd(.12, .35),
      a: rnd(.25, light ? .48 : .72),
    });
    const flakes = Array.from({ length: Math.min(110, Math.max(24, Math.round(w * ht / 15000))) }, () => make());
    return (g, t, dt, pal) => {
      for (const f of flakes) {
        f.y += f.vy * dt;
        f.x += Math.sin(t * f.drift + f.ph) * f.amp * dt * .04;
        if (f.y > ht + 6) Object.assign(f, make(-6));
        if (f.x < -6) f.x = w + 6; else if (f.x > w + 6) f.x = -6;
        g.fillStyle = `rgba(${pal.white},${f.a.toFixed(2)})`;
        g.beginPath(); g.arc(f.x, f.y, f.r, 0, 6.283); g.fill();
      }
    };
  },
};
const FX = { canvas: null, raf: 0, resize: null, key: '' };
function bgFx(kind, light) {
  const calm = UI.now.antiCoilWhine || (!uiMotionAlways() && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const key = BG_SCENES[kind] && !calm ? `${kind}|${light}` : '';
  if (key === FX.key) return;
  if (FX.raf) cancelAnimationFrame(FX.raf); FX.raf = 0;
  if (FX.resize) removeEventListener('resize', FX.resize); FX.resize = null;
  FX.canvas?.remove(); FX.canvas = null; FX.key = key;
  if (!key) return;
  const c = FX.canvas = h('canvas#bgfx', { 'aria-hidden': 'true' });
  document.body.append(c);
  const g = c.getContext?.('2d'); if (!g) return;
  let w = 0, ht = 0, draw = null, last = 0, tint = 0, pal = {};
  const size = () => {
    const r = window.devicePixelRatio || 1; w = innerWidth; ht = innerHeight;
    c.width = w * r; c.height = ht * r; g.setTransform(r, 0, 0, r, 0, 0);
    draw = BG_SCENES[kind](w, ht, light);
  };
  size(); FX.resize = size; addEventListener('resize', size);
  const frame = t => {
    FX.raf = requestAnimationFrame(frame);
    if (document.hidden || t - last < 33) return;
    const dt = last ? Math.min(100, t - last) : 33;
    last = t;
    if (t - tint > 2000 || !tint) {
      tint = t;
      const cs = getComputedStyle(document.documentElement);
      pal = { acc: cs.getPropertyValue('--amb-rgb').trim() || cs.getPropertyValue('--v-rgb').trim() || '139,123,255',
        white: light ? '40,40,70' : '236,238,240', blue: light ? '60,80,140' : '205,220,240' };
    }
    g.clearRect(0, 0, w, ht);
    draw(g, t, dt, pal);
  };
  FX.raf = requestAnimationFrame(frame);
}

// Lu sans session (l'écran de connexion prend aussi les couleurs choisies).
const loadUi = () => fetch('/api/ui').then(r => r.ok ? r.json() : null).then(applyUi).catch(() => {});

/* ---------- Sauvegarde portable chiffrée (.dockage-backup) ---------- */
function readFileAsText(file) {
  if (!file) return Promise.resolve('');
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('Impossible de lire le fichier'));
    r.readAsText(file);
  });
}

function downloadTextFile(filename, content) {
  if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
  const blob = new Blob([content], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click?.();
  a.remove();
  setTimeout(() => URL.revokeObjectURL?.(url), 1000);
}

// Affiche le résumé d'une archive .dockage-backup et des cases pour choisir quelles sections restaurer.
function backupPreviewBox(summary) {
  const s = summary || {};
  const ags = Array.isArray(s.agents) ? s.agents : [];
  const autoCount = Number(s.autoCount) || 0;
  const autoSample = Array.isArray(s.autoSample) ? s.autoSample : [];
  const n = s.notify || {};
  const hasNotify = !!(n.gotifyEnabled || n.gotifyUrl || n.emailEnabled || n.emailHost);

  const mk = (key, title, desc, checked) => {
    const inp = h('input', { type: 'checkbox', name: 'bk_' + key });
    inp.checked = !!checked;
    const row = h('label.bkchk', inp, h('span', h('b', title), h('span.faint', desc)));
    return { key, inp, row };
  };

  const agentDesc = ags.length
    ? ags.map(a => a.name + (a.readOnly ? ' (lecture seule)' : '')).join(', ')
    : 'Aucun serveur distant dans cette archive';
  const autoDesc = autoCount
    ? autoSample.join(', ') + (autoCount > autoSample.length ? ` (+${autoCount - autoSample.length})` : '')
    : 'Aucun conteneur marqué Auto';
  const sch = s.schedule;
  const schDesc = sch
    ? `Recherche toutes les ${sch.checkHours} h · Auto à ${sch.autoTime} · Délai ${sch.autoDelay} j`
    : 'Non inclus';
  const notifyParts = [];
  if (n.gotifyEnabled) notifyParts.push('Gotify actif');
  else if (n.gotifyUrl) notifyParts.push('Gotify configuré');
  if (n.emailEnabled) notifyParts.push('E-mail actif');
  else if (n.emailHost) notifyParts.push('E-mail configuré');
  const notifyDesc = notifyParts.length ? notifyParts.join(' · ') : 'Aucune alerte configurée';

  const items = [
    mk('agents', `Serveurs distants (${ags.length})`, agentDesc, ags.length > 0),
    mk('auto', `Conteneurs « Auto » (${autoCount})`, autoDesc, autoCount > 0),
    mk('schedule', 'Horaires & délai de prudence', schDesc, !!s.hasSchedule),
    mk('ui', 'Apparence & page d’accueil', `Thème, animation, barre de progression · Accueil : ${s.startPage || 'conteneurs'}`, !!s.hasUi),
    mk('notify', 'Alertes (Gotify & e-mail)', notifyDesc, hasNotify),
  ];

  const meta = [
    s.exportedAt ? `Archive du ${dateTime(s.exportedAt)}` : 'Archive valide',
    s.appVersion ? `Dockage v${s.appVersion}` : '',
  ].filter(Boolean).join(' · ');

  const warn = n.needsSecretKey
    ? h('p.bkwarn', icon('alert'), ' SECRET_KEY absente dans le .env de ce serveur : le jeton Gotify et le mot de passe SMTP ne pourront pas être réinjectés (les autres réglages et serveurs seront bien restaurés).')
    : null;

  const el = h('div.bkprev',
    h('div.bkprev-head', icon('check'), h('span', meta)),
    h('div.bkchecks', items.map(it => it.row)),
    warn);

  return {
    el,
    getSelection: () => Object.fromEntries(items.map(it => [it.key, !!it.inp.checked])),
  };
}
