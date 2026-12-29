'use strict';
/* L'interface, exécutée sur un faux navigateur minimal : chaque page doit se construire sans erreur.
   Le faux document refuse, comme un vrai navigateur, un nom de balise invalide (ex. « div#page »). */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm');

const VALID_TAG = /^[a-zA-Z][a-zA-Z0-9-]*$/;
class Node_ {
  constructor(tag) { this.tagName = tag; this.children = []; this.childNodes = []; this.attrs = {}; this.className = ''; this.style = {}; this.dataset = {}; this.parent = null; this.listeners = {}; this._text = ''; }
  get id() { return this.attrs.id || ''; }
  set id(v) { this.attrs.id = v; }
  get classList() {
    const get = () => this.className.split(/\s+/).filter(Boolean), set = l => { this.className = l.join(' '); };
    return { add: c => set([...new Set([...get(), c])]), remove: c => set(get().filter(x => x !== c)), contains: c => get().includes(c),
      toggle: (c, f) => { const on = f ?? !get().includes(c); on ? set([...new Set([...get(), c])]) : set(get().filter(x => x !== c)); return on; } };
  }
  get textContent() { return this._text + this.childNodes.map(n => n.textContent).join(''); }
  set textContent(v) { this.childNodes = []; this.children = []; this._text = String(v); }
  set innerHTML(v) { this._text = ''; this.html = String(v); }   // gardé pour vérifier les dessins (courbes)
  // Comme un vrai navigateur : une valeur qui n'est pas un élément (null, undefined, nombre…) devient du texte (« null »).
  append(...kids) { for (const k of kids) { const n = k instanceof Node_ || k instanceof Text_ ? k : new Text_(String(k)); n.parent = this; this.childNodes.push(n); if (n instanceof Node_) this.children.push(n); } }
  replaceChildren(...kids) { this.childNodes = []; this.children = []; this._text = ''; this.append(...kids); }
  remove() { if (this.parent) { this.parent.childNodes = this.parent.childNodes.filter(n => n !== this); this.parent.children = this.parent.children.filter(n => n !== this); } }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k]; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  removeEventListener() {}
  focus() {} select() {} reset() {}
  closest() { return null; }
  get isConnected() { return true; }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  matches(sel) { return sel.startsWith('#') ? this.id === sel.slice(1) : sel.startsWith('.') ? this.classList.contains(sel.slice(1)) : this.tagName === sel; }
  querySelector(sel) { for (const n of this.walk()) if (n.matches(sel)) return n; return null; }
  querySelectorAll(sel) { return [...this.walk()].filter(n => n.matches(sel)); }
}
class Text_ { constructor(t) { this.textContent = t; } }

function browser({ protocol = 'https:', hostname = 'docker.exemple.fr' } = {}) {
  const body = new Node_('body');
  for (const id of ['app', 'toasts']) { const d = new Node_('div'); d.id = id; body.append(d); }
  const errors = [];
  const document = {
    body, title: '',
    createElement: tag => { if (!VALID_TAG.test(tag)) throw new Error(`InvalidCharacterError : nom de balise invalide « ${tag} »`); return new Node_(tag); },
    createElementNS: (ns, tag) => new Node_(tag),
    createTextNode: t => new Text_(t),
    querySelector: sel => body.matches(sel) ? body : body.querySelector(sel),
    querySelectorAll: sel => body.querySelectorAll(sel),
    addEventListener() {}, removeEventListener() {},
    documentElement: { dataset: {}, style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } } },
  };
  const overview = {
    host: { name: 'nas', version: '27.0', cpus: 4, mem: 8e9 }, lastCheck: Date.now(), checking: false, schedule: { checkHours: 6, autoTime: '04:00' },
    containers: [
      { id: 'a'.repeat(64), name: 'jellyfin', image: 'jellyfin/jellyfin:latest', state: 'running', status: 'Up 2 hours (healthy)', health: 'healthy', ports: [{ public: 8096, private: 8096, type: 'tcp' }], project: 'media', auto: true, check: { state: 'update', at: Date.now() } },
      { id: 'b'.repeat(64), name: 'dockage', image: 'dockage', state: 'running', status: 'Up', health: null, ports: [], project: 'dockage', self: true, check: { state: 'local' } },
      { id: 'c'.repeat(64), name: 'vieux', image: 'redis:7', state: 'exited', status: 'Exited (0)', health: null, ports: [], project: null, check: { state: 'error', error: 'registre injoignable' } },
    ],
  };
  const replies = {
    '/api/status': { setup: false, loggedIn: true }, '/api/overview': overview,
    '/api/stats': { ['a'.repeat(64)]: [{ t: 1, cpu: 3, mem: 1e8 }, { t: 2, cpu: 5, mem: 1.2e8 }] },
    '/api/jobs': [{ id: 'j1', name: 'jellyfin', state: 'err', steps: [{ at: Date.now(), text: 'Téléchargement' }], at: Date.now(), error: 'raté', logs: ['ligne'] }],
    '/api/images/unused': [{ id: 'sha256:' + 'd'.repeat(64), tags: ['redis:6'], size: 3e7, created: 1 },
      { id: 'sha256:' + 'e'.repeat(64), tags: [], origin: 'jellyfin/jellyfin', size: 3e8, created: 1 },
      { id: 'sha256:' + 'f'.repeat(64), tags: [], origin: null, size: 1e8, created: 1 }],
    '/api/self': { node: 'v24.1.0', imageAge: 3, old: false },
    '/api/ui': { theme: 'violet', mode: 'dark', bg: 'graphite', glass: null, anim: 'halo', loginAnim: 'meme', loginGlow: true },
    '/api/backups': { list: [
      { name: '2026-12-14_10h00-nouvelle-version', kind: 'nouvelle-version', at: Date.parse('2026-12-14T10:00:00'), size: 2048 },
      { name: '2026-12-13_04h00-quotidienne', kind: 'quotidienne', at: Date.parse('2026-12-13T04:00:00'), size: 1900 },
    ] },
    '/api/disks': { visible: true, alert: 90, list: [
      { key: '/', name: 'Disque système', path: '/srv', fs: 'ext4', size: 64e9, used: 20e9, free: 44e9, pct: 31.3, docker: false },
      { key: '/dev-disk-by-uuid-aaaa1111', name: 'Disque aaaa1111', path: '/srv/dev-disk-by-uuid-aaaa1111', fs: 'ext4', size: 4e12, used: 3.7e12, free: 0.3e12, pct: 92.5, docker: true },
    ] },
    '/api/host': { cores: 4, memTotal: 16e9, history: [{ t: 1, total: 30, cores: [10, 20, 40, 50], mem: 4e9 }, { t: 2, total: 37.5, cores: [20, 30, 40, 60], mem: 12e9 }] },
    '/api/devices': [
      { id: '1111111111111111', current: true, ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0', ip: '192.168.1.20', first: Date.now() - 86400e3 * 3, seen: Date.now() },
      { id: '2222222222222222', current: false, ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36', ip: '192.168.1.30', first: Date.now() - 86400e3 * 9, seen: Date.now() - 86400e3 * 2 },
      { id: '3333333333333333', current: false, ua: '', ip: '', first: null, seen: Date.now() - 86400e3 * 5 },
    ],
    '/api/log': [{ at: new Date().toISOString(), action: 'connexion', target: 'admin', ip: '192.168.1.20', level: 'info' }],
    ['/api/containers/' + 'a'.repeat(64)]: { id: 'a'.repeat(64), name: 'jellyfin', image: 'jellyfin/jellyfin:latest', created: new Date().toISOString(), started: new Date().toISOString(), state: 'running',
      health: 'healthy', restart: 'unless-stopped', networkMode: 'media_default', networks: [{ name: 'media_default', ip: '172.18.0.2' }],
      mounts: [{ type: 'bind', source: '/srv/media', dest: '/media', rw: false }], ports: [{ container: '8096/tcp', host: '8096', ip: '' }], env: ['TZ'],
      compose: { project: 'media', service: 'jellyfin', dir: '/srv/compose/media' }, blocker: null },
  };
  const fetch = async (url, opts = {}) => {
    const key = url.split('?')[0];
    if (!(key in replies)) throw new Error('route inconnue dans le test : ' + key);
    let body = key === '/api/overview' && ctx.__app?.S.overviewPatch ? ctx.__app.S.overviewPatch(replies[key]) : replies[key];
    if (typeof body === 'function') body = body(opts);
    const status = body?.__status || 200;
    if (body?.__status) { body = { ...body }; delete body.__status; }
    return { ok: status < 400, status, json: async () => body };
  };
  const location = { hash: '', protocol, hostname };
  const store = new Map();
  const ctx = {
    replies, document, fetch, location, console, Node: Node_, setTimeout: () => 0, setInterval: () => 0, clearInterval() {}, clearTimeout() {},
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    EventSource: class { constructor() { this.readyState = 0; } close() {} addEventListener() {} }, Date, JSON, Math, Promise, Object, Array, Set, Map, Number, String, encodeURIComponent,
    window: {}, Intl,
    prefersLight: false,
    matchMedia: q => ({ get matches() { return /light/.test(q) && ctx.prefersLight; }, addEventListener() {} }),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'node_modules/qrcode-generator/dist/qrcode.js'), 'utf8'), ctx);   // comme /qrcode.js dans la page
  activeErrors = errors;
  return { ctx, document, errors };
}

let activeErrors = null;
process.on('unhandledRejection', e => activeErrors?.push(e));

const dir = path.join(__dirname, '..', 'public', 'js');
const bundle = "'use strict';\nconst RULES = { username: '^[\\\\w.@-]{2,32}$', usernameHelp: '', passwordMin: 12 };\n"
  + fs.readdirSync(dir).filter(f => /^\d+-[\w-]+\.js$/.test(f) && f !== '10-demarrage.js').sort((a, b) => (parseInt(a, 10) - parseInt(b, 10)) || a.localeCompare(b)).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n')
  + '\n;globalThis.__app = { startApp, route, openDrawer, showAuth, S, location, setView, C, selectNode, refreshAgents };';
const tick = () => new Promise(r => setImmediate(r));

test('après la connexion, chaque page se construit sans erreur', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  const app = ctx.__app;
  await app.startApp();
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(errors.map(e => e.message), []);
  assert.ok(document.querySelector('#page'), 'zone des pages présente');
  assert.match(document.querySelector('#page').textContent, /jellyfin/, 'la liste des conteneurs est affichée');
  for (const page of ['mises-a-jour', 'nettoyage', 'activite', 'reglages', 'conteneurs']) {
    app.location.hash = '#/' + page;
    app.route();
    for (let i = 0; i < 5; i++) await tick();
    assert.deepEqual(errors.map(e => e.message), [], `page ${page}`);
    assert.ok(document.querySelector('#page').textContent.length > 20, `page ${page} non vide`);
    assert.doesNotMatch(document.querySelector('#page').textContent, /null(?![a-z])|undefined|NaN|\[object/, `page ${page} : valeur vide affichée`);
    if (page === 'nettoyage') {
      assert.match(document.querySelector('#page').textContent, /Ancienne version de jellyfin\/jellyfin/);
      assert.match(document.querySelector('#page').textContent, /Origine inconnue/);
    }
  }
});

test('le tiroir de détails s’ouvre sur ses trois onglets', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp();
  for (let i = 0; i < 5; i++) await tick();
  for (const tab of ['apercu', 'logs', 'maj']) {
    await ctx.__app.openDrawer('a'.repeat(64), tab);
    for (let i = 0; i < 5; i++) await tick();
    assert.deepEqual(errors.map(e => e.message), [], `onglet ${tab}`);
    assert.ok(document.querySelector('.drawer'), `onglet ${tab} : tiroir ouvert`);
    assert.doesNotMatch(document.querySelector('.drawer').textContent, /null(?![a-z])|undefined|NaN|\[object/, `onglet ${tab} : valeur vide affichée`);
  }
});

test('tiroir, onglet Mise à jour d’un conteneur à jour : aucun « null » (bug signalé)', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  ctx.replies['/api/jobs'] = [];   // jamais mis à jour : pas de « Dernières opérations » (c'est là que « null » apparaissait)
  ctx.__app.S.overviewPatch = o => ({ ...o, containers: o.containers.map(c => ({ ...c, self: false, check: { state: 'uptodate', at: Date.now() - 7 * 60e3 } })) });
  await ctx.__app.startApp();
  for (let i = 0; i < 5; i++) await tick();
  await ctx.__app.openDrawer('a'.repeat(64), 'maj');
  for (let i = 0; i < 5; i++) await tick();
  const t = document.querySelector('.drawer').textContent;
  assert.match(t, /Forcer la mise à jour/);
  assert.doesNotMatch(t, /null(?![a-z])/);
  assert.deepEqual(errors.map(e => e.message), []);
});

test('Réglages : aucune catégorie n’affiche de valeur vide', async () => {
  const { ctx, document, errors } = browser();
  ctx.replies['/api/2fa'] = { enabled: true, recoveryLeft: 9 };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  for (const cat of ['compte', 'securite', 'mises-a-jour', 'dockage']) {
    ctx.__app.location.hash = `#/reglages/${cat}`; ctx.__app.route(); await settle();
    assert.doesNotMatch(document.querySelector('#page').textContent, /null(?![a-z])|undefined|NaN|\[object/, cat);
  }
  assert.deepEqual(errors.map(e => e.message), []);
});

test('les écrans de connexion se construisent sans erreur', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  await ctx.__app.showAuth();
  assert.deepEqual(errors.map(e => e.message), []);
  assert.ok(document.querySelector('#user'), 'champ identifiant présent, avec son id');
});

/* Défilement : la zone des pages (.main) défile seule. Il faut pour cela que toute la chaîne au-dessus d'elle
   (html, body, #app, .shell) ait la hauteur de l'écran ; sinon elle s'étire et le bas de la liste est inaccessible. */
test('la page défile : chaque niveau au-dessus de la zone des pages a la hauteur de l’écran', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sels: sel.split(',').map(s => s.trim()), body }));
  const full = sel => rules.some(r => r.sels.includes(sel) && /(^|;)\s*height:\s*100%/.test(r.body));
  for (const sel of ['html', 'body', '#app', '.shell']) assert.ok(full(sel), `${sel} doit avoir height:100%`);
  assert.ok(rules.some(r => r.sels.includes('.main') && /overflow(?:-y)?:\s*auto/.test(r.body)), '.main doit défiler');
});

