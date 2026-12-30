'use strict';
/* Apparence (Réglages › Apparence) : palette unifiée (8 accents, 3 modes, 4 ambiances sombres, 11 animations,
   opacité, densité, fond d'écran personnalisé + flou/assombrissement, identité et page de connexion). */
const { db, save } = require('./store');
const wallpaper = require('./wallpaper');

const THEMES = ['auto', 'violet', 'ocean', 'emerald', 'cyan', 'indigo', 'amber', 'rose', 'slate'];
const THEME_ALIASES = { foret: 'emerald', ambre: 'amber', graphite: 'slate' };
const normTheme = v => (typeof v === 'string' && Object.hasOwn(THEME_ALIASES, v)) ? THEME_ALIASES[v] : v;
const MODES = ['dark', 'light', 'auto'];
const ANIMS = ['aucune', 'halo', 'aurore', 'vagues', 'grille', 'particules', 'ciel', 'lucioles', 'pluie', 'prisme', 'neige'];
const BGS = ['graphite', 'noir', 'nuit', 'moka', 'catppuccin', 'gruvbox', 'nord', 'tokyo', 'dracula', 'rose-pine', 'forest'];
const SURFACES = ['default', 'accent', 'navy', 'indigo', 'emerald', 'amber', 'rose', 'carbon'];
const BG_PRESETS = ['none', 'aurora', 'mesh', 'sunset', 'ocean', 'forest', 'cosmos', 'grid', 'dots'];
const ITEM_COLORS = ['accent', 'amber', 'sky', 'violet', 'emerald', 'cyan', 'rose', 'slate'];
const VIEWS = ['tableau', 'cartes'];
const DENSITIES = ['comfortable', 'compact'];
const PROGRESS = ['aucun', 'shimmer', 'pulse', 'rayures', 'flux', 'neon'];

const DEFAULTS = {
  theme: 'auto',
  mode: 'dark',
  bg: 'graphite',
  surface: 'default',
  bgPreset: 'none',
  itemColor: 'accent',
  density: 'comfortable',
  defaultView: 'tableau',
  glass: null,
  anim: 'aucune',
  uiGlow: true,
  wpDim: 35,
  wpBlur: 4,
  loginAnim: 'meme',
  loginTheme: 'meme',
  loginBgPreset: 'meme',
  loginGlow: true,
  loginGlass: null,
  loginWpDim: 35,
  loginWpBlur: 4,
  appName: '',
  subtitle: '',
  progress: 'aucun',
  antiCoilWhine: false,
};

const cleanText = (v, max) => {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\x00-\x1f\x7f]/g, '').trim();
  return s.length > max ? null : s;
};

