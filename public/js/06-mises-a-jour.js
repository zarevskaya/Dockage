/* Page « Mises à jour » : ce qui peut être mis à jour (sur tous les serveurs ou par serveur), fenêtre pop-up unifiée de progression, réglage automatique, historique. */

// Mises à jour décochées par vous (clé « nodeId:nom » ; les nouvelles sont cochées d'office). Gardé le temps de la visite.
const UP = { off: new Set(), batch: null, modalOpen: false, modalEl: null, modalKey: null, modalSig: '', modalStructSig: '', autoCloseTimer: null };
const upKey = c => `${c.nodeId || S.node || 'local'}:${c.name}`;
const jobKey = j => `${j.nodeId || S.node || 'local'}:${j.name}`;

function registerUpdateBatch(keys, { openModal = true } = {}) {
  if (!keys?.length) return;
  const now = Date.now();
  if (UP.batch && (runningJobs().length || UP.modalOpen)) {
    for (const k of keys) UP.batch.keys.add(k);
  } else {
    UP.batch = { keys: new Set(keys), at: now - 2000 };
  }
  if (openModal) {
    UP.modalOpen = true;
    syncUpdateModal();
  }
}

function getBatchJobs() {
  const active = runningJobs();
  if (UP.batch?.keys?.size) {
    const byKey = new Map();
    for (const j of S.jobs) {
      const k = jobKey(j);
      if (!UP.batch.keys.has(k)) continue;
      if (j.state === 'running' || j.state === 'queued' || (j.at >= UP.batch.at)) {
        if (!byKey.has(k)) byKey.set(k, j);
      }
    }
    const list = [...byKey.values()];
    for (const j of active) if (!byKey.has(jobKey(j))) list.push(j);
    // Complète si un conteneur du lot vient tout juste d'être lancé et n'apparaît pas encore dans S.jobs
    for (const k of UP.batch.keys) {
      if (!byKey.has(k) && !list.some(j => jobKey(j) === k)) {
        const idx = k.indexOf(':');
        const nid = idx >= 0 ? k.slice(0, idx) : 'local';
        if (S.node !== 'all' && nid !== (S.node || 'local')) continue;
        const name = idx >= 0 ? k.slice(idx + 1) : k;
        const ag = nid !== 'local' ? S.agents.find(a => a.id === nid) : null;
        list.push({ id: 'pending-' + k, name, nodeId: nid, nodeName: nid === 'local' ? (S.localName || 'Local') : (ag?.name || nid), state: 'queued', progress: 0, phase: 'Lancement…', steps: [], at: Date.now() });
      }
    }
    return list;
  }
  if (!active.length) return [];
  const minAt = Math.min(...active.map(j => j.at || Date.now()));
  return S.jobs.filter(j => j.state === 'running' || j.state === 'queued' || ((j.at || 0) >= minAt - 5000 && (j.end || 0) >= minAt));
}

function batchStats(batchJobs) {
  const total = batchJobs.length;
  const doneJobs = batchJobs.filter(j => j.state === 'ok' || j.state === 'err');
  const okCount = batchJobs.filter(j => j.state === 'ok').length;
  const errCount = batchJobs.filter(j => j.state === 'err').length;
  const running = batchJobs.filter(j => j.state === 'running');
  const queued = batchJobs.filter(j => j.state === 'queued');
  const allDone = total > 0 && running.length === 0 && queued.length === 0;
  const sumPct = batchJobs.reduce((acc, j) => acc + (j.state === 'ok' || j.state === 'err' ? 100 : jobPct(j)), 0);
  const globalPct = !total ? 0 : allDone ? 100 : Math.min(99, Math.round(sumPct / total));
  return { total, doneJobs, okCount, errCount, running, queued, allDone, globalPct };
}

function closeUpdateModal(clearBatch = false) {
  if (UP.autoCloseTimer) { clearTimeout(UP.autoCloseTimer); UP.autoCloseTimer = null; }
  UP.modalOpen = false;
  UP.modalSig = '';
  UP.modalStructSig = '';
  if (UP.modalEl) { UP.modalEl.remove(); UP.modalEl = null; }
  if (UP.modalKey) { document.removeEventListener('keydown', UP.modalKey); UP.modalKey = null; }
  if (clearBatch || !runningJobs().length) UP.batch = null;
  if (S.page === 'mises-a-jour') updateUpdates();
}