test('deux vues des conteneurs : tableau (par défaut, triable) et cartes ; le choix est retenu', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  const app = ctx.__app;
  await app.startApp();
  for (let i = 0; i < 5; i++) await tick();
  const page = () => document.querySelector('#page');
  assert.equal(page().querySelectorAll('.viewbtn').length, 2, 'deux boutons de vue (Tableau et Cartes)');
  assert.ok(page().querySelector('.table'), 'tableau par défaut');

  const rows = () => page().querySelectorAll('.trow').map(r => r.querySelector('.tname').textContent);
  assert.deepEqual(rows(), ['dockage', 'jellyfin', 'vieux'], 'tri par nom');
  app.C.sort = { key: 'name', dir: -1 }; app.setView('tableau');
  assert.deepEqual(rows(), ['vieux', 'jellyfin', 'dockage'], 'tri inverse');
  app.C.sort = { key: 'cpu', dir: -1 }; app.setView('tableau');
  assert.equal(rows()[0], 'jellyfin', 'le plus gourmand en premier');

  // Vérifie l'ordre des colonnes : Checkbox, Agent, Conteneur (avec icône package), ..., Ports, ⋮
  const headCols = page().querySelector('.thead').children.map(el => el.className);
  assert.match(headCols[0], /\bc-chk\b/, 'case à cocher tout à gauche');
  assert.match(headCols[1], /\bc-agent\b/, 'Agent en première colonne');
  assert.match(headCols[2], /\bc-name\b/, 'Conteneur en deuxième colonne');
  assert.match(headCols.at(-2), /\bc-ports\b/, 'Ports en fin de ligne');
  assert.match(headCols.at(-1), /\bc-act\b/, 'Menu ⋮ tout en fin de ligne');
  assert.ok(page().querySelector('.pkg-ic'), 'icône package devant le nom du conteneur');

  // Sélection multiple : cocher un conteneur affiche la barre d'actions en haut (Start, Stop, Redémarrer, Supprimer)
  assert.equal(page().querySelectorAll('.bulkbar').length, 0, 'pas de barre sans sélection');
  const chks = page().querySelectorAll('.trow').map(r => r.querySelector('.tchk')).filter(x => x && !x.disabled);
  assert.ok(chks.length >= 2, 'au moins deux conteneurs sélectionnables (Dockage protégé)');
  chks[0].checked = true;
  for (const fn of chks[0].listeners.change || []) fn({ target: chks[0], currentTarget: chks[0] });
  const bar = page().querySelector('.bulkbar');
  assert.ok(bar, 'barre d’actions affichée dès sélection');
  for (const lbl of ['Start', 'Stop', 'Redémarrer', 'Supprimer']) assert.match(bar.textContent, new RegExp(lbl), `bouton ${lbl}`);

  // Menu contextuel ⋮ : Inspecter, Journaux, Console, Redémarrer, Pause, Redéployer, Kill, Supprimer
  const jellyRow = page().querySelectorAll('.trow').find(r => r.querySelector('.tname').textContent === 'jellyfin');
  const moreBtn = jellyRow.querySelector('.morebtn');
  assert.ok(moreBtn, 'bouton ⋮ présent');
  click(moreBtn);
  const menu = document.querySelector('.ctxmenu');
  assert.ok(menu, 'menu contextuel ouvert');
  for (const lbl of ['Inspecter', 'Journaux', 'Console', 'Redémarrer', 'Pause', 'Redéployer', 'Kill', 'Supprimer']) {
    assert.match(menu.textContent, new RegExp(lbl), `entrée ${lbl} dans le menu ⋮`);
  }
  menu.remove();

  app.setView('cartes');
  assert.ok(page().querySelector('.ccard'), 'cartes affichées');
  assert.ok(!page().querySelector('.table'));
  assert.equal(ctx.localStorage.getItem('dockage.view'), 'cartes', 'choix retenu');

  app.C.group = false; app.setView('cartes');
  assert.equal(page().querySelectorAll('.group').length, 1, 'sans groupes : un seul bloc');
  assert.deepEqual(errors.map(e => e.message), []);
});

/* Audit, point 3 : en HTTP depuis une autre machine, un écran explique les risques avant la connexion ; « continuer »
   est retenu 30 jours ; ensuite un rappel reste visible dans le menu. Rien de tout cela en HTTPS ni sur la machine elle-même. */
const findButton = (root, re) => [...root.walk()].find(n => n.tagName === 'button' && re.test(n.textContent));
const click = el => { for (const fn of el.listeners.click || []) fn({ preventDefault() {}, stopPropagation() {}, currentTarget: el, target: el }); };

test('HTTP depuis le réseau : écran des risques, puis connexion ; choix retenu ; rappel dans le menu', async () => {
  const { ctx, document, errors } = browser({ protocol: 'http:', hostname: '192.168.1.20' });
  vm.runInContext(bundle, ctx);
  await ctx.__app.showAuth();
  const app = document.querySelector('#app');
  assert.match(app.textContent, /non chiffrée/);
  assert.ok(!document.querySelector('#user'), 'pas de formulaire avant d’avoir lu les risques');
  click(findButton(app, /continuer en HTTP/));
  for (let i = 0; i < 3; i++) await tick();
  assert.ok(document.querySelector('#user'), 'formulaire de connexion affiché ensuite');
  assert.ok(+ctx.localStorage.getItem('dockage.http-risques') > 0, 'choix retenu');
  await ctx.__app.showAuth();
  assert.ok(document.querySelector('#user'), 'pas redemandé les fois suivantes');
  await ctx.__app.startApp();
  for (let i = 0; i < 5; i++) await tick();
  assert.ok(document.querySelector('.httpwarn'), 'rappel « Connexion non chiffrée » dans le menu');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('HTTPS, ou sur la machine elle-même : ni écran des risques, ni rappel', async () => {
  for (const opts of [{ protocol: 'https:', hostname: 'docker.exemple.fr' }, { protocol: 'http:', hostname: 'localhost' }]) {
    const { ctx, document } = browser(opts);
    vm.runInContext(bundle, ctx);
    await ctx.__app.showAuth();
    assert.ok(document.querySelector('#user'), `${opts.hostname} : connexion directe`);
    await ctx.__app.startApp();
    for (let i = 0; i < 5; i++) await tick();
    assert.ok(!document.querySelector('.httpwarn'), `${opts.hostname} : pas de rappel`);
  }
});

// Audit, point 7 : bandeau « mise à jour interrompue » avec ses deux choix.
test('mise à jour interrompue : bandeau avec « remettre l’ancien » et, si le nouveau tourne, « garder la nouvelle version »', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  ctx.__app.S.overviewPatch = o => ({ ...o, interrupted: [
    { name: 'web', backupId: 'f'.repeat(64), image: 'nginx:latest', current: null },
    { name: 'api', backupId: 'e'.repeat(64), image: 'api:2', current: { id: 'd'.repeat(64), state: 'running', image: 'api:2' } }] });
  await ctx.__app.startApp();
  for (let i = 0; i < 5; i++) await tick();
  const banner = document.querySelector('#interrupted');
  assert.ok(banner, 'zone du bandeau présente');
  assert.match(banner.textContent, /2 mises à jour interrompues/);
  assert.equal(banner.querySelectorAll('.irow').length, 2);
  const [web, api] = banner.querySelectorAll('.irow');
  assert.ok(findButton(web, /Remettre l’ancien/));
  assert.ok(!findButton(web, /Garder/), 'pas de nouvelle version à garder pour web');
  assert.ok(findButton(api, /Garder la nouvelle version/));
  assert.deepEqual(errors.map(e => e.message), []);
});

/* Audit, point 8 : double authentification dans l'interface. */
const input = (root, sel) => [...root.walk()].filter(n => n.tagName === 'input').find(sel);
const submit = form => { for (const fn of form.listeners.submit || []) fn({ preventDefault() {} }); };
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };

test('connexion : après le mot de passe, le champ du code apparaît et le code est envoyé', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  ctx.replies['/api/status'] = { setup: false, loggedIn: false };
  ctx.replies['/api/login'] = o => { const b = JSON.parse(o.body); sent.push(b); return b.otp ? { ok: 1 } : { __status: 401, error: 'Saisissez le code', otp: true }; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.showAuth();
  document.querySelector('#user').value = 'admin'; document.querySelector('#pw').value = 'unmotdepasselong';
  submit(document.querySelector('form')); await settle();
  const otp = document.querySelector('#otp');
  assert.ok(otp && !otp.parent.hidden, 'champ du code affiché');
  otp.value = '123 456';
  submit(document.querySelector('form')); await settle();
  assert.deepEqual(sent.at(-1), { username: 'admin', password: 'unmotdepasselong', otp: '123 456' });
  assert.deepEqual(errors.map(e => e.message), []);
});

test('Réglages : activation de la double authentification (mot de passe, QR code, code, codes de secours)', async () => {
  const { ctx, document, errors } = browser();
  ctx.replies['/api/2fa'] = { enabled: false, recoveryLeft: 0 };
  ctx.replies['/api/2fa/start'] = { secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', uri: 'otpauth://totp/Dockage:admin?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Dockage' };
  ctx.replies['/api/2fa/enable'] = { recovery: Array.from({ length: 10 }, (_, i) => `AAAA-BBBB-CCCC-DDD${'234567AB'[i % 8]}`) };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages/securite'; ctx.__app.route(); await settle();
  const card = document.querySelector('#card2fa');
  assert.match(card.textContent, /Double authentification/);
  click(findButton(card, /Activer/)); await settle();
  input(card, n => n.attrs.type === 'password').value = 'unmotdepasselong';
  submit([...card.walk()].find(n => n.tagName === 'form')); await settle();
  assert.ok(card.querySelector('.qr'), 'QR code affiché');
  assert.match(card.textContent, /JBSW Y3DP/, 'clé affichée en groupes, pour la saisir à la main');
  input(card, n => n.attrs.inputmode === 'numeric').value = '123456';
  submit([...card.walk()].find(n => n.tagName === 'form')); await settle();
  assert.equal(card.querySelectorAll('.rcode').length, 10, 'codes de secours affichés');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('Réglages : un mauvais mot de passe dans la double authentification affiche l’erreur, sans déconnecter', async () => {
  const { ctx, document, errors } = browser();
  ctx.replies['/api/2fa'] = { enabled: true, recoveryLeft: 8 };
  ctx.replies['/api/2fa/disable'] = { __status: 403, error: 'Mot de passe incorrect' };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages/securite'; ctx.__app.route(); await settle();
  const card = document.querySelector('#card2fa');
  click(findButton(card, /Désactiver/)); await settle();
  input(card, n => n.attrs.type === 'password').value = 'faux';
  submit([...card.walk()].find(n => n.tagName === 'form')); await settle();
  assert.ok(document.querySelector('#card2fa'), 'toujours sur la page Réglages');
  assert.match(card.textContent, /Mot de passe incorrect/);
  assert.deepEqual(errors.map(e => e.message), []);
});

// Audit 2, point 1 : reverse proxy non reconnu.
test('proxy non reconnu : bandeau en haut des Conteneurs et dans Réglages, avec la ligne à mettre dans .env', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  ctx.__app.S.overviewPatch = o => ({ ...o, proxy: { ip: '172.18.0.5', line: 'TRUST_PROXY=172.18.0.5', at: 1 } });
  await ctx.__app.startApp(); await settle();
  const box = document.querySelector('#proxywarn');
  assert.ok(box, 'zone présente');
  assert.match(box.textContent, /Reverse proxy non reconnu/);
  assert.match(box.textContent, /TRUST_PROXY=172\.18\.0\.5/);
  ctx.__app.location.hash = '#/reglages/securite'; ctx.__app.route(); await settle();
  assert.match(document.querySelector('#page').textContent, /TRUST_PROXY=172\.18\.0\.5/);
  assert.deepEqual(errors.map(e => e.message), []);
});

test('proxy reconnu (pas d’alerte) : ni bandeau ni texte d’alerte', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  assert.equal(document.querySelector('#proxywarn')?.textContent || '', '');
  assert.deepEqual(errors.map(e => e.message), []);
});

// Audit 2, point 3 : âge de l'image de Dockage dans Réglages.
test('Réglages : version de Node et âge de l’image ; rappel au-delà de 30 jours ; commande avec --pull', async () => {
  for (const [age, old] of [[3, false], [45, true]]) {
    const { ctx, document, errors } = browser();
    ctx.replies['/api/self'] = { node: 'v24.1.0', imageAge: age, old, dir: '/srv/dev-disk-by-uuid-1234/appdata/dockage' };
    vm.runInContext(bundle, ctx);
    await ctx.__app.startApp(); await settle();
    ctx.__app.location.hash = '#/reglages/dockage'; ctx.__app.route(); await settle();
    const t = document.querySelector('#page').textContent;
    assert.match(t, /Node\.js v24\.1\.0/);
    assert.match(t, new RegExp(`il y a ${age} jours`));
    assert.match(t, /docker compose pull/);
    assert.match(t, /cd \/srv\/dev-disk-by-uuid-1234\/appdata\/dockage/, 'chemin complet du dossier, à copier-coller');
    assert.equal(/plus de 30 jours/.test(t), old);
    assert.deepEqual(errors.map(e => e.message), []);
  }
});

// Signalé : « Mettre à jour Dockage » + commandes en grand alors que tout est à jour, ça prête à confusion.
test('Réglages › Dockage : à jour = « À jour », rien à faire, commandes repliées ; trop vieux = commandes visibles', async () => {
  const page = async self => {
    const { ctx, document, errors } = browser();
    ctx.replies['/api/self'] = self;
    vm.runInContext(bundle, ctx);
    await ctx.__app.startApp(); await settle();
    ctx.__app.location.hash = '#/reglages/dockage'; ctx.__app.route(); await settle();
    assert.deepEqual(errors.map(e => e.message), []);
    return document.querySelector('#setbody');
  };
  const inDetails = (root, re) => [...root.walk()].some(n => n.tagName === 'details' && re.test(n.textContent));
  let b = await page({ node: 'v24.24.0', imageAge: 0, old: false, dir: '/srv/x/dockage' });
  assert.doesNotMatch(b.querySelector('h3').textContent, /Mettre à jour/, 'le titre ne réclame pas d’action');
  assert.match(b.textContent, /À jour/); assert.match(b.textContent, /Rien à faire/);
  assert.ok(inDetails(b, /docker compose pull/), 'commandes repliées');
  b = await page({ node: 'v24.24.0', imageAge: 45, old: true, dir: '/srv/x/dockage' });
  assert.match(b.textContent, /À mettre à jour/);
  assert.ok(!inDetails(b, /docker compose pull/), 'commandes visibles d’emblée');
  // Dossier inconnu (lancé sans Docker Compose) ou bizarre : pas de « cd » inventé, on dit où aller.
  for (const dir of [null, '/srv/a;rm -rf /', 'relatif/dockage']) {
    b = await page({ node: 'v24.24.0', imageAge: 45, old: true, dir });
    assert.doesNotMatch(b.textContent, /cd \//); assert.match(b.textContent, /dossier de Dockage/);
    assert.doesNotMatch(b.textContent, /null(?![a-z])|undefined/);
  }
});

// Point 6 : délai de prudence affiché (Mises à jour, Réglages).
test('délai de prudence : « auto dans N j » sur la page Mises à jour, réglage visible dans Réglages', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  const DAY = 86400e3;
  ctx.__app.S.overviewPatch = o => ({ ...o, schedule: { ...o.schedule, autoDelay: 2 }, containers: [
    { ...o.containers[0], name: 'app', auto: true, check: { state: 'update', seenAt: Date.now() - 0.5 * DAY } },
    { ...o.containers[0], name: 'vieille', auto: true, check: { state: 'update', seenAt: Date.now() - 3 * DAY } }] });
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/mises-a-jour'; ctx.__app.route(); await settle();
  const rows = document.querySelectorAll('.uprow');
  const app = rows.find(r => /app/.test(r.textContent)), old = rows.find(r => /vieille/.test(r.textContent));
  assert.match(app.textContent, /auto dans 2 j/);
  assert.match(old.textContent, /auto cette nuit/);
  assert.match(document.querySelector('#page').textContent, /délai de prudence de 2 jours/);
  ctx.__app.location.hash = '#/reglages/mises-a-jour'; ctx.__app.route(); await settle();
  const delayField = input(document.querySelector('#cardschedule'), n => n.attrs.name === 'autoDelay');
  assert.equal(delayField.value, '2', 'délai de prudence dans son champ réglable');
  assert.deepEqual(errors.map(e => e.message), []);
});

// Horaires réglables dans la page Réglages.
test('Réglages : horaires modifiables (enregistrer, valeurs envoyées, retour aux valeurs du .env)', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  ctx.replies['/api/schedule'] = o => { const b = JSON.parse(o.body); sent.push(b); return { ...b, autoTime: '03:30', custom: true }; };
  ctx.replies['/api/schedule/reset'] = () => { sent.push('reset'); return { checkHours: 6, autoTime: '04:00', autoDelay: 2, custom: false }; };
  vm.runInContext(bundle, ctx);
  ctx.__app.S.overviewPatch = o => ({ ...o, schedule: { checkHours: 6, autoTime: '04:00', autoDelay: 2, custom: true } });
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages/mises-a-jour'; ctx.__app.route(); await settle();
  const card = document.querySelector('#cardschedule');
  assert.ok(card, 'carte Horaires présente');
  const field = name => input(card, n => n.attrs.name === name);
  assert.equal(field('checkHours').value, '6');
  assert.equal(field('autoTime').value, '04:00');
  assert.equal(field('autoDelay').value, '2');
  field('checkHours').value = '12'; field('autoTime').value = '03:30'; field('autoDelay').value = '5';
  submit([...card.walk()].find(n => n.tagName === 'form')); await settle();
  assert.deepEqual(sent[0], { checkHours: 12, autoTime: '03:30', autoDelay: 5 });
  click(findButton(card, /Revenir aux valeurs du \.env/)); await settle();
  assert.equal(sent[1], 'reset');
  assert.deepEqual(errors.map(e => e.message), []);
});

