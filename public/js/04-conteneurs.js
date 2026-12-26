/* Page « Conteneurs » : chiffres clés, recherche, filtres, et deux vues au choix :
   tableau (sélection multiple, colonnes triables, menu ⋮) et cartes (grille groupable par projet compose). Le choix est retenu. */

const VIEWS = { tableau: ['table', 'Tableau'], cartes: ['grid', 'Cartes'] };
const pref = (k, d) => { try { const v = JSON.parse(localStorage.getItem('dockage.' + k)); return v ?? d; } catch { return d; } };
const prefStr = (k, d) => { try { return localStorage.getItem('dockage.' + k) ?? d; } catch { return d; } };
const savePref = (k, v) => { try { localStorage.setItem('dockage.' + k, typeof v === 'string' ? v : JSON.stringify(v)); } catch {} };
const C = {
  query: '', filter: 'all', agentFilter: '', stackFilter: '',
  view: VIEWS[prefStr('view', '')] ? prefStr('view', 'tableau') : 'tableau',
  group: pref('group', true),
  cores: pref('cores', false),   // détail du processeur, cœur par cœur
  disks: pref('disks', false),   // détail des disques
  sort: pref('sort', { key: 'name', dir: 1 }),
  selected: new Set(),           // clés "nodeId:containerId" sélectionnées dans le tableau
};
const STATE_FR = { running: 'en marche', exited: 'arrêté', created: 'créé', paused: 'en pause', restarting: 'redémarre', dead: 'mort', removing: 'suppression' };
const cNodeOf = c => (S.node === 'all' ? (c.nodeId || 'local') : (S.node || 'local'));
const cAgentName = c => c.nodeName || (S.node !== 'all' && S.overview?.node?.name) || S.localName || S.overview?.host?.name || 'Local';
const cReadOnly = c => !!(c.readOnly || (S.node !== 'all' && S.overview?.node?.readOnly));
const cSelKey = c => `${cNodeOf(c)}:${c.id}`;
const cSelectable = c => !cReadOnly(c) && !c.self;

function renderContainers() {
  const page = $('#page');
  const checkBtn = h('button.btn', { onclick: e => checkNow(e.currentTarget) }, icon('update'), 'Rechercher les mises à jour');
  const search = h('div.search', icon('search'), h('input.input', { placeholder: 'Rechercher un conteneur, une image…', value: C.query,
    oninput: e => { C.query = e.target.value; updateContainers(); } }));
  const seg = h('div.seg', [['all', 'Tous'], ['running', 'En marche'], ['stopped', 'Arrêtés'], ['update', 'À mettre à jour']].map(([k, l]) =>
    h('button' + (C.filter === k ? '.on' : ''), { onclick: e => { C.filter = k; for (const b of seg.children) b.classList.toggle('on', b === e.currentTarget); updateContainers(); } }, l)));
  page.append(h('div.page.page-containers' + (C.view === 'tableau' ? '.page-wide' : ''),
    pageHead('Conteneurs', h('span#lastcheck'), checkBtn),
    h('div#ctabs'),
    h('div#checkbar'),
    h('div#proxywarn'),
    h('div#interrupted'),
    h('div.tiles#tiles'),
    h('div#cores'),
    h('div#diskpanel'),
    h('div.toolbar', search, seg, h('div.cfilters#cfilters'), h('span.spacer'), h('div.viewopts#viewopts')),
    h('div#bulkbar'),
    h('div#clist')));
  paintNodeTabs('#ctabs');
  paintViewOpts();
  updateContainers();
}

// Sélecteur de vue (icônes) et interrupteur « Grouper par projet ».
function paintViewOpts() {
  const box = $('#viewopts'); if (!box) return;
  const group = h('label.switch' + (C.view === 'tableau' ? '.off' : ''), { title: C.view === 'tableau' ? 'Le tableau se trie par colonne' : 'Regrouper les conteneurs d’un même projet compose' },
    h('input', { type: 'checkbox', checked: C.group, disabled: C.view === 'tableau', onchange: e => { C.group = e.target.checked; savePref('group', C.group); updateContainers(); } }),
    h('span.t'), 'Grouper');
  fill(box, group, h('div.seg.views', { role: 'radiogroup', 'aria-label': 'Vue' }, Object.entries(VIEWS).map(([k, [ic, label]]) =>
    h('button.viewbtn' + (C.view === k ? '.on' : ''), { title: `Vue ${label.toLowerCase()}`, 'aria-label': `Vue ${label.toLowerCase()}`, role: 'radio', 'aria-checked': String(C.view === k),
      onclick: () => setView(k) }, icon(ic), h('span.vlabel', label)))));
}

function setView(v) {
  if (!VIEWS[v]) return;
  C.view = v;
  savePref('view', v);
  savePref('sort', C.sort);
  paintViewOpts();
  updateContainers(true);
}

let checkNowInFlight = false;

function buildCheckProgressBar(o, isAll = false) {
  if (!o?.checking && !checkNowInFlight) return null;
  const cp = o?.checkProgress;
  if (cp && cp.total > 0) {
    const done = Math.min(cp.total, cp.done || 0);
    const pctVal = Math.max(4, Math.round((done / cp.total) * 100));
    const curLabel = cp.current ? ` · ${cp.current}` : '';
    const onlineNodes = isAll ? (o.nodes || []).filter(n => n.online) : [];
    return h('div.upcheck-bar.glass', { 'data-mode': 'granular', 'data-pct': String(pctVal) },
      h('div.upprog-head',
        h('span.upcheck-title', icon('update'), h('b', `Recherche des mises à jour…${curLabel}`)),
        h('span.upprog-pct', `${done}/${cp.total} · ${pctVal} %`)),
      progressBar(pctVal, 'lg'),
      onlineNodes.length > 1 ? h('div.upcheck-nodes', onlineNodes.map(n =>
        h('span.chip' + (n.checking ? '.update' : '.ok'),
          n.checking ? icon('update') : icon('check'),
          n.name))) : null);
  }
  if (isAll) {
    const onlineNodes = (o?.nodes || []).filter(n => n.online);
    const activeChecking = onlineNodes.filter(n => n.checking);
    const doneNodes = onlineNodes.filter(n => !n.checking);
    const hasGranular = activeChecking.length > 0 && doneNodes.length > 0 && onlineNodes.length > 1;
    const pctVal = hasGranular ? Math.round((doneNodes.length / onlineNodes.length) * 100) : 32;
    return h('div.upcheck-bar.glass', { 'data-mode': hasGranular ? 'granular' : 'indet', 'data-pct': String(pctVal) },
      h('div.upprog-head',
        h('span.upcheck-title', icon('update'), h('b', activeChecking.length ? `Recherche en cours sur ${plural(activeChecking.length, 'serveur', 'serveurs')}…` : 'Recherche des mises à jour en cours sur les serveurs…')),
        hasGranular ? h('span.upprog-pct', `${doneNodes.length}/${onlineNodes.length} · ${pctVal} %`) : h('span.faint', { style: 'font-size:12px' }, 'Interrogation des registres…')),
      progressBar(pctVal, hasGranular ? 'lg' : 'lg indeterminate'),
      onlineNodes.length > 1 ? h('div.upcheck-nodes', onlineNodes.map(n =>
        h('span.chip' + (n.checking ? '.update' : '.ok'),
          n.checking ? icon('update') : icon('check'),
          n.name))) : null);
  }
  return h('div.upcheck-bar.glass', { 'data-mode': 'indet', 'data-pct': '32' },
    h('div.upprog-head',
      h('span.upcheck-title', icon('update'), h('b', 'Recherche des mises à jour en cours…')),
      h('span.faint', { style: 'font-size:12px' }, 'Interrogation des registres…')),
    progressBar(32, 'lg indeterminate'));
}

