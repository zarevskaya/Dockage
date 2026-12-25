/* Page « Serveurs » : tableau de bord multi-serveurs avec statistiques en direct (CPU, RAM, disques, conteneurs, màj)
   et enrôlement sécurisé d'agents Dockage (WSS + Ed25519). */

const DISMISSED_SU = new Set();
const suKey = (agentId, su) => `${agentId}:${su?.at || 0}:${su?.state || ''}`;
const isSuVisible = (agentId, su) => !!(su && (su.state === 'running' || su.state === 'reconnecting' || !DISMISSED_SU.has(suKey(agentId, su))));
function dismissSu(agentId, su) {
  if (!su) return;
  DISMISSED_SU.add(suKey(agentId, su));
  if (S.page === 'serveurs') updateServers();
  if (S.page === 'mises-a-jour' && typeof updateUpdates === 'function') updateUpdates();
}

function updatableAgents(list) {
  const localImg = S.serversSummary?.localAgentImage || S.localAgentImage || null;
  return (list || []).filter(a => {
    const suRaw = a.selfUpdateJob || null;
    const su = isSuVisible(a.id, suRaw) ? suRaw : null;
    const suActive = !!(su && (su.state === 'running' || su.state === 'reconnecting'));
    const outdated = !!(localImg && a.imageId && a.imageId !== localImg.id) || !!a.selfUpdateAvailable;
    return outdated && a.online && !a.readOnly && a.allowSelfUpdate && !suActive;
  });
}

function renderServers() {
  const page = $('#page');
  const addBtn = h('button.btn.primary', { onclick: () => openEnrollModal() }, icon('server'), 'Ajouter un serveur');
  const refBtn = h('button.btn', { onclick: e => busy(e.currentTarget, () => refreshServersSummary(false)) }, icon('restart'), 'Actualiser');
  const updAllBtn = h('button.btn.primary#srvupdall', {
    type: 'button',
    hidden: true,
    onclick: () => {
      const list = updatableAgents(S.serversSummary?.agents || S.agents || []);
      if (list.length > 1) openAgentBatchUpdateModal(list);
    },
  });
  page.append(h('div.page',
    pageHead('Serveurs', 'Vue d’ensemble, statistiques en direct et gestion de vos serveurs Docker (local + agents WSS Ed25519).', updAllBtn, refBtn, addBtn),
    h('div.tiles.srvsum#srvtiles'),
    h('div#srvbody')));
  updateServers();
  refreshServersSummary(true);
}

async function refreshServersSummary(passive = false) {
  try {
    const r = await api('GET', '/api/servers/summary' + (passive ? '?passive=1' : ''));
    S.serversSummary = r;
    if (r.localAgentImage !== undefined) S.localAgentImage = r.localAgentImage;
    if (Array.isArray(r.agents)) S.agents = r.agents;
    if (r.local?.label || r.local?.name) S.localName = r.local.label || r.local.name;
    if (r.local && typeof r.local.updates === 'number') S.nodeUpdates.local = r.local.updates;
    for (const a of S.agents) {
      if (typeof a.updates === 'number') S.nodeUpdates[a.id] = a.updates;
    }
    const valid = S.node === 'local' || (S.node === 'all' && S.agents.length > 0) || S.agents.some(a => a.id === S.node);
    if (!valid) {
      if (S.nav) { selectNode('local'); return; }
      S.node = 'local';
      try { sessionStorage.setItem('dockage.node', 'local'); } catch {}
    }
  } catch {
    await refreshAgents(passive);
    return;
  }
  if (!S.nav) return;
  renderNav();
  if (S.page === 'serveurs') updateServers();
}

