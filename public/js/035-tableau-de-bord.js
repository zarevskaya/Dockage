/* Page « Tableau de bord » : synthèse moderne de l'état de l'infrastructure Docker.
   KPIs clés, ressources système (CPU, RAM, disques), top conteneurs consommateurs,
   points d'attention actionnables et activité récente. */

const DASH = { log: null, stacks: null, loadingExtra: false };

function renderDashboard() {
  const page = $('#page');
  const checkBtn = h('button.btn', { type: 'button', onclick: e => checkNow(e.currentTarget) }, icon('update'), 'Rechercher les MAJ');
  const refreshBtn = h('button.btn.primary', { type: 'button', onclick: e => busy(e.currentTarget, async () => { await Promise.all([refreshOverview(true), refreshStats(), loadDashboardExtras(true)]); }) }, icon('restart'), 'Actualiser');
  page.append(h('div.page',
    pageHead('Tableau de bord', h('span#dash-sub', 'Vue d’ensemble de votre infrastructure Docker'), checkBtn, refreshBtn),
    h('div#dashtabs'),
    h('div#dash-body', h('div.skel', { style: 'height:220px' }))));
  paintNodeTabs('#dashtabs', { showUpdates: true });
  updateDashboard();
  refreshStats();
  loadDashboardExtras(false);
}

async function loadDashboardExtras(force = false) {
  if (DASH.loadingExtra && !force) return;
  DASH.loadingExtra = true;
  try {
    const [logRes, stacksRes] = await Promise.all([
      api('GET', '/api/log').catch(() => null),
      api('GET', '/api/stacks').catch(() => null),
    ]);
    if (Array.isArray(logRes)) DASH.log = logRes.slice(0, 7);
    if (stacksRes && Array.isArray(stacksRes.stacks)) DASH.stacks = stacksRes.stacks;
  } finally {
    DASH.loadingExtra = false;
  }
  if (S.page === 'tableau-de-bord') updateDashboard();
}

function dashMetricBar(label, valueText, ratio, tone = '') {
  const p = Math.max(0, Math.min(100, Math.round(ratio || 0)));
  const cls = tone || (p >= 85 ? 'err' : p >= 70 ? 'warn' : '');
  return h('div.dash-meter',
    h('div.dash-meter-top', h('span', label), h('b.mono', valueText)),
    h('div.dash-bar', h('i' + (cls ? '.' + cls : ''), { style: `width:${p}%` })));
}

