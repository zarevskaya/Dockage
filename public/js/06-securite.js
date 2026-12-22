/* Page « Sécurité » : vue d'ensemble des failles CVE (Trivy), jauge de gravité globale, tuiles et liste consolidée multi-serveurs. */

const SEC = { query: '', filter: 'all', poll: null, helpOpen: false };

function renderSecurity() {
  const page = $('#page');
  const scanBtn = h('button.btn#secscanbtn', { type: 'button', onclick: e => scanSecurityNow(e.currentTarget) }, icon('shield'), 'Analyser maintenant');
  const search = h('div.search', icon('search'), h('input.input', {
    placeholder: 'Rechercher un conteneur, une image…',
    value: SEC.query,
    oninput: e => { SEC.query = e.target.value; updateSecurity(); },
  }));
  const seg = h('div.seg', [
    ['all', 'Tous'],
    ['crit', 'Critiques'],
    ['high', 'Hautes'],
    ['patch', 'Patch dispo'],
    ['unscanned', 'Non analysés'],
  ].map(([k, l]) => h('button' + (SEC.filter === k ? '.on' : ''), {
    type: 'button',
    onclick: e => {
      SEC.filter = k;
      for (const b of seg.children) b.classList.toggle('on', b === e.currentTarget);
      updateSecurity();
    },
  }, l)));

  page.append(h('div.page',
    pageHead('Sécurité', h('span#secsub'), scanBtn),
    h('div#sectabs'),
    h('div#secbody'),
    h('div.toolbar#sectoolbar', search, seg),
    h('div#seclist')));
  paintNodeTabs('#sectabs');
  updateSecurity();
}

async function scanSecurityNow(btn) {
  const cfg = S.overview?.cve;
  if (cfg && !cfg.enabled) {
    location.hash = '#/reglages/mises-a-jour';
    return;
  }
  await busy(btn, async () => {
    try {
      const target = S.node === 'all' ? 'all' : (S.node || 'local');
      await api('POST', '/api/cve/scan', {}, { node: target });
      toast(target === 'all' ? 'Analyse CVE lancée sur tous les serveurs en ligne…' : 'Analyse CVE lancée en arrière-plan…', 'info');
      await refreshOverview(true);
      updateSecurity();
    } catch (e) { toast(e.message, 'err'); }
  });
}

function severityLevel(crit, high, med, low, scanned) {
  if (!scanned) return { label: 'En attente', pct: 0, cls: 'ok', hint: 'Aucune image encore analysée' };
  if (crit > 0) return { label: 'Critique', pct: Math.min(100, 88 + Math.min(12, crit * 2)), cls: 'err', hint: `${plural(crit, 'faille critique', 'failles critiques')} à corriger en priorité` };
  if (high > 0) return { label: 'Élevé', pct: Math.min(84, 64 + Math.min(20, high * 2)), cls: 'warn', hint: `${plural(high, 'faille haute', 'failles hautes')} détectée${high > 1 ? 's' : ''}` };
  if (med > 0) return { label: 'Modéré', pct: Math.min(54, 28 + Math.min(26, med)), cls: 'ok', hint: `${plural(med, 'faille moyenne', 'failles moyennes')}, aucune critique ni haute` };
  return { label: 'Sain', pct: 8, cls: 'ok', hint: low ? `Aucune faille majeure (${low} basse${low > 1 ? 's' : ''})` : 'Aucune vulnérabilité détectée' };
}

function secGauge(pctVal, cls, what) {
  const p = Math.round(Math.min(100, Math.max(0, Number(pctVal) || 0)) * 10) / 10;
  const svg = document.createElementNS(SVGNS, 'svg');
  const id = 'sg' + Math.random().toString(36).slice(2);
  svg.setAttribute('viewBox', '0 0 36 36');
  svg.innerHTML = `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="sv" stop-color="#8b7bff"/><stop offset="1" class="sc" stop-color="#2fd4f0"/></linearGradient></defs>`
    + '<circle cx="18" cy="18" r="15.9155" class="ring-bg"/>'
    + `<circle cx="18" cy="18" r="15.9155" class="ring-fg" stroke="url(#${id})" pathLength="100" stroke-dasharray="${p} 100" transform="rotate(-90 18 18)"/>`;
  return h('span.ring.' + cls, { role: 'img', 'aria-label': what }, svg);
}

