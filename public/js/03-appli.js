/* Squelette de l'application : barre latérale, pages, rafraîchissement automatique. */

const S = {
  overview: null, stats: {}, host: null, jobs: [], page: null, pageCleanup: null, timers: [],
  node: (() => { try { return sessionStorage.getItem('dockage.node') || 'local'; } catch { return 'local'; } })(),
  localName: 'Local',
  agents: [],
  serversSummary: null,
  nodeUpdates: {},
  open: (() => { try { return JSON.parse(localStorage.getItem('dockage.groups') || '{}') || {}; } catch { return {}; } })(),
};
const PAGES = {
  'tableau-de-bord': { title: 'Tableau de bord', icon: 'dashboard', render: () => renderDashboard() },
  conteneurs: { title: 'Conteneurs', icon: 'box', render: () => renderContainers() },
  stacks: { title: 'Stacks', icon: 'layers', render: sub => renderStacks(sub) },
  reseaux: { title: 'Réseaux', icon: 'network', render: () => renderResources('networks') },
  volumes: { title: 'Volumes', icon: 'database', render: () => renderResources('volumes') },
  'mises-a-jour': { title: 'Mises à jour', icon: 'update', render: () => renderUpdates() },
  securite: { title: 'Sécurité', icon: 'shield', render: () => renderSecurity() },
  nettoyage: { title: 'Nettoyage', icon: 'broom', render: () => renderCleanup() },
  serveurs: { title: 'Serveurs', icon: 'server', render: () => renderServers() },
  activite: { title: 'Activité', icon: 'activity', render: () => renderActivity() },
  reglages: { title: 'Paramètres', icon: 'settings', render: sub => renderSettings(sub) },
};
const START_PAGES = ['tableau-de-bord', 'conteneurs', 'stacks', 'reseaux', 'volumes', 'mises-a-jour', 'securite', 'nettoyage', 'serveurs', 'activite', 'reglages', 'last'];
function startPage() {
  const fromSrv = S.overview?.startPage;
  if (START_PAGES.includes(fromSrv)) { try { localStorage.setItem('dockage.startPage', fromSrv); } catch {} return fromSrv; }
  try { const v = localStorage.getItem('dockage.startPage'); if (START_PAGES.includes(v)) return v; } catch {}
  return 'conteneurs';
}
const isLocalSelf = c => !!(c?.self && (c.nodeId || S.node || 'local') === 'local');
const updatesCount = () => (S.overview?.containers || []).filter(c => c.check?.state === 'update' && (!c.self || isLocalSelf(c))).length;
const cveUrgentStats = () => {
  let crit = 0, high = 0;
  for (const c of S.overview?.containers || []) {
    const cnt = c.cve?.counts;
    if (!cnt) continue;
    if (cnt.critical > 0) crit++;
    else if (cnt.high > 0) high++;
  }
  return { crit, high, total: crit + high };
};
const runningJobs = () => S.jobs.filter(j => j.state === 'queued' || j.state === 'running');

const REQ_SEQ = { overview: 0, stats: 0, jobs: 0, agents: 0 };
let pollActive = false;
let visHandler = null;

function schedulePoll(fn, ms) {
  let timer = null, stopped = false;
  const arm = () => {
    if (stopped || !pollActive) return;
    timer = setTimeout(async () => {
      timer = null;
      if (stopped || !pollActive) return;
      if (!document.hidden) { try { await fn(); } catch {} }
      arm();
    }, ms);
  };
  arm();
  return () => { stopped = true; if (timer) { clearTimeout(timer); timer = null; } };
}

function stopApp() {
  pollActive = false;
  for (const stop of S.timers) {
    if (typeof stop === 'function') stop();
    else clearInterval(stop);
  }
  S.timers = [];
  if (visHandler) { document.removeEventListener('visibilitychange', visHandler); visHandler = null; }
  window.onhashchange = null;
  try { S.pageCleanup?.(); } catch {}
  S.pageCleanup = null;
  S.page = null;
  if (typeof SEC !== 'undefined' && SEC.poll) { clearTimeout(SEC.poll); SEC.poll = null; }
  closeDrawer();
  if (typeof closeUpdateModal === 'function') closeUpdateModal(true);
  if (typeof stopProgDemo === 'function') stopProgDemo();
  if (typeof UP !== 'undefined' && UP.off) UP.off.clear();
  for (const m of document.querySelectorAll('.modal')) m.remove();
}