function paintCheckBar() {
  const box = $('#checkbar'); if (!box) return;
  const bar = buildCheckProgressBar(S.overview, S.node === 'all');
  if (!bar) { clear(box); return; }
  const cur = box.querySelector?.('.upcheck-bar');
  const curNodes = cur?.querySelector?.('.upcheck-nodes');
  const nextNodes = bar.querySelector?.('.upcheck-nodes');
  if (cur && cur.getAttribute?.('data-mode') === bar.getAttribute?.('data-mode') && !!curNodes === !!nextNodes) {
    const curTitle = cur.querySelector?.('.upcheck-title b');
    const nextTitle = bar.querySelector?.('.upcheck-title b');
    if (curTitle && nextTitle) curTitle.textContent = nextTitle.textContent;
    const curPct = cur.querySelector?.('.upprog-pct');
    const nextPct = bar.querySelector?.('.upprog-pct');
    if (curPct && nextPct) curPct.textContent = nextPct.textContent;
    const pctVal = Number(bar.getAttribute?.('data-pct')) || 0;
    const isIndet = bar.getAttribute?.('data-mode') === 'indet';
    updateProgressBar(cur.querySelector?.('.pbar'), pctVal, isIndet ? 'lg indeterminate' : 'lg');
    if (curNodes && nextNodes) fill(curNodes, ...nextNodes.children);
    return;
  }
  fill(box, bar);
}

async function checkNow(btn) {
  await busy(btn, async () => {
    checkNowInFlight = true;
    if (S.overview) {
      S.overview.checking = true;
      paintCheckBar();
      if (S.page === 'mises-a-jour' && typeof updateUpdates === 'function') updateUpdates();
    }
    const poll = setInterval(() => { if (!document.hidden) refreshOverview(true); }, 1200);
    try {
      const r = await api('POST', '/api/updates/check', {});
      checkNowInFlight = false;
      await refreshOverview();
      if (S.agents.length) refreshAgents(true);
      const n = updatesCount();
      if (Array.isArray(r?.results)) {
        for (const x of r.results) if (!x.ok) toast(`${x.name} : ${x.error}`, 'err', 7000);
      }
      toast(n ? `${plural(n, 'mise à jour disponible', 'mises à jour disponibles')}` : 'Tout est à jour', n ? 'info' : 'ok');
    } catch (e) {
      checkNowInFlight = false;
      if (S.overview) {
        S.overview.checking = false;
        S.overview.checkProgress = null;
        paintCheckBar();
        if (S.page === 'mises-a-jour' && typeof updateUpdates === 'function') updateUpdates();
      }
      toast(e.message, 'err');
    } finally {
      checkNowInFlight = false;
      clearInterval(poll);
      paintCheckBar();
    }
  });
}

function tiles() {
  const list = S.overview?.containers || [];
  const run = list.filter(c => c.state === 'running').length;
  const hist = Object.values(S.stats);
  const last = hist.map(x => x.at(-1)).filter(Boolean);
  const cpu = last.reduce((a, x) => a + (x.cpu || 0), 0), mem = last.reduce((a, x) => a + (x.mem || 0), 0);
  // Courbe totale : somme des relevés de même rang.
  const len = Math.max(0, ...hist.map(x => x.length));
  const sum = key => Array.from({ length: len }, (_, i) => hist.reduce((a, x) => a + (x[x.length - len + i]?.[key] || 0), 0));
  const host = S.overview?.host || {};
  const n = updatesCount();
  const tile = (lbl, ic, val, extra, cls = '') => h('div.tile.glass' + cls, h('div.lbl', icon(ic), lbl), h('div.val', val, extra ? h('small', extra) : null));
  /* Conteneurs : chaque conteneur compte, un petit carré chacun : actif bleu, arrêté rouge, en mauvaise santé orange.
     Les problèmes d'abord. (Une jauge ronde ne bougeait presque pas pour un conteneur arrêté sur 38 : enlevée.) */
  const kind = c => c.state !== 'running' ? 'off' : c.health === 'unhealthy' ? 'sick' : 'on';
  const KIND_FR = { on: 'en marche', sick: 'en mauvaise santé', off: 'arrêté' };
  const off = list.filter(c => kind(c) === 'off'), sick = list.filter(c => kind(c) === 'sick').length;
  const dotOrder = [...list].sort((a, b) => 'off sick on'.indexOf(kind(a)) - 'off sick on'.indexOf(kind(b)) || a.name.localeCompare(b.name));
  const t1 = h('div.tile.glass',
    h('div.lbl', icon('box'), 'Conteneurs'),
    h('div.valrow', h('div.val', `${run} / ${list.length}`)),
    h('div.sub', [`${run} en marche`,
      off.length ? `${plural(off.length, 'arrêté', 'arrêtés')}${off.length <= 3 ? ` : ${off.map(c => c.name).join(', ')}` : ''}` : '0 arrêté',
      sick ? `${sick} en mauvaise santé` : ''].filter(Boolean).join(' · ')),
    h('div.cdots', dotOrder.map(c => h('span.cdot.' + kind(c), { title: `${c.name} : ${KIND_FR[kind(c)]}` }))));
  // Mises à jour : le nombre, quand la dernière recherche a eu lieu, et le bouton qui mène à la page (tout coché d'office).
  const checked = S.overview?.checking ? 'recherche en cours…' : `vérifié ${ago(S.overview?.lastCheck)}`;
  const t2 = h('div.tile.glass' + (n ? '.hl' : ''),
    h('div.lbl', icon('sparkles'), 'Mises à jour'),
    h('div.valrow', h('span.vicon' + (n ? '.on' : ''), icon(n ? 'up' : 'check')), h('div.val', String(n))),
    h('div.sub', `${n ? (n > 1 ? 'disponibles' : 'disponible') : 'tout est à jour'} · ${checked}`),
    h('div.tileact', n
      ? h('button.btn.sm.primary', { onclick: () => { location.hash = '#/mises-a-jour'; } }, 'Voir et mettre à jour', icon('chevron'))
      : h('button.btn.sm.ghost', { onclick: e => checkNow(e.currentTarget) }, icon('update'), 'Rechercher maintenant')));
  if (S.node === 'all') {
    const nodes = S.overview?.nodes || [];
    const onNodes = nodes.filter(x => x.online);
    const offNodes = nodes.filter(x => !x.online);
    const tSrv = h('div.tile.glass',
      h('div.lbl', icon('server'), 'Serveurs'),
      h('div.valrow', h('div.val', `${onNodes.length} / ${nodes.length}`)),
      h('div.sub', offNodes.length ? `Hors ligne : ${offNodes.map(x => x.name).join(', ')}` : 'Tous les serveurs sont en ligne'),
      h('div.tileact', h('button.btn.sm.ghost', { onclick: () => { location.hash = '#/serveurs'; } }, 'Gérer les serveurs', icon('chevron'))));
    return [t1, t2, tSrv];
  }
  // Processeur : le NAS entier si on sait le lire (un clic montre chaque cœur), sinon les conteneurs seuls.
  const nas = S.host?.history?.length ? S.host.history : null;
  let t3;
  if (nas) {
    const n = nas.at(-1).cores.length;
    // Même disposition que la Mémoire : titre, jauge et pourcentage, détails, courbe sur sa propre ligne.
    t3 = h('div.tile.glass.click' + (C.cores ? '.open' : ''),
      h('div.lbl', icon('cpu'), 'Processeur', h('span.lblx', 'détail', icon('chevron'))),
      h('div.valrow', gauge(nas.at(-1).total), h('div.val', pct(nas.at(-1).total))),
      h('div.sub', `${plural(n, 'cœur', 'cœurs')} · conteneurs ${pctCpu(cpu)}`));
    toggleTile(t3, 'cores', 'le détail par cœur');
    // Échelle : de 0 à la plus haute valeur récente (10 % au moins), sinon à 2 % la courbe resterait collée en bas.
    t3.append(h('div.trend', sparkline(nas.map(x => x.total), { height: 34, max: 10 })));
  } else {
    t3 = tile('Processeur', 'cpu', pctCpu(cpu), host.cpus ? `sur ${plural(host.cpus, 'cœur', 'cœurs')}` : '');
    t3.append(h('div.spark', sparkline(sum('cpu'), { height: 46 })));
  }
  // Mémoire : le NAS entier si on sait la lire (même allure que le processeur), sinon les conteneurs seuls.
  const ram = nas && S.host.memTotal > 0 && Number.isFinite(nas.at(-1).mem) ? S.host.memTotal : 0;
  let t4;
  if (ram) {
    const used = nas.at(-1).mem;
    // Pourcentage, comme le processeur ; le maximum (100 %) écrit en clair dessous.
    t4 = h('div.tile.glass',
      h('div.lbl', icon('mem'), 'Mémoire'),
      h('div.valrow', gauge(used / ram * 100, 'de la mémoire'), h('div.val', pct(used / ram * 100))),
      h('div.sub', `${bytes(used)} sur ${bytes(ram, 0)} · conteneurs ${bytes(mem)}`),
      h('div.trend', sparkline(nas.map(x => x.mem ?? null), { height: 34, max: ram / 10 })));
  } else {
    t4 = tile('Mémoire', 'mem', bytes(mem), host.mem ? `/ ${bytes(host.mem, 0)}` : '');
    t4.append(h('div.spark', sparkline(sum('mem'), { height: 46 })));
  }
  return [t1, t2, t3, t4, diskTile()].filter(Boolean);
}