// Réglages par catégories (Compte, Sécurité, Mises à jour, Dockage) et boutons principaux adoucis.
test('Réglages : menu par catégories, catégorie dans l’adresse, chacune se construit sans erreur', async () => {
  const { ctx, document, errors } = browser();
  ctx.replies['/api/2fa'] = { enabled: false, recoveryLeft: 0 };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages'; ctx.__app.route(); await settle();
  const nav = document.querySelector('.setnav');
  assert.ok(nav, 'menu des catégories présent');
  const links = [...nav.walk()].filter(n => n.tagName === 'a');
  assert.deepEqual(links.map(a => a.attrs.href), ['#/reglages/securite', '#/reglages/apparence', '#/reglages/mises-a-jour', '#/reglages/alertes', '#/reglages/dockage']);
  const active = () => links.filter(a => /\bon\b/.test(a.className)).map(a => a.attrs.href);
  assert.deepEqual(active(), ['#/reglages/securite'], 'Compte & Sécurité par défaut');
  const expect = { securite: /Double authentification/, apparence: /Couleur d’accent/, 'mises-a-jour': /Délai de prudence/, alertes: /Gotify/, dockage: /Node\.js/ };
  for (const [cat, re] of Object.entries(expect)) {
    ctx.__app.location.hash = `#/reglages/${cat}`; ctx.__app.route(); await settle();
    const now = [...document.querySelector('.setnav').walk()].filter(n => n.tagName === 'a');
    assert.deepEqual(now.filter(a => /\bon\b/.test(a.className)).map(a => a.attrs.href), [`#/reglages/${cat}`]);
    assert.match(document.querySelector('#setbody').textContent, re, cat);
  }
  ctx.__app.location.hash = '#/reglages/compte'; ctx.__app.route(); await settle();
  assert.match(document.querySelector('#setbody').textContent, /Mot de passe/, 'ancien lien #/reglages/compte redirigé vers Compte & Sécurité');
  ctx.__app.location.hash = '#/reglages/nimporte'; ctx.__app.route(); await settle();
  assert.match(document.querySelector('#setbody').textContent, /Mot de passe/, 'catégorie inconnue : Compte & Sécurité');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('Sécurité signalée dans le menu quand il y a une alerte (proxy non reconnu)', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  ctx.__app.S.overviewPatch = o => ({ ...o, proxy: { ip: '172.18.0.5', line: 'TRUST_PROXY=172.18.0.5' } });
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages'; ctx.__app.route(); await settle();
  const sec = [...document.querySelector('.setnav').walk()].find(n => n.tagName === 'a' && n.attrs.href === '#/reglages/securite');
  assert.ok(sec.querySelector('.setalert'), 'pastille d’alerte sur Sécurité');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('boutons principaux adoucis : ni dégradé plein, ni grand halo lumineux', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  const rule = sel => (new RegExp(sel.replace(/[.]/g, '\\.') + '\\{([^}]*)\\}').exec(css) || [])[1] || '';
  const p = rule('.btn.primary'), ph = rule('.btn.primary:hover');
  assert.ok(p, 'règle .btn.primary trouvée');
  assert.doesNotMatch(p, /var\(--grad\)/, 'pas de dégradé plein');
  for (const r of [p, ph]) for (const m of r.matchAll(/box-shadow:([^;]*)/g))
    for (const blur of m[1].matchAll(/\d+px\s+(\d+)px/g)) assert.ok(+blur[1] <= 12, `halo trop large : ${m[1]}`);
});

test('témoins verts : anneau statique sobre (sans boucle GPU) ; masqué si le système demande moins d’animations', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  assert.doesNotMatch(css, /@keyframes ping\b/, '@keyframes ping inutilisé supprimé');
  assert.doesNotMatch(css, /\.dot\.running::after\{[^}]*animation:ping/, 'pas d’animation ping sur .dot.running::after');
  assert.match(css, /prefers-reduced-motion:reduce\)\{[^@]*\.dot\.running::after\{[^}]*animation:none/);
});

// Réglages › Alertes : Gotify, e-mail, choix des alertes ; mot de passe de Dockage exigé ; secrets jamais affichés.
const NOTIFY_VIEW = { secretKey: true,
  gotify: { enabled: true, url: 'https://gotify.exemple.fr', hasToken: true, readable: true },
  email: { enabled: false, host: '', port: 587, security: 'auto', user: '', from: '', to: [], hasPassword: false, readable: true },
  events: { login: true, blocked: true, updates: false, interrupted: true } };

test('Réglages › Alertes : réglages affichés, enregistrement (jeton gardé si vide), essai', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  ctx.replies['/api/notify'] = o => { if (o?.method === 'PUT') { sent.push(JSON.parse(o.body)); } return NOTIFY_VIEW; };
  ctx.replies['/api/notify/test'] = o => { sent.push({ test: JSON.parse(o.body).channel }); return {}; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages/alertes'; ctx.__app.route(); await settle();
  const card = document.querySelector('#setbody');
  assert.match(card.textContent, /Gotify/); assert.match(card.textContent, /E-mail/);
  assert.match(card.textContent, /Nouvelle connexion/);
  const field = name => input(card, n => n.attrs.name === name);
  assert.equal(field('gotify.url').value, 'https://gotify.exemple.fr');
  assert.equal(field('gotify.token').value, '', 'jeton jamais affiché');
  assert.match(field('gotify.token').attrs.placeholder, /enregistré/);
  assert.equal(field('events.updates').checked, false);
  field('events.updates').checked = true;
  field('current').value = 'unmotdepasselong';
  submit([...card.walk()].find(n => n.tagName === 'form')); await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].current, 'unmotdepasselong');
  assert.equal(sent[0].gotify.url, 'https://gotify.exemple.fr');
  assert.ok(!('token' in sent[0].gotify), 'champ vide : jeton gardé (non envoyé)');
  assert.equal(sent[0].events.updates, true);
  click(findButton(card, /Essayer Gotify/)); await settle();
  assert.deepEqual(sent.at(-1), { test: 'gotify' });
  assert.deepEqual(errors.map(e => e.message), []);
});

test('Réglages › Alertes sans SECRET_KEY : la marche à suivre est expliquée', async () => {
  const { ctx, document, errors } = browser();
  ctx.replies['/api/notify'] = { ...NOTIFY_VIEW, secretKey: false, gotify: { enabled: false, url: '', hasToken: false, readable: true } };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages/alertes'; ctx.__app.route(); await settle();
  const t = document.querySelector('#setbody').textContent;
  assert.match(t, /SECRET_KEY/); assert.match(t, /openssl rand -hex 32/);
  assert.doesNotMatch(t, /null(?![a-z])|undefined/);
  assert.deepEqual(errors.map(e => e.message), []);
});

test('Réglages › Sécurité : appareils reconnus, le mien marqué, « Oublier » demande le mot de passe', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  ctx.replies['/api/devices/2222222222222222/forget'] = o => { sent.push(JSON.parse(o.body)); return JSON.parse(o.body).current === 'bon' ? {} : { __status: 403, error: 'Mot de passe de Dockage incorrect' }; };
  ctx.replies['/api/devices/forget-others'] = o => { sent.push({ others: JSON.parse(o.body).current }); return {}; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages/securite'; ctx.__app.route(); await settle();
  const card = document.querySelector('#carddevices');
  assert.ok(card, 'carte présente');
  const rows = card.querySelectorAll('.devrow');
  assert.equal(rows.length, 3);
  assert.match(rows[0].textContent, /Firefox · Windows/); assert.match(rows[0].textContent, /Cet appareil/);
  assert.ok(!findButton(rows[0], /Oublier/), 'pas de bouton pour l’appareil utilisé');
  assert.match(rows[1].textContent, /Chrome · Android/); assert.match(rows[1].textContent, /192\.168\.1\.30/);
  assert.match(rows[2].textContent, /Appareil inconnu/); assert.match(rows[2].textContent, /avant cette version/);
  assert.doesNotMatch(card.textContent, /null(?![a-z])|undefined|NaN|\[object|Invalid/);
  // Mauvais mot de passe : erreur affichée, sans déconnecter.
  click(findButton(rows[1], /Oublier/)); await settle();
  input(card, n => n.attrs.type === 'password').value = 'faux';
  submit([...card.walk()].find(n => n.tagName === 'form')); await settle();
  assert.match(card.textContent, /Mot de passe de Dockage incorrect/);
  assert.ok(document.querySelector('#carddevices'), 'toujours sur la page');
  input(card, n => n.attrs.type === 'password').value = 'bon';
  submit([...card.walk()].find(n => n.tagName === 'form')); await settle();
  assert.deepEqual(sent, [{ current: 'faux' }, { current: 'bon' }]);
  // « Oublier tous les autres » (2 autres ici).
  click(findButton(card, /Oublier tous les autres/)); await settle();
  input(card, n => n.attrs.type === 'password').value = 'bon';
  submit([...card.walk()].find(n => n.tagName === 'form')); await settle();
  assert.deepEqual(sent.at(-1), { others: 'bon' });
  assert.deepEqual(errors.map(e => e.message), []);
});

test('Réglages › Sécurité : un nom d’appareil piégé s’affiche comme du texte, jamais comme du code', async () => {
  const { ctx, document, errors } = browser();
  ctx.replies['/api/devices'] = [{ id: '4444444444444444', current: false, ua: '<img src=x onerror=alert(1)>', ip: '<b>x</b>', first: 1, seen: Date.now() }];
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages/securite'; ctx.__app.route(); await settle();
  const card = document.querySelector('#carddevices');
  assert.ok(![...card.walk()].some(n => n.tagName === 'img' || n.tagName === 'b'), 'aucune balise créée');
  assert.match(card.textContent, /<b>x<\/b>/);
  assert.deepEqual(errors.map(e => e.message), []);
});

// Signalé : « Processeur 99 % de 800 % » incompréhensible. Docker compte 100 % par cœur ; on affiche la part du processeur entier.
test('processeur : part du processeur entier (0 à 100 %), nombre de cœurs indiqué, jamais « de 800 % »', async () => {
  const { ctx, document, errors } = browser();
  const id = 'a'.repeat(64);
  ctx.replies['/api/stats'] = { [id]: [{ t: 1, cpu: 80, mem: 1e8 }, { t: 2, cpu: 99, mem: 1.2e8 }] };
  ctx.replies['/api/host'] = { cores: 0, history: [] };   // NAS illisible : on retombe sur les conteneurs seuls
  vm.runInContext(bundle, ctx);
  ctx.__app.S.overviewPatch = o => ({ ...o, host: { ...o.host, cpus: 8 } });
  await ctx.__app.startApp(); await settle();
  const tile = document.querySelectorAll('.tile').find(t => /Processeur/.test(t.textContent));
  assert.match(tile.textContent, /12 %/, '99 % d’un cœur sur 8 cœurs = 12 % du processeur');
  assert.match(tile.textContent, /8 cœurs/);
  for (const view of ['tableau', 'cartes']) {
    ctx.__app.setView(view); await settle();
    const t = document.querySelector('#page').textContent;
    assert.doesNotMatch(t, /800 %|99 %/, `vue ${view} : pas de valeur « par cœur »`);
    assert.match(t, /12 %/, `vue ${view}`);
  }
  ctx.__app.openDrawer(id); await settle();
  const d = document.querySelector('.drawer').textContent;
  assert.match(d, /12 %/); assert.doesNotMatch(d, /99 %/);
  assert.deepEqual(errors.map(e => e.message), []);
});

test('processeur du NAS : total dans la tuile (avec la part des conteneurs) ; un clic montre chaque cœur ; choix retenu', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  const tile = () => document.querySelectorAll('.tile').find(t => /Processeur/.test(t.textContent));
  assert.match(tile().textContent, /38 %/, 'total du NAS (37,5 %)');
  assert.match(tile().textContent, /4 cœurs/);
  assert.match(tile().textContent, /conteneurs 1,3 %/, 'part des conteneurs (5 % d’un cœur sur 4)');
  assert.equal(document.querySelectorAll('.core').length, 0, 'replié au départ');
  // Signalé : « 1,8 %8 cœurs · conteneurs 0,9 % » collé au chiffre, pas beau. Le chiffre seul, le reste à part.
  assert.equal(tile().querySelector('.val').textContent, '38 %', 'chiffre seul sur sa ligne');
  assert.match(tile().querySelector('.lbl').textContent, /détail/, 'en haut : le détail par cœur, à ouvrir');
  assert.match(tile().querySelector('.sub').textContent, /4 cœurs/, 'nombre de cœurs sous le chiffre');
  assert.match(tile().querySelector('.sub').textContent, /conteneurs 1,3 %/, 'part des conteneurs sur sa propre ligne');
  click(tile()); await settle();
  const cores = document.querySelectorAll('.core');
  assert.equal(cores.length, 4);
  assert.match(cores[0].textContent, /Cœur 1/); assert.match(cores[0].textContent, /20 %/);
  assert.match(cores[3].textContent, /Cœur 4/); assert.match(cores[3].textContent, /60 %/);
  // Le rafraîchissement suivant garde le détail ouvert.
  ctx.__app.route(); await settle();
  assert.equal(document.querySelectorAll('.core').length, 4, 'choix retenu');
  click(tile()); await settle();
  assert.equal(document.querySelectorAll('.core').length, 0, 'second clic : replié');
  assert.doesNotMatch(document.querySelector('#page').textContent, /null(?![a-z])|undefined|NaN/);
  assert.deepEqual(errors.map(e => e.message), []);
});