const NAV_SECTIONS = [
  { label: '', keys: ['tableau-de-bord'] },
  { label: 'Docker', keys: ['conteneurs', 'stacks', 'reseaux', 'volumes'] },
  { label: 'Maintenance', keys: ['mises-a-jour', 'securite', 'nettoyage'] },
  { label: 'Système', keys: ['serveurs', 'activite', 'reglages'] },
];
const SIDE_COLLAPSE_KEY = 'dockage.sideCollapsed';
function isSideCollapsed() {
  try { return localStorage.getItem(SIDE_COLLAPSE_KEY) === '1'; } catch { return false; }
}

async function startApp({ afterLogin = false } = {}) {
  stopApp();
  UI.screen = 'app'; applyUi(UI.now);
  loadUi();
  const app = clear($('#app'));
  const nav = h('nav.navlist');
  const collapsed = isSideCollapsed();
  const shell = h('div.shell' + (collapsed ? '.collapsed' : ''));
  const collapseBtn = h('button.ib.side-toggle', {
    type: 'button',
    title: collapsed ? 'Déplier le menu latéral' : 'Rétracter le menu latéral',
    'aria-label': 'Basculer le menu latéral',
    onclick: () => {
      const next = !shell.classList.contains('collapsed');
      shell.classList.toggle('collapsed', next);
      collapseBtn.title = next ? 'Déplier le menu latéral' : 'Rétracter le menu latéral';
      try { localStorage.setItem(SIDE_COLLAPSE_KEY, next ? '1' : '0'); } catch {}
    },
  }, icon('chevron'));
  const isLightMode = () => document.documentElement?.dataset?.mode === 'light';
  const modeBtn = h('button.btn.ghost.sm.side-mode#side-mode', {
    type: 'button',
    title: isLightMode() ? 'Passer en mode sombre' : 'Passer en mode clair',
    'aria-label': isLightMode() ? 'Passer en mode sombre' : 'Passer en mode clair',
    onclick: async () => {
      const nextMode = isLightMode() ? 'dark' : 'light';
      const before = { ...UI.now };
      applyUi({ ...UI.now, mode: nextMode });
      if (S.page === 'reglages' && typeof paintLook === 'function' && $('#cardlook')) paintLook();
      try {
        applyUi(await api('PUT', '/api/ui', { mode: nextMode }));
      } catch (e) {
        applyUi(before);
        toast(e.message, 'err');
      }
      if (S.page === 'reglages' && typeof paintLook === 'function' && $('#cardlook')) paintLook();
    },
  }, icon(isLightMode() ? 'moon' : 'sun'));
  const side = h('aside.side', h('div.brand', logoSvg(), h('div.brand-txt',
      h('b#brand-name', brandName()),
      h('small#brand-sub', brandSub('Gestion des conteneurs'))), collapseBtn),
    nav,
    h('div.side-foot', unsafeHttp() ? h('button.httpwarn', { onclick: riskModal, title: 'Pourquoi c’est risqué' }, icon('alert'), h('span.nav-lbl', 'Connexion non chiffrée')) : null,
      h('div.hostcard#hostcard'),
      h('div.side-actions',
        h('button.btn.ghost.sm.side-logout', { onclick: logout, title: 'Se déconnecter' }, icon('logout'), h('span.nav-lbl', 'Se déconnecter')),
        modeBtn),
      typeof APP_VERSION === 'string' && APP_VERSION ? h('div.side-ver', 'v' + APP_VERSION) : null));
  const main = h('main.main', h('div.mobile-top', h('button.ib', { type: 'button', onclick: e => { e.stopPropagation(); side.classList.toggle('open'); }, 'aria-label': 'Menu' }, icon('menu')), logoSvg('logo'), h('b#mobile-brand-name', brandName())),
    h('div#page'));
  shell.append(side, main);
  app.append(shell);
  main.addEventListener('click', () => side.classList.remove('open'));
  S.nav = nav; S.side = side;
  await refreshAgents(true);
  await refreshOverview();
  refreshJobs();
  if (afterLogin) {
    const pref = startPage();
    if (pref !== 'last' && PAGES[pref]) location.hash = '#/' + pref;
  }
  window.onhashchange = route;
  route();
  pollActive = true;
  S.timers.push(schedulePoll(() => refreshOverview(true), 5000));
  S.timers.push(schedulePoll(() => refreshAgents(true), 10000));
  S.timers.push(schedulePoll(() => { if (S.page === 'conteneurs' || S.page === 'tableau-de-bord' || S.drawer) return refreshStats(); }, 3000));
  S.timers.push(schedulePoll(() => { if (S.page === 'serveurs' && typeof refreshServersSummary === 'function') return refreshServersSummary(true); }, 3000));
  let jobTick = 0;
  S.timers.push(schedulePoll(() => {
    jobTick++;
    const hasAgentSu = S.agents.some(a => a.selfUpdateJob && (a.selfUpdateJob.state === 'running' || a.selfUpdateJob.state === 'reconnecting'));
    if (hasAgentSu) {
      if (S.page === 'serveurs' && typeof refreshServersSummary === 'function') return refreshServersSummary(true);
      if (S.page === 'mises-a-jour') return refreshAgents(true);
    }
    if (runningJobs().length || (S.page === 'mises-a-jour' && jobTick % 2 === 0)) return refreshJobs();
  }, 1000));
  visHandler = () => {
    if (!document.hidden && pollActive) {
      refreshOverview(true);
      if (S.page === 'serveurs' && typeof refreshServersSummary === 'function') refreshServersSummary(true);
      else refreshAgents(true);
      if (runningJobs().length) refreshJobs();
    }
  };
  document.addEventListener('visibilitychange', visHandler);
  refreshStats();
}