// Anneau-jauge (0 à 100 %) : vert, orange au-delà de 60 %, rouge au-delà de 85 %. Seulement des nombres dans le dessin.
// Aux couleurs de Dockage (dégradé violet → cyan) ; orange et rouge par-dessus quand alert (charge forte) est demandé.
function gauge(v, what = 'du processeur', alert = true) {
  const p = Math.round(Math.min(100, Math.max(0, Number(v) || 0)) * 10) / 10;
  const svg = document.createElementNS(SVGNS, 'svg'), id = 'rg' + Math.random().toString(36).slice(2);
  svg.setAttribute('viewBox', '0 0 36 36');
  svg.innerHTML = `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="sv" stop-color="#8b7bff"/><stop offset="1" class="sc" stop-color="#2fd4f0"/></linearGradient></defs>`
    + '<circle cx="18" cy="18" r="15.9155" class="ring-bg"/>'
    + `<circle cx="18" cy="18" r="15.9155" class="ring-fg" stroke="url(#${id})" pathLength="100" stroke-dasharray="${p} 100" transform="rotate(-90 18 18)"/>`;
  return h('span.ring.' + (alert && p > 85 ? 'err' : alert && p > 60 ? 'warn' : 'ok'), { role: 'img', 'aria-label': `${pct(p)} ${what}` }, svg);
}

// Tuile cliquable qui ouvre ou ferme un détail (retenu d'une visite à l'autre).
function toggleTile(t, key, label) {
  t.title = C[key] ? `Cacher ${label}` : `Voir ${label}`;
  t.tabIndex = 0; t.setAttribute('role', 'button'); t.setAttribute('aria-expanded', String(C[key]));
  t.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t.click(); } });
  t.addEventListener('click', () => { C[key] = !C[key]; savePref(key, C[key]); updateContainers(); });
  return t;
}

/* ---------- Disques du NAS ---------- */
const disksByFill = () => [...(S.disks?.list || [])].sort((a, b) => b.pct - a.pct);
function diskTile() {
  const list = disksByFill(); if (!list.length) return null;
  const top = list[0], alert = S.disks.alert || 90;
  const t = h('div.tile.glass.click' + (C.disks ? '.open' : ''),
    h('div.lbl', icon('layers'), 'Disques', h('span.lblx', 'détail', icon('chevron'))),
    h('div.valrow', gauge(top.pct, `de « ${top.name} »`), h('div.val', pct(top.pct))),
    h('div.sub', `${top.name} · ${bytes(top.free)} libres sur ${bytes(top.size, 0)}`),
    // Une fine barre horizontale par disque (du plus rempli au moins rempli), 4 au plus ; le reste dans le détail.
    h('div.dbars', list.slice(0, 4).map(d => h('span.dbar' + (d.pct >= alert ? '.full' : ''), { title: `${d.name} : ${pct(d.pct)}` }, h('i', { style: `width:${Math.max(2, Math.min(100, d.pct)).toFixed(0)}%` }))),
      list.length > 4 ? h('span.dmore', `+ ${list.length - 4} autres`) : null));
  return toggleTile(t, 'disks', 'le détail des disques');
}
function paintDisks() {
  const box = $('#diskpanel'); if (!box) return;
  const list = disksByFill();
  if (!C.disks || !list.length) { clear(box); return; }
  const alert = S.disks.alert || 90;
  fill(box, h('div.disks.glass',
    list.map(d => h('div.disk' + (d.pct >= alert ? '.full' : ''),
      h('div.disk-top', h('b', d.name), d.docker ? h('span.tag', 'Docker') : null, h('span.disk-pct', pct(d.pct))),
      h('div.cmeter-bar', h('i', { style: `width:${Math.max(1, Math.min(100, d.pct)).toFixed(1)}%` })),
      h('div.disk-meta', [`${bytes(d.free)} libres sur ${bytes(d.size, 0)}`, d.path, d.fs].filter(Boolean).join(' · ')))),
    S.disks.visible ? h('p.faint.disk-note', `Alerte (Paramètres › Alertes) au-delà de ${alert} % (DISK_ALERT dans .env).`)
      : h('p.faint.disk-note', 'Seul le disque de Docker est visible : pour voir tous les disques du NAS, relancez Dockage avec son nouveau docker-compose.yml (docker compose up -d dans son dossier).')));
}

// Détail du processeur du NAS : une petite courbe par cœur (0 à 100 %).
function paintCores() {
  const box = $('#cores'); if (!box) return;
  const nas = S.host?.history?.length ? S.host.history : null;
  if (!C.cores || !nas) { clear(box); return; }
  // Même échelle pour tous les cœurs (on peut les comparer) : de 0 à la plus haute valeur récente, 10 % au moins.
  const top = Math.max(10, ...nas.flatMap(x => x.cores));
  fill(box, h('div.cores.glass', nas.at(-1).cores.map((v, i) => h('div.core',
    h('div.core-top', h('span', `Cœur ${i + 1}`), h('b', pct(v))),
    sparkline(nas.map(x => x.cores[i]), { height: 28, max: top })))));
}