function serverMetricsBlock(s) {
  if (!s.online) {
    return h('div.srvstats.offline', icon('alert'), h('span', s.error || (s.lastSeen ? `Hors ligne · vu ${ago(s.lastSeen)}` : 'En attente de première connexion')));
  }
  const hasCpu = s.cpuPct !== null && s.cpuPct !== undefined;
  const hasMem = s.memPct !== null && s.memPct !== undefined;
  const disk = s.topDisk;
  const diskFull = disk && disk.pct >= (s.diskAlert || 90);

  const cpuBox = h('div.srvstat',
    h('div.srvstat-lbl', icon('cpu'), 'Processeur'),
    h('div.srvstat-row',
      hasCpu ? gauge(s.cpuPct, 'du processeur') : null,
      h('div',
        h('b', hasCpu ? pct(s.cpuPct) : '—'),
        h('span.faint', s.cpus ? plural(s.cpus, 'cœur', 'cœurs') : 'mesure…'))),
    s.cpuHistory?.length > 1 ? h('div.srvspark', sparkline(s.cpuHistory, { height: 22, max: 10, id: `srv-cpu-${String(s.id).replace(/[^a-zA-Z0-9_-]/g, '')}` })) : null);

  const memBox = h('div.srvstat',
    h('div.srvstat-lbl', icon('mem'), 'Mémoire'),
    h('div.srvstat-row',
      hasMem ? gauge(s.memPct, 'de la mémoire') : null,
      h('div',
        h('b', hasMem ? pct(s.memPct) : (s.memUsed ? bytes(s.memUsed) : '—')),
        h('span.faint', s.memUsed && s.memTotal ? `${bytes(s.memUsed)} / ${bytes(s.memTotal, 0)}` : s.memTotal ? bytes(s.memTotal, 0) : 'mesure…'))),
    s.memHistory?.length > 1 ? h('div.srvspark', sparkline(s.memHistory, { height: 22, max: (s.memTotal || 1) / 10, id: `srv-mem-${String(s.id).replace(/[^a-zA-Z0-9_-]/g, '')}` })) : null);

  const diskBox = h('div.srvstat',
    h('div.srvstat-lbl', icon('layers'), 'Disques'),
    disk ? [
      h('div.srvstat-row',
        gauge(disk.pct, `de ${disk.name}`),
        h('div',
          h('b', { class: diskFull ? 'warn-text' : '' }, pct(disk.pct)),
          h('span.faint', `${bytes(disk.free)} libres`))),
      h('div.srvdiskmeta.faint', `${disk.name}${s.disksCount > 1 ? ` (+${s.disksCount - 1})` : ''}`),
    ] : h('div.srvstat-row', h('div', h('b', '—'), h('span.faint', 'indisponible'))));

  return h('div.srvstats', cpuBox, memBox, diskBox);
}