function selectNode(nodeId, goPage = false) {
  const next = nodeId || 'local';
  const changed = S.node !== next;
  S.node = next;
  try { sessionStorage.setItem('dockage.node', next); } catch {}
  if (changed) {
    closeDrawer();
    S.overview = null; S.stats = {}; S.host = null; S.disks = null; S.disksAt = 0; S.jobs = []; S.dockerError = null;
    refreshOverview();
    refreshStats();
    refreshJobs();
  }
  renderNav();
  if (goPage) {
    const dest = typeof goPage === 'string' && PAGES[goPage] ? goPage : 'conteneurs';
    if (S.page !== dest) location.hash = '#/' + dest;
    else route();
  } else if (changed && (S.page === 'tableau-de-bord' || S.page === 'conteneurs' || S.page === 'stacks' || S.page === 'reseaux' || S.page === 'volumes' || S.page === 'mises-a-jour' || S.page === 'securite' || S.page === 'nettoyage')) {
    route();
  }
}

function nodeUpdateCount(id) {
  if (id === 'all') {
    const localN = nodeUpdateCount('local');
    const remoteN = S.agents.reduce((sum, a) => sum + (a.online ? nodeUpdateCount(a.id) : 0), 0);
    return localN + remoteN;
  }
  if (S.nodeUpdates[id] !== undefined && S.nodeUpdates[id] !== null) return S.nodeUpdates[id];
  if (id === 'local') return 0;
  const a = S.agents.find(x => x.id === id);
  return a?.online ? (a.updates || 0) : 0;
}