function cveChip(c) {
  const counts = c?.cve?.counts;
  if (!counts) return null;
  const crit = counts.critical || 0, high = counts.high || 0;
  if (!crit && !high) return null;
  const parts = [];
  if (crit) parts.push(`${crit} crit.`);
  if (high) parts.push(`${high} haute${high > 1 ? 's' : ''}`);
  const title = `Failles CVE : ${crit} critique(s), ${high} haute(s), ${counts.medium || 0} moyenne(s), ${counts.low || 0} basse(s) (${counts.fixable || 0} avec correctif amont)`;
  return h('button.chip.cve-btn' + (crit ? '.err' : '.warn'), {
    type: 'button',
    title,
    onclick: e => { e.stopPropagation(); openDrawer(c.id, 'cve', c.nodeId); },
  }, icon('shield'), parts.join(' · '));
}

function statusChips(c, compact = false) {
  const out = [];
  const st = c.check?.state;
  if (c.self) {
    out.push(h('span.chip', 'Dockage'));
    if (st === 'update' && (c.nodeId || S.node || 'local') === 'local') out.push(h('span.chip.update', icon('up'), 'Mise à jour'));
  } else if (st === 'update') out.push(h('span.chip.update', icon('up'), 'Mise à jour'));
  else if (st === 'local' && !compact) out.push(h('span.chip', { title: 'Image construite sur le NAS : rien à télécharger' }, 'Image locale'));
  else if (st === 'error' && !compact) out.push(h('span.chip.warn', { title: c.check.error }, 'Version inconnue'));
  const cv = cveChip(c);
  if (cv) out.push(cv);
  if (c.auto && !compact) out.push(h('span.chip.auto', { title: `Mise à jour automatique la nuit à ${S.overview?.schedule?.autoTime}` }, 'Auto'));
  if (c.health === 'unhealthy') out.push(h('span.chip.err', 'En mauvaise santé'));
  const cNode = S.node === 'all' ? (c.nodeId || 'local') : (S.node || 'local');
  const job = S.jobs.find(j => j.name === c.name && (j.nodeId || S.node || 'local') === cNode && (j.state === 'running' || j.state === 'queued'));
  if (job) out.push(h('span.chip.update', job.state === 'running' ? `Mise à jour · ${jobPct(job)} %` : 'En attente…'));
  return out;
}

// Boutons d'action d'un conteneur (communs aux trois vues).
const SAFE_DOT_STATES = new Set(['running', 'exited', 'created', 'restarting', 'paused', 'dead', 'removing', 'unhealthy']);
const safeDotState = s => (SAFE_DOT_STATES.has(s) ? s : 'exited');
function containerActions(c) {
  const running = c.state === 'running';
  const cNode = S.node === 'all' ? (c.nodeId || 'local') : (S.node || 'local');
  const ro = !!(c.readOnly || (S.node !== 'all' && S.overview?.node?.readOnly));
  const act = (ic, title, action, cls = '') => h('button.ib' + cls, { title: ro ? 'Serveur en lecture seule' : title, 'aria-label': title, disabled: ro, onclick: async e => {
    e.stopPropagation();
    const b = e.currentTarget;
    if (action === 'stop' && !await confirmBox({ title: `Arrêter ${c.name} ?`, text: 'Le service qu’il rend sera interrompu jusqu’à son redémarrage.', ok: 'Arrêter', danger: true })) return;
    b.classList.add('busy');
    try { await api('POST', `/api/containers/${encodeURIComponent(c.id)}/${action}`, {}, { node: cNode }); toast(`${c.name} : ${{ start: 'démarré', stop: 'arrêté', restart: 'redémarré', unpause: 'repris' }[action] || action}`, 'ok'); await refreshOverview(); }
    catch (x) { toast(x.message, 'err'); }
    finally { b.classList.remove('busy'); }
  } }, icon(ic));
  return [
    !ro && c.check?.state === 'update' && !c.self ? h('button.ib.go', { title: 'Mettre à jour', 'aria-label': 'Mettre à jour', onclick: e => { e.stopPropagation(); askUpdate(c.name, null, cNode); } }, icon('up')) : null,
    !ro && c.check?.state === 'update' && c.self && cNode === 'local' ? h('button.ib.go', { title: 'Mettre à jour Dockage', 'aria-label': 'Mettre à jour Dockage', onclick: e => { e.stopPropagation(); openSelfUpdateModal(); } }, icon('up')) : null,
    running ? act('restart', 'Redémarrer', 'restart') : null,
    running ? (c.self ? null : act('stop', 'Arrêter', 'stop', '.halt')) : (c.state === 'paused' ? act('play', 'Reprendre', 'unpause', '.go') : act('play', 'Démarrer', 'start', '.go')),
    h('button.ib', { title: 'Journaux', 'aria-label': 'Journaux', onclick: e => { e.stopPropagation(); openDrawer(c.id, 'logs', cNode); } }, icon('logs')),
    h('button.ib.morebtn', { title: 'Plus d’actions', 'aria-label': 'Plus d’actions', onclick: e => { e.stopPropagation(); openContainerMoreMenu(e.currentTarget, c, cNode); } }, icon('dots')),
  ];
}