// Signalé : à 1,8 %, la courbe du processeur (échelle 0 à 100 %) restait collée en bas, invisible.
test('processeur du NAS : la courbe se voit même quand le NAS est peu chargé', async () => {
  const { ctx, document, errors } = browser();
  ctx.replies['/api/host'] = { cores: 2, history: [{ t: 1, total: 1.2, cores: [1, 1.4] }, { t: 2, total: 2.5, cores: [0.5, 4.5] }, { t: 3, total: 1.8, cores: [1, 2.6] }] };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  // Hauteur occupée par la courbe : part de la hauteur entre le bas et son point le plus haut.
  const rise = svg => {
    const height = +svg.attrs.viewBox.split(' ')[3];
    const d = /<path d="([^"]+)" fill="none"/.exec(svg.html)[1];
    const ys = [...d.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map(m => +m[1]);
    return (height - Math.min(...ys)) / height;
  };
  const tile = document.querySelectorAll('.tile').find(t => /Processeur/.test(t.textContent));
  assert.ok(rise(tile.querySelector('.trend').children[0]) > 0.15, 'courbe du total bien visible');
  click(tile); await settle();
  const cores = document.querySelectorAll('.core').map(c => c.children.find(n => n.tagName === 'svg'));
  assert.ok(rise(cores[1]) > 0.4, 'cœur le plus chargé : bien visible');
  assert.ok(rise(cores[1]) > rise(cores[0]), 'même échelle pour tous les cœurs : on peut les comparer');
  assert.deepEqual(errors.map(e => e.message), []);
});

// Demandé : un compteur dessiné dans la tuile, en plus de la courbe (anneau qui se remplit de 0 à 100 %).
test('processeur du NAS : anneau-jauge à côté du chiffre, rempli selon l’utilisation, couleur selon la charge', async () => {
  for (const [total, fillPart, level] of [[37.5, '37.5', 'ok'], [72, '72', 'warn'], [96, '96', 'err'], [140, '100', 'err']]) {
    const { ctx, document, errors } = browser();
    ctx.replies['/api/host'] = { cores: 2, history: [{ t: 1, total: 10, cores: [5, 15] }, { t: 2, total, cores: [total, total] }] };
    vm.runInContext(bundle, ctx);
    await ctx.__app.startApp(); await settle();
    const tile = document.querySelectorAll('.tile').find(t => /Processeur/.test(t.textContent));
    const ring = tile.querySelector('.ring');
    assert.ok(ring, 'anneau présent');
    assert.match(ring.children[0].html, new RegExp(`stroke-dasharray="${fillPart} 100"`), `rempli à ${fillPart} %`);
    assert.ok(ring.className.includes(level), `couleur ${level}`);
    assert.match(ring.attrs['aria-label'], /du processeur/);
    assert.match(tile.querySelector('.val').textContent, /^\d+ %$/, 'le chiffre reste seul (l’anneau n’ajoute pas de texte)');
    assert.ok(tile.querySelector('.trend'), 'la courbe est toujours là');
    assert.deepEqual(errors.map(e => e.message), []);
  }
});

// Idée a (acceptée) : la tuile Mémoire comme celle du processeur (NAS entier, anneau, conteneurs à part).
test('mémoire du NAS : anneau rempli (part utilisée), chiffre seul, total en haut, conteneurs dessous', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  const tile = document.querySelectorAll('.tile').find(t => /Mémoire/.test(t.textContent));
  assert.match(tile.querySelector('.ring').children[0].html, /stroke-dasharray="75 100"/, '12 Go sur 16 = 75 %');
  assert.equal(tile.querySelector('.val').textContent, '75 %', 'harmonisé avec le processeur : un pourcentage');
  assert.match(tile.querySelector('.sub').textContent, /11,2 Go sur 15 Go/, 'le maximum (100 %) écrit en clair');
  assert.ok(tile.querySelector('.ring').className.includes('warn'), 'orange au-delà de 60 %');
  assert.match(tile.querySelector('.ring').attrs['aria-label'], /de la mémoire/);
  assert.match(tile.querySelector('.sub').textContent, /conteneurs /);
  assert.ok(tile.querySelector('.trend'), 'courbe toujours là');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('mémoire du NAS illisible : on retombe sur les conteneurs, sans erreur', async () => {
  const { ctx, document, errors } = browser();
  ctx.replies['/api/host'] = { cores: 4, memTotal: 0, history: [{ t: 1, total: 30, cores: [10, 20, 40, 50] }, { t: 2, total: 37.5, cores: [20, 30, 40, 60] }] };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  const tile = document.querySelectorAll('.tile').find(t => /Mémoire/.test(t.textContent));
  assert.ok(!tile.querySelector('.ring'));
  assert.doesNotMatch(document.querySelector('#page').textContent, /null(?![a-z])|undefined|NaN/);
  assert.deepEqual(errors.map(e => e.message), []);
});

// Signalé : la courbe de la tuile Processeur ne se voyait pas. Le dessin n'avait pas de taille fixée : plus grand que sa
// case, le bas (là où est la courbe d'un NAS peu chargé) était coupé. Courbe sur sa propre ligne, taille fixée.
test('tuiles Processeur et Mémoire : courbe sur sa propre ligne, dessin de taille fixée ; même disposition', async () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  assert.match(css, /\.tile \.trend svg\{[^}]*width:100%[^}]*height:\d+px/, 'taille du dessin fixée');
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  for (const name of ['Processeur', 'Mémoire']) {
    const tile = document.querySelectorAll('.tile').find(t => new RegExp(name).test(t.textContent));
    const kids = tile.children.map(n => n.className.split(' ')[0]);
    assert.deepEqual(kids, ['lbl', 'valrow', 'sub', 'trend'], `${name} : titre, jauge et chiffre, détails, courbe`);
    assert.equal(tile.querySelector('.trend').children[0].tagName, 'svg');
  }
  assert.deepEqual(errors.map(e => e.message), []);
});

// Idée b (acceptée) : tuile Disques, même allure que Processeur et Mémoire ; le disque le plus rempli en avant.
test('disques : tuile (le plus rempli en avant), détail de chaque disque au clic, alerte en rouge', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  const tile = () => document.querySelectorAll('.tile').find(t => /Disques/.test(t.textContent));
  assert.ok(tile(), 'tuile présente');
  assert.deepEqual(tile().children.map(n => n.className.split(' ')[0]), ['lbl', 'valrow', 'sub', 'dbars'], 'même disposition que les autres');
  assert.equal(tile().querySelector('.val').textContent, '93 %', 'le plus rempli');
  assert.ok(tile().querySelector('.ring').className.includes('err'));
  assert.match(tile().querySelector('.sub').textContent, /Disque aaaa1111/);
  assert.match(tile().querySelector('.sub').textContent, /libres/);
  assert.equal(tile().querySelectorAll('.dbar').length, 2, 'une petite barre par disque');
  // Demandé : barres horizontales (plus harmonieux) ; elles se remplissent en largeur, la plus remplie en haut.
  assert.match(tile().querySelectorAll('.dbar')[0].children[0].style.cssText, /^width:93%/);
  assert.equal(document.querySelectorAll('.disk').length, 0, 'détail replié au départ');
  click(tile()); await settle();
  const rows = document.querySelectorAll('.disk');
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /Disque aaaa1111/, 'le plus rempli en premier');
  assert.match(rows[0].textContent, /\/srv\/dev-disk-by-uuid-aaaa1111/);
  assert.match(rows[0].textContent, /Docker/, 'disque qui porte Docker signalé');
  assert.ok(rows[0].className.includes('full'), 'au-delà du seuil : en rouge');
  assert.ok(!rows[1].className.includes('full'));
  assert.doesNotMatch(document.querySelector('#page').textContent, /null(?![a-z])|undefined|NaN/);
  click(tile()); await settle();
  assert.equal(document.querySelectorAll('.disk').length, 0, 'second clic : replié');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('disques : /srv pas encore montré (ancienne installation) : le détail dit quoi faire ; aucun disque : pas de tuile', async () => {
  let r = browser();
  r.ctx.replies['/api/disks'] = { visible: false, alert: 90, list: [{ key: 'docker', name: 'Docker (images et conteneurs)', path: null, fs: '', size: 64e9, used: 20e9, free: 44e9, pct: 31.3, docker: true }] };
  vm.runInContext(bundle, r.ctx);
  await r.ctx.__app.startApp(); await settle();
  click(r.document.querySelectorAll('.tile').find(t => /Disques/.test(t.textContent))); await settle();
  assert.match(r.document.querySelector('#diskpanel').textContent, /docker compose up -d/);
  assert.doesNotMatch(r.document.querySelector('#page').textContent, /null(?![a-z])|undefined|NaN/);
  assert.deepEqual(r.errors.map(e => e.message), []);
  r = browser();
  r.ctx.replies['/api/disks'] = { visible: false, alert: 90, list: [] };
  vm.runInContext(bundle, r.ctx);
  await r.ctx.__app.startApp(); await settle();
  assert.ok(!r.document.querySelectorAll('.tile').some(t => /Disques/.test(t.textContent)));
  assert.deepEqual(r.errors.map(e => e.message), []);
});

// Idée c (acceptée) : sauvegarde des réglages de Dockage ; Réglages › Dockage les liste et donne la commande pour en remettre une.
test('Réglages › Dockage : sauvegardes listées ; « Remettre » donne la commande complète ; « Sauvegarder maintenant »', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  ctx.replies['/api/self'] = { node: 'v24.24.0', imageAge: 0, old: false, dir: '/srv/dev-disk-by-uuid-1234/appdata/dockage' };
  ctx.replies['/api/backups'] = o => { if (o?.method === 'POST') { sent.push('post'); return { made: true, reason: null }; }
    return { list: [
      { name: '2026-12-14_10h00-nouvelle-version', kind: 'nouvelle-version', at: Date.parse('2026-12-14T10:00:00'), size: 2048 },
      { name: '2026-12-13_04h00-quotidienne', kind: 'quotidienne', at: Date.parse('2026-12-13T04:00:00'), size: 1900 },
      { name: '../../etc;rm -rf', kind: 'manuelle', at: 1, size: 1 },
    ] }; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages/dockage'; ctx.__app.route(); await settle();
  const card = document.querySelector('#cardbackups');
  assert.ok(card, 'carte présente');
  const rows = card.querySelectorAll('.bkrow');
  assert.equal(rows.length, 2, 'nom inattendu : ignoré');
  assert.match(rows[0].textContent, /nouvelle version/); assert.match(rows[1].textContent, /quotidienne/);
  assert.doesNotMatch(card.textContent, /etc;rm/);
  click(findButton(rows[1], /Remettre/)); await settle();
  const cmd = card.querySelector('pre').textContent;
  assert.equal(cmd, 'cd /srv/dev-disk-by-uuid-1234/appdata/dockage\ndocker compose stop\ncp -a data/db.json data/db.json.avant-restauration\ncp -a data/sauvegardes/2026-12-13_04h00-quotidienne/db.json data/db.json\ndocker compose start');
  assert.match(card.textContent, /SECRET_KEY/, 'rappel : le .env n’est pas sauvegardé');
  click(findButton(card, /Sauvegarder maintenant/)); await settle();
  assert.deepEqual(sent, ['post']);
  assert.doesNotMatch(card.textContent, /null(?![a-z])|undefined|NaN/);
  assert.deepEqual(errors.map(e => e.message), []);
});