// Barre d'onglets serveur (« Tous », « Local », puis chaque serveur distant ajouté), affichée dès qu'au moins un serveur distant existe.
function paintNodeTabs(sel, { showUpdates = false } = {}) {
  const box = typeof sel === 'string' ? $(sel) : sel;
  if (!box) return;
  if (!S.agents.length) { box.hidden = true; clear(box); return; }
  box.hidden = false;
  const tab = ({ id, name, dot, ro, count, title }) => h('button.srvtab' + (S.node === id ? '.on' : ''), {
    type: 'button',
    role: 'tab',
    'aria-selected': String(S.node === id),
    title,
    onclick: () => selectNode(id),
  },
    dot ? h('span.dot.' + dot) : icon('layers'),
    h('span', name),
    ro ? h('span.nodero', 'RO') : null,
    showUpdates && count > 0 ? h('span.tcnt', String(count)) : null);

  const items = [
    { id: 'all', name: 'Tous', dot: null, ro: false, count: nodeUpdateCount('all'), title: 'Tous les serveurs (local + distants en ligne)' },
    { id: 'local', name: S.localName || 'Local', dot: 'running', ro: false, count: nodeUpdateCount('local'), title: S.localName && S.localName !== 'Local' ? `${S.localName} (local)` : 'Serveur local' },
    ...S.agents.map(a => ({
      id: a.id, name: a.name, dot: a.online ? 'running' : 'exited', ro: !!a.readOnly,
      count: a.online ? nodeUpdateCount(a.id) : 0,
      title: `${a.name} · ${a.online ? 'en ligne' : 'hors ligne'}${a.readOnly ? ' · lecture seule' : ''}`,
    })),
  ];
  fill(box, h('div.srvtabs', { role: 'tablist', 'aria-label': 'Serveur' }, items.map(tab)));
}

async function refreshAgents(passive = false) {
  const seq = ++REQ_SEQ.agents;
  try {
    const r = await api('GET', '/api/agents' + (passive ? '?passive=1' : ''));
    if (seq !== REQ_SEQ.agents) return;
    S.agents = Array.isArray(r.agents) ? r.agents : [];
    if (r.local?.name) S.localName = r.local.name;
    if (r.localAgentImage !== undefined) S.localAgentImage = r.localAgentImage;
    if (r.local && typeof r.local.updates === 'number' && S.node !== 'local' && S.node !== 'all') {
      S.nodeUpdates.local = r.local.updates;
    } else if (r.local && typeof r.local.updates === 'number' && S.nodeUpdates.local === undefined) {
      S.nodeUpdates.local = r.local.updates;
    }
    for (const a of S.agents) {
      if (typeof a.updates === 'number' && S.node !== a.id && S.node !== 'all') S.nodeUpdates[a.id] = a.updates;
      else if (typeof a.updates === 'number' && S.nodeUpdates[a.id] === undefined) S.nodeUpdates[a.id] = a.updates;
    }
    const valid = S.node === 'local' || (S.node === 'all' && S.agents.length > 0) || S.agents.some(a => a.id === S.node);
    if (!valid) {
      if (S.nav) { selectNode('local'); return; }
      S.node = 'local';
      try { sessionStorage.setItem('dockage.node', 'local'); } catch {}
    }
  } catch { return; }
  if (!S.nav) return;
  renderNav();
  if (S.page === 'serveurs' && typeof updateServers === 'function') updateServers();
  if (S.page === 'mises-a-jour') { if (typeof updateUpdates === 'function') updateUpdates(); else paintNodeTabs('#uptabs', { showUpdates: true }); }
  if (S.page === 'securite') { if (typeof updateSecurity === 'function') updateSecurity(); else paintNodeTabs('#sectabs'); }
  if (S.page === 'conteneurs') paintNodeTabs('#ctabs');
  if (S.page === 'tableau-de-bord' && typeof updateDashboard === 'function') updateDashboard();
  if (S.page === 'stacks' && typeof paintNodeTabs === 'function') paintNodeTabs('#stacktabs');
  if ((S.page === 'reseaux' || S.page === 'volumes') && typeof paintNodeTabs === 'function') paintNodeTabs('#restabs');
  if (S.page === 'nettoyage') paintNodeTabs('#cltabs');
}

