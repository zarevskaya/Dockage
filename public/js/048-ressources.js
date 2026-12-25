/* Page « Réseaux & Volumes » : inventaire, création, suppression et nettoyage des réseaux et volumes Docker. */

const RES = { tab: 'networks', query: '', filter: 'all', networks: null, volumes: null };

function renderResources(sub) {
  if (sub === 'volumes' || sub === 'networks') RES.tab = sub;
  const page = $('#page');
  const tabSeg = h('div.seg', [
    ['networks', 'Réseaux', 'network'],
    ['volumes', 'Volumes', 'database'],
  ].map(([k, lbl, ic]) => h('button' + (RES.tab === k ? '.on' : ''), {
    type: 'button',
    onclick: () => { RES.tab = k; location.hash = '#/ressources/' + k; },
  }, icon(ic), ' ', lbl)));

  const createBtn = h('button.btn.primary', {
    type: 'button',
    onclick: () => (RES.tab === 'networks' ? openCreateNetworkModal() : openCreateVolumeModal()),
  }, icon('plus'), RES.tab === 'networks' ? 'Nouveau réseau' : 'Nouveau volume');

  const pruneBtn = h('button.btn.ghost', {
    type: 'button',
    onclick: e => pruneResources(e.currentTarget),
  }, icon('broom'), 'Nettoyer les inutilisés');

  const search = h('div.search', icon('search'), h('input.input', {
    placeholder: RES.tab === 'networks' ? 'Rechercher un réseau, un sous-réseau…' : 'Rechercher un volume, un conteneur…',
    value: RES.query,
    oninput: e => { RES.query = e.target.value; paintResources(); },
  }));

  const fSeg = h('div.seg', [
    ['all', 'Tous'],
    ['used', 'Utilisés'],
    ['unused', 'Inutilisés'],
  ].map(([k, l]) => h('button' + (RES.filter === k ? '.on' : ''), {
    type: 'button',
    onclick: e => {
      RES.filter = k;
      for (const b of fSeg.children) b.classList.toggle('on', b === e.currentTarget);
      paintResources();
    },
  }, l)));

  page.append(h('div.page.page-wide',
    pageHead('Réseaux & Volumes', tabSeg, pruneBtn, createBtn),
    h('div#restabs'),
    h('div.toolbar', search, fSeg),
    h('div#reslist')));
  paintNodeTabs('#restabs');
  loadResources();
}

async function loadResources() {
  const box = $('#reslist'); if (!box) return;
  fill(box, h('div.glass', { style: 'padding:18px;border-radius:var(--r2)' }, Array.from({ length: 4 }, () => h('div.skel', { style: 'height:38px;margin-bottom:8px' }))));
  const targetNode = S.node;
  try {
    const data = await api('GET', RES.tab === 'networks' ? '/api/networks' : '/api/volumes');
    if (S.node !== targetNode) return;
    if (RES.tab === 'networks') RES.networks = Array.isArray(data) ? data : [];
    else RES.volumes = Array.isArray(data) ? data : [];
    paintResources();
  } catch (e) {
    if (S.node === targetNode) fill(box, h('div.glass.empty', icon('alert', 'big'), h('h3', 'Liste indisponible'), h('p', e.message)));
  }
}