// Demandé : jauges sans vert, aux couleurs dominantes (violet → cyan) ; orange et rouge gardés pour alerter.
test('jauges : dégradé violet → cyan quand tout va bien (plus de vert) ; orange et rouge seulement pour alerter', async () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  assert.doesNotMatch(css, /\.ring\.ok \.ring-fg\{[^}]*var\(--ok\)/, 'plus de vert');
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  const svg = document.querySelectorAll('.tile').find(t => /Processeur/.test(t.textContent)).querySelector('.ring').children[0];
  assert.match(svg.html, /linearGradient/); assert.match(svg.html, /#8b7bff/); assert.match(svg.html, /#2fd4f0/);
  assert.match(svg.html, /class="ring-fg" stroke="url\(#/);
  assert.deepEqual(errors.map(e => e.message), []);
});

// Demandé : tuiles « En marche » et « Mises à jour » trop grosses pour peu d'information : même disposition que les autres.
// Demandé : l'anneau n'était pas lisible : enlevé. Un petit carré par conteneur : actif aux couleurs du thème, arrêté rouge (malade : orange).
test('tuile Conteneurs : pas d’anneau ; un carré par conteneur, actif aux couleurs du thème, arrêté rouge ; les arrêtés nommés', async () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  assert.match(css, /\.cdot\{[^}]*background:var\(--grad\)/, 'actif : couleurs du thème');
  assert.match(css, /\.cdot\.off\{[^}]*background:var\(--err\)/, 'arrêté : rouge');
  assert.match(css, /\.cdot\.sick\{[^}]*background:var\(--warn\)/, 'en mauvaise santé : orange');
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  const tile = document.querySelectorAll('.tile')[0];
  assert.match(tile.querySelector('.lbl').textContent, /Conteneurs/);
  assert.ok(!tile.querySelector('.ring'), 'plus d’anneau');
  assert.equal(tile.querySelector('.val').textContent, '2 / 3');
  assert.match(tile.querySelector('.sub').textContent, /2 en marche · 1 arrêté : vieux/, 'les arrêtés sont nommés');
  const dots = tile.querySelectorAll('.cdot');
  assert.equal(dots.length, 3);
  assert.ok(dots[0].className.includes('off')); assert.match(dots[0].attrs.title, /vieux/);
  assert.deepEqual(errors.map(e => e.message), []);
});

test('tuile Conteneurs : 38 conteneurs, un arrêté, un malade : les problèmes en premier', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  const many = Array.from({ length: 38 }, (_, i) => ({ id: String(i).padStart(64, '0'), name: `app${i}`, image: 'x', state: i === 7 ? 'exited' : 'running', status: 'Up', health: i === 3 ? 'unhealthy' : null, ports: [], project: null, check: { state: 'uptodate' } }));
  ctx.__app.S.overviewPatch = o => ({ ...o, containers: many });
  await ctx.__app.startApp(); await settle();
  const tile = document.querySelectorAll('.tile')[0];
  assert.match(tile.querySelector('.sub').textContent, /37 en marche · 1 arrêté : app7 · 1 en mauvaise santé/);
  const dots = tile.querySelectorAll('.cdot');
  assert.equal(dots.length, 38);
  assert.ok(dots[0].className.includes('off') && dots[1].className.includes('sick'), 'arrêtés, puis malades, puis les autres');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('tuile Mises à jour : nombre, détail, bouton « Voir et mettre à jour » qui ouvre la page ; rien à faire : bouton de recherche', async () => {
  let r = browser();
  vm.runInContext(bundle, r.ctx);
  await r.ctx.__app.startApp(); await settle();
  let tile = r.document.querySelectorAll('.tile')[1];
  assert.deepEqual(tile.children.map(n => n.className.split(' ')[0]), ['lbl', 'valrow', 'sub', 'tileact']);
  assert.equal(tile.querySelector('.val').textContent, '1');
  assert.match(tile.querySelector('.sub').textContent, /disponible/);
  click(findButton(tile, /Voir et mettre à jour/)); await settle();
  assert.equal(r.ctx.__app.location.hash, '#/mises-a-jour');
  assert.deepEqual(r.errors.map(e => e.message), []);
  r = browser();
  vm.runInContext(bundle, r.ctx);
  r.ctx.__app.S.overviewPatch = o => ({ ...o, containers: o.containers.map(c => ({ ...c, check: c.check?.state === 'update' ? { state: 'uptodate' } : c.check })) });
  await r.ctx.__app.startApp(); await settle();
  tile = r.document.querySelectorAll('.tile')[1];
  assert.equal(tile.querySelector('.val').textContent, '0');
  assert.match(tile.querySelector('.sub').textContent, /tout est à jour/);
  assert.ok(findButton(tile, /Rechercher/), 'bouton pour chercher maintenant');
  assert.deepEqual(r.errors.map(e => e.message), []);
});

test('page Mises à jour : les mises à jour disponibles sont cochées d’office ; « Mettre à jour la sélection » envoie les cochées', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  ctx.replies['/api/updates/all'] = o => { sent.push(JSON.parse(o.body)); return { queued: JSON.parse(o.body).names }; };
  vm.runInContext(bundle, ctx);
  ctx.__app.S.overviewPatch = o => ({ ...o, containers: [...o.containers,
    { id: 'd'.repeat(64), name: 'sonarr', image: 'lscr.io/linuxserver/sonarr', state: 'running', status: 'Up', health: null, ports: [], project: 'media', check: { state: 'update', at: Date.now() } }] });
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/mises-a-jour'; ctx.__app.route(); await settle();
  const page = document.querySelector('#page');
  const boxes = [...page.walk()].filter(n => n.tagName === 'input' && n.className.includes('upsel'));
  assert.equal(boxes.length, 2, 'une case par mise à jour disponible');
  assert.ok(boxes.every(b => b.checked), 'cochées d’office');
  let go = findButton(page, /Mettre à jour la sélection/);
  assert.match(go.textContent, /\(2\)/);
  // Décocher sonarr : seul jellyfin part.
  const sonarr = boxes.find(b => b.attrs['aria-label'].includes('sonarr'));
  sonarr.checked = false; for (const fn of sonarr.listeners.change || []) fn({ target: sonarr, currentTarget: sonarr }); await settle();
  go = findButton(document.querySelector('#page'), /Mettre à jour la sélection/);
  assert.match(go.textContent, /\(1\)/);
  click(go); await settle();
  click(findButton(document.querySelector('.modal'), /Mettre à jour/)); await settle();
  assert.deepEqual(sent, [{ names: ['jellyfin'] }]);
  assert.deepEqual(errors.map(e => e.message), []);
});

