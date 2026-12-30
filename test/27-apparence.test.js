'use strict';
/* Réglages › Apparence : thème de couleurs et mode (sombre, clair, automatique). Enregistré dans les réglages de Dockage
   (donc sauvegardé), le même sur tous les appareils. Lisible avant la connexion (l'écran de connexion a les couleurs
   choisies), modifiable seulement une fois connecté. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-ui-module-'));   // jamais le vrai dossier data/
const ui = require('../src/ui');

test('valeurs : 8 thèmes + auto, 3 modes, 2 densités ; tout le reste refusé (anciens alias migrés)', () => {
  assert.deepEqual(ui.THEMES, ['auto', 'violet', 'ocean', 'emerald', 'cyan', 'indigo', 'amber', 'rose', 'slate']);
  assert.deepEqual(ui.MODES, ['dark', 'light', 'auto']);
  assert.deepEqual(ui.DENSITIES, ['comfortable', 'compact']);
  assert.deepEqual(ui.clean({ theme: 'ocean', mode: 'auto', density: 'compact', appName: 'Mon Dockage', subtitle: 'NAS' }),
    { theme: 'ocean', mode: 'auto', density: 'compact', appName: 'Mon Dockage', subtitle: 'NAS' });
  assert.deepEqual(ui.clean({ theme: 'foret', loginTheme: 'ambre' }), { theme: 'emerald', loginTheme: 'amber' });
  assert.deepEqual(ui.clean({ theme: 'graphite' }), { theme: 'slate' });
  for (const bad of [{ theme: 'magenta' }, { mode: 'nuit' }, { density: 'enorme' }, { theme: '<script>' }, { theme: ['ocean'] }, { mode: 1 }, { wpDim: 90 }, { wpBlur: 30 }])
    assert.throws(() => ui.clean(bad), e => e.status === 400, JSON.stringify(bad));
  assert.deepEqual(ui.clean({}), {}, 'rien à changer');
});

test('thèmes visuels (Sombre + Clair) : 11 choix, Graphite d’origine', () => {
  assert.deepEqual(ui.BGS, ['graphite', 'noir', 'nuit', 'moka', 'catppuccin', 'gruvbox', 'nord', 'tokyo', 'dracula', 'rose-pine', 'forest']);
  assert.deepEqual(ui.clean({ bg: 'moka', theme: 'auto' }), { bg: 'moka', theme: 'auto' });
  for (const bad of [{ bg: 'rose' }, { bg: null }, { bg: ['nuit'] }]) assert.throws(() => ui.clean(bad), e => e.status === 400, JSON.stringify(bad));
});

test('barre de progression : 6 effets, Reflet (shimmer) d’origine ; tout le reste refusé', () => {
  assert.deepEqual(ui.PROGRESS, ['aucun', 'shimmer', 'pulse', 'rayures', 'flux', 'neon']);
  assert.deepEqual(ui.clean({ progress: 'rayures' }), { progress: 'rayures' });
  for (const bad of [{ progress: 'arc-en-ciel' }, { progress: null }, { progress: ['neon'] }, { progress: 1 }])
    assert.throws(() => ui.clean(bad), e => e.status === 400, JSON.stringify(bad));
});

test('page de connexion : son animation (« meme » = comme l’application), ses halos et l’opacité de sa fenêtre', () => {
  assert.deepEqual(ui.clean({ loginAnim: 'ciel', loginGlow: false, loginGlass: 45 }), { loginAnim: 'ciel', loginGlow: false, loginGlass: 45 });
  assert.deepEqual(ui.clean({ loginAnim: 'meme', loginGlass: null }), { loginAnim: 'meme', loginGlass: null });
  for (const bad of [{ loginAnim: 'feu' }, { loginAnim: null }, { loginGlow: 'non' }, { loginGlow: 0 }, { loginGlow: null }, { loginGlass: -1 }, { loginGlass: 101 }, { loginGlass: 12.5 }, { loginGlass: '50' }])
    assert.throws(() => ui.clean(bad), e => e.status === 400, JSON.stringify(bad));
});

test('CSS : chaque ambiance définit ses fonds, lignes et textes ; placées avant le mode clair (qui garde la main)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const b of ui.BGS) {
    const m = new RegExp(`:root\\[data-bg="${b}"\\]\\{([^}]*)\\}`).exec(css);
    assert.ok(m, `ambiance ${b}`);
    for (const v of ['--bg:', '--bg2:', '--bg-rgb:', '--panel-rgb:', '--line:', '--text:', '--text2:']) assert.ok(m[1].includes(v), `ambiance ${b} : ${v}`);
    assert.ok(css.indexOf(m[0]) < css.indexOf(':root[data-mode="light"]{'), `ambiance ${b} avant le mode clair`);
  }
  assert.match(css, /:root\[data-bg="noir"\]\{--bg:#000[;}]/, 'Noir pur : vraiment noir (écrans OLED)');
});

test('opacité des fenêtres (0 à 100, ou « par défaut ») et animation de fond : valeurs connues seulement', () => {
  assert.deepEqual(ui.ANIMS, ['aucune', 'halo', 'aurore', 'vagues', 'grille', 'particules', 'ciel', 'lucioles', 'pluie', 'prisme', 'neige'], 'socle commun aux 3 apps');
  assert.deepEqual(ui.clean({ anim: 'neige' }), { anim: 'neige' });
  assert.deepEqual(ui.clean({ glass: 60, anim: 'prisme' }), { glass: 60, anim: 'prisme' });
  assert.deepEqual(ui.clean({ glass: null }), { glass: null }, 'null : revenir à la valeur par défaut');
  for (const bad of [{ glass: -1 }, { glass: 101 }, { glass: 50.5 }, { glass: '60' }, { anim: 'feu' }, { anim: null }])
    assert.throws(() => ui.clean(bad), e => e.status === 400, JSON.stringify(bad));
});

test('CSS : chaque thème définit ses couleurs ; le mode clair redéfinit le fond et le texte ; plus de couleur écrite en dur', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const t of ui.THEMES.filter(x => x !== 'auto')) {
    const block = new RegExp(`:root\\[data-accent="${t}"\\]\\{([^}]*)\\}`).exec(css);
    assert.ok(block, `thème ${t}`);
    for (const v of ['--v:', '--c:', '--v-rgb:', '--c-rgb:', '--v-text:', '--v-deep:']) assert.ok(block[1].includes(v), `thème ${t} : ${v}`);
  }
  const light = /:root\[data-mode="light"\]\{([^}]*)\}/.exec(css);
  assert.ok(light, 'mode clair');
  for (const v of ['--bg:', '--text:', '--fg-rgb:', '--code-bg:']) assert.ok(light[1].includes(v), `mode clair : ${v}`);
  // Les couleurs de Dockage et les voiles blancs passent par des variables, sinon thèmes et mode clair n'y toucheraient pas.
  assert.doesNotMatch(css, /rgba\(139,\s*123,\s*255/, 'violet écrit en dur');
  assert.doesNotMatch(css, /rgba\(47,\s*212,\s*240/, 'cyan écrit en dur');
  assert.doesNotMatch(css, /rgba\(255,\s*255,\s*255/, 'voile blanc écrit en dur');
  assert.doesNotMatch(css, /#ddd8ff|#f0eeff|#d4cdff|#c9c2ff|#05050a/, 'teinte de violet ou fond de code écrits en dur');
  // Aucune variable CSS ne doit s'auto-référencer (--foo:var(--foo)), ce qui l'invaliderait en mode sombre.
  assert.doesNotMatch(css, /(--[a-z0-9-]+)\s*:\s*var\(\1\b/i, 'variable CSS cyclique');
});

test('/api/ui : lisible sans être connecté ; modification réservée aux personnes connectées ; notée au journal', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-ui-'));
  const sock = path.join(dir, 'docker.sock'), fake = createFakeDocker(sock);
  const PORT = 4320 + Math.floor(Math.random() * 20), base = `http://127.0.0.1:${PORT}`;
  let cookie = '', proc;
  const req = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: body && JSON.stringify(body) });
    const sc = r.headers.getSetCookie().map(c => c.split(';')[0]); if (sc.length) cookie = sc.join('; ');
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  try {
    await fake.listen();
    proc = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
      env: { ...process.env, DOCKER_SOCKET: sock, DATA_DIR: path.join(dir, 'data'), LISTEN_PORT: String(PORT), NO_SCHEDULER: '1', DOMAIN: '', TRUST_PROXY: '' } });
    let out = '', code = '';
    await new Promise((ok, ko) => {
      const t = setTimeout(() => ko(new Error('démarrage trop long : ' + out)), 8000);
      proc.stdout.on('data', d => { out += d; const m = /Code d'installation : (\S+)/.exec(out); if (m) code = m[1]; if (code && /joignable/.test(out)) { clearTimeout(t); ok(); } });
    });
    const baseUi = {
      theme: 'auto', mode: 'dark', bg: 'graphite', surface: 'default', bgPreset: 'none', itemColor: 'accent',
      density: 'comfortable', defaultView: 'tableau', glass: null, anim: 'aucune', uiGlow: true,
      wpDim: 35, wpBlur: 4, hasWallpaper: false, wallpaperV: '',
      loginAnim: 'meme', loginTheme: 'meme', loginBgPreset: 'meme', loginGlow: true, loginGlass: null,
      loginWpDim: 35, loginWpBlur: 4, hasLoginWallpaper: false, loginWallpaperV: '',
      appName: '', subtitle: '', progress: 'aucun', antiCoilWhine: false,
    };
    assert.deepEqual((await req('GET', '/api/ui')).data, baseUi, 'par défaut : comme avant');
    assert.equal((await req('PUT', '/api/ui', { theme: 'ocean' })).status, 401);
    assert.equal((await req('POST', '/api/setup', { code, username: 'admin', password: 'unmotdepasselong' })).status, 200);
    assert.equal((await req('PUT', '/api/ui', { theme: 'magenta' })).status, 400);
    const r = await req('PUT', '/api/ui', { theme: 'ocean', mode: 'auto', density: 'compact', appName: 'Mon NAS' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data, { ...baseUi, theme: 'ocean', mode: 'auto', density: 'compact', appName: 'Mon NAS' });
    const r2 = await req('PUT', '/api/ui', { glass: 70, anim: 'neige', bg: 'nuit', surface: 'navy', bgPreset: 'cosmos', itemColor: 'amber', uiGlow: false, defaultView: 'cartes', progress: 'neon', loginGlass: 35, loginTheme: 'rose', loginBgPreset: 'sunset' });
    assert.deepEqual(r2.data, { ...baseUi, theme: 'ocean', mode: 'auto', density: 'compact', appName: 'Mon NAS', bg: 'nuit', surface: 'navy', bgPreset: 'cosmos', itemColor: 'amber', uiGlow: false, defaultView: 'cartes', glass: 70, anim: 'neige', progress: 'neon', loginGlass: 35, loginTheme: 'rose', loginBgPreset: 'sunset' });

    // Fonds d'écran : PNG valide accepté, SVG refusé, servi publiquement pour login-wallpaper.
    const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    assert.equal((await req('PUT', '/api/ui/wallpaper', { data: Buffer.from('<svg></svg>').toString('base64') })).status, 400);
    const wpOk = await req('PUT', '/api/ui/login-wallpaper', { data: png1x1 });
    assert.equal(wpOk.status, 200);
    assert.equal(wpOk.data.hasLoginWallpaper, true);
    assert.ok(wpOk.data.loginWallpaperV);

    cookie = '';
    const pubImg = await fetch(base + '/api/ui/login-wallpaper');
    assert.equal(pubImg.status, 200);
    assert.equal(pubImg.headers.get('content-type'), 'image/png');
    assert.equal((await req('GET', '/api/ui')).data.hasLoginWallpaper, true, 'gardé, visible avant connexion');
    const db = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'db.json'), 'utf8'));
    assert.equal(db.ui.theme, 'ocean', 'dans les réglages (donc dans les sauvegardes)');
    assert.equal(db.ui.appName, 'Mon NAS');
  } finally { proc?.kill(); await fake.close(); }
});

test('pas de flash au chargement : un petit script en tête de page remet le thème retenu avant le premier affichage', () => {
  const vm = require('vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const head = html.slice(0, html.indexOf('</head>'));
  assert.ok(head.indexOf('<script src="/theme.js"></script>') > -1 && head.indexOf('<script src="/theme.js"></script>') < head.indexOf('/style.css'), 'dans <head>, avant la feuille de style');
  const assets = fs.readFileSync(path.join(__dirname, '..', 'src', 'assets.js'), 'utf8');
  assert.match(assets, /'\/theme\.js': \['public\/theme\.js', 'text\/javascript'\]/);
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'theme.js'), 'utf8');
  const run = (stored, prefersLight = false) => {
    const root = { dataset: {} };
    vm.runInNewContext(code, { document: { documentElement: root }, localStorage: { getItem: () => stored }, matchMedia: () => ({ matches: prefersLight }) });
    return root.dataset;
  };
  assert.deepEqual({ ...run(JSON.stringify({ theme: 'foret', mode: 'light' })) }, { accent: 'emerald', mode: 'light', bg: 'graphite', surface: 'default', bgPreset: 'none', itemColor: 'accent', density: 'comfortable', anim: 'aucune', progress: 'aucun', uiGlow: 'on' });
  assert.deepEqual({ ...run(JSON.stringify({ theme: 'emerald', mode: 'light' })) }, { accent: 'emerald', mode: 'light', bg: 'graphite', surface: 'default', bgPreset: 'none', itemColor: 'accent', density: 'comfortable', anim: 'aucune', progress: 'aucun', uiGlow: 'on' });
  assert.deepEqual({ ...run(JSON.stringify({ theme: 'ocean', mode: 'auto' }), true) }, { accent: 'ocean', mode: 'light', bg: 'graphite', surface: 'default', bgPreset: 'none', itemColor: 'accent', density: 'comfortable', anim: 'aucune', progress: 'aucun', uiGlow: 'on' });
  assert.deepEqual({ ...run(null) }, { accent: 'auto', mode: 'dark', bg: 'graphite', surface: 'default', bgPreset: 'none', itemColor: 'accent', density: 'comfortable', anim: 'aucune', progress: 'aucun', uiGlow: 'on' }, 'rien de retenu : valeurs par défaut silencieuses');
  assert.deepEqual({ ...run('{pas du json') }, { accent: 'auto', mode: 'dark', bg: 'graphite', surface: 'default', bgPreset: 'none', itemColor: 'accent', density: 'comfortable', anim: 'aucune', progress: 'aucun', uiGlow: 'on' }, 'valeur abîmée : sans erreur');
  assert.deepEqual({ ...run(JSON.stringify({ theme: '"><img src=x>', mode: 'x' })) }, { accent: 'auto', mode: 'dark', bg: 'graphite', surface: 'default', bgPreset: 'none', itemColor: 'accent', density: 'comfortable', anim: 'aucune', progress: 'aucun', uiGlow: 'on' }, 'valeur inconnue : ignorée');
});

// Signalé : en mode clair, le cadre de droite des Paramètres (les cartes « vitrées ») restait sombre. Le fond clair des
// cartes avait été écrit avec la couleur de voile, foncée en mode clair. Il doit être blanc (couleur « creusée », blanche en clair).
test('mode clair : les cartes vitrées ont un fond blanc, pas le voile (foncé en mode clair)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = /:root\[data-mode="light"\] \.glass\{([^}]*)\}/.exec(css);
  assert.ok(rule, 'règle des cartes en mode clair');
  const bg = /background:([^;]*)/.exec(rule[1])[1];
  assert.doesNotMatch(bg, /--fg-rgb/, 'pas la couleur de voile');
  assert.match(bg, /--panel-rgb|--sunk-rgb|#fff|255,\s*255,\s*255/, 'du blanc');
  const light = /:root\[data-mode="light"\]\{([^}]*)\}/.exec(css)[1];
  assert.match(light, /--panel-rgb:255,255,255/);
  // Aucun autre réglage propre au mode clair ne doit se servir du voile comme fond.
  for (const [, sel, body] of css.matchAll(/(:root\[data-mode="light"\][^{]+)\{([^}]*)\}/g))
    assert.doesNotMatch(/background:[^;]*/.exec(body)?.[0] || '', /--fg-rgb/, sel);
});