function renderNav() {
  const cur = S.page, n = updatesCount(), sec = cveUrgentStats();
  const onlineCount = S.agents.filter(a => a.online).length;
  const items = [];
  for (const grp of NAV_SECTIONS) {
    if (grp.label) items.push(h('div.nav-sec', grp.label));
    for (const k of grp.keys) {
      const p = PAGES[k];
      if (!p) continue;
      items.push(h('a.nav' + (k === cur ? '.on' : ''), { href: '#/' + k, title: p.title },
        icon(p.icon), h('span.nav-lbl', p.title),
        k === 'mises-a-jour' && n ? h('span.count', n)
          : k === 'securite' && sec.total ? h('span.count' + (sec.crit ? '.sec-crit' : '.sec-warn'), sec.total)
          : k === 'serveurs' && S.agents.length ? h('span.count' + (onlineCount === S.agents.length ? '.srv-ok' : onlineCount > 0 ? '.srv-warn' : '.srv-err'), `${onlineCount}/${S.agents.length}`)
          : null));
    }
  }
  fill(S.nav, ...items);
  const o = S.overview;
  if (S.node === 'all') {
    const total = 1 + S.agents.length;
    const on = 1 + onlineCount;
    fill($('#hostcard'), h('span.dot.running'),
      h('div', h('b', 'Tous les serveurs'), `${on}/${total} en ligne`));
    return;
  }
  const activeAgent = S.node !== 'local' ? S.agents.find(a => a.id === S.node) : null;
  if (o?.host) {
    const hostTitle = activeAgent ? activeAgent.name : (S.localName && S.localName !== 'Local' ? S.localName : o.host.name);
    fill($('#hostcard'), h('span.dot.running'),
      h('div', h('b', hostTitle),
        `${activeAgent ? 'Agent · ' : ''}Docker ${o.host.version}${o.node?.readOnly ? ' · RO' : ''}`));
  } else if (S.dockerError) {
    fill($('#hostcard'), h('span.dot.exited'),
      h('div', h('b', activeAgent ? `${activeAgent.name} hors ligne` : 'Docker injoignable'),
        activeAgent ? 'agent déconnecté' : 'voir les réglages'));
  }
}