function paintResources() {
  const box = $('#reslist'); if (!box) return;
  const q = RES.query.trim().toLowerCase();
  const isNet = RES.tab === 'networks';
  const raw = isNet ? (RES.networks || []) : (RES.volumes || []);
  const list = raw.filter(item => {
    const used = isNet ? (item.containers?.length > 0 || item.system) : !!item.inUse;
    if (RES.filter === 'used' && !used) return false;
    if (RES.filter === 'unused' && used) return false;
    if (!q) return true;
    const hay = [
      item.name, item.driver, item.subnet, item.gateway, item.mountpoint, item.nodeName,
      ...(item.containers || []).map(c => c.name),
    ].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(q);
  });

  if (!list.length) {
    fill(box, h('div.glass.empty', icon(isNet ? 'network' : 'database', 'big'),
      h('h3', q || RES.filter !== 'all' ? 'Aucun résultat' : (isNet ? 'Aucun réseau' : 'Aucun volume')),
      h('p', q || RES.filter !== 'all' ? 'Essayez un autre filtre ou une autre recherche.' : 'Créez-en un avec le bouton en haut à droite.')));
    return;
  }

  const isAll = S.node === 'all';
  if (isNet) {
    const head = h('div.rthead.net' + (isAll ? '.all' : ''),
      isAll ? h('div', 'Agent') : null,
      h('div', 'Réseau'),
      h('div', 'Pilote'),
      h('div', 'Sous-réseau / Passerelle'),
      h('div', 'Conteneurs attachés'),
      h('div'));
    const rows = list.map(n => {
      const ro = !!(n.readOnly || (S.node !== 'all' && S.overview?.node?.readOnly));
      const canDel = !ro && !n.system && !(n.containers?.length > 0);
      const delBtn = h('button.ib.halt', {
        type: 'button',
        disabled: !canDel,
        title: n.system ? 'Réseau système Docker' : n.containers?.length ? 'Des conteneurs utilisent ce réseau' : ro ? 'Serveur en lecture seule' : 'Supprimer le réseau',
        onclick: async e => {
          const b = e.currentTarget;
          if (!await confirmBox({ title: `Supprimer le réseau ${n.name} ?`, text: 'Cette action est définitive.', ok: 'Supprimer', danger: true })) return;
          await busy(b, async () => {
            try {
              await api('DELETE', `/api/networks/${encodeURIComponent(n.id)}`, undefined, { node: n.nodeId || S.node });
              toast(`Réseau ${n.name} supprimé`, 'ok');
              loadResources();
            } catch (err) { toast(err.message, 'err', 7000); }
          });
        },
      }, icon('trash'));
      return h('div.rtrow.net' + (isAll ? '.all' : ''),
        isAll ? h('div.c-ragent', h('span.agenttag', icon('server'), h('span', n.nodeName || 'Local'))) : null,
        h('div.rname',
          h('span.pkg-ic', icon('network')),
          h('div',
            h('b', n.name),
            n.system ? h('span.chip', { style: 'margin-left:6px' }, 'Système') : null,
            n.internal ? h('span.chip.warn', { style: 'margin-left:6px' }, 'Interne') : null)),
        h('div.c-rdriver', h('span.tag.mono', n.driver)),
        h('div.c-rmeta.mono', n.subnet ? `${n.subnet}${n.gateway ? ` · ${n.gateway}` : ''}` : h('span.faint', '—')),
        h('div.rchips', n.containers?.length
          ? n.containers.slice(0, 5).map(c => h('span.chip', { title: c.ipv4 ? `${c.name} (${c.ipv4})` : c.name },
              h('span.dot.' + safeDotState(c.state)), c.name, c.ipv4 ? h('span.faint.mono', ` ${c.ipv4}`) : null,
              !ro ? h('button', {
                type: 'button',
                title: `Déconnecter ${c.name}`,
                style: 'background:none;border:0;color:inherit;cursor:pointer;padding:0 0 0 4px;opacity:.65',
                onclick: async e => {
                  e.stopPropagation();
                  if (!await confirmBox({ title: `Déconnecter ${c.name} de ${n.name} ?`, text: 'Le conteneur perdra l’accès à ce réseau.', ok: 'Déconnecter', danger: true })) return;
                  try {
                    await api('POST', `/api/networks/${encodeURIComponent(n.id)}/disconnect`, { containerId: c.id }, { node: n.nodeId || S.node });
                    toast(`${c.name} déconnecté de ${n.name}`, 'ok');
                    loadResources();
                  } catch (err) { toast(err.message, 'err'); }
                },
              }, '×') : null))
          : h('span.faint', 'Aucun')),
        h('div.ract',
          h('button.ib', {
            type: 'button',
            title: 'Inspecter JSON',
            onclick: () => openInspectResourceModal('network', n.id, n.name, n.nodeId || S.node),
          }, icon('logs')),
          !ro ? h('button.ib', {
            type: 'button',
            title: 'Connecter un conteneur',
            onclick: () => openConnectNetworkModal(n),
          }, icon('plus')) : null,
          delBtn));
    });
    fill(box, h('div.table.restable.glass', head, rows));
  } else {
    const head = h('div.rthead.vol' + (isAll ? '.all' : ''),
      isAll ? h('div', 'Agent') : null,
      h('div', 'Volume'),
      h('div', 'Pilote'),
      h('div', 'Taille'),
      h('div', 'Utilisé par'),
      h('div'));
    const rows = list.map(v => {
      const ro = !!(v.readOnly || (S.node !== 'all' && S.overview?.node?.readOnly));
      const canDel = !ro && !v.inUse;
      const delBtn = h('button.ib.halt', {
        type: 'button',
        disabled: !canDel,
        title: v.inUse ? 'Volume utilisé par un conteneur' : ro ? 'Serveur en lecture seule' : 'Supprimer le volume',
        onclick: async e => {
          const b = e.currentTarget;
          if (!await confirmBox({ title: `Supprimer le volume ${v.name} ?`, text: 'Toutes les données stockées dans ce volume seront définitivement perdues.', ok: 'Supprimer', danger: true })) return;
          await busy(b, async () => {
            try {
              await api('DELETE', `/api/volumes/${encodeURIComponent(v.name)}`, undefined, { node: v.nodeId || S.node });
              toast(`Volume ${v.name} supprimé`, 'ok');
              loadResources();
            } catch (err) { toast(err.message, 'err', 7000); }
          });
        },
      }, icon('trash'));
      return h('div.rtrow.vol' + (isAll ? '.all' : ''),
        isAll ? h('div.c-ragent', h('span.agenttag', icon('server'), h('span', v.nodeName || 'Local'))) : null,
        h('div.rname',
          h('span.pkg-ic', icon('database')),
          h('div',
            h('b.mono', { title: v.name }, v.name),
            v.mountpoint ? h('div.rmount.faint.mono', { title: v.mountpoint }, v.mountpoint) : null)),
        h('div.c-rdriver', h('span.tag.mono', v.driver)),
        h('div.c-rmeta.c-num', v.size !== null && v.size !== undefined ? bytes(v.size) : h('span.faint', '—')),
        h('div.rchips', v.containers?.length
          ? v.containers.slice(0, 4).map(c => h('span.chip', h('span.dot.' + safeDotState(c.state)), c.name))
          : h('span.chip.warn', 'Orphelin')),
        h('div.ract',
          h('button.ib', {
            type: 'button',
            title: 'Inspecter JSON',
            onclick: () => openInspectResourceModal('volume', v.name, v.name, v.nodeId || S.node),
          }, icon('logs')),
          delBtn));
    });
    fill(box, h('div.table.restable.glass', head, rows));
  }
}