function openContainerMoreMenu(anchor, c, cNode) {
  const existing = document.querySelector('.ctxmenu.cont-menu');
  document.querySelector('.ctxmenu')?.remove();
  if (existing && existing._anchor === anchor) {
    anchor.setAttribute('aria-expanded', 'false');
    return;
  }
  const running = c.state === 'running';
  const paused = c.state === 'paused';
  const ro = cReadOnly(c);
  const canControl = !ro && !c.self;
  const detach = () => { document.removeEventListener('click', close); document.removeEventListener('keydown', onEsc); };
  const closeMenu = () => { detach(); menu.remove(); anchor.setAttribute('aria-expanded', 'false'); };
  const runOp = async (label, fn) => {
    closeMenu();
    try { await fn(); toast(`${c.name} : ${label}`, 'ok'); await refreshOverview(); }
    catch (err) { toast(err.message, 'err', 7000); }
  };
  const item = (ic, text, cls, onclick) => h('button.ctxitem' + (cls || ''), { type: 'button', onclick }, icon(ic), h('span', text));
  const sep = () => h('div.ctxsep', { role: 'separator' });

  const secInspect = [
    item('search', 'Inspecter', '', () => { closeMenu(); openDrawer(c.id, 'inspect', cNode); }),
    item('logs', 'Journaux', '', () => { closeMenu(); openDrawer(c.id, 'logs', cNode); }),
    running && !ro ? item('terminal', 'Console', '', () => { closeMenu(); openDrawer(c.id, 'console', cNode); }) : null,
  ].filter(Boolean);

  const secCtrl = [];
  if (!ro && c.check?.state === 'update' && !c.self) {
    secCtrl.push(item('up', 'Mettre à jour', '.accent', () => { closeMenu(); askUpdate(c.name, null, cNode); }));
  } else if (!ro && c.check?.state === 'update' && c.self && cNode === 'local') {
    secCtrl.push(item('up', 'Mettre à jour Dockage', '.accent', () => { closeMenu(); openSelfUpdateModal(); }));
  }
  if (canControl) {
    secCtrl.push(item('restart', 'Redémarrer', '', () => runOp('redémarré', () => api('POST', `/api/containers/${encodeURIComponent(c.id)}/restart`, {}, { node: cNode }))));
    if (running) secCtrl.push(item('pause', 'Pause', '', () => runOp('mis en pause', () => api('POST', `/api/containers/${encodeURIComponent(c.id)}/pause`, {}, { node: cNode }))));
    if (paused) secCtrl.push(item('play', 'Reprendre', '', () => runOp('repris', () => api('POST', `/api/containers/${encodeURIComponent(c.id)}/unpause`, {}, { node: cNode }))));
    secCtrl.push(item('update', 'Redéployer', '', async () => {
      closeMenu();
      if (!await confirmBox({ title: `Redéployer ${c.name} ?`, text: 'Le conteneur sera arrêté et recréé à partir de son image locale actuelle (avec retour en arrière automatique en cas d’échec).', ok: 'Redéployer' })) return;
      try { await api('POST', `/api/containers/${encodeURIComponent(c.id)}/recreate`, {}, { node: cNode }); toast(`${c.name} : redéployé`, 'ok'); await refreshOverview(); }
      catch (err) { toast(err.message, 'err', 8000); }
    }));
  }

  const secDanger = [];
  if (canControl) {
    if (running || paused) {
      secDanger.push(item('bolt', 'Kill', '.danger', async () => {
        closeMenu();
        if (!await confirmBox({ title: `Tuer ${c.name} (SIGKILL) ?`, text: 'Arrêt immédiat sans délai de grâce.', ok: 'Kill', danger: true })) return;
        try { await api('POST', `/api/containers/${encodeURIComponent(c.id)}/kill`, { signal: 'SIGKILL' }, { node: cNode }); toast(`${c.name} : SIGKILL envoyé`, 'ok'); await refreshOverview(); }
        catch (err) { toast(err.message, 'err', 8000); }
      }));
    }
    secDanger.push(item('trash', 'Supprimer', '.danger', async () => {
      closeMenu();
      if (!await confirmBox({ title: `Supprimer ${c.name} ?`, text: 'Le conteneur sera supprimé définitivement (ses volumes nommés sont conservés).', ok: 'Supprimer', danger: true })) return;
      try { await api('DELETE', `/api/containers/${encodeURIComponent(c.id)}?force=1`, undefined, { node: cNode }); toast(`${c.name} : supprimé`, 'ok'); await refreshOverview(); }
      catch (err) { toast(err.message, 'err', 8000); }
    }));
  }

  const parts = [];
  if (secInspect.length) parts.push(...secInspect);
  if (secCtrl.length) { if (parts.length) parts.push(sep()); parts.push(...secCtrl); }
  if (secDanger.length) { if (parts.length) parts.push(sep()); parts.push(...secDanger); }

  const menu = h('div.ctxmenu.cont-menu.glass', { role: 'menu' }, ...parts);
  menu._anchor = anchor;
  document.body.append(menu);
  anchor.setAttribute('aria-expanded', 'true');
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { bottom: 40, right: 260 };
  const mh = menu.offsetHeight || 0, mw = menu.offsetWidth || 210;
  menu.style.top = Math.max(10, Math.min((window.innerHeight || 800) - mh - 10, r.bottom + 6)) + 'px';
  menu.style.left = Math.max(10, Math.min((window.innerWidth || 1200) - mw - 10, r.right - mw)) + 'px';
  const close = ev => { if (!menu.isConnected) { detach(); return; } if (!menu.contains(ev.target)) closeMenu(); };
  const onEsc = ev => { if (ev.key === 'Escape') closeMenu(); };
  setTimeout(() => { document.addEventListener('click', close); document.addEventListener('keydown', onEsc); }, 0);
}
const dotOf = c => h('span.dot.' + safeDotState(c.health === 'unhealthy' ? 'unhealthy' : c.state), { title: STATE_FR[c.state] || c.state });
function portHref(c, p) {
  if (!p?.public) return null;
  const node = cNodeOf(c);
  let rawHost = '';
  if (node === 'local') {
    rawHost = typeof location !== 'undefined' && location.hostname ? location.hostname : '';
  } else {
    const a = (S.agents || []).find(x => x.id === node);
    rawHost = a?.publicHost || a?.ip || '';
  }
  rawHost = String(rawHost).trim().replace(/\/+$/, '');
  if (!rawHost) return null;
  if (/^https?:\/\//i.test(rawHost)) {
    try {
      const u = new URL(rawHost);
      u.port = String(p.public);
      return u.toString();
    } catch { return null; }
  }
  const host = rawHost.includes(':') && !rawHost.startsWith('[') ? `[${rawHost}]` : rawHost;
  const proto = (p.public === 443 || p.public === 8443 || p.private === 443) ? 'https' : 'http';
  return `${proto}://${host}:${p.public}`;
}
const portLink = (c, p, cls = 'porttag.mono') => {
  const label = p.private ? `${p.public}→${p.private}` : String(p.public);
  const href = portHref(c, p);
  if (!href) return h('span.' + cls, label);
  return h('a.' + cls, {
    href,
    target: '_blank',
    rel: 'noopener noreferrer',
    title: `Ouvrir ${href}`,
    onclick: e => e.stopPropagation(),
  }, label);
};
const portChips = (c, n = 3) => [...c.ports.slice(0, n).map(p => portLink(c, p, 'chip.mono')), c.ports.length > n ? h('span.chip', `+${c.ports.length - n}`) : null];
const lastStat = c => (S.stats[c.id] || []).at(-1);
const kbActivate = fn => ({ tabIndex: 0, onkeydown: e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); fn(); } } });

/* ---------- Vue cartes ---------- */
function containerCard(c) {
  const hist = S.stats[c.id] || [], last = hist.at(-1);
  const running = c.state === 'running';
  const meter = (label, val, values, ratio) => h('div.cmeter',
    h('div.cmeter-top', h('span', label), h('b', val)),
    h('div.cmeter-bar', h('i', { style: `width:${Math.max(2, Math.min(100, ratio * 100)).toFixed(1)}%` })),
    sparkline(values, { height: 28 }));
  const hostMem = c.nodeMem || S.overview?.host?.mem, cpus = c.nodeCpus || S.overview?.host?.cpus || 1;
  const chips = statusChips(c);
  const srvChip = S.node === 'all' && c.nodeName && !C.group ? h('span.chip.srvtag', c.nodeName) : null;
  return h('article.ccard.glass' + (running ? '.on' : '') + (c.check?.state === 'update' && !c.self ? '.upd' : ''), { onclick: () => openDrawer(c.id, 'apercu', c.nodeId), tabindex: 0,
    onkeydown: e => { if (e.key === 'Enter') openDrawer(c.id, 'apercu', c.nodeId); } },
    h('header', dotOf(c), h('div.ctitle', h('b', c.name), h('span.img', c.image)), srvChip, c.project && !C.group ? h('span.tag', c.project) : null),
    h('div.cstate', h('span', running ? c.status : (STATE_FR[c.state] || c.state)), chips.length ? h('div.chips', chips) : null),
    running ? h('div.cmeters',
      meter('CPU', pctCpu(last?.cpu, cpus), hist.map(x => x.cpu), (last?.cpu || 0) / (100 * cpus)),
      meter('RAM', bytes(last?.mem), hist.map(x => x.mem), hostMem ? (last?.mem || 0) / hostMem : 0))
      : h('div.cmeters.idle', icon(c.state === 'exited' ? 'stop' : 'box'), 'À l’arrêt'),
    h('footer', h('div.chips', c.ports.length ? portChips(c, 2) : h('span.faint', 'aucun port publié')), h('div.cactions', containerActions(c))));
}