function updateServers() {
  const box = $('#srvbody');
  const tilesBox = $('#srvtiles');
  if (!box) return;
  const sum = S.serversSummary;
  const agents = sum?.agents || S.agents || [];
  const updAllBtn = $('#srvupdall');
  if (updAllBtn) {
    const canBatch = updatableAgents(agents);
    updAllBtn.hidden = canBatch.length < 2;
    if (canBatch.length >= 2) fill(updAllBtn, icon('sparkles'), `Mettre à jour les agents (${canBatch.length})`);
  }
  const local = sum?.local || {
    id: 'local', name: S.localName && S.localName !== 'Local' ? S.localName : 'Serveur local', online: !S.dockerError, readOnly: false,
    hostname: S.overview?.host?.name || '', dockerVersion: S.overview?.host?.version || '',
    cpus: S.overview?.host?.cpus || 0, memTotal: S.overview?.host?.mem || 0,
    containers: S.node === 'local' ? (S.overview?.containers?.length ?? null) : null,
    running: S.node === 'local' ? (S.overview?.containers?.filter(c => c.state === 'running').length ?? null) : null,
    stopped: S.node === 'local' ? (S.overview?.containers?.filter(c => c.state !== 'running').length ?? 0) : 0,
    unhealthy: S.node === 'local' ? (S.overview?.containers?.filter(c => c.health === 'unhealthy').length ?? 0) : 0,
    updates: nodeUpdateCount('local'),
    cpuPct: null, cpuHistory: [], memUsed: null, memPct: null, memHistory: [], topDisk: null, disksCount: 0,
  };

  const allNodes = [local, ...agents];
  const onlineNodes = allNodes.filter(n => n.online);
  const offlineNodes = allNodes.filter(n => !n.online);
  const totalContainers = onlineNodes.reduce((s, n) => s + (n.containers || 0), 0);
  const totalRunning = onlineNodes.reduce((s, n) => s + (n.running || 0), 0);
  const totalStopped = onlineNodes.reduce((s, n) => s + (n.stopped || 0), 0);
  const totalUnhealthy = onlineNodes.reduce((s, n) => s + (n.unhealthy || 0), 0);
  const totalUpdates = onlineNodes.reduce((s, n) => s + (n.updates || 0), 0);
  const totalCpus = onlineNodes.reduce((s, n) => s + (n.cpus || 0), 0);
  const totalMem = onlineNodes.reduce((s, n) => s + (n.memTotal || 0), 0);

  if (tilesBox) {
    const tServers = h('div.tile.glass',
      h('div.lbl', icon('server'), 'Serveurs'),
      h('div.valrow', h('div.val', `${onlineNodes.length} / ${allNodes.length}`)),
      h('div.sub', offlineNodes.length ? `Hors ligne : ${offlineNodes.map(n => n.name).join(', ')}` : 'Tous les serveurs sont en ligne'),
      agents.length ? h('div.tileact', h('button.btn.sm.ghost', { onclick: () => selectNode('all', 'conteneurs') }, icon('layers'), 'Tout voir (Tous)')) : null);

    const tCont = h('div.tile.glass',
      h('div.lbl', icon('box'), 'Conteneurs'),
      h('div.valrow', h('div.val', `${totalRunning} / ${totalContainers}`)),
      h('div.sub', [
        `${totalRunning} en marche`,
        totalStopped ? plural(totalStopped, 'arrêté', 'arrêtés') : '0 arrêté',
        totalUnhealthy ? `${totalUnhealthy} en mauvaise santé` : '',
      ].filter(Boolean).join(' · ')));

    const tUpd = h('div.tile.glass' + (totalUpdates ? '.hl' : ''),
      h('div.lbl', icon('sparkles'), 'Mises à jour'),
      h('div.valrow', h('span.vicon' + (totalUpdates ? '.on' : ''), icon(totalUpdates ? 'up' : 'check')), h('div.val', String(totalUpdates))),
      h('div.sub', totalUpdates ? `${plural(totalUpdates, 'disponible', 'disponibles')} sur le parc` : 'Tout le parc est à jour'),
      h('div.tileact', h('button.btn.sm' + (totalUpdates ? '.primary' : '.ghost'), {
        onclick: () => selectNode(agents.length ? 'all' : 'local', 'mises-a-jour'),
      }, totalUpdates ? 'Voir et mettre à jour' : 'Ouvrir les mises à jour', icon('chevron'))));

    const tRes = h('div.tile.glass',
      h('div.lbl', icon('cpu'), 'Capacité totale'),
      h('div.valrow', h('div.val', totalCpus ? plural(totalCpus, 'cœur', 'cœurs') : '—')),
      h('div.sub', totalMem ? `${bytes(totalMem, 0)} de RAM cumulée` : 'Lecture des ressources…'));

    fill(tilesBox, tServers, tCont, tUpd, tRes);
  }

  const localCard = h('div.srvcard.glass' + (S.node === 'local' ? '.on' : ''),
    h('div.srvhead',
      h('span.dot.' + (local.online ? 'running' : 'exited')),
      h('div.srvtitle',
        h('b', local.name || 'Serveur local'),
        h('span.faint', local.hostname ? `${local.hostname}${local.dockerVersion ? ` · Docker ${local.dockerVersion}` : ''}` : 'Cette machine (socket Docker locale)')),
      h('span.chip.ok', 'Local')),
    serverMetricsBlock(local),
    h('div.srvmeta',
      local.containers !== null && local.containers !== undefined
        ? h('span.chip', `${local.running ?? 0}/${local.containers} conteneurs`)
        : null,
      local.stopped > 0 ? h('span.chip.err', plural(local.stopped, 'arrêté', 'arrêtés')) : null,
      local.unhealthy > 0 ? h('span.chip.warn', `${local.unhealthy} malade${local.unhealthy > 1 ? 's' : ''}`) : null,
      local.updates > 0
        ? h('button.chip.update.clickchip', { type: 'button', onclick: () => selectNode('local', 'mises-a-jour') }, icon('up'), plural(local.updates, 'màj', 'màj'))
        : h('span.chip.ok', icon('check'), 'À jour'),
      h('span.chip', 'Connexion directe')),
    h('div.srvfoot',
      h('button.btn.sm.primary', { onclick: () => selectNode('local', 'conteneurs') }, icon('box'), 'Conteneurs'),
      h('button.btn.sm', { onclick: () => selectNode('local', 'mises-a-jour') }, icon('update'), 'Mises à jour'),
      h('span.spacer'),
      h('button.btn.ghost.sm', {
        onclick: async () => {
          const next = await promptServerName(local.name || 'Serveur local');
          if (!next || next === local.name) return;
          try {
            const res = await api('PUT', '/api/servers/local', { name: next });
            S.localName = res.name || next;
            toast(`Serveur local renommé en « ${S.localName} »`, 'ok');
            await refreshServersSummary(false);
          } catch (er) { toast(er.message, 'err'); }
        },
      }, 'Renommer')));

  const agentCard = a => {
    const active = S.node === a.id;
    const localImg = S.serversSummary?.localAgentImage || S.localAgentImage || null;
    const suRaw = a.selfUpdateJob || null;
    const su = isSuVisible(a.id, suRaw) ? suRaw : null;
    const suActive = !!(su && (su.state === 'running' || su.state === 'reconnecting'));
    const agentOutdated = !!(localImg && a.imageId && a.imageId !== localImg.id) || !!a.selfUpdateAvailable;
    const canPushUpdate = agentOutdated && a.online && !a.readOnly && a.allowSelfUpdate && !suActive;
    const roBox = h('input', {
      type: 'checkbox',
      checked: !!a.readOnlyPolicy,
      onchange: async e => {
        try {
          await api('PUT', `/api/agents/${encodeURIComponent(a.id)}`, { readOnly: e.target.checked });
          toast(`${a.name} : ${e.target.checked ? 'lecture seule activée' : 'actions autorisées'}`, 'ok');
          await refreshServersSummary(false);
        } catch (er) {
          toast(er.message, 'err');
          e.target.checked = !e.target.checked;
        }
      },
    });

    const suBlock = su ? h('div.srvsu' + (suActive ? '.active' : ''),
      h('div.upprog-head',
        h('b', su.phase || 'Mise à jour de l’agent…'),
        h('div.row', { style: 'gap:6px' },
          h('span.upprog-pct', `${Math.round(su.progress || 0)} %`),
          !suActive ? h('button.ib', { type: 'button', title: 'Fermer', 'aria-label': 'Fermer', onclick: () => dismissSu(a.id, su) }, icon('x')) : null)),
      progressBar(su.progress || 0, su.state === 'ok' ? 'ok' : su.state === 'err' ? 'warn' : ''),
      su.error ? h('p.error', { style: 'margin:4px 0 0;font-size:12px' }, su.error) : null) : null;

    return h('div.srvcard.glass' + (active ? '.on' : ''),
      h('div.srvhead',
        h('span.dot.' + (a.online ? 'running' : 'exited')),
        h('div.srvtitle',
          h('b', a.name),
          h('span.faint', a.hostname ? `${a.hostname}${a.dockerVersion ? ` · Docker ${a.dockerVersion}` : ''}` : (a.online ? 'Connecté' : 'Jamais vu'))),
        h('span.chip' + (a.online ? '.ok' : '.warn'), a.online ? 'En ligne' : `Hors ligne · ${ago(a.lastSeen)}`)),
      serverMetricsBlock(a),
      suBlock,
      h('div.srvmeta',
        a.containers !== null && a.containers !== undefined
          ? h('span.chip', `${a.running ?? 0}/${a.containers} conteneurs`)
          : null,
        a.stopped > 0 ? h('span.chip.err', plural(a.stopped, 'arrêté', 'arrêtés')) : null,
        a.unhealthy > 0 ? h('span.chip.warn', `${a.unhealthy} malade${a.unhealthy > 1 ? 's' : ''}`) : null,
        a.updates > 0
          ? h('button.chip.update.clickchip', { type: 'button', disabled: !a.online, onclick: () => selectNode(a.id, 'mises-a-jour') }, icon('up'), plural(a.updates, 'màj', 'màj'))
          : a.online ? h('span.chip.ok', icon('check'), 'À jour') : null,
        agentOutdated && !suActive && !a.allowSelfUpdate && !a.readOnly
          ? h('span.chip.warn', { title: 'Nouvelle image dockage-agent disponible sur le central. Ajoutez ALLOW_SELF_UPDATE=true dans le docker-compose.yml de cet agent pour le mettre à jour en 1 clic.' }, icon('up'), 'Agent à mettre à jour')
          : null,
        a.readOnly ? h('span.chip.warn', icon('lock'), a.readOnlyAgent ? 'Lecture seule (agent)' : 'Lecture seule') : null,
        a.fingerprint ? h('span.chip.mono', { title: `Empreinte Ed25519 : ${a.fingerprint}` }, `Ed25519 ${a.fingerprint.slice(0, 10)}…`) : null),
      h('div.srvfoot',
        h('button.btn.sm.primary', { disabled: !a.online, onclick: () => selectNode(a.id, 'conteneurs') }, icon('box'), 'Conteneurs'),
        h('button.btn.sm', { disabled: !a.online, onclick: () => selectNode(a.id, 'mises-a-jour') }, icon('update'), 'Mises à jour'),
        canPushUpdate ? h('button.btn.sm.primary', { type: 'button', onclick: () => openAgentUpdateModal(a) }, icon('sparkles'), 'Màj agent') : null,
        h('span.spacer'),
        h('label.switch', { title: 'Bloquer toute action (start/stop/restart/update/prune) sur ce serveur depuis Dockage' },
          roBox, h('span.t'), 'RO'),
        h('button.btn.ghost.sm', {
          onclick: async () => {
            const next = await promptServerName(a.name);
            if (!next || next === a.name) return;
            try {
              await api('PUT', `/api/agents/${encodeURIComponent(a.id)}`, { name: next });
              toast(`Serveur renommé en « ${next} »`, 'ok');
              await refreshServersSummary(false);
            } catch (er) { toast(er.message, 'err'); }
          },
        }, 'Renommer'),
        h('button.btn.danger.sm', {
          onclick: async () => {
            if (!await confirmBox({
              title: `Révoquer « ${a.name} » ?`,
              text: 'Sa clé Ed25519 sera immédiatement invalidée et sa connexion coupée. Les conteneurs sur ce serveur continuent de tourner normalement.',
              ok: 'Révoquer',
              danger: true,
            })) return;
            try {
              await api('DELETE', `/api/agents/${encodeURIComponent(a.id)}`);
              toast(`Serveur « ${a.name} » révoqué`, 'ok');
              await refreshServersSummary(false);
            } catch (er) { toast(er.message, 'err'); }
          },
        }, 'Révoquer')));
  };

  const emptyHint = !agents.length
    ? h('div.glass.empty', icon('server', 'big'),
        h('h3', 'Aucun serveur distant connecté'),
        h('p', 'Déployez dockage-agent sur vos autres serveurs : l’agent initie une connexion WebSocket chiffrée sortante avec authentification Ed25519 (aucun port à ouvrir sur le serveur distant).'),
        h('button.btn.primary', { style: 'margin-top:14px', onclick: () => openEnrollModal() }, icon('server'), 'Enrôler un premier serveur'))
    : null;

  fill(box, h('div.srvgrid', localCard, ...agents.map(agentCard)), emptyHint);
}