test('CSS : chaque animation de fond a ses règles ; figées si l’appareil demande moins d’animations ; opacité réglable', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const a of ['aucune', 'halo', 'aurore', 'vagues', 'grille']) assert.match(css, new RegExp(`:root\\[data-anim="${a}"\\]`), a);
  assert.match(css, /#bgfx\{/, 'dessin des particules');
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\*,\*::before,\*::after\{animation:none!important/);
  assert.match(css, /\.glass\{[^}]*rgba\(var\(--panel-rgb\),var\(--glass-a\)\)/, 'fond des fenêtres selon l’opacité');
  assert.doesNotMatch(css, /backdrop-filter:\s*blur\(/, 'aucun backdrop-filter blur GPU (évite le coil whine)');
  assert.doesNotMatch(css, /:root\[data-anim="halo"\]\s+body::before\{[^}]*animation:/, 'halo statique sans boucle GPU infinie');
  assert.match(css, /:root\[data-anti-coil-whine="on"\] \*\{|:root\[data-anti-coil-whine="on"\] \*,/, 'mode anti coil whine coupe animations et transitions');
  assert.match(css, /:root\{[^}]*--glass-a:\.88[;}]/, 'sombre : opaque par défaut sans flou GPU');
  assert.match(/:root\[data-mode="light"\]\{([^}]*)\}/.exec(css)[1], /--glass-a:\.82/, 'clair : presque pleines par défaut (comme avant)');
});