/* ---------- Barre d'actions groupées (sélection multiple du tableau) ---------- */
async function runBulkAction(action, items, btn) {
  if (!items.length) return;
  const n = items.length;
  const names = items.slice(0, 4).map(c => c.name).join(', ') + (n > 4 ? ` (+${n - 4})` : '');
  if (action === 'stop') {
    const ok = await confirmBox({
      title: `Arrêter ${plural(n, 'conteneur', 'conteneurs')} ?`,
      text: `Les services suivants seront interrompus : ${names}.`,
      ok: 'Stop',
      danger: true,
    });
    if (!ok) return;
  } else if (action === 'delete') {
    const ok = await confirmBox({
      title: `Supprimer ${plural(n, 'conteneur', 'conteneurs')} ?`,
      text: `Suppression définitive de : ${names}. Leurs volumes nommés sont conservés.`,
      ok: 'Supprimer',
      danger: true,
    });
    if (!ok) return;
  }
  await busy(btn, async () => {
    const results = await Promise.allSettled(items.map(c => {
      const node = cNodeOf(c);
      if (action === 'delete') return api('DELETE', `/api/containers/${encodeURIComponent(c.id)}?force=1`, undefined, { node });
      return api('POST', `/api/containers/${encodeURIComponent(c.id)}/${action}`, {}, { node });
    }));
    const okCount = results.filter(r => r.status === 'fulfilled').length;
    const errs = results.filter(r => r.status === 'rejected').map(r => r.reason?.message || 'Erreur');
    const verb = { start: 'démarré', stop: 'arrêté', restart: 'redémarré', delete: 'supprimé' }[action];
    if (okCount) toast(`${plural(okCount, `conteneur ${verb}`, `conteneurs ${verb}s`)}`, 'ok');
    if (errs.length) toast(`${plural(errs.length, 'échec', 'échecs')} : ${errs[0]}`, 'err', 7000);
    if (action === 'delete' || (okCount && !errs.length)) C.selected.clear();
    await refreshOverview();
  });
}

function paintBulkBar(list) {
  const box = $('#bulkbar'); if (!box) return;
  if (C.view !== 'tableau' || !list.length) { clear(box); return; }
  const allContainers = S.overview?.containers || list;
  const allValidKeys = new Set(allContainers.filter(cSelectable).map(cSelKey));
  for (const k of [...C.selected]) if (!allValidKeys.has(k)) C.selected.delete(k);
  const selectable = list.filter(cSelectable);
  const picked = list.filter(c => C.selected.has(cSelKey(c)));
  if (!picked.length) { clear(box); return; }
  const wasVisible = box.childElementCount > 0;
  const allSelected = selectable.length > 0 && selectable.every(c => C.selected.has(cSelKey(c)));
  const mkBtn = (ic, label, action, cls = '') => h('button.btn.sm.bulkbtn' + cls, {
    type: 'button',
    title: label,
    onclick: e => runBulkAction(action, picked, e.currentTarget),
  }, icon(ic), h('span', label));
  fill(box, h('div.bulkbar.glass' + (wasVisible ? '.noanim' : ''), { role: 'region', 'aria-label': 'Actions sur la sélection' },
    h('div.bulk-left',
      h('span.bulk-count', icon('check'), `${picked.length} / ${selectable.length}`)),
    h('div.bulk-acts',
      mkBtn('play', 'Start', 'start', '.go'),
      mkBtn('stop', 'Stop', 'stop', '.halt'),
      mkBtn('restart', 'Redémarrer', 'restart'),
      mkBtn('trash', 'Supprimer', 'delete', '.danger')),
    h('div.bulk-right',
      !allSelected ? h('button.btn.sm.ghost.bulk-clear', {
        type: 'button',
        title: 'Tout sélectionner',
        onclick: () => { for (const c of selectable) C.selected.add(cSelKey(c)); updateContainers(); },
      }, icon('check'), h('span', 'Tout sélectionner')) : null,
      h('button.btn.sm.ghost.bulk-clear', {
        type: 'button',
        title: 'Tout désélectionner',
        onclick: () => { C.selected.clear(); updateContainers(); },
      }, icon('x'), h('span', 'Tout désélectionner')))));
}

/* ---------- Vue tableau ---------- */
const COLS = [
  { key: 'select', label: '', cls: 'c-chk' },
  { key: 'agent', label: 'Agent', cls: 'c-agent', val: c => cAgentName(c).toLowerCase() },
  { key: 'name', label: 'Conteneur', cls: 'c-name', val: c => c.name.toLowerCase() },
  { key: 'project', label: 'Stack', cls: 'c-proj', val: c => (c.project || '~').toLowerCase() },
  { key: 'image', label: 'Image', cls: 'c-img', val: c => c.image.toLowerCase() },
  { key: 'cpu', label: 'CPU', cls: 'c-num', val: c => lastStat(c)?.cpu ?? -1 },
  { key: 'mem', label: 'RAM', cls: 'c-num', val: c => lastStat(c)?.mem ?? -1 },
  { key: 'nets', label: 'Réseau', cls: 'c-net', val: c => (c.networks?.[0] || '~').toLowerCase() },
  { key: 'update', label: 'Mise à jour', cls: 'c-upd', val: c => ({ update: 0, error: 1, uptodate: 2, local: 3, pinned: 4 }[c.check?.state] ?? 5) },
  { key: 'ports', label: 'Ports', cls: 'c-ports', val: c => c.ports[0]?.public ?? 1e9 },
  { key: null, label: '', cls: 'c-act' },
];
function sortList(list) {
  const col = COLS.find(x => x.key === C.sort.key && x.val) || COLS[2];
  return [...list].sort((a, b) => {
    const x = col.val(a), y = col.val(b);
    return (x < y ? -1 : x > y ? 1 : 0) * C.sort.dir || a.name.localeCompare(b.name);
  });
}
function containerTable(list) {
  const UPD = { update: ['.update', 'Disponible'], uptodate: ['.ok', 'À jour'], local: ['', 'Locale'], pinned: ['', 'Figée'], error: ['.warn', 'Inconnue'] };
  const selectable = list.filter(cSelectable);
  const allChecked = selectable.length > 0 && selectable.every(c => C.selected.has(cSelKey(c)));
  const someChecked = !allChecked && selectable.some(c => C.selected.has(cSelKey(c)));
  const allChk = h('input.tchk', {
    type: 'checkbox',
    checked: allChecked,
    disabled: selectable.length === 0,
    'aria-label': allChecked ? 'Tout désélectionner' : 'Tout sélectionner',
    title: allChecked ? 'Tout désélectionner' : 'Tout sélectionner',
    onclick: e => {
      e.stopPropagation();
      if (allChecked) for (const c of selectable) C.selected.delete(cSelKey(c));
      else for (const c of selectable) C.selected.add(cSelKey(c));
      updateContainers();
    },
  });
  allChk.indeterminate = someChecked;

  const head = h('div.thead', COLS.map(col => {
    if (col.key === 'select') return h('div.c-chk', allChk);
    if (!col.key || !col.label) return h('div.' + col.cls);
    const on = C.sort.key === col.key;
    return h('button.th.' + col.cls + (on ? '.on' : ''), { 'aria-sort': on ? (C.sort.dir > 0 ? 'ascending' : 'descending') : 'none',
      onclick: () => { C.sort = { key: col.key, dir: on ? -C.sort.dir : (col.key === 'cpu' || col.key === 'mem' ? -1 : 1) }; setView('tableau'); } },
      col.label, h('span.arrow', on ? (C.sort.dir > 0 ? '↑' : '↓') : ''));
  }));

  const rows = sortList(list).map(c => {
    const last = lastStat(c), running = c.state === 'running';
    const cNode = cNodeOf(c);
    const agentName = cAgentName(c);
    const canSel = cSelectable(c);
    const key = cSelKey(c);
    const isSel = canSel && C.selected.has(key);
    const job = S.jobs.find(j => j.name === c.name && (j.nodeId || S.node || 'local') === cNode && (j.state === 'running' || j.state === 'queued'));
    const [ucls, ulabel] = job
      ? ['.update', job.state === 'running' ? `Mise à jour · ${jobPct(job)} %` : 'En attente…']
      : (c.self ? (c.check?.state === 'update' && cNode === 'local' ? ['.update', 'Disponible'] : ['', 'Dockage']) : UPD[c.check?.state] || ['', '—']);
    const open = () => openDrawer(c.id, 'apercu', c.nodeId);
    const chk = h('input.tchk', {
      type: 'checkbox',
      checked: isSel,
      disabled: !canSel,
      'aria-label': `Sélectionner ${c.name}`,
      title: !canSel ? (c.self ? 'Dockage est protégé contre les actions groupées' : 'Serveur en lecture seule') : `Sélectionner ${c.name}`,
      onclick: e => e.stopPropagation(),
      onchange: e => {
        if (e.target.checked) C.selected.add(key);
        else C.selected.delete(key);
        updateContainers();
      },
    });
    const nets = c.networks || [];
    const netCell = nets.length
      ? h('div.netchips', { title: nets.join(', ') },
          h('span.nettag.mono', nets[0]),
          nets.length > 1 ? h('span.netmore', `+${nets.length - 1}`) : null)
      : h('span.faint', '—');
    const portCell = c.ports.length
      ? h('div.portchips', { title: c.ports.map(p => `${p.public}→${p.private}/${p.type || 'tcp'}`).join(', ') },
          ...c.ports.slice(0, 2).map(p => portLink(c, p, 'porttag.mono')),
          c.ports.length > 2 ? h('span.portmore', `+${c.ports.length - 2}`) : null)
      : h('span.faint', '—');
    const moreBtn = h('button.ib.morebtn', {
      type: 'button',
      title: 'Actions du conteneur',
      'aria-label': `Actions pour ${c.name}`,
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      onclick: e => { e.stopPropagation(); openContainerMoreMenu(e.currentTarget, c, cNode); },
    }, icon('dots'));

    return h('div.trow' + (isSel ? '.selected' : ''), { onclick: open, ...kbActivate(open) },
      h('div.c-chk', { onclick: e => e.stopPropagation() }, chk),
      h('div.c-agent', h('span.agenttag', { title: agentName }, icon('server'), h('span', agentName))),
      h('div.c-name',
        dotOf(c),
        h('span.pkg-ic', icon('box')),
        h('b.tname', c.name),
        c.auto ? h('span.chip.auto', 'Auto') : null),
      h('div.c-proj', c.project ? h('button.tag.tag-link', { type: 'button', title: `Ouvrir la stack ${c.project}`, onclick: e => {
        e.stopPropagation();
        if (c.nodeId && c.nodeId !== S.node) {
          S.node = c.nodeId;
          try { sessionStorage.setItem('dockage.node', c.nodeId); } catch {}
          S.overview = null; S.stats = {}; S.jobs = [];
          refreshOverview();
        }
        location.hash = `#/stacks/${encodeURIComponent(c.project)}`;
      } }, c.project) : h('span.faint', '—')),
      h('div.c-img.mono', { title: c.image }, c.image),
      h('div.c-num', running ? pctCpu(last?.cpu, c.nodeCpus) : h('span.faint', '—')),
      h('div.c-num', running ? bytes(last?.mem) : h('span.faint', '—')),
      h('div.c-net', netCell),
      h('div.c-upd', h('span.chip' + ucls, ulabel)),
      h('div.c-ports', portCell),
      h('div.c-act', moreBtn));
  });
  return h('div.table.glass', { role: 'table' }, head, rows);
}