function promptServerName(current) {
  return new Promise(resolve => {
    const input = h('input.input', { value: current, maxlength: 48, placeholder: 'Nom du serveur' });
    const done = v => { m.remove(); document.removeEventListener('keydown', key); resolve(v); };
    const key = e => { if (e.key === 'Escape') done(null); };
    const form = h('form', { onsubmit: e => { e.preventDefault(); done(input.value.trim() || null); } },
      h('h3', 'Renommer le serveur'),
      h('p', 'Ce nom apparaît dans le sélecteur de serveur et le journal d’activité.'),
      h('div', { style: 'margin-top:12px' }, input),
      h('div.acts',
        h('button.btn.ghost', { type: 'button', onclick: () => done(null) }, 'Annuler'),
        h('button.btn.primary', { type: 'submit' }, 'Enregistrer')));
    const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) done(null); } }, h('div.box.glass', form));
    document.body.append(m);
    document.addEventListener('keydown', key);
    input.focus(); input.select();
  });
}

function openAgentUpdateModal(a) {
  const close = () => { m.remove(); document.removeEventListener('keydown', key); };
  const key = e => { if (e.key === 'Escape') close(); };
  const pwIn = h('input.input', { type: 'password', autocomplete: 'current-password', placeholder: 'Mot de passe de Dockage', required: true });
  const codeIn = h('input.input', { autocomplete: 'one-time-code', placeholder: 'Code 2FA à 6 chiffres', inputmode: 'numeric' });
  const codeField = h('div.srvfield', h('label', 'Code de double authentification'), codeIn);
  codeField.hidden = true;
  const errEl = h('p.error');
  errEl.hidden = true;
  const submitBtn = h('button.btn.primary', { type: 'submit' }, icon('sparkles'), 'Mettre à jour l’agent');
  const submit = async e => {
    e.preventDefault();
    errEl.hidden = true;
    await busy(submitBtn, async () => {
      try {
        await api('POST', `/api/agents/${encodeURIComponent(a.id)}/self-update`, {
          password: pwIn.value || '',
          ...(codeField.hidden ? {} : { code: String(codeIn.value || '').trim() }),
        });
        close();
        toast(`Mise à jour de l’agent « ${a.name} » lancée`, 'info');
        if (S.page === 'serveurs') await refreshServersSummary(false);
        else await refreshAgents(false);
      } catch (er) {
        errEl.textContent = er.message;
        errEl.hidden = false;
      }
    });
  };
  const form = h('form', { onsubmit: submit },
    h('h3', `Mettre à jour l’agent « ${a.name} » ?`),
    h('p', 'Dockage va envoyer sa dernière image dockage-agent:latest chiffrée via WSS, vérifier son empreinte SHA-256 et redémarrer l’agent sur ce serveur (retour en arrière automatique en cas d’échec).'),
    h('div.srvfield', h('label', 'Mot de passe de Dockage'), pwIn),
    codeField,
    errEl,
    h('div.acts',
      h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler'),
      submitBtn));
  const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) close(); } },
    h('div.box.glass', { style: 'width:min(480px,100%)' }, form));
  document.body.append(m);
  document.addEventListener('keydown', key);
  pwIn.focus();
  api('GET', '/api/2fa').then(st => { if (st?.enabled && codeField.isConnected) codeField.hidden = false; }).catch(() => {});
}