async function pruneResources(btn) {
  if (S.node === 'all') { toast('Sélectionnez un serveur précis pour lancer le nettoyage.', 'info'); return; }
  const isNet = RES.tab === 'networks';
  const ok = await confirmBox({
    title: isNet ? 'Nettoyer les réseaux inutilisés ?' : 'Nettoyer les volumes orphelins ?',
    text: isNet
      ? 'Tous les réseaux personnalisés sans conteneur attaché seront supprimés.'
      : 'Tous les volumes qui ne sont montés par aucun conteneur seront définitivement supprimés.',
    ok: 'Nettoyer',
    danger: true,
  });
  if (!ok) return;
  await busy(btn, async () => {
    try {
      const r = await api('POST', isNet ? '/api/networks/prune' : '/api/volumes/prune', {});
      toast(r.removed
        ? `${plural(r.removed, isNet ? 'réseau supprimé' : 'volume supprimé', isNet ? 'réseaux supprimés' : 'volumes supprimés')}${r.freed ? ` · ${bytes(r.freed)} libérés` : ''}`
        : `Aucun ${isNet ? 'réseau' : 'volume'} inutilisé à supprimer`, 'ok');
      loadResources();
    } catch (e) { toast(e.message, 'err', 7000); }
  });
}

function openCreateNetworkModal() {
  if (S.node === 'all') { toast('Sélectionnez un serveur précis pour créer un réseau.', 'info'); return; }
  const nameIn = h('input.input', { placeholder: 'ex. proxy-net', required: true });
  const driverSel = h('select.input', ['bridge', 'overlay', 'macvlan', 'ipvlan'].map(d => h('option', { value: d }, d)));
  const subIn = h('input.input', { placeholder: 'ex. 172.30.0.0/16 (optionnel)' });
  const gwIn = h('input.input', { placeholder: 'ex. 172.30.0.1 (optionnel)' });
  const intCb = h('input', { type: 'checkbox' });
  const close = () => m.remove();
  const submit = async e => {
    e.preventDefault();
    try {
      await api('POST', '/api/networks', {
        name: nameIn.value.trim(),
        driver: driverSel.value,
        subnet: subIn.value.trim(),
        gateway: gwIn.value.trim(),
        internal: intCb.checked,
      });
      toast(`Réseau ${nameIn.value.trim()} créé`, 'ok');
      close();
      loadResources();
    } catch (err) { toast(err.message, 'err', 7000); }
  };
  const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) close(); } },
    h('form.box.glass', { onsubmit: submit },
      h('h3', 'Nouveau réseau Docker'),
      h('div.field', h('label', 'Nom'), nameIn),
      h('div.field', h('label', 'Pilote'), driverSel),
      h('div.field', h('label', 'Sous-réseau (CIDR)'), subIn),
      h('div.field', h('label', 'Passerelle'), gwIn),
      h('label.row', { style: 'margin:8px 0 4px;cursor:pointer;font-size:13px' }, intCb, 'Réseau interne (pas d’accès Internet sortant)'),
      h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler'), h('button.btn.primary', { type: 'submit' }, icon('plus'), 'Créer'))));
  document.body.append(m);
  nameIn.focus();
}