test('pas de flash : le petit script de tête remet aussi l’animation et l’opacité, valeurs inconnues ignorées', () => {
  const vm = require('vm');
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'theme.js'), 'utf8');
  const run = stored => {
    const props = {}, root = { dataset: {}, style: { setProperty: (k, v) => { props[k] = v; } } };
    vm.runInNewContext(code, { document: { documentElement: root }, localStorage: { getItem: () => stored }, matchMedia: () => ({ matches: false }) });
    return { ...root.dataset, ...props };
  };
  assert.deepEqual(run(JSON.stringify({ theme: 'ocean', mode: 'dark', bg: 'moka', surface: 'indigo', bgPreset: 'aurora', itemColor: 'cyan', density: 'compact', glass: 70, anim: 'aurore', progress: 'flux', uiGlow: false, loginGlass: 25 })), { accent: 'ocean', mode: 'dark', bg: 'moka', surface: 'indigo', bgPreset: 'aurora', itemColor: 'cyan', density: 'compact', anim: 'aurore', progress: 'flux', uiGlow: 'off', loginGlass: '1', '--glass-a': '0.7', '--login-glass-a': '0.25' });
  assert.equal(run(JSON.stringify({ anim: 'neige' })).anim, 'neige', 'nouvelles animations reconnues');
  assert.deepEqual(run(JSON.stringify({ glass: '1;background:url(x)', anim: 'feu', bg: '"><x', progress: 'bad', surface: 'x', bgPreset: 'x' })), { accent: 'auto', mode: 'dark', bg: 'graphite', surface: 'default', bgPreset: 'none', itemColor: 'accent', density: 'comfortable', anim: 'aucune', progress: 'aucun', uiGlow: 'on' }, 'valeurs piégées ignorées');
  const acw = run(JSON.stringify({ antiCoilWhine: true, anim: 'ciel', progress: 'neon' }));
  assert.equal(acw.antiCoilWhine, 'on', 'antiCoilWhine activé dès le premier rendu');
  assert.equal(acw.anim, 'aucune', 'animation bruyante neutralisée par antiCoilWhine');
  assert.equal(acw.progress, 'aucun', 'barre animée neutralisée par antiCoilWhine');
});