function openAgentBatchUpdateModal(list) {
  const close = () => { m.remove(); document.removeEventListener('keydown', key); };
  const key = e => { if (e.key === 'Escape') close(); };
  const pwIn = h('input.input', { type: 'password', autocomplete: 'current-password', placeholder: 'Mot de passe de Dockage', required: true });
  const codeIn = h('input.input', { autocomplete: 'one-time-code', placeholder: 'Code 2FA à 6 chiffres', inputmode: 'numeric' });
  const codeField = h('div.srvfield', h('label', 'Code de double authentification'), codeIn);
  codeField.hidden = true;
  const errEl = h('p.error');
  errEl.hidden = true;
  const submitBtn = h('button.btn.primary', { type: 'submit' }, icon('sparkles'), `Mettre à jour (${list.length} agents)`);
  const submit = async e => {
    e.preventDefault();
    errEl.hidden = true;
    await busy(submitBtn, async () => {
      try {
        const res = await api('POST', '/api/agents/self-update-all', {
          ids: list.map(a => a.id),
          password: pwIn.value || '',
          ...(codeField.hidden ? {} : { code: String(codeIn.value || '').trim() }),
        });
        close();
        const startedCount = Array.isArray(res?.started) ? res.started.length : 0;
        if (startedCount) {
          toast(`Mise à jour lancée pour ${plural(startedCount, 'agent', 'agents')}`, 'info');
        }
        for (const er of res?.errors || []) {
          toast(`${er.name || er.id} : ${er.error}`, 'err', 7000);
        }
        if (S.page === 'serveurs') await refreshServersSummary(false);
        else await refreshAgents(false);
      } catch (er) {
        errEl.textContent = er.message;
        errEl.hidden = false;
      }
    });
  };
  const form = h('form', { onsubmit: submit },
    h('h3', `Mettre à jour ${list.length} agents ?`),
    h('p', 'Dockage va lancer en parallèle la mise à jour chiffrée (WSS + SHA-256) sur : ',
      h('b', list.map(a => a.name).join(', ')),
      '. Votre mot de passe (et 2FA si active) n’est vérifié qu’une seule fois.'),
    h('div.srvfield', h('label', 'Mot de passe de Dockage'), pwIn),
    codeField,
    errEl,
    h('div.acts',
      h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler'),
      submitBtn));
  const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) close(); } },
    h('div.box.glass', { style: 'width:min(480px,100%)' }, form));
  document.body.append(m);
  document.addEventListener('keydown', key);
  pwIn.focus();
  api('GET', '/api/2fa').then(st => { if (st?.enabled && codeField.isConnected) codeField.hidden = false; }).catch(() => {});
}