function updateDashboard() {
  paintNodeTabs('#dashtabs', { showUpdates: true });
  const box = $('#dash-body');
  if (!box) return;
  if (S.dockerError && !S.overview) { fill(box, dockerDown()); return; }
  if (!S.overview) { fill(box, h('div.skel', { style: 'height:220px' })); return; }

  const o = S.overview;
  const isAll = S.node === 'all';
  const list = o.containers || [];
  const running = list.filter(c => c.state === 'running');
  const stopped = list.filter(c => c.state !== 'running');
  const unhealthy = list.filter(c => c.health === 'unhealthy' || c.state === 'restarting' || c.state === 'dead');
  const updates = list.filter(c => c.check?.state === 'update' && (!c.self || isLocalSelf(c)));
  const cve = cveUrgentStats();
  const stacks = DASH.stacks || [];
  const stacksRun = stacks.filter(s => s.status === 'running').length;
  const stacksWarn = stacks.filter(s => s.status === 'partial' || s.status === 'stopped').length;

  const sub = $('#dash-sub');
  if (sub) {
    const srvLabel = isAll
      ? `${(o.nodes || []).filter(n => n.online).length}/${(o.nodes || []).length} serveurs en ligne`
      : (o.host?.name ? `${o.host.name} · Docker ${o.host.version}` : 'Serveur local');
    sub.textContent = `${srvLabel} · dernière vérification ${ago(o.lastCheck)}`;
  }

  // 1. Cartes KPI principales
  const kpi = (ico, label, val, subTxt, tone, href) => h('a.dash-kpi.glass' + (tone ? '.' + tone : ''), { href },
    h('div.dash-kpi-ico', icon(ico)),
    h('div.dash-kpi-body',
      h('span.dash-kpi-lbl', label),
      h('strong.dash-kpi-val', val),
      h('small.faint', subTxt)));

  const onlineAgents = S.agents.filter(a => a.online).length;
  const kpis = h('div.dash-kpis',
    kpi('box', 'Conteneurs', `${running.length}/${list.length}`,
      stopped.length ? `${plural(stopped.length, 'arrêté', 'arrêtés')}` : 'Tous en marche',
      unhealthy.length ? 'warn' : 'ok', '#/conteneurs'),
    kpi('layers', 'Stacks Compose', stacks.length ? `${stacksRun}/${stacks.length}` : '—',
      stacks.length ? (stacksWarn ? `${plural(stacksWarn, 'à surveiller', 'à surveiller')}` : 'Toutes actives') : 'Chargement…',
      stacksWarn ? 'warn' : '', '#/stacks'),
    kpi('update', 'Mises à jour', String(updates.length),
      updates.length ? `${plural(updates.length, 'image disponible', 'images disponibles')}` : 'Tout est à jour',
      updates.length ? 'accent' : 'ok', '#/mises-a-jour'),
    kpi('shield', 'Sécurité (CVE)', String(cve.total),
      cve.crit ? `${plural(cve.crit, 'critique', 'critiques')}` : cve.high ? `${plural(cve.high, 'élevée', 'élevées')}` : 'Aucune alerte urgente',
      cve.crit ? 'err' : cve.high ? 'warn' : 'ok', '#/securite'),
    S.agents.length ? kpi('server', 'Serveurs', `${1 + onlineAgents}/${1 + S.agents.length}`,
      onlineAgents === S.agents.length ? 'Tous en ligne' : `${plural(S.agents.length - onlineAgents, 'hors ligne', 'hors ligne')}`,
      onlineAgents < S.agents.length ? 'warn' : 'ok', '#/serveurs') : null);

  // 2. Ressources système + Disques (mêmes structures que 04-conteneurs.js : S.stats[id] = tableau d'historique,
  //    S.host.history.at(-1) = { total, cores, mem }, S.disks.list = [{ name, size, free, pct }]).
  const nas = !isAll && S.host?.history?.length ? S.host.history.at(-1) : null;
  const lastStats = Object.values(S.stats || {}).map(x => Array.isArray(x) ? x.at(-1) : x).filter(Boolean);
  const totalRamDocker = lastStats.reduce((acc, st) => acc + (st?.mem || 0), 0);
  const totalCpuDocker = lastStats.reduce((acc, st) => acc + (st?.cpu || 0), 0);
  const hasNasCpu = nas && Number.isFinite(nas.total);
  const hostCpuPct = hasNasCpu ? nas.total : cpuShare(totalCpuDocker);
  const hasNasRam = nas && S.host.memTotal > 0 && Number.isFinite(nas.mem);
  const ramTotal = hasNasRam ? S.host.memTotal : (o.host?.mem || 0);
  const ramUsed = hasNasRam ? nas.mem : totalRamDocker;
  const ramPct = ramTotal ? (ramUsed / ramTotal) * 100 : 0;
  const disks = !isAll ? [...(S.disks?.list || [])].sort((a, b) => b.pct - a.pct).slice(0, 4) : [];

  const resCard = h('section.dash-card.glass',
    h('div.dash-card-head', h('h3', icon('cpu'), 'Ressources système'),
      h('a.dash-link', { href: '#/conteneurs' }, 'Détails →')),
    h('div.dash-res-list',
      dashMetricBar(hasNasCpu ? 'Processeur hôte' : 'CPU conteneurs', pct(hostCpuPct), hostCpuPct),
      dashMetricBar(hasNasRam ? 'Mémoire hôte' : 'Mémoire conteneurs', ramTotal ? `${bytes(ramUsed)} / ${bytes(ramTotal)}` : bytes(ramUsed), ramPct),
      ...disks.map(d => dashMetricBar(`Disque ${d.name}`, `${bytes(d.free)} libres sur ${bytes(d.size, 0)} (${pct(d.pct)})`, d.pct, d.pct >= (S.disks?.alert || 90) ? 'err' : '')),
      !disks.length && !isAll && !S.disks ? h('p.faint', { style: 'font-size:12px;margin:4px 0 0' }, 'Statistiques disque en cours de chargement…') : null));

  // 3. Top conteneurs consommateurs (CPU / RAM)
  const enriched = running.map(c => {
    const arr = S.stats[c.id];
    const st = Array.isArray(arr) ? arr.at(-1) : arr;
    return { c, cpu: st?.cpu ?? 0, mem: st?.mem ?? 0 };
  }).sort((a, b) => (b.mem - a.mem) || (b.cpu - a.cpu)).slice(0, 6);

  const topCard = h('section.dash-card.glass',
    h('div.dash-card-head', h('h3', icon('mem'), 'Top consommation'),
      h('a.dash-link', { href: '#/conteneurs' }, 'Tous les conteneurs →')),
    enriched.length
      ? h('div.dash-top-list', enriched.map(({ c, cpu, mem }) =>
        h('button.dash-top-row', { type: 'button', onclick: () => openDrawer(c.id, 'apercu', c.nodeId || (S.node === 'all' ? 'local' : S.node)) },
          h('span.dot.running'),
          h('span.dash-top-name', c.name, isAll && c.nodeName ? h('span.chip.srvtag', c.nodeName) : null),
          h('span.dash-top-vals.mono',
            h('span', pctCpu(cpu, c.nodeCpus)),
            h('span.faint', '·'),
            h('b', bytes(mem))))))
      : h('p.faint', { style: 'font-size:13px;margin:6px 0 0' }, 'Aucun conteneur actif.'));

  // 4. Points d'attention & actions rapides
  const alerts = [];
  if (unhealthy.length) {
    alerts.push(h('a.dash-alert.err', { href: '#/conteneurs' }, icon('alert'),
      h('div', h('b', `${plural(unhealthy.length, 'conteneur en difficulté', 'conteneurs en difficulté')}`),
        h('small.faint', unhealthy.slice(0, 4).map(c => c.name).join(', '))),
      icon('chevron')));
  }
  if (updates.length) {
    alerts.push(h('a.dash-alert.accent', { href: '#/mises-a-jour' }, icon('update'),
      h('div', h('b', `${plural(updates.length, 'mise à jour disponible', 'mises à jour disponibles')}`),
        h('small.faint', updates.slice(0, 4).map(c => c.name).join(', '))),
      icon('chevron')));
  }
  if (cve.total) {
    alerts.push(h('a.dash-alert.' + (cve.crit ? 'err' : 'warn'), { href: '#/securite' }, icon('shield'),
      h('div', h('b', `${plural(cve.total, 'conteneur avec faille urgente', 'conteneurs avec failles urgentes')}`),
        h('small.faint', `${cve.crit} critique${cve.crit > 1 ? 's' : ''} · ${cve.high} élevée${cve.high > 1 ? 's' : ''}`)),
      icon('chevron')));
  }
  if (stopped.length) {
    alerts.push(h('a.dash-alert.muted', { href: '#/conteneurs' }, icon('stop'),
      h('div', h('b', `${plural(stopped.length, 'conteneur arrêté', 'conteneurs arrêtés')}`),
        h('small.faint', stopped.slice(0, 4).map(c => c.name).join(', '))),
      icon('chevron')));
  }

  const alertsCard = h('section.dash-card.glass',
    h('div.dash-card-head', h('h3', icon('sparkles'), 'À surveiller & actions'),
      h('a.dash-link', { href: '#/nettoyage' }, 'Nettoyage →')),
    alerts.length
      ? h('div.dash-alerts', alerts)
      : h('div.dash-ok', icon('check'), h('div', h('b', 'Tout est au vert'), h('small.faint', 'Aucun conteneur en erreur, aucune mise à jour ou alerte urgente.'))));

  // 5. Activité récente
  const logs = DASH.log || [];
  const logCard = h('section.dash-card.glass',
    h('div.dash-card-head', h('h3', icon('activity'), 'Activité récente'),
      h('a.dash-link', { href: '#/activite' }, 'Tout voir →')),
    logs.length
      ? h('div.dash-log', logs.map(l =>
        h('div.dash-log-row',
          h('span.lv.' + (l.level || 'info')),
          h('div.dash-log-txt', h('b', l.action), l.target ? h('span.faint', ' · ', l.target) : null),
          h('time.faint', ago(l.at)))))
      : h('p.faint', { style: 'font-size:13px;margin:6px 0 0' }, 'Aucun évènement récent.'));

  const mini = typeof buildMiniProgressBar === 'function' ? buildMiniProgressBar() : null;
  fill(box, mini, kpis, h('div.dash-grid', resCard, topCard, alertsCard, logCard));
}