function route() {
  // #/reglages/securite : page « reglages », sous-page « securite ».
  const pref = startPage();
  const fallback = pref !== 'last' && PAGES[pref] ? pref : 'conteneurs';
  const [rawK, sub] = (location.hash.replace(/^#\/?/, '') || fallback).split('/');
  const k = rawK === 'ressources' ? (sub === 'volumes' ? 'volumes' : 'reseaux') : rawK;
  const page = Object.hasOwn(PAGES, k) ? k : fallback;
  S.page = page; S.sub = sub || null;
  S.side?.classList.remove('open');
  document.title = `${PAGES[page].title} · ${brandName()}`;
  renderNav();
  try { S.pageCleanup?.(); } catch {}
  S.pageCleanup = null;
  clear($('#page'));
  PAGES[page].render(S.sub);
}

async function refreshOverview(passive = false) {
  const targetNode = S.node;
  const seq = ++REQ_SEQ.overview;
  try {
    const data = await api('GET', '/api/overview' + (passive ? '?passive=1' : ''));
    if (S.node !== targetNode || seq !== REQ_SEQ.overview) return;
    S.overview = data;
    S.dockerError = null;
    if (targetNode === 'all' && Array.isArray(data.nodes)) {
      for (const nd of data.nodes) if (typeof nd.updatesCount === 'number') S.nodeUpdates[nd.id] = nd.updatesCount;
    } else {
      S.nodeUpdates[targetNode] = (data.containers || []).filter(c => c.check?.state === 'update' && !c.self).length;
    }
  } catch (e) {
    if (S.node !== targetNode || seq !== REQ_SEQ.overview) return;
    if (e.message === 'Session terminée') return;
    S.dockerError = e.message;
  }
  if (!S.nav) return;
  renderNav();
  if (S.page === 'tableau-de-bord' && typeof updateDashboard === 'function') updateDashboard();
  if (S.page === 'conteneurs') updateContainers();
  if (S.page === 'mises-a-jour') updateUpdates();
  if (S.page === 'securite' && typeof updateSecurity === 'function') updateSecurity();
}
async function refreshStats() {
  const targetNode = S.node;
  const seq = ++REQ_SEQ.stats;
  // Processeur du NAS entier (voir src/hostcpu.js) : facultatif, la page marche sans (hors mode Tous).
  const wantHost = (S.page === 'conteneurs' || S.page === 'tableau-de-bord') && targetNode !== 'all';
  const host = wantHost ? api('GET', '/api/host?passive=1').catch(() => null) : null;
  try {
    const data = await api('GET', '/api/stats?passive=1');
    if (S.node !== targetNode || seq !== REQ_SEQ.stats) return;
    S.stats = data;
  } catch { return; }
  if (host) {
    const hVal = await host;
    if (S.node !== targetNode || seq !== REQ_SEQ.stats) return;
    S.host = hVal ?? S.host;
  }
  // Disques : la place change lentement, une fois toutes les 30 secondes suffit (hors mode Tous).
  if (wantHost && !(Date.now() - (S.disksAt || 0) < 30e3)) {
    S.disksAt = Date.now();
    const dVal = await api('GET', '/api/disks?passive=1').catch(() => null);
    if (S.node !== targetNode || seq !== REQ_SEQ.stats) return;
    S.disks = dVal ?? S.disks;
  }
  if (S.page === 'tableau-de-bord' && typeof updateDashboard === 'function') updateDashboard();
  if (S.page === 'conteneurs') updateContainers();
  if (S.drawer) S.drawer.onStats?.();
}
async function refreshJobs() {
  const targetNode = S.node;
  const seq = ++REQ_SEQ.jobs;
  const before = new Map(S.jobs.map(j => [j.id, j.state]));
  try {
    const data = await api('GET', '/api/jobs?passive=1');
    if (S.node !== targetNode || seq !== REQ_SEQ.jobs) return;
    S.jobs = data;
  } catch { return; }
  let finished = false;
  for (const j of S.jobs) {
    const was = before.get(j.id);
    if (was && was !== j.state && (j.state === 'ok' || j.state === 'err')) {
      finished = true;
      const who = targetNode === 'all' && j.nodeName ? `[${j.nodeName}] ${j.name}` : j.name;
      if (j.state === 'ok') toast(`${who} : ${j.result}`, 'ok');
      else toast(`${who} : échec de la mise à jour${j.rolledBack ? ', l’ancien conteneur a été remis en place' : ''}`, 'err', 8000);
    }
  }
  if (finished) { refreshOverview(true); refreshAgents(true); }
  if (typeof syncUpdateModal === 'function') syncUpdateModal();
  if (S.page === 'tableau-de-bord' && typeof updateDashboard === 'function') updateDashboard();
  if (S.page === 'mises-a-jour') updateUpdates();
  if (S.page === 'conteneurs') updateContainers();
  if (S.page === 'securite' && typeof updateSecurity === 'function') updateSecurity();
  S.drawer?.onJobs?.();
}

async function logout() {
  try { await api('POST', '/api/logout', {}); } catch {}
  showAuth();
}

// En-tête de page commun.
function pageHead(title, sub, ...actions) {
  return h('div.head', h('div', h('h1', title), sub ? h('p', sub) : null), actions.length ? h('div.actions', actions) : null);
}
function dockerDown() {
  const activeAgent = S.node !== 'local' && S.node !== 'all' ? S.agents.find(a => a.id === S.node) : null;
  if (activeAgent) {
    return h('div.glass.empty', icon('server', 'big'), h('h3', `${activeAgent.name} est hors ligne`), h('p', S.dockerError || ''),
      h('p.faint', { style: 'margin-top:10px' }, 'Vérifiez que le conteneur dockage-agent tourne sur ce serveur et peut joindre ce Dockage central.'));
  }
  return h('div.glass.empty', icon('alert', 'big'), h('h3', 'Docker est injoignable'), h('p', S.dockerError || ''),
    h('p.faint', { style: 'margin-top:10px' }, 'Vérifiez que la ligne « /var/run/docker.sock » est bien dans les volumes du docker-compose.yml de Dockage.'));
}