function openEnrollModal() {
  const close = () => { m.remove(); document.removeEventListener('keydown', key); };
  const key = e => { if (e.key === 'Escape') close(); };
  const nameIn = h('input.input', { placeholder: 'ex. VPS-Prod ou NAS-Secondaire', maxlength: 48, required: true });
  const urlIn = h('input.input', { value: location.origin, placeholder: 'https://dockage.exemple.fr' });
  const suIn = h('input', { type: 'checkbox' });
  const roIn = h('input', { type: 'checkbox', onchange: () => { suIn.disabled = roIn.checked; if (roIn.checked) suIn.checked = false; } });
  const errEl = h('p.error', { hidden: true });
  const body = h('div');

  const submit = async e => {
    e.preventDefault();
    errEl.hidden = true;
    const btn = e.currentTarget.querySelector('button[type="submit"]');
    await busy(btn, async () => {
      try {
        const res = await api('POST', '/api/agents/enroll', {
          name: nameIn.value.trim(),
          url: urlIn.value.trim(),
          readOnly: roIn.checked,
          allowSelfUpdate: suIn.checked && !roIn.checked,
        });
        showEnrollResult(res);
      } catch (er) {
        errEl.textContent = er.message;
        errEl.hidden = false;
      }
    });
  };

  function showEnrollResult(res) {
    const copy = async (text, label) => {
      try { await navigator.clipboard.writeText(text); toast(`${label} copié`, 'ok'); }
      catch { toast('Copie impossible : sélectionnez le texte manuellement', 'err'); }
    };
    fill(body,
      h('h3', `Enrôlement prêt : ${res.name}`),
      h('p', 'Ce jeton est à usage unique et expire dans 10 minutes. Au premier démarrage, l’agent génère sa propre clé Ed25519 et le jeton est détruit.'),
      h('div.srvfield',
        h('label', 'Jeton d’enrôlement (affiché une seule fois)'),
        h('div.row',
          h('code.srvtok', res.token),
          h('button.btn.sm', { type: 'button', onclick: () => copy(res.token, 'Jeton') }, 'Copier'))),
      h('div.srvfield',
        h('label', 'docker-compose.yml à déployer sur le serveur distant'),
        h('pre.srvpre', res.compose),
        h('div.row', { style: 'margin-top:8px' },
          h('button.btn.sm.primary', { type: 'button', onclick: () => copy(res.compose, 'docker-compose.yml') }, 'Copier le compose'),
          h('span.faint', { style: 'font-size:12px' }, 'Puis : docker compose up -d'))),
      h('div.acts', h('button.btn.primary', { type: 'button', onclick: () => { close(); refreshAgents(false); } }, 'Terminé')));
  }

  fill(body,
    h('form', { onsubmit: submit },
      h('h3', 'Ajouter un serveur distant'),
      h('p', 'Créez un jeton d’enrôlement temporaire (10 min). Aucun port ne sera ouvert sur le serveur distant.'),
      h('div.srvfield', h('label', 'Nom du serveur'), nameIn),
      h('div.srvfield', h('label', 'Adresse de ce Dockage central (joignable par l’agent)'), urlIn),
      h('div.srvfield', h('label.switch', roIn, h('span.t'), 'Mode lecture seule (bloque toute action sur ce serveur)')),
      h('div.srvfield', h('label.switch', suIn, h('span.t'), 'Autoriser la mise à jour de l’agent en 1 clic (ALLOW_SELF_UPDATE)')),
      errEl,
      h('div.acts',
        h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler'),
        h('button.btn.primary', { type: 'submit' }, 'Générer le jeton'))));

  const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) close(); } },
    h('div.box.glass', { style: 'width:min(600px,100%)' }, body));
  document.body.append(m);
  document.addEventListener('keydown', key);
  nameIn.focus();
}