test('mode anti coil whine : booléen uniquement', () => {
  assert.deepEqual(ui.clean({ antiCoilWhine: true }), { antiCoilWhine: true });
  assert.deepEqual(ui.clean({ antiCoilWhine: false }), { antiCoilWhine: false });
  for (const bad of [{ antiCoilWhine: 'oui' }, { antiCoilWhine: 1 }, { antiCoilWhine: null }])
    assert.throws(() => ui.clean(bad), e => e.status === 400, JSON.stringify(bad));
});

test('CSS : halos de la page de connexion coupables (lueur du logo, contour de la carte)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /:root\[data-glow="off"\] \.auth-logo\{filter:none\}/);
  assert.match(css, /:root\[data-glow="off"\] \.auth-card::before\{display:none\}/);
  assert.match(css, /:root\[data-login-glass\] \.auth-card\{--glass-a:var\(--login-glass-a\)\}/);
});

// Dette technique, point 1 : l'en-tête du tableau et les notifications avaient un fond sombre écrit en dur ; ils restaient
// sombres en mode clair et ignoraient les ambiances. Aucun fond sombre plein en dur, sauf les voiles qui assombrissent
// volontairement l'écran derrière une fenêtre (.scrim, .modal).
test('CSS : pas de fond sombre écrit en dur (il ignorerait le mode clair et les ambiances)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const bad = [];
  for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/^\s*:root/.test(sel) || /^\s*\.(scrim|modal)\s*$/.test(sel)) continue;
    for (const [, r, g, b, a] of body.matchAll(/background(?:-color)?:[^;]*?rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/g))
      if (+r < 60 && +g < 60 && +b < 60 && +a >= .5) bad.push(sel.trim());
  }
  assert.deepEqual(bad, []);
  assert.match(css, /\.thead\{[^}]*background:rgba\(var\(--panel-rgb\)/, 'en-tête du tableau');
  assert.match(css, /\.toast\{[^}]*background:rgba\(var\(--panel-rgb\)/, 'notifications');
});