function openUpdateModal() {
  UP.modalOpen = true;
  syncUpdateModal();
  if (S.page === 'mises-a-jour') updateUpdates();
}

function syncUpdateModal() {
  const batchJobs = getBatchJobs();
  if (!UP.modalOpen || !batchJobs.length) {
    UP.modalSig = '';
    UP.modalStructSig = '';
    if (UP.modalEl) { UP.modalEl.remove(); UP.modalEl = null; }
    if (UP.modalKey) { document.removeEventListener('keydown', UP.modalKey); UP.modalKey = null; }
    if (!runningJobs().length && !UP.modalOpen) UP.batch = null;
    return;
  }

  const st = batchStats(batchJobs);
  const isAll = S.node === 'all' || new Set(batchJobs.map(j => j.nodeId || 'local')).size > 1;
  const stateOrder = { running: 0, queued: 1, err: 2, ok: 3 };
  const ordered = [...batchJobs].sort((a, b) => (stateOrder[a.state] ?? 4) - (stateOrder[b.state] ?? 4) || a.name.localeCompare(b.name));
  const sig = JSON.stringify([isAll, st.globalPct, st.allDone, ordered.map(j => [j.id, j.state, jobPct(j), jobPhase(j), j.result || '', j.error || '', j.steps?.length || 0, j.logs?.length || 0])]);
  if (UP.modalEl && UP.modalEl.isConnected && UP.modalSig === sig) return;
  UP.modalSig = sig;
  const structSig = JSON.stringify([isAll, st.total, st.allDone, ordered.map(j => [j.id, j.state, j.result || '', j.error || '', j.steps?.length || 0, j.logs?.length || 0])]);

  let title;
  if (st.total === 1) {
    const one = ordered[0];
    title = st.allDone
      ? (one.state === 'ok' ? `${one.name} mis à jour` : `Échec pour ${one.name}`)
      : `Mise à jour de ${one.name}`;
  } else {
    title = st.allDone
      ? (st.errCount ? `Terminé (${st.okCount}/${st.total} réussie${st.okCount > 1 ? 's' : ''}, ${plural(st.errCount, 'échec', 'échecs')})` : `${plural(st.okCount, 'conteneur mis à jour', 'conteneurs mis à jour')}`)
      : `Mise à jour en cours (${st.doneJobs.length}/${st.total})`;
  }

  const subtitle = st.allDone
    ? (st.errCount ? 'Les conteneurs en échec ont été remis dans leur état d’avant.' : 'Tous les conteneurs ont redémarré normalement.')
    : st.running.length === 1
      ? `${st.total > 1 ? `${st.running[0].name} · ` : ''}${jobPhase(st.running[0])}`
      : st.running.length > 1
        ? `${st.running.length} conteneurs en cours en parallèle`
        : 'Démarrage de la file…';

  const isSingle = st.total === 1;
  const STATE_CHIP = { queued: ['En attente', ''], running: ['En cours', '.update'], ok: ['Réussie', '.ok'], err: ['Échec', '.err'] };
  const itemView = j => {
    const [lbl, cls] = STATE_CHIP[j.state] || ['En cours', ''];
    const p = j.state === 'ok' || j.state === 'err' ? 100 : jobPct(j);
    const showBar = j.state === 'running' || (isSingle && (j.state === 'ok' || j.state === 'err'));
    const itemBarCls = j.state === 'ok' ? 'ok' : j.state === 'err' ? 'warn' : '';
    const showSteps = (j.state === 'running' || j.state === 'err') && j.steps?.length;
    return h('div.upm-item' + (j.state === 'running' ? '.active' : ''), { 'data-job-key': jobKey(j) },
      h('div.upm-top',
        h('div.who-top',
          h('b', j.name),
          isAll && j.nodeName ? h('span.chip.srvtag', j.nodeName) : null,
          h('span.chip.upm-state' + cls, j.state === 'running' ? `${lbl} · ${p} %` : lbl)),
        j.state === 'ok' && j.result ? h('span.faint', { style: 'font-size:12px' }, j.result) : null),
      showBar ? [
        j.state === 'running' ? h('div.upm-phase.faint', jobPhase(j)) : null,
        progressBar(p, itemBarCls),
      ] : null,
      showSteps ? h('div.upm-steps', j.steps.slice(-4).map(s => h('div', h('time', timeOnly(s.at)), s.text))) : null,
      j.error ? h('p.error', { style: 'margin-top:6px' }, j.error) : null,
      j.logs?.length ? h('pre.upm-logs', j.logs.join('\n')) : null);
  };

  const headIcon = st.allDone ? (st.errCount ? 'alert' : 'check') : 'sparkles';
  const barCls = st.allDone ? (st.errCount ? 'lg warn' : 'lg ok') : 'lg';
  const autoClosing = st.allDone && st.errCount === 0;
  const closeBtn = h('button.btn' + (st.allDone ? '.primary' : '.ghost'), {
    type: 'button',
    onclick: () => closeUpdateModal(st.allDone),
  }, st.allDone ? 'Fermer' : 'Réduire');

  const boxContent = [
    h('div.upm-head',
      h('div.upm-icon' + (st.allDone ? (st.errCount ? '.err' : '.ok') : ''), icon(headIcon)),
      h('div.upm-title', h('h3', title), h('p.faint', subtitle)),
      !isSingle ? h('span.upprog-pct', `${st.globalPct} %`) : null),
    !isSingle ? progressBar(st.globalPct, barCls) : null,
    h('div.upm-list', ordered.map(itemView)),
    h('div.upm-foot',
      !st.allDone
        ? h('span.faint', { style: 'font-size:12px' }, 'Vous pouvez réduire : les mises à jour continuent en arrière-plan.')
        : autoClosing
          ? h('span.faint', { style: 'font-size:12px' }, 'Fermeture automatique…')
          : h('span'),
      closeBtn),
  ];

  if (autoClosing) {
    if (!UP.autoCloseTimer) {
      UP.autoCloseTimer = setTimeout(() => {
        UP.autoCloseTimer = null;
        if (UP.modalOpen) closeUpdateModal(true);
      }, 2200);
    }
  } else if (UP.autoCloseTimer) {
    clearTimeout(UP.autoCloseTimer);
    UP.autoCloseTimer = null;
  }

  if (!UP.modalEl || !UP.modalEl.isConnected) {
    const card = h('div.box.glass.upm-box');
    const m = h('div.modal.upmodal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) closeUpdateModal(batchStats(getBatchJobs()).allDone); } }, card);
    UP.modalEl = m;
    UP.modalStructSig = structSig;
    UP.modalKey = e => { if (e.key === 'Escape') closeUpdateModal(batchStats(getBatchJobs()).allDone); };
    document.addEventListener('keydown', UP.modalKey);
    document.body.append(m);
    fill(card, ...boxContent);
  } else {
    const card = UP.modalEl.querySelector('.upm-box');
    if (card && UP.modalStructSig === structSig) {
      // Mise à jour en place sans reconstruire le DOM : transitions width fluides et animations intactes.
      const subEl = card.querySelector('.upm-title p');
      if (subEl) subEl.textContent = subtitle;
      if (!isSingle) {
        const gPct = card.querySelector('.upm-head .upprog-pct');
        if (gPct) gPct.textContent = `${st.globalPct} %`;
        const gBar = [...card.children].find(n => n.classList?.contains('pbar'));
        updateProgressBar(gBar, st.globalPct, barCls);
      }
      for (const j of ordered) {
        const row = [...card.querySelectorAll('.upm-item')].find(n => n.getAttribute?.('data-job-key') === jobKey(j));
        if (!row) continue;
        const p = j.state === 'ok' || j.state === 'err' ? 100 : jobPct(j);
        const [lbl] = STATE_CHIP[j.state] || ['En cours'];
        const chip = row.querySelector('.upm-state');
        if (chip) chip.textContent = j.state === 'running' ? `${lbl} · ${p} %` : lbl;
        const ph = row.querySelector('.upm-phase');
        if (ph) ph.textContent = jobPhase(j);
        updateProgressBar(row.querySelector('.pbar'), p, j.state === 'ok' ? 'ok' : j.state === 'err' ? 'warn' : '');
      }
      return;
    }
    UP.modalStructSig = structSig;
    const listEl = card?.querySelector('.upm-list');
    const prevScroll = listEl ? listEl.scrollTop : 0;
    if (card) fill(card, ...boxContent);
    const nextList = card?.querySelector('.upm-list');
    if (nextList && prevScroll) nextList.scrollTop = prevScroll;
  }
}

function buildMiniProgressBar() {
  const active = runningJobs();
  if (!active.length || UP.modalOpen) return null;
  const batchJobs = getBatchJobs();
  const st = batchStats(batchJobs);
  const cur = st.running[0] || active[0];
  const label = st.total > 1
    ? `Mise à jour en cours (${st.doneJobs.length}/${st.total}) · ${cur.name} — ${jobPhase(cur)}`
    : `Mise à jour de ${cur.name} — ${jobPhase(cur)}`;
  return h('div.upprog-mini.glass',
    h('div.upprog-mini-info',
      h('div.upprog-head', h('b', label), h('span.upprog-pct', `${st.globalPct} %`)),
      progressBar(st.globalPct)),
    h('button.btn.sm.primary', { type: 'button', onclick: () => openUpdateModal() }, 'Voir le suivi'));
}

function renderUpdates() {
  const page = $('#page');
  const checkBtn = h('button.btn', { onclick: e => checkNow(e.currentTarget) }, icon('update'), 'Rechercher maintenant');
  page.append(h('div.page', pageHead('Mises à jour', h('span#upsub'), checkBtn), h('div#uptabs'), h('div#upbody')));
  paintNodeTabs('#uptabs', { showUpdates: true });
  updateUpdates();
}

function updateUpdates() {
  paintNodeTabs('#uptabs', { showUpdates: true });
  const box = $('#upbody'); if (!box) return;
  if (S.dockerError && !S.overview) { fill(box, dockerDown()); return; }
  if (!S.overview) { fill(box, h('div.glass', { style: 'border-radius:var(--r2);padding:16px' }, h('div.skel', { style: 'height:42px' }))); return; }
  const o = S.overview, sch = o.schedule || {};
  const isAll = S.node === 'all';
  const sub = $('#upsub');
  if (sub) {
    if (isAll) {
      const onlineCount = (o.nodes || []).filter(n => n.online).length;
      const totalCount = (o.nodes || []).length;
      sub.textContent = o.checking
        ? 'Recherche en cours sur les serveurs…'
        : `${onlineCount}/${totalCount} serveurs en ligne · dernière recherche ${ago(o.lastCheck)}`;
    } else {
      sub.textContent = o.checking ? 'Recherche en cours…' : `Recherche automatique toutes les ${sch.checkHours} h · dernière ${ago(o.lastCheck)}`;
    }
  }
  const nodeRo = c => !!(c.readOnly || (!isAll && o.node?.readOnly));
  const list = o.containers.filter(c => !c.self);
  const todo = list.filter(c => c.check?.state === 'update');
  const activeByKey = new Map(runningJobs().map(j => [jobKey(j), j]));
  const waiting = todo.filter(c => !activeByKey.has(upKey(c)) && !nodeRo(c));

  // Sélection : toutes les mises à jour disponibles (hors serveurs lecture seule) sont cochées d'office ; on décoche celles à garder pour plus tard.
  const chosen = waiting.filter(c => !UP.off.has(upKey(c)));
  const allBtn = h('button.btn.primary', { disabled: !chosen.length, onclick: async e => {
    if (isAll) {
      const byNode = new Map();
      for (const c of chosen) {
        const nid = c.nodeId || 'local';
        if (!byNode.has(nid)) byNode.set(nid, { node: nid, nodeName: c.nodeName || (nid === 'local' ? (S.localName || 'Local') : nid), names: [] });
        byNode.get(nid).names.push(c.name);
      }
      const summaryText = [...byNode.values()].map(g => `${g.nodeName} : ${g.names.join(', ')}`).join(' · ');
      const srvCount = byNode.size;
      if (!await confirmBox({
        title: `Mettre à jour ${plural(chosen.length, 'conteneur', 'conteneurs')}${srvCount > 1 ? ` sur ${srvCount} serveurs` : ''} ?`,
        text: `${summaryText}. Sur chaque serveur, ils seront mis à jour l’un après l’autre. Chacun est remis dans son état d’avant s’il ne redémarre pas correctement.`,
        ok: 'Mettre à jour',
      })) return;
      const targets = [...byNode.values()].map(g => ({ node: g.node, names: g.names }));
      await busy(e.currentTarget, async () => {
        try {
          const r = await api('POST', '/api/updates/all', { targets });
          const count = Array.isArray(r.queued) ? r.queued.length : 0;
          if (count) {
            registerUpdateBatch(r.queued.map(x => `${x.node || 'local'}:${x.name}`));
            toast(`${plural(count, 'mise à jour lancée', 'mises à jour lancées')}`, 'info');
          }
          for (const er of r.errors || []) toast(`${er.nodeName || er.node} : ${er.error}`, 'err', 7000);
          await refreshJobs();
        } catch (x) { toast(x.message, 'err'); }
      });
      return;
    }
    const names = chosen.map(c => c.name);
    if (!await confirmBox({ title: `Mettre à jour ${plural(names.length, 'conteneur', 'conteneurs')} ?`, text: `${names.join(', ')}. Ils seront mis à jour l’un après l’autre. Chacun est remis dans son état d’avant s’il ne redémarre pas correctement.`, ok: 'Mettre à jour' })) return;
    await busy(e.currentTarget, async () => {
      try {
        const r = await api('POST', '/api/updates/all', { names });
        if (r.queued?.length) {
          registerUpdateBatch(r.queued.map(n => `${S.node || 'local'}:${n}`));
          toast(`${plural(r.queued.length, 'mise à jour lancée', 'mises à jour lancées')}`, 'info');
        }
        await refreshJobs();
      }
      catch (x) { toast(x.message, 'err'); }
    });
  } }, icon('sparkles'), `Mettre à jour la sélection (${chosen.length})`);
  const allOff = waiting.length && chosen.length === 0;
  const toggleAll = waiting.length > 1 ? h('button.btn.ghost.sm', { onclick: () => {
    if (allOff) { for (const c of waiting) UP.off.delete(upKey(c)); }
    else { for (const c of waiting) UP.off.add(upKey(c)); }
    updateUpdates();
  } }, allOff ? 'Tout cocher' : 'Tout décocher') : null;

  const offlineNodes = isAll ? (o.nodes || []).filter(n => !n.online) : [];
  const offlineNote = offlineNodes.length
    ? h('div.srvoffnote.glass', icon('alert'), h('span', `Hors ligne (non inclus) : ${offlineNodes.map(n => n.name).join(', ')}`))
    : null;

  const miniProgress = buildMiniProgressBar();
  const checkProgress = buildCheckProgressBar(o, isAll);

  // Agents Dockage distants à mettre à jour (ou en cours de mise à jour) sur l'onglet actif (« Tous » ou serveur distant)
  const localImg = S.serversSummary?.localAgentImage || S.localAgentImage || null;
  const scopedAgents = isAll ? (S.agents || []) : (S.node && S.node !== 'local' ? (S.agents || []).filter(a => a.id === S.node) : []);
  const agentItems = scopedAgents.map(a => {
    const suRaw = a.selfUpdateJob || null;
    const su = typeof isSuVisible === 'function' && isSuVisible(a.id, suRaw) ? suRaw : null;
    const suActive = !!(su && (su.state === 'running' || su.state === 'reconnecting'));
    const outdated = !!(localImg && a.imageId && a.imageId !== localImg.id) || !!a.selfUpdateAvailable;
    return { a, su, suActive, outdated };
  }).filter(x => x.outdated || x.su);
  const outdatedAgents = agentItems.filter(x => x.outdated && !x.suActive);
  const canBatchAgents = agentItems.filter(x => x.outdated && x.a.online && !x.a.readOnly && x.a.allowSelfUpdate && !x.suActive).map(x => x.a);

  const agentRow = ({ a, su, suActive, outdated }) => {
    const canPush = outdated && a.online && !a.readOnly && a.allowSelfUpdate && !suActive;
    let statusChip, actionEl;
    if (suActive) {
      statusChip = h('span.chip.update', icon('update'), `En cours · ${Math.round(su.progress || 0)} %`);
      actionEl = h('span', { style: 'width:110px' });
    } else if (su?.state === 'ok') {
      statusChip = h('span.chip.ok', icon('check'), 'Agent à jour');
      actionEl = h('button.ib', { type: 'button', title: 'Fermer', 'aria-label': 'Fermer', onclick: () => dismissSu(a.id, su) }, icon('x'));
    } else if (su?.state === 'err') {
      statusChip = h('span.chip.err', icon('alert'), 'Échec');
      actionEl = h('div.row', { style: 'gap:6px' },
        canPush ? h('button.btn.sm.primary', { type: 'button', onclick: () => openAgentUpdateModal(a) }, 'Réessayer') : null,
        h('button.ib', { type: 'button', title: 'Fermer', 'aria-label': 'Fermer', onclick: () => dismissSu(a.id, su) }, icon('x')));
    } else {
      statusChip = h('span.chip.update', icon('up'), 'Nouvelle version');
      if (canPush) {
        actionEl = h('button.btn.sm.primary', { type: 'button', onclick: () => openAgentUpdateModal(a) }, icon('sparkles'), 'Mettre à jour l’agent');
      } else if (!a.online) {
        actionEl = h('span.chip.warn', 'Hors ligne');
      } else if (a.readOnly) {
        actionEl = h('span.chip.warn', icon('lock'), 'Lecture seule');
      } else {
        actionEl = h('span.chip.warn', { title: 'Ajoutez ALLOW_SELF_UPDATE=true dans le docker-compose.yml de cet agent pour le mettre à jour en 1 clic.' }, 'ALLOW_SELF_UPDATE requis');
      }
    }
    return h('div.uprow',
      h('span.upsel-none'),
      h('span.dot.' + (a.online ? 'running' : 'exited')),
      h('div.who',
        h('div.who-top', h('b', a.name), h('span.chip.srvtag', 'Agent Dockage')),
        h('span.mono', 'dockage-agent:latest'),
        su ? h('div.job-prog',
          h('div.upprog-head', h('span.faint', su.phase || 'Mise à jour de l’agent…'), h('span.upprog-pct', `${Math.round(su.progress || 0)} %`)),
          progressBar(su.progress || 0, su.state === 'ok' ? 'ok' : su.state === 'err' ? 'warn' : ''),
          su.error ? h('p.error', { style: 'margin:4px 0 0;font-size:12px' }, su.error) : null) : null),
      statusChip,
      actionEl);
  };

  const selfUpdate = o.containers.find(c => c.self && (c.nodeId || S.node || 'local') === 'local' && c.check?.state === 'update') || null;
  const combinedSystem = !!(selfUpdate && agentItems.length);
  const selfRow = selfUpdate ? h('div.uprow',
    h('span.upsel-none'),
    h('span.dot.running'),
    h('div.who',
      h('div.who-top', h('b', selfUpdate.name), h('span.chip.srvtag', 'Dockage'), cveChip(selfUpdate)),
      h('span.mono', selfUpdate.image)),
    h('span.chip.update', icon('up'), 'Nouvelle version'),
    h('button.btn.sm.primary', {
      type: 'button',
      onclick: () => openSelfUpdateModal(combinedSystem && canBatchAgents.length ? { includeAgents: false } : {}),
    }, icon('sparkles'), 'Mettre à jour Dockage')) : null;
  const systemSection = combinedSystem ? [
    h('div.row', { style: 'align-items:center;justify-content:space-between;gap:10px;margin:22px 0 10px' },
      h('div.section-title', { style: 'margin:0' }, 'Dockage et agents'),
      canBatchAgents.length ? h('button.btn.sm.primary', {
        type: 'button',
        onclick: () => openSelfUpdateModal({ includeAgents: true }),
      }, icon('sparkles'), `Mettre à jour Dockage + ${plural(canBatchAgents.length, 'agent', 'agents')}`) : null),
    h('div.glass#upself', { style: 'border-radius:var(--r2);margin-bottom:20px' }, selfRow, ...agentItems.map(agentRow)),
  ] : null;

  const agentsSection = !combinedSystem && agentItems.length ? [
    h('div.row', { style: 'align-items:center;justify-content:space-between;gap:10px;margin:22px 0 10px' },
      h('div.section-title', { style: 'margin:0' }, 'Agents Dockage'),
      canBatchAgents.length > 1 ? h('button.btn.sm.primary', {
        type: 'button',
        onclick: () => openAgentBatchUpdateModal(canBatchAgents),
      }, icon('sparkles'), `Tout mettre à jour (${canBatchAgents.length})`) : null),
    h('div.glass#upagents', { style: 'border-radius:var(--r2);margin-bottom:20px' }, agentItems.map(agentRow)),
  ] : null;

  const selfSection = !combinedSystem && selfUpdate ? [
    h('div.section-title', 'Dockage'),
    h('div.glass#upself', { style: 'border-radius:var(--r2);margin-bottom:20px' }, selfRow),
  ] : null;

  const serversWithTodo = isAll ? new Set(todo.map(c => c.nodeId || 'local')).size : 0;
  const banner = todo.length
    ? h('div.banner.glass', h('div.glow', icon('sparkles')), h('div', { style: 'flex:1' },
        h('h3', `${plural(todo.length, 'mise à jour disponible', 'mises à jour disponibles')}${isAll && serversWithTodo > 1 ? ` sur ${serversWithTodo} serveurs` : ''}`),
        h('p', 'Toutes sont cochées : décochez celles à garder pour plus tard. Chaque mise à jour télécharge la nouvelle image puis recrée le conteneur avec ses réglages et ses données.')),
        waiting.length ? h('div.row', { style: 'flex-wrap:wrap;justify-content:flex-end' }, toggleAll, allBtn) : null)
    : selfUpdate && canBatchAgents.length
      ? h('div.banner.glass', h('div.glow', icon('sparkles')), h('div', { style: 'flex:1' },
          h('h3', `Mise à jour de Dockage + ${plural(canBatchAgents.length, 'agent', 'agents')} disponible`),
          h('p', 'Une nouvelle version de Dockage et de ses agents est disponible. Mettez à jour l’ensemble en 1 clic : Dockage redémarre d’abord, puis les agents suivent automatiquement.')),
          h('button.btn.primary', { type: 'button', onclick: () => openSelfUpdateModal({ includeAgents: true }) }, icon('sparkles'), 'Mettre à jour Dockage + agents'))
    : selfUpdate
      ? h('div.banner.glass', h('div.glow', icon('sparkles')), h('div', { style: 'flex:1' },
          h('h3', 'Mise à jour de Dockage disponible'),
          h('p', 'Une nouvelle image de Dockage a été publiée sur le registre. Lancez la mise à jour en 1 clic ci-dessous (protégée par mot de passe + 2FA, avec retour en arrière automatique).')),
          h('button.btn.primary', { type: 'button', onclick: () => openSelfUpdateModal() }, icon('sparkles'), 'Mettre à jour Dockage'))
    : outdatedAgents.length
      ? h('div.banner.glass', h('div.glow', icon('sparkles')), h('div', { style: 'flex:1' },
          h('h3', plural(outdatedAgents.length, 'mise à jour d’agent disponible', 'mises à jour d’agents disponibles')),
          h('p', 'Une nouvelle image dockage-agent:latest est disponible sur le serveur central.')),
          canBatchAgents.length > 1 ? h('button.btn.primary', {
            type: 'button',
            onclick: () => openAgentBatchUpdateModal(canBatchAgents),
          }, icon('sparkles'), `Mettre à jour les agents (${canBatchAgents.length})`) : null)
      : h('div.banner.glass', h('div.glow', icon('check')), h('div', h('h3', 'Tout est à jour'), h('p', isAll ? 'Aucune mise à jour disponible sur les serveurs en ligne.' : `Prochaine recherche automatique dans moins de ${sch.checkHours} h.`)));

  const row = c => {
    const chk = c.check, st = chk?.state;
    const cNode = isAll ? (c.nodeId || 'local') : (S.node || 'local');
    const isLocalRow = cNode === 'local';
    const isRo = nodeRo(c);
    const label = { update: h('span.chip.update', icon('up'), 'Nouvelle version'), uptodate: h('span.chip.ok', icon('check'), 'À jour'),
      local: h('span.chip', 'Image locale'), pinned: h('span.chip', 'Version figée'), error: h('span.chip.warn', { title: chk?.error }, 'Version inconnue') }[st] || h('span.chip', 'Pas encore vérifié');
    const canAuto = isLocalRow && st !== 'local' && st !== 'pinned';
    const auto = h('input', { type: 'checkbox', checked: c.auto, onchange: async e => {
      try { await api('PUT', `/api/containers/${encodeURIComponent(c.name)}/auto`, { auto: e.target.checked }, { node: 'local' }); await refreshOverview(); }
      catch (x) { toast(x.message, 'err'); e.target.checked = !e.target.checked; }
    } });
    const activeJob = activeByKey.get(upKey(c));
    const running = !!activeJob;
    // Délai de prudence : la nouvelle version n'est installée la nuit qu'après N jours depuis sa première vue (sauf bypass CVE).
    let when = null;
    if (isLocalRow && st === 'update' && c.auto && !running) {
      const delay = sch.autoDelay || 0;
      const left = delay && chk.seenAt ? Math.ceil((chk.seenAt + delay * 86400e3 - Date.now()) / 86400e3) : 0;
      const cveCfg = o.cve;
      const cveCounts = c.cve?.counts;
      const cveUrgent = !!(cveCfg?.enabled && cveCfg?.bypassDelay && cveCounts
        && (cveCfg.minSeverity === 'CRITICAL' ? cveCounts.critical > 0 : (cveCounts.critical > 0 || cveCounts.high > 0)));
      when = h('span.faint', { style: 'font-size:12px' }, left > 0
        ? (cveUrgent ? `auto cette nuit à ${sch.autoTime} (correctif CVE)` : `auto dans ${left} j (délai de prudence)`)
        : `auto cette nuit à ${sch.autoTime}`);
    }
    let pick = h('span.upsel-none');
    if (st === 'update' && !running && !isRo) {
      pick = h('input.upsel', { type: 'checkbox', 'aria-label': `Sélectionner ${isAll && c.nodeName ? `${c.name} (${c.nodeName})` : c.name}`, onchange: e => {
        if (e.target.checked) UP.off.delete(upKey(c)); else UP.off.add(upKey(c));
        updateUpdates();
      } });
      pick.checked = !UP.off.has(upKey(c));
    }
    let actionEl;
    if (activeJob) {
      const p = jobPct(activeJob);
      actionEl = h('button.chip.update.clickchip', { type: 'button', onclick: () => openUpdateModal() },
        activeJob.state === 'running' ? `En cours · ${p} %` : 'En attente…');
    } else if (st === 'update') {
      actionEl = isRo ? h('span.chip.warn', icon('lock'), 'Lecture seule') : h('button.btn.sm.primary', { onclick: e => askUpdate(c.name, e.currentTarget, cNode) }, 'Mettre à jour');
    } else {
      actionEl = h('span', { style: 'width:110px' });
    }
    return h('div.uprow',
      pick,
      h('span.dot.' + safeDotState(c.state)),
      h('div.who',
        h('div.who-top', h('b', c.name), isAll && c.nodeName ? h('span.chip.srvtag', c.nodeName) : null, cveChip(c)),
        h('span.mono', c.image),
        st === 'error' ? h('span.faint', { style: 'font-size:12px' }, chk.error) : null,
        when),
      label,
      canAuto ? h('label.switch', { title: `Mettre à jour automatiquement chaque nuit à ${sch.autoTime}` }, auto, h('span.t'), 'Auto') : h('span', { style: 'width:72px' }),
      actionEl);
  };
  const order = { update: 0, error: 1, uptodate: 2, local: 3, pinned: 4 };
  const sorted = [...list].sort((a, b) =>
    (order[a.check?.state] ?? 5) - (order[b.check?.state] ?? 5)
    || ((a.nodeId === 'local' ? 0 : 1) - (b.nodeId === 'local' ? 0 : 1))
    || (a.nodeName || '').localeCompare(b.nodeName || '')
    || a.name.localeCompare(b.name));
  const hasLocal = isAll ? list.some(c => (c.nodeId || 'local') === 'local') : S.node === 'local';
  // Opérations récentes : historique terminé uniquement (les opérations actives sont dans la fenêtre de suivi, sans doublon).
  const pastJobs = S.jobs.filter(j => j.state !== 'running' && j.state !== 'queued');
  fill(box, offlineNote, miniProgress, checkProgress, banner,
    systemSection,
    selfSection,
    agentsSection,
    h('div.section-title', isAll ? 'Conteneurs (tous les serveurs)' : 'Conteneurs'),
    hasLocal ? h('p.faint', { style: 'font-size:12.5px;margin:-4px 0 10px' }, `« Auto » : le conteneur local est mis à jour tout seul chaque nuit à ${sch.autoTime}, s’il y a une nouvelle version${sch.autoDelay ? `, après un délai de prudence de ${plural(sch.autoDelay, 'jour', 'jours')} (le temps qu’une version piégée soit repérée)` : ''}.`) : null,
    h('div.glass', { style: 'border-radius:var(--r2)' }, sorted.map(row)),
    pastJobs.length ? [h('div.section-title', { style: 'margin-top:28px' }, 'Opérations récentes'), h('div.glass', { style: 'border-radius:var(--r2)' }, pastJobs.slice(0, 15).map(jobView))] : null);
}