// Seulement des valeurs connues (elles finissent dans un attribut ou un style de la page) ; 400 sinon.
function clean(body) {
  const out = {};
  const bad = () => Object.assign(new Error('Réglage d’apparence inconnu'), { status: 400 });
  if (body.theme !== undefined) { const t = normTheme(body.theme); if (!THEMES.includes(t)) throw bad(); out.theme = t; }
  if (body.mode !== undefined) { if (!MODES.includes(body.mode)) throw bad(); out.mode = body.mode; }
  if (body.bg !== undefined) { if (!BGS.includes(body.bg)) throw bad(); out.bg = body.bg; }
  if (body.surface !== undefined) { if (!SURFACES.includes(body.surface)) throw bad(); out.surface = body.surface; }
  if (body.bgPreset !== undefined) { if (!BG_PRESETS.includes(body.bgPreset)) throw bad(); out.bgPreset = body.bgPreset; }
  if (body.itemColor !== undefined) { if (!ITEM_COLORS.includes(body.itemColor)) throw bad(); out.itemColor = body.itemColor; }
  if (body.density !== undefined) { if (!DENSITIES.includes(body.density)) throw bad(); out.density = body.density; }
  if (body.defaultView !== undefined) { if (!VIEWS.includes(body.defaultView)) throw bad(); out.defaultView = body.defaultView; }
  if (body.glass !== undefined) { if (body.glass !== null && !(Number.isInteger(body.glass) && body.glass >= 0 && body.glass <= 100)) throw bad(); out.glass = body.glass; }
  if (body.anim !== undefined) { if (!ANIMS.includes(body.anim)) throw bad(); out.anim = body.anim; }
  if (body.uiGlow !== undefined) { if (typeof body.uiGlow !== 'boolean') throw bad(); out.uiGlow = body.uiGlow; }
  if (body.wpDim !== undefined) { if (!(Number.isInteger(body.wpDim) && body.wpDim >= 0 && body.wpDim <= 80)) throw bad(); out.wpDim = body.wpDim; }
  if (body.wpBlur !== undefined) { if (!(Number.isInteger(body.wpBlur) && body.wpBlur >= 0 && body.wpBlur <= 24)) throw bad(); out.wpBlur = body.wpBlur; }
  if (body.loginAnim !== undefined) { if (body.loginAnim !== 'meme' && !ANIMS.includes(body.loginAnim)) throw bad(); out.loginAnim = body.loginAnim; }
  if (body.loginTheme !== undefined) { const lt = body.loginTheme === 'meme' ? 'meme' : normTheme(body.loginTheme); if (lt !== 'meme' && !THEMES.includes(lt)) throw bad(); out.loginTheme = lt; }
  if (body.loginBgPreset !== undefined) { if (body.loginBgPreset !== 'meme' && !BG_PRESETS.includes(body.loginBgPreset)) throw bad(); out.loginBgPreset = body.loginBgPreset; }
  if (body.loginGlow !== undefined) { if (typeof body.loginGlow !== 'boolean') throw bad(); out.loginGlow = body.loginGlow; }
  if (body.loginGlass !== undefined) { if (body.loginGlass !== null && !(Number.isInteger(body.loginGlass) && body.loginGlass >= 0 && body.loginGlass <= 100)) throw bad(); out.loginGlass = body.loginGlass; }
  if (body.loginWpDim !== undefined) { if (!(Number.isInteger(body.loginWpDim) && body.loginWpDim >= 0 && body.loginWpDim <= 80)) throw bad(); out.loginWpDim = body.loginWpDim; }
  if (body.loginWpBlur !== undefined) { if (!(Number.isInteger(body.loginWpBlur) && body.loginWpBlur >= 0 && body.loginWpBlur <= 24)) throw bad(); out.loginWpBlur = body.loginWpBlur; }
  if (body.appName !== undefined) { const s = cleanText(body.appName, 48); if (s === null) throw bad(); out.appName = s; }
  if (body.subtitle !== undefined) { const s = cleanText(body.subtitle, 64); if (s === null) throw bad(); out.subtitle = s; }
  if (body.progress !== undefined) { if (!PROGRESS.includes(body.progress)) throw bad(); out.progress = body.progress; }
  if (body.antiCoilWhine !== undefined) { if (typeof body.antiCoilWhine !== 'boolean') throw bad(); out.antiCoilWhine = body.antiCoilWhine; }
  return out;
}

// Des réglages abîmés dans db.json ne bloquent rien : on garde ce qui est valable, le reste revient par défaut.
function stored() {
  const out = { ...DEFAULTS };
  for (const [k, v] of Object.entries(db.ui || {})) { try { Object.assign(out, clean({ [k]: v })); } catch {} }
  return out;
}

function get() {
  const appWp = wallpaper.current('app');
  const loginWp = wallpaper.current('login');
  return {
    ...stored(),
    hasWallpaper: !!appWp,
    wallpaperV: appWp?.v || '',
    hasLoginWallpaper: !!loginWp,
    loginWallpaperV: loginWp?.v || '',
  };
}

function set(body) {
  db.ui = { ...stored(), ...clean(body) };
  save();
  return get();
}

function reset() {
  db.ui = { ...DEFAULTS };
  save();
  return get();
}

// Page d'accueil ouverte après connexion (« last » = garder le dernier onglet affiché dans l'adresse).
const START_PAGES = ['tableau-de-bord', 'conteneurs', 'stacks', 'reseaux', 'volumes', 'mises-a-jour', 'securite', 'nettoyage', 'serveurs', 'activite', 'reglages', 'last'];
const getStartPage = () => START_PAGES.includes(db.startPage) ? db.startPage : 'conteneurs';
function setStartPage(v) {
  if (!START_PAGES.includes(v)) throw Object.assign(new Error('Page d’accueil inconnue'), { status: 400 });
  db.startPage = v; save();
  return v;
}

module.exports = { THEMES, THEME_ALIASES, MODES, ANIMS, BGS, SURFACES, BG_PRESETS, ITEM_COLORS, VIEWS, DENSITIES, PROGRESS, START_PAGES, DEFAULTS, clean, get, set, reset, getStartPage, setStartPage };