/* ---------- Reverse proxy non reconnu (audit 2, point 1) ---------- */
function proxyWarnBox(p) {
  const copy = h('button.btn.sm', { type: 'button', onclick: async () => {
    try { await navigator.clipboard.writeText(p.line); toast('Ligne copiée', 'ok'); } catch { toast('Copie impossible : recopiez la ligne à la main', 'err'); }
  } }, 'Copier');
  return h('div.ibanner.glass',
    h('div.ihead', h('div.iglow', icon('alert')), h('div',
      h('h3', 'Reverse proxy non reconnu'),
      h('p', `Votre connexion est passée par un proxy (adresse ${p.ip}) que Dockage ne connaît pas. Il voit donc tous les visiteurs avec cette même adresse : n’importe qui peut la faire bloquer 15 minutes par de mauvais mots de passe, et vous bloquer avec.`))),
    h('div.irow', h('div.iwho', h('b', 'Ajoutez cette ligne dans le fichier .env de Dockage, puis relancez : docker compose up -d'), h('code.secret', p.line)), h('div.iacts', copy)),
    h('p.faint', { style: 'position:relative;font-size:12.5px;margin-top:10px' }, 'Si l’adresse change quand le proxy redémarre, donnez-lui une adresse fixe dans Docker, ou indiquez son réseau (par exemple 172.18.0.0/16).'));
}
function paintProxyWarn() {
  const box = $('#proxywarn'); if (!box) return;
  const p = S.overview?.proxy || null;
  const sig = p ? p.line : '';
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  clear(box); if (p) box.append(proxyWarnBox(p));
}

/* ---------- Mises à jour interrompues (coupure de courant…) : bandeau avec les deux choix ---------- */
function paintInterrupted() {
  const box = $('#interrupted'); if (!box) return;
  const list = S.overview?.interrupted || [];
  // Pas de reconstruction si rien n'a changé : un bouton en cours d'action garde son état.
  const sig = JSON.stringify(list.map(i => [i.name, i.current?.state]));
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  if (!list.length) { clear(box); return; }
  const act = async (btn, i, action) => {
    const restore = action === 'restore';
    if (!await confirmBox(restore
      ? { title: `Remettre l’ancien ${i.name} en place ?`, ok: 'Remettre en place',
          text: i.current ? 'Le nouveau conteneur, créé pendant la mise à jour interrompue, sera supprimé (ses volumes et données sont gardés). L’ancien reprend son nom et redémarre.' : 'L’ancien conteneur reprend son nom et redémarre.' }
      : { title: `Garder la nouvelle version de ${i.name} ?`, ok: 'Garder la nouvelle version', danger: true,
          text: 'L’ancien conteneur sera supprimé (ses volumes et données sont gardés). Il ne sera plus possible de revenir en arrière.' })) return;
    await busy(btn, async () => {
      try { await api('POST', `/api/interrupted/${encodeURIComponent(i.name)}/${action}`, {}); toast(restore ? `${i.name} : ancien conteneur remis en place` : `${i.name} : nouvelle version gardée`, 'ok'); }
      catch (e) { toast(e.message, 'err', 8000); }
      box.dataset.sig = ''; await refreshOverview();
    });
  };
  fill(box, h('div.ibanner.glass',
    h('div.ihead', h('div.iglow', icon('alert')), h('div',
      h('h3', list.length > 1 ? `${list.length} mises à jour interrompues` : 'Mise à jour interrompue'),
      h('p', 'Dockage s’est arrêté au milieu d’une mise à jour (coupure de courant, redémarrage…). Le service est peut-être à l’arrêt : choisissez quoi faire.'))),
    list.map(i => {
      const running = i.current?.state === 'running';
      return h('div.irow',
        h('div.iwho', h('b', i.name),
          h('span.faint', i.current ? `nouvelle version ${running ? 'en marche' : `créée mais ${STATE_FR[i.current.state] || i.current.state}`}` : 'nouvelle version jamais créée : le service est arrêté')),
        h('div.iacts',
          running ? h('button.btn.sm', { onclick: e => act(e.currentTarget, i, 'keep') }, icon('check'), 'Garder la nouvelle version') : null,
          h('button.btn.sm.primary', { onclick: e => act(e.currentTarget, i, 'restore') }, icon('restart'), 'Remettre l’ancien en place')));
    })));
}

