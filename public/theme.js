/* Chargé en tête de page, avant la feuille de style : remet le thème et le mode retenus (Réglages › Apparence) avant
   le premier affichage, pour éviter un « flash » de l'ancien thème. L'appli relit ensuite les réglages du serveur. */
(function () {
  var theme = 'auto', mode = 'dark', bg = 'graphite', surface = 'default', bgPreset = 'none', itemColor = 'accent', density = 'comfortable', anim = 'aucune', progress = 'aucun', uiGlow = 'on', glass = null, loginGlass = null, motion = 'auto', antiCoilWhine = false;
  try {
    var ui = JSON.parse(localStorage.getItem('dockage.ui') || '{}') || {};
    var themeAliases = { foret: 'emerald', ambre: 'amber', graphite: 'slate' };
    if (typeof ui.theme === 'string' && themeAliases[ui.theme]) ui.theme = themeAliases[ui.theme];
    if (['auto', 'violet', 'ocean', 'emerald', 'cyan', 'indigo', 'amber', 'rose', 'slate'].indexOf(ui.theme) > -1) theme = ui.theme;
    if (['graphite', 'noir', 'nuit', 'moka', 'catppuccin', 'gruvbox', 'nord', 'tokyo', 'dracula', 'rose-pine', 'forest'].indexOf(ui.bg) > -1) bg = ui.bg;
    if (['default', 'accent', 'navy', 'indigo', 'emerald', 'amber', 'rose', 'carbon'].indexOf(ui.surface) > -1) surface = ui.surface;
    if (['none', 'aurora', 'mesh', 'sunset', 'ocean', 'forest', 'cosmos', 'grid', 'dots'].indexOf(ui.bgPreset) > -1) bgPreset = ui.bgPreset;
    if (['accent', 'amber', 'sky', 'violet', 'emerald', 'cyan', 'rose', 'slate'].indexOf(ui.itemColor) > -1) itemColor = ui.itemColor;
    if (['comfortable', 'compact'].indexOf(ui.density) > -1) density = ui.density;
    if (['aucune', 'halo', 'aurore', 'vagues', 'grille', 'particules', 'ciel', 'lucioles', 'pluie', 'prisme', 'neige'].indexOf(ui.anim) > -1) anim = ui.anim;
    if (['aucun', 'shimmer', 'pulse', 'rayures', 'flux', 'neon'].indexOf(ui.progress) > -1) progress = ui.progress;
    if (ui.antiCoilWhine === true) antiCoilWhine = true;
    if (ui.uiGlow === false) uiGlow = 'off';
    if (typeof ui.glass === 'number' && ui.glass >= 0 && ui.glass <= 100 && ui.glass % 1 === 0) glass = ui.glass;
    if (typeof ui.loginGlass === 'number' && ui.loginGlass >= 0 && ui.loginGlass <= 100 && ui.loginGlass % 1 === 0) loginGlass = ui.loginGlass;
    if (ui.mode === 'light' || (ui.mode === 'auto' && typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches)) mode = 'light';
    if (localStorage.getItem('dockage.motion') === 'always') motion = 'always';
  } catch (e) {}
  if (antiCoilWhine) {
    if (['aucune', 'halo', 'aurore'].indexOf(anim) === -1) anim = 'aucune';
    progress = 'aucun';
  }
  document.documentElement.dataset.accent = theme;
  document.documentElement.dataset.mode = mode;
  var metaCs = typeof document.querySelector === 'function' ? document.querySelector('meta[name="color-scheme"]') : null;
  if (metaCs) metaCs.content = mode;
  document.documentElement.dataset.bg = bg;
  document.documentElement.dataset.surface = surface;
  document.documentElement.dataset.bgPreset = bgPreset;
  document.documentElement.dataset.itemColor = itemColor;
  document.documentElement.dataset.density = density;
  document.documentElement.dataset.anim = anim;
  document.documentElement.dataset.progress = progress;
  document.documentElement.dataset.uiGlow = uiGlow;
  if (antiCoilWhine) document.documentElement.dataset.antiCoilWhine = 'on';
  if (motion === 'always' && !antiCoilWhine) document.documentElement.dataset.motion = 'always';
  if (glass !== null) document.documentElement.style.setProperty('--glass-a', String(glass / 100));
  if (loginGlass !== null) {
    document.documentElement.dataset.loginGlass = '1';
    document.documentElement.style.setProperty('--login-glass-a', String(loginGlass / 100));
  }
})();