// Paramètres › Apparence : thème et mode, appliqués tout de suite, enregistrés pour tous les appareils.
test('apparence : le thème enregistré est appliqué dès l’ouverture de la page', async () => {
  const { ctx, document, errors } = browser();
  ctx.replies['/api/ui'] = { theme: 'ocean', mode: 'light' };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  assert.equal(document.documentElement.dataset.accent, 'ocean');
  assert.equal(document.documentElement.dataset.mode, 'light');
  const saved = JSON.parse(ctx.localStorage.getItem('dockage.ui'));
  assert.equal(saved.theme, 'ocean', 'retenu pour le prochain chargement (pas de flash)');
  assert.equal(saved.mode, 'light');
  assert.equal(saved.bg, 'graphite');
  assert.equal(saved.density, 'comfortable');
  assert.equal(saved.anim, 'aucune');
  assert.equal(saved.progress, 'aucun');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('Paramètres › Apparence : 8 thèmes, 3 modes et densité ; un clic applique et enregistre ; « automatique » suit l’appareil', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  ctx.replies['/api/ui'] = o => { if (o?.method === 'PUT') { const b = JSON.parse(o.body); sent.push(b); return { theme: 'violet', mode: 'dark', density: 'comfortable', ...b }; } return { theme: 'violet', mode: 'dark', density: 'comfortable' }; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages/apparence'; ctx.__app.route(); await settle();
  assert.match(document.querySelector('#page').textContent, /Paramètres/);
  const card = document.querySelector('#cardlook');
  const swatches = card.querySelector('.swatches').querySelectorAll('.swatch');
  assert.deepEqual(swatches.map(b => b.textContent.trim()), ['Violet', 'Bleu ciel', 'Émeraude', 'Turquoise', 'Indigo', 'Ambre', 'Corail', 'Graphite']);
  assert.equal(swatches[0].attrs['aria-pressed'], 'true', 'le thème actuel est marqué');
  click(findButton(card, /Émeraude/)); await settle();
  assert.equal(document.documentElement.dataset.accent, 'emerald');
  assert.deepEqual(sent.at(-1), { theme: 'emerald' });
  click(findButton(document.querySelector('#cardlook'), /^Clair$/)); await settle();
  assert.equal(document.documentElement.dataset.mode, 'light');
  assert.deepEqual(sent.at(-1), { mode: 'light' });
  click(findButton(document.querySelector('#cardlook'), /^Compact$/)); await settle();
  assert.equal(document.documentElement.dataset.density, 'compact');
  assert.deepEqual(sent.at(-1), { density: 'compact' });
  ctx.prefersLight = false;
  click(findButton(document.querySelector('#cardlook'), /Automatique/)); await settle();
  assert.equal(document.documentElement.dataset.mode, 'dark', 'appareil en sombre : sombre');
  assert.deepEqual(sent.at(-1), { mode: 'auto' });
  const sideMode = document.querySelector('#side-mode');
  assert.ok(sideMode, 'bascule clair/sombre rapide dans la barre latérale');
  click(sideMode); await settle();
  assert.equal(document.documentElement.dataset.mode, 'light', 'bascule rapide passe en mode clair');
  assert.deepEqual(sent.at(-1), { mode: 'light' });
  assert.doesNotMatch(document.querySelector('#setbody').textContent, /null(?![a-z])|undefined|NaN/);
  assert.deepEqual(errors.map(e => e.message), []);
});

test('Paramètres › Apparence : enregistrement refusé : on revient à l’apparence d’avant, avec un message', async () => {
  const { ctx, document, errors } = browser();
  ctx.replies['/api/ui'] = o => o?.method === 'PUT' ? { __status: 400, error: 'Réglage d’apparence inconnu' } : { theme: 'violet', mode: 'dark' };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages/apparence'; ctx.__app.route(); await settle();
  click(findButton(document.querySelector('#setbody'), /Ambre/)); await settle();
  assert.equal(document.documentElement.dataset.accent, 'violet', 'revenu au thème d’avant');
  assert.match(document.querySelector('#toasts').textContent, /inconnu/);
  assert.deepEqual(errors.map(e => e.message), []);
});

// Demandé : régler la transparence des fenêtres et choisir une animation de fond.
test('Réglages › Apparence : opacité des fenêtres (curseur, « par défaut ») et animation de fond (6 choix)', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  let cur = { theme: 'violet', mode: 'dark', glass: null, anim: 'halo', loginAnim: 'meme', loginGlow: true };
  ctx.replies['/api/ui'] = o => { if (o?.method === 'PUT') { const b = JSON.parse(o.body); sent.push(b); cur = { ...cur, ...b }; } return cur; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  const root = document.documentElement;
  assert.equal(root.dataset.anim, 'halo', 'animation appliquée dès l’ouverture');
  assert.equal(root.style['--glass-a'], undefined, 'opacité par défaut : rien d’imposé');
  ctx.__app.location.hash = '#/reglages/apparence'; ctx.__app.route(); await settle();
  let page = document.querySelector('#setbody');
  const range = [...page.walk()].find(n => n.tagName === 'input' && n.attrs.type === 'range');
  assert.ok(range, 'curseur présent');
  range.value = '60';
  for (const fn of range.listeners.input || []) fn({ target: range, currentTarget: range });
  assert.equal(root.style['--glass-a'], '0.6', 'appliqué pendant qu’on glisse');
  assert.equal(sent.length, 0, 'enregistré seulement en lâchant le curseur');
  for (const fn of range.listeners.change || []) fn({ target: range, currentTarget: range }); await settle();
  assert.deepEqual(sent.at(-1), { glass: 60 });
  page = document.querySelector('#setbody');
  click(findButton(page, /Par défaut/)); await settle();
  assert.deepEqual(sent.at(-1), { glass: null });
  assert.equal(root.style['--glass-a'], undefined);
  page = document.querySelector('#setbody');
  const anims = page.querySelectorAll('.animopt');
  assert.deepEqual(anims.map(b => b.querySelector('b').textContent), ['Aucune', 'Halo', 'Aurore', 'Vagues', 'Grille', 'Particules', 'Ciel étoilé', 'Lucioles', 'Pluie de caractères', 'Prisme', 'Neige']);
  for (const b of anims) assert.ok(b.querySelector('span').textContent.length > 10, 'chaque animation a sa description');
  click(anims.find(b => /Aurore/.test(b.textContent))); await settle();
  assert.equal(root.dataset.anim, 'aurore');
  assert.deepEqual(sent.at(-1), { anim: 'aurore' });
  assert.doesNotMatch(document.querySelector('#setbody').textContent, /null(?![a-z])|undefined|NaN/);
  assert.deepEqual(errors.map(e => e.message), []);
});

test('Réglages › Apparence : effets de barre de progression (6 choix avec aperçu en direct et simulation)', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  let cur = { theme: 'violet', mode: 'dark', bg: 'graphite', glass: null, anim: 'halo', progress: 'shimmer', loginAnim: 'meme', loginGlow: true, loginGlass: null };
  ctx.replies['/api/ui'] = o => { if (o?.method === 'PUT') { const b = JSON.parse(o.body); sent.push(b); cur = { ...cur, ...b }; } return cur; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  const root = document.documentElement;
  assert.equal(root.dataset.progress, 'shimmer', 'effet appliqué dès l’ouverture');
  ctx.__app.location.hash = '#/reglages/apparence'; ctx.__app.route(); await settle();
  const card = document.querySelector('#cardprogress');
  assert.ok(card, 'carte barre de progression présente');
  const opts = card.querySelectorAll('.progopt');
  assert.deepEqual(opts.map(b => b.querySelector('b').textContent), ['Sobre', 'Reflet glissant', 'Pointe lumineuse', 'Rayures animées', 'Dégradé fluide', 'Reflet + pointe']);
  assert.deepEqual(opts.map(b => b.querySelector('.pbar').attrs['data-pfx']), ['aucun', 'shimmer', 'pulse', 'rayures', 'flux', 'neon'], 'chaque choix montre son propre aperçu');
  assert.equal(opts[1].attrs['aria-pressed'], 'true', 'Reflet glissant sélectionné par défaut');
  const prev = card.querySelector('.progprev');
  assert.ok(prev && prev.querySelector('.pbar'), 'aperçu principal présent');
  click(findButton(card, /Rayures animées/)); await settle();
  assert.equal(root.dataset.progress, 'rayures');
  assert.deepEqual(sent.at(-1), { progress: 'rayures' });
  const updatedCard = document.querySelector('#cardprogress');
  assert.equal(updatedCard.querySelector('.progprev').querySelector('.pbar').attrs['data-pfx'], 'rayures');
  click(findButton(updatedCard, /Simuler/)); await settle();
  assert.match(document.querySelector('#cardprogress').querySelector('.progprev').textContent, /12 %|Téléchargement/);
  assert.deepEqual(errors.map(e => e.message), []);
});

test('animation « Particules » : un dessin en fond, retiré quand on change ; rien si l’appareil demande moins d’animations', async () => {
  const { ctx, document, errors } = browser();
  let cur = { theme: 'violet', mode: 'dark', glass: null, anim: 'particules', loginAnim: 'meme', loginGlow: true };
  ctx.replies['/api/ui'] = o => { if (o?.method === 'PUT') cur = { ...cur, ...JSON.parse(o.body) }; return cur; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  assert.ok(document.querySelector('#bgfx'), 'dessin des particules ajouté');
  ctx.__app.location.hash = '#/reglages/apparence'; ctx.__app.route(); await settle();
  click(findButton(document.querySelector('#setbody'), /Aucune/)); await settle();
  assert.ok(!document.querySelector('#bgfx'), 'retiré');
  assert.deepEqual(errors.map(e => e.message), []);
});

// Demandé : les ambiances de CometSSH (fond du mode sombre), combinées avec la couleur d'accent.
test('Réglages › Apparence : ambiance (Graphite, Nuit, Moka, Noir pur) avec description ; un clic applique et enregistre', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  let cur = { theme: 'violet', mode: 'dark', bg: 'graphite', glass: null, anim: 'halo', loginAnim: 'meme', loginGlow: true };
  ctx.replies['/api/ui'] = o => { if (o?.method === 'PUT') { const b = JSON.parse(o.body); sent.push(b); cur = { ...cur, ...b }; } return cur; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  assert.equal(document.documentElement.dataset.bg, 'graphite', 'appliquée dès l’ouverture');
  ctx.__app.location.hash = '#/reglages/apparence'; ctx.__app.route(); await settle();
  const page = document.querySelector('#setbody');
  assert.match(page.textContent, /Couleur d’accent/, 'section des couleurs renommée, comme CometSSH');
  const opts = page.querySelectorAll('.bgopt');
  assert.deepEqual(opts.map(b => b.querySelector('b').textContent), ['Graphite', 'Nuit', 'Moka', 'Noir pur']);
  assert.match(opts[0].textContent, /L’ambiance d’origine/);
  assert.match(opts[2].textContent, /Brun chaud, doux pour les yeux le soir/);
  assert.match(opts[3].textContent, /OLED/);
  assert.equal(opts[0].attrs['aria-pressed'], 'true');
  // Signalé : ni carré ni rond, des tuiles « nom + description » comme les animations.
  for (const o of opts) { assert.ok(!o.querySelector('.swatch-dot') && !o.querySelector('.bgdot'), 'pas de pastille'); assert.deepEqual(o.children.map(c => c.tagName), ['b', 'span'], 'nom + description, comme les animations'); }
  click(opts[1]); await settle();
  assert.equal(document.documentElement.dataset.bg, 'nuit');
  assert.deepEqual(sent.at(-1), { bg: 'nuit' });
  assert.match(document.querySelector('#setbody').textContent, /mode clair/, 'dit que l’ambiance ne joue qu’en sombre');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('animations de CometSSH (ciel étoilé, lucioles, pluie de caractères) : dessinées en fond, une seule à la fois', async () => {
  const { ctx, document, errors } = browser();
  let cur = { theme: 'violet', mode: 'dark', bg: 'graphite', glass: null, anim: 'ciel', loginAnim: 'meme', loginGlow: true };
  ctx.replies['/api/ui'] = o => { if (o?.method === 'PUT') cur = { ...cur, ...JSON.parse(o.body) }; return cur; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  assert.equal(document.querySelectorAll('#bgfx').length, 1, 'ciel étoilé dessiné');
  ctx.__app.location.hash = '#/reglages/apparence'; ctx.__app.route(); await settle();
  for (const name of [/Lucioles/, /Pluie de caractères/, /Particules/]) {
    click(document.querySelector('#setbody').querySelectorAll('.animopt').find(b => name.test(b.textContent))); await settle();
    assert.equal(document.querySelectorAll('#bgfx').length, 1, `${name} : un seul dessin à la fois`);
  }
  click(document.querySelector('#setbody').querySelectorAll('.animopt').find(b => /^Halo/.test(b.textContent))); await settle();
  assert.equal(document.querySelectorAll('#bgfx').length, 0, 'retiré pour une animation sans dessin');
  assert.deepEqual(errors.map(e => e.message), []);
});

// Demandé : comme CometSSH, des réglages propres à la page de connexion (animation, halos).
test('page de connexion : sa propre animation et ses halos ; l’application garde la sienne', async () => {
  const { ctx, document, errors } = browser();
  let cur = { theme: 'violet', mode: 'dark', bg: 'graphite', glass: null, anim: 'halo', loginAnim: 'ciel', loginGlow: false };
  ctx.replies['/api/ui'] = o => { if (o?.method === 'PUT') cur = { ...cur, ...JSON.parse(o.body) }; return cur; };
  vm.runInContext(bundle, ctx);
  const root = document.documentElement;
  await ctx.__app.showAuth(); await settle();
  assert.equal(root.dataset.anim, 'ciel', 'connexion : son animation');
  assert.equal(document.querySelectorAll('#bgfx').length, 1, 'ciel étoilé dessiné derrière la connexion');
  assert.equal(root.dataset.glow, 'off', 'halos coupés');
  await ctx.__app.startApp(); await settle();
  assert.equal(root.dataset.anim, 'halo', 'application : la sienne');
  assert.equal(document.querySelectorAll('#bgfx').length, 0);
  assert.equal(root.dataset.glow, 'on', 'les halos ne concernent que la connexion');
  cur.loginAnim = 'meme';
  await ctx.__app.showAuth(); await settle();
  assert.equal(root.dataset.anim, 'halo', '« Comme l’application »');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('Réglages › Apparence : carte « Page de connexion » (animation, halos)', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  let cur = { theme: 'violet', mode: 'dark', bg: 'graphite', glass: null, anim: 'halo', loginAnim: 'meme', loginGlow: true };
  ctx.replies['/api/ui'] = o => { if (o?.method === 'PUT') { const b = JSON.parse(o.body); sent.push(b); cur = { ...cur, ...b }; } return cur; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages/apparence'; ctx.__app.route(); await settle();
  click(findButton(document.querySelector('#setbody'), /^Page de connexion$/)); await settle();
  let card = document.querySelector('#cardlogin');
  assert.ok(card, 'carte présente');
  assert.ok(card.querySelector('.login-prev'), 'aperçu miniature en direct présent');
  const opts = card.querySelectorAll('.loginopt');
  assert.deepEqual(opts.map(b => b.querySelector('b').textContent), ['Comme l’application', 'Aucune', 'Halo', 'Aurore', 'Vagues', 'Grille', 'Particules', 'Ciel étoilé', 'Lucioles', 'Pluie de caractères', 'Prisme', 'Neige']);
  assert.equal(opts[0].attrs['aria-pressed'], 'true');
  click(findButton(card, /Lucioles/)); await settle();
  assert.deepEqual(sent.at(-1), { loginAnim: 'lucioles' });
  assert.equal(document.documentElement.dataset.anim, 'halo', 'on est dans l’application : son animation ne change pas');
  card = document.querySelector('#cardlogin');
  const sw = [...card.walk()].find(n => n.tagName === 'input' && n.attrs.type === 'checkbox');
  assert.ok(sw && sw.checked, 'halos : interrupteur allumé');
  sw.checked = false;
  for (const fn of sw.listeners.change || []) fn({ target: sw, currentTarget: sw }); await settle();
  assert.deepEqual(sent.at(-1), { loginGlow: false });
  assert.deepEqual(errors.map(e => e.message), []);
});

test('Réglages › Apparence : mode anti coil whine coupe les effets GPU et masque les options bruyantes', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  let cur = { theme: 'violet', mode: 'dark', bg: 'graphite', glass: null, anim: 'ciel', progress: 'neon', loginAnim: 'pluie', loginGlow: true, antiCoilWhine: false };
  ctx.replies['/api/ui'] = o => { if (o?.method === 'PUT') { const b = JSON.parse(o.body); sent.push(b); cur = { ...cur, ...b }; } return cur; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  assert.ok(document.querySelector('#bgfx'), 'canvas actif avant activation du mode silencieux');
  ctx.__app.location.hash = '#/reglages/apparence'; ctx.__app.route(); await settle();
  const sw = [...document.querySelector('#cardlook').walk()].find(n => n.tagName === 'input' && n.attrs['aria-label'] === 'Mode anti coil whine');
  assert.ok(sw && !sw.checked, 'interrupteur anti coil whine présent et éteint');
  sw.checked = true;
  for (const fn of sw.listeners.change || []) fn({ target: sw, currentTarget: sw }); await settle();
  assert.deepEqual(sent.at(-1), { antiCoilWhine: true, anim: 'aucune', loginAnim: 'meme', progress: 'aucun' });
  assert.equal(document.documentElement.dataset.antiCoilWhine, 'on');
  assert.equal(document.documentElement.dataset.anim, 'aucune');
  assert.equal(document.documentElement.dataset.progress, 'aucun');
  assert.equal(document.querySelector('#bgfx'), null, 'canvas supprimé');
  assert.deepEqual(document.querySelector('#cardbg').querySelectorAll('.animopt').map(b => b.querySelector('b').textContent), ['Aucune', 'Halo', 'Aurore'], 'seuls les fonds statiques sont proposés');
  assert.equal(document.querySelector('#cardprogress').querySelectorAll('.progopt').length, 0, 'effets animés de barre masqués');
  click(findButton(document.querySelector('#setbody'), /^Page de connexion$/)); await settle();
  assert.deepEqual(document.querySelector('#cardlogin').querySelectorAll('.loginopt').map(b => b.querySelector('b').textContent), ['Comme l’application', 'Aucune', 'Halo', 'Aurore'], 'seuls les fonds statiques sur la connexion');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('multi-serveurs : onglets Tous / Local / chaque serveur, mise à jour groupée ou par serveur', async () => {
  const { ctx, document, errors } = browser();
  const vpsId = 'a1b2c3d4e5f60718';
  const roId = 'b1c2d3e4f5a60718';
  const offId = 'c1d2e3f4a5b60718';
  const calls = [];

  const localOverview = {
    ...ctx.replies['/api/overview'],
    containers: [
      { id: 'a'.repeat(64), name: 'jellyfin', image: 'jellyfin/jellyfin:latest', state: 'running', status: 'Up', health: 'healthy', ports: [], project: 'media', auto: true, check: { state: 'update', at: Date.now() } },
    ],
  };
  const vpsOverview = {
    host: { name: 'vps-prod', version: '27.1', cpus: 2, mem: 4e9 },
    node: { id: vpsId, name: 'VPS-Prod', readOnly: false },
    lastCheck: Date.now(), checking: false, schedule: { checkHours: 6, autoTime: '04:00' },
    containers: [
      { id: 'e'.repeat(64), name: 'nginx', image: 'nginx:latest', state: 'running', status: 'Up', health: null, ports: [], project: 'web', auto: false, check: { state: 'update', at: Date.now() } },
    ],
  };
  const allOverview = {
    node: { id: 'all', name: 'Tous les serveurs', readOnly: false },
    nodes: [
      { id: 'local', name: 'Local', online: true, readOnly: false, containersCount: 1, runningCount: 1, updatesCount: 1 },
      { id: vpsId, name: 'VPS-Prod', online: true, readOnly: false, containersCount: 1, runningCount: 1, updatesCount: 1 },
      { id: roId, name: 'NAS-RO', online: true, readOnly: true, containersCount: 1, runningCount: 1, updatesCount: 1 },
      { id: offId, name: 'NAS-Off', online: false, readOnly: false, error: 'Hors ligne', containersCount: 0, runningCount: 0, updatesCount: 0 },
    ],
    host: { name: 'Tous les serveurs', version: '27.0', cpus: 6, mem: 12e9 },
    lastCheck: Date.now(), checking: false, schedule: { checkHours: 6, autoTime: '04:00' },
    containers: [
      { ...localOverview.containers[0], nodeId: 'local', nodeName: 'Local', readOnly: false, nodeCpus: 4 },
      { ...vpsOverview.containers[0], nodeId: vpsId, nodeName: 'VPS-Prod', readOnly: false, nodeCpus: 2 },
      { id: 'f'.repeat(64), name: 'grafana', image: 'grafana/grafana:latest', state: 'running', status: 'Up', health: null, ports: [], project: 'obs', auto: false, nodeId: roId, nodeName: 'NAS-RO', readOnly: true, nodeCpus: 2, check: { state: 'update', at: Date.now() } },
    ],
  };

  ctx.replies['/api/agents'] = {
    local: { updates: 1 },
    agents: [
      { id: vpsId, name: 'VPS-Prod', online: true, readOnly: false, updates: 1, containers: 1, running: 1 },
      { id: roId, name: 'NAS-RO', online: true, readOnly: true, updates: 1, containers: 1, running: 1 },
      { id: offId, name: 'NAS-Off', online: false, readOnly: false, updates: 0, containers: 0, running: 0 },
    ],
  };
  const origFetch = ctx.fetch;
  ctx.fetch = async (url, opts = {}) => {
    const [pathPart, qs] = url.split('?');
    const node = new URLSearchParams(qs || '').get('node');
    if (pathPart === '/api/overview') {
      const body = node === 'all' ? allOverview : node === vpsId ? vpsOverview : localOverview;
      return { ok: true, status: 200, json: async () => body };
    }
    if (pathPart === '/api/jobs') {
      const body = node === vpsId ? [] : node === 'all' ? [{ id: 'j1', name: 'jellyfin', nodeId: 'local', nodeName: 'Local', state: 'ok', steps: [], at: Date.now(), result: 'mis à jour' }] : ctx.replies['/api/jobs'];
      return { ok: true, status: 200, json: async () => body };
    }
    if (pathPart === '/api/updates/all') {
      const body = JSON.parse(opts.body);
      calls.push({ node: node || 'local', body });
      return { ok: true, status: 200, json: async () => (node === 'all' ? { queued: [{ node: 'local', name: 'jellyfin' }, { node: vpsId, name: 'nginx' }], errors: [] } : { queued: body.names || [] }) };
    }
    return origFetch(url, opts);
  };

  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/mises-a-jour'; ctx.__app.route(); await settle();

  // Onglets présents : Tous, Local, VPS-Prod, NAS-RO, NAS-Off
  const tabs = () => document.querySelectorAll('.srvtab');
  assert.deepEqual(tabs().map(t => t.children.find(c => c.tagName === 'span' && !c.className).textContent), ['Tous', 'Local', 'VPS-Prod', 'NAS-RO', 'NAS-Off']);

  // Cliquer sur l'onglet « Tous »
  click(tabs()[0]); await settle();
  assert.equal(ctx.__app.S.node, 'all');
  const pageText = document.querySelector('#page').textContent;
  assert.match(pageText, /jellyfin/);
  assert.match(pageText, /nginx/);
  assert.match(pageText, /Hors ligne \(non inclus\) : NAS-Off/);
  assert.doesNotMatch(pageText, /null(?![a-z])|undefined|NaN/);

  // 2 conteneurs sélectionnables (Local + VPS-Prod ; NAS-RO est en lecture seule donc exclu)
  const boxes = [...document.querySelector('#page').walk()].filter(n => n.tagName === 'input' && n.className.includes('upsel'));
  assert.equal(boxes.length, 2, 'NAS-RO en lecture seule non coché');
  const goAll = findButton(document.querySelector('#page'), /Mettre à jour la sélection \(2\)/);
  assert.ok(goAll, 'bouton mise à jour groupée présent');
  click(goAll); await settle();
  click(findButton(document.querySelector('.modal'), /Mettre à jour/)); await settle();
  assert.deepEqual(calls[0], {
    node: 'all',
    body: { targets: [{ node: 'local', names: ['jellyfin'] }, { node: vpsId, names: ['nginx'] }] },
  });
  // La fenêtre pop-up de progression s'ouvre automatiquement ; on la réduit avant de changer d'onglet
  const upModal = document.querySelector('.upmodal');
  assert.ok(upModal, 'pop-up de suivi ouverte après lancement');
  click(findButton(upModal, /Réduire|Fermer/)); await settle();

  // Cliquer sur l'onglet « VPS-Prod » : mise à jour uniquement sur ce serveur
  click(tabs().find(t => t.textContent.includes('VPS-Prod'))); await settle();
  assert.equal(ctx.__app.S.node, vpsId);
  assert.match(document.querySelector('#page').textContent, /nginx/);
  assert.doesNotMatch(document.querySelector('#page').textContent, /jellyfin/);
  const goVps = findButton(document.querySelector('#page'), /Mettre à jour la sélection \(1\)/);
  click(goVps); await settle();
  click(findButton(document.querySelector('.modal'), /Mettre à jour/)); await settle();
  assert.deepEqual(calls[1], { node: vpsId, body: { names: ['nginx'] } });

  // Vue Conteneurs en mode « Tous » : se construit sans erreur ni valeur vide
  click(tabs()[0]); await settle();
  ctx.__app.location.hash = '#/conteneurs'; ctx.__app.route(); await settle();
  const cText = document.querySelector('#page').textContent;
  assert.match(cText, /jellyfin/);
  assert.match(cText, /nginx/);
  assert.match(cText, /Serveurs/);
  assert.doesNotMatch(cText, /null(?![a-z])|undefined|NaN|\[object/);
  assert.ok(!document.querySelector('#nodeswitch'), 'plus de sélecteur Serveur actif dans la barre latérale');

  // Page Serveurs : tableau de bord avec statistiques en direct (Local + agents)
  ctx.replies['/api/servers/summary'] = {
    local: {
      id: 'local', name: 'Serveur local', online: true, readOnly: false, hostname: 'nas', dockerVersion: '27.0',
      cpus: 4, memTotal: 16e9, containers: 3, running: 2, stopped: 1, unhealthy: 0, updates: 1,
      cpuPct: 24.5, cpuHistory: [20, 24.5], memUsed: 6e9, memPct: 37.5, memHistory: [5.5e9, 6e9],
      diskAlert: 90, topDisk: { name: 'Disque système', pct: 42.1, free: 30e9, size: 64e9 }, disksCount: 2,
    },
    agents: [
      {
        id: vpsId, name: 'VPS-Prod', online: true, readOnly: false, readOnlyPolicy: false, hostname: 'vps-prod', dockerVersion: '27.1',
        fingerprint: 'a'.repeat(64), cpus: 2, memTotal: 4e9, containers: 5, running: 5, stopped: 0, unhealthy: 0, updates: 1,
        cpuPct: 12.0, cpuHistory: [10, 12], memUsed: 1.5e9, memPct: 37.5, memHistory: [1.4e9, 1.5e9],
        diskAlert: 90, topDisk: { name: 'Disque système', pct: 55.0, free: 20e9, size: 45e9 }, disksCount: 1,
      },
      {
        id: offId, name: 'NAS-Off', online: false, readOnly: false, readOnlyPolicy: false, lastSeen: Date.now() - 3600e3,
        containers: 2, running: 0, stopped: 2, unhealthy: 0, updates: 0, cpus: 0, memTotal: 0,
        cpuPct: null, cpuHistory: [], memUsed: null, memPct: null, memHistory: [], topDisk: null, disksCount: 0,
      },
    ],
  };
  ctx.__app.location.hash = '#/serveurs'; ctx.__app.route(); await settle();
  const sText = document.querySelector('#page').textContent;
  assert.match(sText, /2 \/ 3/, '2 serveurs en ligne sur 3');
  assert.match(sText, /Serveur local/);
  assert.match(sText, /VPS-Prod/);
  assert.match(sText, /NAS-Off/);
  assert.match(sText, /25 %/, 'CPU local affiché');
  assert.match(sText, /12 %/, 'CPU VPS-Prod affiché');
  assert.match(sText, /Disque système/);
  assert.doesNotMatch(sText, /null(?![a-z])|undefined|NaN|\[object/);
  assert.deepEqual(errors.map(e => e.message), []);
});

test('barre de progression : pop-up unifiée (individuelle et lot) + barre réduite sans doublon', async () => {
  // 1. Mise à jour individuelle : mini-barre en haut quand réduite, puis ouverture de la pop-up unifiée
  {
    const { ctx, document, errors } = browser();
    ctx.replies['/api/jobs'] = [
      { id: 'j1', name: 'jellyfin', state: 'running', progress: 42, phase: 'Téléchargement de l’image…', steps: [{ at: Date.now(), text: 'Téléchargement' }], at: Date.now() },
    ];
    vm.runInContext(bundle, ctx);
    await ctx.__app.startApp(); await settle();
    assert.match(document.querySelector('#page').textContent, /Mise à jour · 42 %/);
    ctx.__app.location.hash = '#/mises-a-jour'; ctx.__app.route(); await settle();
    const mini = document.querySelector('.upprog-mini');
    assert.ok(mini, 'barre compacte présente quand la pop-up est réduite');
    assert.match(mini.textContent, /42 %/);
    // Pas de doublon en bas dans Opérations récentes pendant qu'il tourne
    assert.doesNotMatch(document.querySelector('#page').textContent, /Opérations récentes/);
    // Clic sur « Voir le suivi » → ouvre la pop-up unifiée
    click(findButton(mini, /Voir le suivi/)); await settle();
    const modal = document.querySelector('.upmodal');
    assert.ok(modal, 'pop-up de suivi ouverte');
    assert.match(modal.textContent, /Mise à jour de jellyfin/);
    assert.match(modal.textContent, /42 %/);
    assert.match(modal.textContent, /Téléchargement de l’image/);
    assert.equal(modal.querySelector('.pbar').attrs['aria-valuenow'], '42');
    click(findButton(modal, /Réduire/)); await settle();
    assert.ok(!document.querySelector('.upmodal'), 'pop-up réduite');
    // Tiroir → onglet Mise à jour : vraie barre de progression
    await ctx.__app.openDrawer('a'.repeat(64), 'maj'); await settle();
    const drawer = document.querySelector('.drawer');
    assert.match(drawer.textContent, /42 %/);
    assert.equal(drawer.querySelector('.pbar').attrs['aria-valuenow'], '42');
    assert.deepEqual(errors.map(e => e.message), []);
  }

  // 2. Mise à jour groupée (lot : 1 terminé, 1 en cours à 50 %, 1 en attente → 50 % global dans la pop-up)
  {
    const { ctx, document, errors } = browser();
    const now = Date.now();
    ctx.replies['/api/jobs'] = [
      { id: 'j3', name: 'radarr', state: 'queued', progress: 0, phase: 'En attente…', steps: [], at: now },
      { id: 'j2', name: 'sonarr', state: 'running', progress: 50, phase: 'Extraction de l’image…', steps: [{ at: now, text: 'Extraction…' }], at: now - 500 },
      { id: 'j1', name: 'jellyfin', state: 'ok', progress: 100, result: 'mis à jour', steps: [], at: now - 1000, end: now - 100 },
    ];
    vm.runInContext(bundle, ctx);
    await ctx.__app.startApp(); await settle();
    ctx.__app.location.hash = '#/mises-a-jour'; ctx.__app.route(); await settle();
    click(findButton(document.querySelector('.upprog-mini'), /Voir le suivi/)); await settle();
    const modal = document.querySelector('.upmodal');
    assert.ok(modal, 'pop-up de progression de lot présente');
    assert.match(modal.textContent, /1\/3/);
    assert.match(modal.textContent, /50 %/);
    assert.match(modal.textContent, /sonarr/);
    assert.match(modal.textContent, /radarr/);
    assert.match(modal.textContent, /jellyfin/);
    assert.match(modal.textContent, /Extraction de l’image/);
    assert.equal(modal.querySelector('.pbar').attrs['aria-valuenow'], '50');
    assert.deepEqual(errors.map(e => e.message), []);
  }
});

test('mobile : le bouton menu (☰) ouvre le tiroir sans le refermer aussitôt', async () => {
  const { ctx, document, errors } = browser();
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  const side = document.querySelector('.side');
  const main = document.querySelector('.main');
  const menuBtn = [...document.querySelector('.mobile-top').walk()].find(n => n.tagName === 'button');
  let stopped = false;
  for (const fn of menuBtn.listeners.click || []) fn({ preventDefault() {}, stopPropagation() { stopped = true; }, currentTarget: menuBtn, target: menuBtn });
  if (!stopped) for (const fn of main.listeners.click || []) fn({ preventDefault() {}, stopPropagation() {}, currentTarget: main, target: menuBtn });
  assert.equal(stopped, true, 'stopPropagation empêche <main> de refermer le menu immédiatement');
  assert.ok(side.classList.contains('open'), 'le menu mobile reste ouvert');
  ctx.__app.location.hash = '#/serveurs'; ctx.__app.route(); await settle();
  assert.ok(!side.classList.contains('open'), 'le menu mobile se referme après navigation');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('page Serveurs : bouton Màj agent, modale mot de passe et barre de progression', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  const oldImg = 'sha256:' + 'a'.repeat(64);
  const newImg = 'sha256:' + 'b'.repeat(64);
  ctx.replies['/api/agents'] = {
    agents: [{ id: '1111222233334444', name: 'streambox', online: true, readOnly: false, readOnlyPolicy: false, allowSelfUpdate: true, imageId: oldImg, containers: 4, running: 4, updates: 0 }],
    local: { updates: 0 },
    localAgentImage: { id: newImg, shortId: 'bbbbbbbbbbbb' },
  };
  ctx.replies['/api/servers/summary'] = {
    local: { id: 'local', name: 'Serveur local', online: true, readOnly: false, containers: 2, running: 2, stopped: 0, unhealthy: 0, updates: 0, cpus: 4, memTotal: 8e9, cpuPct: 12, cpuHistory: [10, 12], memUsed: 2e9, memPct: 25, memHistory: [2e9, 2e9], topDisk: null, disksCount: 0 },
    agents: [{ id: '1111222233334444', name: 'streambox', online: true, readOnly: false, readOnlyPolicy: false, allowSelfUpdate: true, imageId: oldImg, selfUpdateJob: { state: 'running', progress: 42, phase: 'Envoi de l’image (12,4 Mo)…' }, containers: 4, running: 4, stopped: 0, unhealthy: 0, updates: 0, cpus: 4, memTotal: 8e9, cpuPct: 15, cpuHistory: [10, 15], memUsed: 3e9, memPct: 37.5, memHistory: [3e9, 3e9], topDisk: null, disksCount: 0 }],
    localAgentImage: { id: newImg, shortId: 'bbbbbbbbbbbb' },
  };
  ctx.replies['/api/agents/1111222233334444/self-update'] = o => { sent.push(JSON.parse(o.body)); return { started: true }; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/serveurs'; ctx.__app.route(); await settle();
  const body = document.querySelector('#srvbody');
  assert.ok(body.querySelector('.srvsu'), 'bloc de progression de mise à jour agent affiché');
  assert.match(body.querySelector('.srvsu').textContent, /42 %/);
  ctx.replies['/api/servers/summary'].agents[0].selfUpdateJob = null;
  await ctx.__app.route(); await settle();
  const btn = findButton(document.querySelector('#srvbody'), /Màj agent/);
  assert.ok(btn, 'bouton Màj agent présent quand une nouvelle image existe');
  click(btn); await settle();
  const modal = document.querySelector('.modal');
  assert.ok(modal, 'modale de confirmation mot de passe ouverte');
  const pw = [...modal.walk()].find(n => n.tagName === 'input' && n.attrs.type === 'password');
  pw.value = 'MonMotDePasse123!';
  const form = [...modal.walk()].find(n => n.tagName === 'form');
  for (const fn of form.listeners.submit || []) await fn({ preventDefault() {}, currentTarget: form });
  await settle();
  assert.deepEqual(sent, [{ password: 'MonMotDePasse123!' }]);
  assert.deepEqual(errors.map(e => e.message), []);
});

test('Réglages › Dockage : export chiffré et restauration en 2 étapes d’une archive .dockage-backup', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  ctx.replies['/api/2fa'] = { enabled: false, recoveryLeft: 0 };
  ctx.replies['/api/backups/export'] = o => {
    sent.push(['export', JSON.parse(o.body)]);
    return { filename: 'dockage-backup-2026-12-16_22h00.dockage-backup', bundle: '{"format":"dockage-backup"}', summary: { agents: [], autoCount: 0 } };
  };
  ctx.replies['/api/backups/preview'] = o => {
    sent.push(['preview', JSON.parse(o.body)]);
    return {
      summary: {
        exportedAt: Date.parse('2026-12-16T21:00:00Z'),
        appVersion: '0.1.0',
        agents: [{ id: '1111222233334444', name: 'streambox', readOnly: false }],
        autoCount: 2,
        autoSample: ['jellyfin', 'sonarr'],
        hasSchedule: true,
        schedule: { checkHours: 6, autoTime: '04:00', autoDelay: 2 },
        hasUi: true,
        startPage: 'serveurs',
        notify: { gotifyEnabled: true, gotifyUrl: 'https://gotify.test', gotifyHasToken: true, emailEnabled: false, emailHost: '', emailHasPass: false, needsSecretKey: false },
      },
    };
  };
  ctx.replies['/api/backups/import'] = o => {
    sent.push(['import', JSON.parse(o.body)]);
    return { restored: ['serveurs (1)', 'apparence & accueil'], warnings: [] };
  };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.location.hash = '#/reglages/dockage'; ctx.__app.route(); await settle();

  const card = document.querySelector('#cardportable');
  assert.ok(card, 'carte sauvegarde chiffrée présente');

  // 1. Export
  click(findButton(card, /Exporter une sauvegarde chiffrée/)); await settle();
  let modal = document.querySelector('.modal');
  assert.ok(modal, 'modale d’export ouverte');
  const pwInputs = [...modal.walk()].filter(n => n.tagName === 'input' && n.attrs.type === 'password');
  pwInputs[0].value = 'PhraseSecrete12345';
  pwInputs[1].value = 'PhraseSecrete12345';
  pwInputs[2].value = 'MonMotDePasse!';
  submit([...modal.walk()].find(n => n.tagName === 'form')); await settle();
  assert.deepEqual(sent[0], ['export', { password: 'MonMotDePasse!', passphrase: 'PhraseSecrete12345' }]);
  assert.ok(!document.querySelector('.modal'), 'modale fermée après export');

  // 2. Import en 2 étapes (aperçu + sélection + confirmation)
  click(findButton(document.querySelector('#cardportable'), /Restaurer une archive/)); await settle();
  modal = document.querySelector('.modal');
  assert.ok(modal, 'modale d’import ouverte');
  const fileIn = [...modal.walk()].find(n => n.tagName === 'input' && n.attrs.type === 'file');
  fileIn.files = [{ text: async () => '{"format":"dockage-backup","version":1}' }];
  for (const fn of fileIn.listeners.change || []) await fn({ target: fileIn, currentTarget: fileIn });
  const passIn = [...modal.walk()].find(n => n.tagName === 'input' && n.attrs.type === 'password');
  passIn.value = 'PhraseSecrete12345';
  click(findButton(modal, /Analyser l’archive/)); await settle();
  assert.equal(sent[1][0], 'preview');
  assert.match(modal.textContent, /streambox/, 'aperçu affiche les serveurs distants');
  assert.match(modal.textContent, /jellyfin, sonarr/, 'aperçu affiche les conteneurs Auto');

  // Décocher "auto" avant d'appliquer
  const autoChk = [...modal.walk()].find(n => n.tagName === 'input' && n.attrs.name === 'bk_auto');
  autoChk.checked = false;
  const step2 = modal.querySelector('.bkstep2');
  const pw2 = [...step2.walk()].find(n => n.tagName === 'input' && n.attrs.type === 'password');
  pw2.value = 'MonMotDePasse!';
  submit([...step2.walk()].find(n => n.tagName === 'form')); await settle();
  assert.equal(sent[2][0], 'import');
  assert.equal(sent[2][1].select.agents, true);
  assert.equal(sent[2][1].select.auto, false);
  assert.equal(sent[2][1].password, 'MonMotDePasse!');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('première installation : restauration optionnelle d’une sauvegarde .dockage-backup', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  ctx.replies['/api/status'] = { setup: true, loggedIn: false };
  ctx.replies['/api/setup/backup-preview'] = o => {
    sent.push(['preview', JSON.parse(o.body)]);
    return {
      summary: {
        exportedAt: Date.parse('2026-12-16T21:00:00Z'),
        appVersion: '0.1.0',
        agents: [{ id: '1111222233334444', name: 'streambox', readOnly: true }],
        autoCount: 1,
        autoSample: ['jellyfin'],
        hasSchedule: true,
        schedule: { checkHours: 6, autoTime: '04:00', autoDelay: 2 },
        hasUi: true,
        startPage: 'conteneurs',
        notify: { gotifyEnabled: false, gotifyUrl: '', gotifyHasToken: false, emailEnabled: false, emailHost: '', emailHasPass: false, needsSecretKey: false },
      },
    };
  };
  ctx.replies['/api/setup'] = o => {
    sent.push(['setup', JSON.parse(o.body)]);
    return { ok: 1, restored: ['serveurs (1)', 'horaires'], warnings: [] };
  };
  vm.runInContext(bundle, ctx);
  await ctx.__app.showAuth(); await settle();

  document.querySelector('#code').value = 'ABCD-1234-EFGH';
  document.querySelector('#user').value = 'admin';
  document.querySelector('#pw').value = 'UnMotDePasseSolide123!';
  document.querySelector('#pw2').value = 'UnMotDePasseSolide123!';

  const fileIn = document.querySelector('#setupbkfile');
  fileIn.files = [{ text: async () => '{"format":"dockage-backup","version":1}' }];
  for (const fn of fileIn.listeners.change || []) await fn({ target: fileIn, currentTarget: fileIn });
  document.querySelector('#setupbkpass').value = 'PhraseSecrete12345';
  click(findButton(document.querySelector('.bksetup'), /Vérifier l’archive/)); await settle();

  assert.equal(sent[0][0], 'preview');
  assert.equal(sent[0][1].code, 'ABCD-1234-EFGH');
  assert.match(document.querySelector('.bksetup-prev').textContent, /streambox/);
  assert.ok(findButton(document.querySelector('#app'), /Créer mon compte et restaurer/), 'bouton mis à jour');

  submit(document.querySelector('form')); await settle();
  assert.equal(sent[1][0], 'setup');
  assert.equal(sent[1][1].backup.passphrase, 'PhraseSecrete12345');
  assert.equal(sent[1][1].backup.select.agents, true);
  assert.deepEqual(errors.map(e => e.message), []);
});

test('page Mises à jour : agent distant à mettre à jour visible, action Màj agent et barre terminée fermable', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  const oldImg = 'sha256:' + 'a'.repeat(64);
  const newImg = 'sha256:' + 'b'.repeat(64);
  ctx.replies['/api/agents'] = {
    agents: [{ id: '1111222233334444', name: 'streambox', online: true, readOnly: false, readOnlyPolicy: false, allowSelfUpdate: true, imageId: oldImg, containers: 4, running: 4, updates: 0 }],
    local: { updates: 0 },
    localAgentImage: { id: newImg, shortId: 'bbbbbbbbbbbb' },
  };
  ctx.replies['/api/overview'] = {
    host: { name: 'Tous' },
    nodes: [{ id: 'local', name: 'Local', online: true, updatesCount: 0 }, { id: '1111222233334444', name: 'streambox', online: true, updatesCount: 0 }],
    containers: [],
    schedule: { checkHours: 6, autoTime: '04:00', autoDelay: 2 },
    lastCheck: Date.now(),
  };
  ctx.replies['/api/2fa'] = { enabled: false };
  ctx.replies['/api/agents/1111222233334444/self-update'] = o => { sent.push(JSON.parse(o.body)); return { started: true }; };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.selectNode('all', 'mises-a-jour');
  ctx.__app.route(); await settle();

  const agBox = document.querySelector('#upagents');
  assert.ok(agBox, 'section Agents Dockage affichée dans Mises à jour');
  assert.match(agBox.textContent, /streambox/);
  click(findButton(agBox, /Mettre à jour l’agent/)); await settle();
  const modal = document.querySelector('.modal');
  assert.ok(modal, 'modale de confirmation ouverte depuis Mises à jour');
  const pw = [...modal.walk()].find(n => n.tagName === 'input' && n.attrs.type === 'password');
  pw.value = 'MonMotDePasse123!';
  submit([...modal.walk()].find(n => n.tagName === 'form')); await settle();
  assert.deepEqual(sent, [{ password: 'MonMotDePasse123!' }]);

  // Une fois terminé (ok), la barre peut être fermée immédiatement au clic sur ×
  ctx.replies['/api/agents'].agents[0].imageId = newImg;
  ctx.replies['/api/agents'].agents[0].selfUpdateJob = { state: 'ok', progress: 100, phase: 'Agent mis à jour et reconnecté', at: Date.now() - 1000, end: Date.now() };
  await ctx.__app.refreshAgents(false); await settle();
  const doneBox = document.querySelector('#upagents');
  assert.ok(doneBox, 'confirmation de fin visible');
  const closeBtn = [...doneBox.walk()].find(n => n.tagName === 'button' && n.attrs['aria-label'] === 'Fermer');
  assert.ok(closeBtn, 'bouton fermer présent');
  click(closeBtn); await settle();
  assert.ok(!document.querySelector('#upagents'), 'bloc agent masqué après fermeture');
  assert.deepEqual(errors.map(e => e.message), []);
});

test('page Mises à jour : MAJ combinée Dockage + agents (bandeau unifié, modale avec agentIds et erreurs)', async () => {
  const { ctx, document, errors } = browser();
  const sent = [];
  const oldImg = 'sha256:' + 'a'.repeat(64);
  const newImg = 'sha256:' + 'b'.repeat(64);
  ctx.replies['/api/agents'] = {
    agents: [{ id: '1111222233334444', name: 'streambox', online: true, readOnly: false, readOnlyPolicy: false, allowSelfUpdate: true, imageId: oldImg, containers: 4, running: 4, updates: 0 }],
    local: { updates: 0 },
    localAgentImage: { id: newImg, shortId: 'bbbbbbbbbbbb' },
  };
  ctx.replies['/api/overview'] = {
    host: { name: 'Tous' },
    nodes: [{ id: 'local', name: 'Local', online: true, updatesCount: 0 }, { id: '1111222233334444', name: 'streambox', online: true, updatesCount: 0 }],
    containers: [
      { id: 'b'.repeat(64), name: 'dockage', image: 'ghcr.io/zarevskaya/dockage:latest', state: 'running', status: 'Up', health: null, ports: [], project: 'dockage', nodeId: 'local', nodeName: 'Local', self: true, check: { state: 'update', at: Date.now() } },
    ],
    schedule: { checkHours: 6, autoTime: '04:00', autoDelay: 2 },
    lastCheck: Date.now(),
  };
  ctx.replies['/api/2fa'] = { enabled: false };
  ctx.replies['/api/self-update'] = o => {
    const body = JSON.parse(o.body);
    sent.push(body);
    if (body.agentIds?.length) {
      return { upToDate: true, agentsStarted: 0, agentErrors: [{ id: '1111222233334444', name: 'streambox', error: 'Hors ligne' }] };
    }
    return { upToDate: true, agentsStarted: 0 };
  };
  vm.runInContext(bundle, ctx);
  await ctx.__app.startApp(); await settle();
  ctx.__app.selectNode('all', 'mises-a-jour');
  ctx.__app.route(); await settle();

  const page = document.querySelector('#page');
  assert.match(page.textContent, /Mise à jour de Dockage \+ 1 agent disponible/);
  const unified = document.querySelector('#upself');
  assert.ok(unified, 'section unifiée Dockage et agents présente');
  assert.ok(!document.querySelector('#upagents'), 'pas de section agents dupliquée');
  assert.match(unified.textContent, /dockage/);
  assert.match(unified.textContent, /streambox/);

  // 1) Clic sur le bouton combiné : case cochée par défaut et agentIds envoyés
  click(findButton(page, /Mettre à jour Dockage \+ agents/)); await settle();
  let modal = document.querySelector('.modal');
  assert.ok(modal, 'modale ouverte');
  let chk = [...modal.walk()].find(n => n.tagName === 'input' && n.attrs.type === 'checkbox');
  assert.ok(chk && chk.checked === true, 'case d’enchaînement des agents cochée par défaut');
  let pw = [...modal.walk()].find(n => n.tagName === 'input' && n.attrs.type === 'password');
  pw.value = 'MonMotDePasse123!';
  submit([...modal.walk()].find(n => n.tagName === 'form')); await settle();
  assert.deepEqual(sent[0], { password: 'MonMotDePasse123!', agentIds: ['1111222233334444'] });
  assert.match(document.querySelector('#toasts').textContent, /Hors ligne/, 'erreur d’agent remontée dans le toast');

  // 2) Clic sur le bouton individuel de Dockage dans la section combinée : case décochée par défaut
  click(findButton(unified, /^Mettre à jour Dockage$/)); await settle();
  modal = document.querySelector('.modal');
  chk = [...modal.walk()].find(n => n.tagName === 'input' && n.attrs.type === 'checkbox');
  assert.ok(chk && chk.checked === false, 'case décochée quand on choisit Dockage seul');
  pw = [...modal.walk()].find(n => n.tagName === 'input' && n.attrs.type === 'password');
  pw.value = 'MonMotDePasse123!';
  submit([...modal.walk()].find(n => n.tagName === 'form')); await settle();
  assert.deepEqual(sent[1], { password: 'MonMotDePasse123!' });
  assert.deepEqual(errors.map(e => e.message), []);
});