// Dette technique, point 2 : les choix d'apparence sont écrits à trois endroits (serveur, petit script de tête, page).
// Un choix ajouté à un seul endroit serait refusé par le serveur, ou perdu au rechargement. Ce test les compare, et
// vérifie que chaque choix a son style (thèmes, ambiances) ou son dessin (animations).
test('garde-fou : les choix d’apparence concordent entre le serveur, le script de tête, la page et le style', () => {
  const vm = require('vm');
  const pub = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  const head = pub('theme.js'), tools = pub('js/01-outils.js');
  const css = pub('style.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const headList = field => { const m = new RegExp(`(\\[[^\\]]*\\])\\.indexOf\\(ui\\.${field}\\)`).exec(head); return m && JSON.parse(m[1].replace(/'/g, '"')); };
  const page = {};
  vm.runInNewContext(['UI_THEMES', 'UI_ANIMS', 'UI_BGS', 'UI_PROGRESS'].map(n => { const m = new RegExp(`const ${n} = (\\[[\\s\\S]*?\\]\\]);`).exec(tools); return `this.${n} = ${m[1]};`; }).join('\n'), page);
  const keys = l => l.map(x => x[0]);
  const scenes = /const BG_SCENES = \{([\s\S]*?)\n\};/.exec(tools)[1];
  const check = (server, h, p) => {
    const out = [];
    if (JSON.stringify(server.THEMES) !== JSON.stringify(h.theme) || JSON.stringify(server.THEMES) !== JSON.stringify(p.theme)) out.push('thèmes');
    if (JSON.stringify(server.BGS) !== JSON.stringify(h.bg) || JSON.stringify(server.BGS) !== JSON.stringify(p.bg)) out.push('ambiances');
    if (JSON.stringify(server.ANIMS) !== JSON.stringify(h.anim) || JSON.stringify(server.ANIMS) !== JSON.stringify(p.anim)) out.push('animations');
    if (JSON.stringify(server.PROGRESS) !== JSON.stringify(h.progress) || JSON.stringify(server.PROGRESS) !== JSON.stringify(p.progress)) out.push('barre');
    return out;
  };
  const h = { theme: headList('theme'), bg: headList('bg'), anim: headList('anim'), progress: headList('progress') };
  const p = { theme: keys(page.UI_THEMES), bg: keys(page.UI_BGS), anim: keys(page.UI_ANIMS), progress: keys(page.UI_PROGRESS) };
  assert.deepEqual(check(ui, h, p), [], 'les trois listes concordent');
  assert.deepEqual(check(ui, h, { ...p, anim: p.anim.slice(0, -1) }), ['animations'], 'le garde-fou repère bien un oubli');
  for (const t of ui.THEMES.filter(x => x !== 'auto')) assert.match(css, new RegExp(`:root\\[data-accent="${t}"\\]\\{`), `style du thème ${t}`);
  for (const b of ui.BGS) assert.match(css, new RegExp(`:root\\[data-bg="${b}"\\]\\{`), `style de l’ambiance ${b}`);
  for (const a of ui.ANIMS) assert.ok(new RegExp(`:root\\[data-anim="${a}"\\]`).test(css) || new RegExp(`^  ${a}\\(`, 'm').test(scenes), `animation ${a} : un style ou un dessin`);
  for (const pr of ui.PROGRESS.filter(x => x !== 'aucun')) {
    assert.match(css, new RegExp(`:root\\[data-progress="${pr}"\\]`), `style de barre ${pr}`);
    assert.match(css, new RegExp(`\\.pbar\\[data-pfx="${pr}"\\]`), `aperçu de barre ${pr}`);
  }
  assert.ok(ui.MODES.every(m => tools.includes(`'${m}'`)), 'modes connus de la page');
});