/* ---------- Rendu ---------- */
function paintContainerFilters() {
  const box = $('#cfilters'); if (!box || !S.overview?.containers) return;
  const all = S.overview.containers;
  const agentsList = [...new Set(all.map(cAgentName))].sort((a, b) => a.localeCompare(b));
  const stacksList = [...new Set(all.map(c => c.project).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const sig = `${agentsList.join('|')}::${stacksList.join('|')}::${C.agentFilter}::${C.stackFilter}`;
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  const els = [];
  if (agentsList.length > 1) {
    if (C.agentFilter && !agentsList.includes(C.agentFilter)) C.agentFilter = '';
    const sel = h('select.input.cfilter', {
      'aria-label': 'Filtrer par agent',
      onchange: e => { C.agentFilter = e.target.value; updateContainers(); },
    },
      h('option', { value: '' }, 'Tous les agents'),
      agentsList.map(a => h('option', { value: a }, a)));
    sel.value = C.agentFilter;
    els.push(sel);
  } else {
    C.agentFilter = '';
  }
  if (stacksList.length > 0) {
    if (C.stackFilter && C.stackFilter !== '__none__' && !stacksList.includes(C.stackFilter)) C.stackFilter = '';
    const sel = h('select.input.cfilter', {
      'aria-label': 'Filtrer par stack',
      onchange: e => { C.stackFilter = e.target.value; updateContainers(); },
    },
      h('option', { value: '' }, 'Toutes les stacks'),
      stacksList.map(p => h('option', { value: p }, p)),
      h('option', { value: '__none__' }, 'Sans stack'));
    sel.value = C.stackFilter;
    els.push(sel);
  } else {
    C.stackFilter = '';
  }
  fill(box, ...els);
}

function filtered() {
  const q = C.query.trim().toLowerCase();
  let list = S.overview.containers.filter(c => !q || c.name.toLowerCase().includes(q) || c.image.toLowerCase().includes(q) || (c.project || '').toLowerCase().includes(q) || (c.nodeName || '').toLowerCase().includes(q));
  if (C.agentFilter) list = list.filter(c => cAgentName(c) === C.agentFilter);
  if (C.stackFilter === '__none__') list = list.filter(c => !c.project);
  else if (C.stackFilter) list = list.filter(c => c.project === C.stackFilter);
  if (C.filter === 'running') list = list.filter(c => c.state === 'running');
  if (C.filter === 'stopped') list = list.filter(c => c.state !== 'running');
  if (C.filter === 'update') list = list.filter(c => c.check?.state === 'update' && (!c.self || (c.nodeId || S.node || 'local') === 'local'));
  return list;
}

function updateContainers(animate = false) {
  paintNodeTabs('#ctabs');
  const box = $('#clist'); if (!box) return;
  const tilesBox = $('#tiles');
  if (S.dockerError && !S.overview) { fill(box, dockerDown()); clear(tilesBox); return; }
  if (!S.overview) { fill(box, h('div.glass.group', Array.from({ length: 5 }, () => h('div.crow', h('div.skel', { style: 'height:34px' }))))); return; }
  tilesBox.className = 'tiles' + (S.node === 'all' ? ' all' : '');
  fill(tilesBox, ...tiles());
  paintCores();
  paintDisks();
  paintCheckBar();
  paintInterrupted();
  paintProxyWarn();
  paintContainerFilters();
  const lc = $('#lastcheck');
  if (lc) lc.textContent = S.overview.checking ? 'Recherche des mises à jour en cours…' : `Dernière recherche de mises à jour : ${ago(S.overview.lastCheck)}`;

  const list = filtered();
  const pageEl = $('.page-containers');
  if (pageEl) pageEl.classList.toggle('page-wide', C.view === 'tableau');
  paintBulkBar(list);
  const scroll = $('.main')?.scrollTop;
  box.className = 'view-' + C.view + (animate ? ' swap' : '');
  if (!list.length) {
    const q = C.query.trim();
    fill(box, h('div.glass.empty', icon('box', 'big'), h('h3', q || C.filter !== 'all' ? 'Aucun conteneur ne correspond' : 'Aucun conteneur'),
      h('p', q || C.filter !== 'all' ? 'Essayez une autre recherche ou un autre filtre.' : 'Les conteneurs de ce Docker apparaîtront ici.')));
    return;
  }
  if (C.view === 'tableau') fill(box, containerTable(list));
  else {
    const wrap = items => h('div.cgrid', items.map(containerCard));
    // Groupes : par projet compose (et par serveur en mode Tous), puis les conteneurs seuls. Sans regroupement : un seul bloc.
    const groups = new Map();
    const isAll = S.node === 'all';
    if (C.group) {
      for (const c of list) {
        const k = isAll ? `${c.nodeId || 'local'}::${c.project || ''}` : (c.project || '');
        if (!groups.has(k)) groups.set(k, { items: [], nodeId: c.nodeId || 'local', nodeName: c.nodeName || '', project: c.project || '' });
        groups.get(k).items.push(c);
      }
    } else {
      groups.set(null, { items: list });
    }
    const keys = [...groups.keys()].sort((a, b) => {
      if (a === null || b === null) return 0;
      if (isAll) {
        const ga = groups.get(a), gb = groups.get(b);
        return ((ga.nodeId === 'local' ? 0 : 1) - (gb.nodeId === 'local' ? 0 : 1))
          || ga.nodeName.localeCompare(gb.nodeName)
          || ((ga.project === '') - (gb.project === ''))
          || ga.project.localeCompare(gb.project);
      }
      return (a === '') - (b === '') || String(a).localeCompare(String(b));
    });
    fill(box, ...keys.map(k => {
      const grp = groups.get(k), items = grp.items;
      if (k === null) return h('section.group.bare.open', wrap(items));
      const id = k || '__seuls', open = S.open[id] !== false;
      const up = items.filter(c => c.state === 'running').length;
      const proj = grp.project;
      const toggle = () => { S.open[id] = g.classList.toggle('open'); savePref('groups', S.open); };
      const g = h('section.group.bare' + (open ? '.open' : ''),
        h('div.group-head', { role: 'button', onclick: toggle, ...kbActivate(toggle) },
          icon('chevron', 'chev'),
          isAll && grp.nodeName ? h('span.chip.srvtag', grp.nodeName) : null,
          icon(proj ? 'layers' : 'box'),
          proj || 'Conteneurs seuls',
          h('span.tag', `${up}/${items.length}`)),
        wrap(items));
      return g;
    }));
  }
  if (scroll !== undefined) $('.main').scrollTop = scroll;
}

async function askUpdate(name, btn, targetNode) {
  if (!await confirmBox({ title: `Mettre à jour ${name} ?`, text: 'Dockage télécharge la nouvelle image, puis recrée le conteneur avec les mêmes réglages et les mêmes données. Coupure de quelques secondes. S’il ne démarre pas, l’ancien est remis en place automatiquement.', ok: 'Mettre à jour' })) return;
  await busy(btn, async () => {
    try {
      await api('POST', `/api/containers/${encodeURIComponent(name)}/update`, {}, targetNode ? { node: targetNode } : undefined);
      if (typeof registerUpdateBatch === 'function') registerUpdateBatch([`${targetNode || S.node || 'local'}:${name}`]);
      toast(`${name} : mise à jour lancée`, 'info');
      await refreshJobs();
    }
    catch (e) { toast(e.message, 'err'); }
  });
}