function openCreateVolumeModal() {
  if (S.node === 'all') { toast('Sélectionnez un serveur précis pour créer un volume.', 'info'); return; }
  const nameIn = h('input.input', { placeholder: 'ex. postgres-data', required: true });
  const driverIn = h('input.input', { value: 'local', placeholder: 'local' });
  const close = () => m.remove();
  const submit = async e => {
    e.preventDefault();
    try {
      await api('POST', '/api/volumes', { name: nameIn.value.trim(), driver: driverIn.value.trim() || 'local' });
      toast(`Volume ${nameIn.value.trim()} créé`, 'ok');
      close();
      loadResources();
    } catch (err) { toast(err.message, 'err', 7000); }
  };
  const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) close(); } },
    h('form.box.glass', { onsubmit: submit },
      h('h3', 'Nouveau volume Docker'),
      h('div.field', h('label', 'Nom'), nameIn),
      h('div.field', h('label', 'Pilote'), driverIn),
      h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler'), h('button.btn.primary', { type: 'submit' }, icon('plus'), 'Créer'))));
  document.body.append(m);
  nameIn.focus();
}

async function openInspectResourceModal(kind, idOrName, label, nodeId) {
  const pre = h('pre.mono', { style: 'max-height:60vh;overflow:auto;font-size:12px;white-space:pre-wrap;word-break:break-word' }, 'Chargement…');
  const close = () => ov.remove();
  const ov = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === ov) close(); } },
    h('div.box.glass', { style: 'width:min(720px,100%)' },
      h('h3', `Inspect ${kind === 'network' ? 'réseau' : 'volume'} : ${label}`),
      pre,
      h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Fermer'))));
  document.body.append(ov);
  try {
    const url = kind === 'network' ? `/api/networks/${encodeURIComponent(idOrName)}` : `/api/volumes/${encodeURIComponent(idOrName)}`;
    const data = await api('GET', url, undefined, { node: nodeId });
    pre.textContent = JSON.stringify(data, null, 2);
  } catch (e) { pre.textContent = `Erreur : ${e.message}`; }
}

function openConnectNetworkModal(net) {
  const cIn = h('input.input.mono', { placeholder: 'Nom ou ID du conteneur' });
  const close = () => ov.remove();
  const go = h('button.btn.primary', {
    type: 'button',
    onclick: () => busy(go, async () => {
      const val = cIn.value.trim();
      if (!val) { toast('Indiquez un conteneur.', 'err'); return; }
      try {
        await api('POST', `/api/networks/${encodeURIComponent(net.id)}/connect`, { containerId: val }, { node: net.nodeId || S.node });
        toast(`${val} connecté à ${net.name}`, 'ok');
        close();
        loadResources();
      } catch (e) { toast(e.message, 'err'); }
    }),
  }, icon('plus'), 'Connecter');
  const ov = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === ov) close(); } },
    h('div.box.glass',
      h('h3', `Connecter un conteneur à ${net.name}`),
      h('div.field', h('label', 'Conteneur'), cIn),
      h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler'), go)));
  document.body.append(ov);
  cIn.focus();
}