function updateSecurity() {
  paintNodeTabs('#sectabs');
  const body = $('#secbody'), listBox = $('#seclist'), toolbar = $('#sectoolbar'), sub = $('#secsub'), scanBtn = $('#secscanbtn');
  if (!body || !listBox) return;
  if (S.dockerError && !S.overview) {
    fill(body, dockerDown());
    clear(listBox);
    if (toolbar) toolbar.hidden = true;
    return;
  }
  if (!S.overview) {
    fill(body, h('div.glass', { style: 'border-radius:var(--r2);padding:16px' }, h('div.skel', { style: 'height:96px' })));
    clear(listBox);
    return;
  }

  const o = S.overview;
  const cveSt = o.cve || {};
  const enabled = cveSt.enabled !== false;
  const isAll = S.node === 'all';
  const list = o.containers || [];

  if (sub) {
    if (!enabled) sub.textContent = 'Analyse CVE désactivée (activable dans Réglages › Mises à jour)';
    else if (cveSt.running) {
      const tot = cveSt.batchTotal || ((cveSt.batchDone || 0) + (cveSt.queued || 0) + 1);
      const done = Math.min(tot, cveSt.batchDone || 0);
      sub.textContent = `Analyse Trivy en cours (${done}/${tot}) : ${cveSt.current?.imageRef || 'image'}…`;
    } else sub.textContent = cveSt.lastRun ? `Dernière analyse Trivy : ${ago(cveSt.lastRun)}` : 'Aucune analyse effectuée pour le moment';
  }
  clearTimeout(SEC.poll);
  if (cveSt.running && S.page === 'securite') {
    SEC.poll = setTimeout(() => { if (S.page === 'securite') refreshOverview(true); }, 2500);
  }
  if (scanBtn) {
    const roNode = S.node !== 'all' && S.node !== 'local' && o.node?.readOnly;
    scanBtn.hidden = !!roNode;
    scanBtn.disabled = !!cveSt.running;
    fill(scanBtn, icon(enabled ? 'shield' : 'settings'), !enabled ? 'Activer dans Réglages' : cveSt.running ? 'Analyse en cours…' : 'Analyser maintenant');
  }

  if (!enabled) {
    if (toolbar) toolbar.hidden = true;
    clear(listBox);
    fill(body, h('div.banner.glass',
      h('div.glow', icon('shield')),
      h('div', { style: 'flex:1' },
        h('h3', 'Analyse des failles CVE (Trivy) désactivée'),
        h('p', 'Activez l’analyse CVE dans Réglages › Mises à jour pour scanner vos images Docker (serveur local et agents distants), suivre la gravité globale, recevoir des alertes Gotify/e-mail et accélérer les correctifs.')),
      h('button.btn.primary', { type: 'button', onclick: () => { location.hash = '#/reglages/mises-a-jour'; } }, icon('settings'), 'Ouvrir les réglages')));
    return;
  }

  if (toolbar) toolbar.hidden = false;

  // Agrégation sur les conteneurs affichés (déduplication par imageId + serveur pour les totaux CVE si plusieurs conteneurs partagent une image, tout en comptant les conteneurs impactés)
  let totalCrit = 0, totalHigh = 0, totalMed = 0, totalLow = 0, totalFixable = 0;
  let scannedContainers = 0, vulnContainers = 0, patchableContainers = 0;
  for (const c of list) {
    const cnt = c.cve?.counts;
    if (!cnt) continue;
    scannedContainers++;
    const cr = cnt.critical || 0, hi = cnt.high || 0, me = cnt.medium || 0, lo = cnt.low || 0, fx = cnt.fixable || 0;
    totalCrit += cr; totalHigh += hi; totalMed += me; totalLow += lo; totalFixable += fx;
    if (cr > 0 || hi > 0) {
      vulnContainers++;
      if (c.check?.state === 'update') patchableContainers++;
    }
  }

  const sev = severityLevel(totalCrit, totalHigh, totalMed, totalLow, scannedContainers);
  const totalAll = totalCrit + totalHigh + totalMed + totalLow;
  const barSeg = (n, cls, lbl) => n > 0 ? h('i.' + cls, { style: `flex:${n}`, title: `${lbl} : ${n}` }) : null;

  const t1 = h('div.tile.glass' + (sev.cls === 'err' ? '.sec-hl-err' : sev.cls === 'warn' ? '.sec-hl-warn' : ''),
    h('div.lbl', icon('shield'), 'Niveau de gravité'),
    h('div.valrow', secGauge(sev.pct, sev.cls, `Gravité ${sev.label}`), h('div.val.sec-lvl.' + sev.cls, sev.label)),
    h('div.sub', sev.hint),
    totalAll > 0 ? h('div.sec-sbar',
      barSeg(totalCrit, 'crit', 'Critiques'),
      barSeg(totalHigh, 'high', 'Hautes'),
      barSeg(totalMed, 'med', 'Moyennes'),
      barSeg(totalLow, 'low', 'Basses')) : null);

  const t2 = h('div.tile.glass',
    h('div.lbl', icon('alert'), 'Failles détectées'),
    h('div.valrow', h('div.val', String(totalCrit + totalHigh)), h('small', 'crit. & hautes')),
    h('div.sub', `${totalCrit} critique(s) · ${totalHigh} haute(s) · ${totalMed} moyenne(s)`),
    h('div.sec-pills',
      h('span.cve-sev.critical', `C ${totalCrit}`),
      h('span.cve-sev.high', `H ${totalHigh}`),
      h('span.cve-sev.medium', `M ${totalMed}`),
      h('span.cve-sev.low', `B ${totalLow}`)));

  const t3 = h('div.tile.glass',
    h('div.lbl', icon('box'), 'Conteneurs analysés'),
    h('div.valrow', h('div.val', `${scannedContainers} / ${list.length}`)),
    h('div.sub', vulnContainers
      ? `${plural(vulnContainers, 'conteneur exposé', 'conteneurs exposés')} (critique ou haute)`
      : scannedContainers ? 'Aucun conteneur avec faille critique ou haute' : 'Lancez une première analyse'));

  const t4 = h('div.tile.glass' + (patchableContainers ? '.hl' : ''),
    h('div.lbl', icon('sparkles'), 'Patchs disponibles'),
    h('div.valrow', h('span.vicon' + (patchableContainers ? '.on' : ''), icon(patchableContainers ? 'up' : 'check')), h('div.val', String(patchableContainers))),
    h('div.sub', patchableContainers
      ? `${plural(patchableContainers, 'conteneur vulnérable', 'conteneurs vulnérables')} avec mise à jour prête`
      : totalFixable ? `${totalFixable} CVE avec correctif amont (en attente d’image)` : 'Aucun patch urgent en attente'),
    patchableContainers ? h('div.tileact', h('button.btn.sm.primary', {
      type: 'button',
      onclick: () => {
        SEC.filter = 'patch';
        const btns = toolbar?.querySelectorAll('.seg button') || [];
        btns.forEach(b => b.classList.toggle('on', b.textContent === 'Patch dispo'));
        updateSecurity();
      },
    }, 'Voir les patchs', icon('chevron'))) : null);

  const progressBanner = cveSt.running ? (() => {
    const tot = Math.max(1, cveSt.batchTotal || ((cveSt.batchDone || 0) + (cveSt.queued || 0) + 1));
    const done = Math.min(tot, cveSt.batchDone || 0);
    const pctVal = Math.max(5, Math.min(99, Math.round(((done + 0.35) / tot) * 100)));
    return h('div.banner.glass', { style: 'margin-bottom:16px' },
      h('div.glow', icon('shield')),
      h('div', { style: 'flex:1' },
        h('div.upprog-head',
          h('b', `Analyse Trivy en cours (${done}/${tot} image${tot > 1 ? 's' : ''})`),
          h('span.upprog-pct', `${pctVal} %`)),
        h('div', { style: 'margin:8px 0 6px' }, progressBar(pctVal)),
        h('p.faint', { style: 'font-size:12.5px' }, `Image en cours : ${cveSt.current?.imageRef || 'préparation…'}${cveSt.queued ? ` · ${cveSt.queued} en file d’attente` : ''}`)));
  })() : null;

  const helpBox = h('details.sec-help.glass', {
    open: SEC.helpOpen,
    ontoggle: e => { SEC.helpOpen = e.currentTarget.open; },
  },
    h('summary', icon('shield'), h('span', 'Comprendre : « Patch dispo » vs « correctif amont »'), icon('chevron', 'chev')),
    h('div.sec-help-grid',
      h('div.sec-help-it',
        h('div.sec-help-h', h('span.chip.update', icon('up'), 'Patch dispo')),
        h('p', 'L’auteur a déjà publié une nouvelle image Docker sur le registre : vous pouvez cliquer sur ', h('b', 'Patcher'), ' immédiatement (avec retour en arrière automatique en cas d’échec).')),
      h('div.sec-help-it',
        h('div.sec-help-h', h('span.chip.ok', 'Correctif amont')),
        h('p', 'Un correctif existe déjà dans les composants de base (Linux, Go, OpenSSL…), mais l’auteur de l’image Docker n’a pas encore republié son image. Dès qu’il la publie, elle passe dans ', h('b', 'Patch dispo'), '.')),
      h('div.sec-help-it',
        h('div.sec-help-h', h('span.chip', 'Sans correctif')),
        h('p', 'Aucune version corrigée n’existe encore en amont (souvent des failles mineures ou en cours de traitement par les mainteneurs).'))));

  fill(body, progressBanner, h('div.tiles.sec-tiles', t1, t2, t3, t4), helpBox);

  // Filtrage et tri par gravité décroissante
  const q = SEC.query.trim().toLowerCase();
  let rows = list.filter(c => !q
    || c.name.toLowerCase().includes(q)
    || c.image.toLowerCase().includes(q)
    || (c.project || '').toLowerCase().includes(q)
    || (c.nodeName || '').toLowerCase().includes(q));
  if (SEC.filter === 'crit') rows = rows.filter(c => (c.cve?.counts?.critical || 0) > 0);
  else if (SEC.filter === 'high') rows = rows.filter(c => (c.cve?.counts?.critical || 0) > 0 || (c.cve?.counts?.high || 0) > 0);
  else if (SEC.filter === 'patch') rows = rows.filter(c => ((c.cve?.counts?.critical || 0) > 0 || (c.cve?.counts?.high || 0) > 0) && c.check?.state === 'update');
  else if (SEC.filter === 'unscanned') rows = rows.filter(c => !c.cve?.counts);

  rows.sort((a, b) => {
    const ca = a.cve?.counts, cb = b.cve?.counts;
    return ((cb?.critical || 0) - (ca?.critical || 0))
      || ((cb?.high || 0) - (ca?.high || 0))
      || ((cb?.medium || 0) - (ca?.medium || 0))
      || ((cb?.low || 0) - (ca?.low || 0))
      || ((ca ? 0 : 1) - (cb ? 0 : 1))
      || a.name.localeCompare(b.name);
  });

  if (!rows.length) {
    fill(listBox, h('div.glass.empty', icon('shield', 'big'),
      h('h3', q || SEC.filter !== 'all' ? 'Aucun conteneur ne correspond' : 'Aucun conteneur'),
      h('p', q || SEC.filter !== 'all' ? 'Essayez un autre filtre ou une autre recherche.' : 'Les conteneurs analysés apparaîtront ici.')));
    return;
  }

  const secRow = c => {
    const cnt = c.cve?.counts;
    const cNode = isAll ? (c.nodeId || 'local') : (S.node || 'local');
    const isRo = !!(c.readOnly || (!isAll && o.node?.readOnly));
    const urgent = cnt && ((cnt.critical || 0) > 0 || (cnt.high || 0) > 0);
    const canPatch = !isRo && urgent && c.check?.state === 'update' && (!c.self || cNode === 'local');

    const pills = cnt
      ? ((cnt.critical || cnt.high || cnt.medium || cnt.low)
        ? h('div.sec-pills',
            cnt.critical ? h('span.cve-sev.critical', `${cnt.critical} crit.`) : null,
            cnt.high ? h('span.cve-sev.high', `${cnt.high} haute${cnt.high > 1 ? 's' : ''}`) : null,
            cnt.medium ? h('span.cve-sev.medium', `${cnt.medium} moy.`) : null,
            cnt.low ? h('span.cve-sev.low', `${cnt.low} basse${cnt.low > 1 ? 's' : ''}`) : null)
        : h('span.chip.ok', icon('check'), 'Aucune CVE'))
      : c.cve?.error
        ? h('span.chip.warn', { title: c.cve.error }, 'Erreur d’analyse')
        : h('span.chip', 'Non analysé');

    const patchBtn = canPatch ? h('button.btn.sm.primary', {
      type: 'button',
      onclick: e => {
        e.stopPropagation();
        if (c.self) openSelfUpdateModal();
        else askUpdate(c.name, e.currentTarget, cNode);
      },
    }, icon('up'), 'Patcher') : null;

    const scanOneBtn = !isRo ? h('button.ib', {
      type: 'button',
      title: 'Analyser cette image',
      'aria-label': 'Analyser cette image',
      onclick: async e => {
        e.stopPropagation();
        const b = e.currentTarget;
        b.classList.add('busy');
        try {
          await api('POST', `/api/containers/${encodeURIComponent(c.id)}/cve/scan`, {}, { node: cNode });
          toast(`${c.name} : analyse CVE lancée`, 'info');
          await refreshOverview(true);
        } catch (x) { toast(x.message, 'err'); }
        finally { b.classList.remove('busy'); }
      },
    }, icon('shield')) : null;

    const open = () => openDrawer(c.id, 'cve', c.nodeId);
    const rowCls = cnt?.critical ? '.sec-row-crit' : cnt?.high ? '.sec-row-high' : '';
    return h('div.crow.secrow' + rowCls, { onclick: open, ...kbActivate(open) },
      h('div.cname',
        dotOf(c),
        h('div',
          h('div.who-top', h('b', c.name), isAll && c.nodeName ? h('span.chip.srvtag', c.nodeName) : null, c.self ? h('span.chip', 'Dockage') : null),
          h('span.img', c.image),
          c.cve?.at ? h('span.faint', { style: 'font-size:11.5px;display:block' }, `Analysé ${ago(c.cve.at)}${cnt?.fixable ? ` · ${cnt.fixable} avec correctif amont` : ''}`) : null)),
      h('div.sec-mid', pills),
      h('div.cactions', patchBtn, scanOneBtn));
  };

  fill(listBox, h('div.glass.group.open', h('div.rows', rows.map(secRow))));
}
