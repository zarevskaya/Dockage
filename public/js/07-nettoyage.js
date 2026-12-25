/* Page « Nettoyage » : images qu'aucun conteneur n'utilise (anciennes versions après une mise à jour…). */

function renderCleanup() {
  const page = $('#page');
  const box = h('div', h('div.skel', { style: 'height:200px' }));
  const cacheBtn = h('button.btn', {
    type: 'button',
    onclick: async e => {
      if (!await confirmBox({ title: 'Nettoyer le cache de build ?', text: 'Supprime les caches intermédiaires docker build inutilisés.', ok: 'Nettoyer', danger: true })) return;
      await busy(e.currentTarget, async () => {
        try {
          const r = await api('POST', '/api/images/build-cache/prune', { all: false });
          toast(`Cache de build nettoyé · ${bytes(r.reclaimed || 0)} libérés`, 'ok');
        } catch (err) { toast(err.message, 'err'); }
      });
    },
  }, icon('broom'), 'Cache build');
  const pullBtn = h('button.btn.primary', {
    type: 'button',
    onclick: () => openPullImageModal(box),
  }, icon('arrow-down'), 'Pull image');
  const allImgsBtn = h('button.btn.ghost', {
    type: 'button',
    onclick: () => openAllImagesModal(box),
  }, icon('box'), 'Toutes les images');
  page.append(h('div.page',
    pageHead('Nettoyage', 'Anciennes images qu’aucun conteneur n’utilise, même arrêté. Les supprimer libère de la place sans rien casser.', allImgsBtn, cacheBtn, pullBtn),
    h('div#cltabs'),
    box));
  paintNodeTabs('#cltabs');
  loadCleanup(box);
}

async function openAllImagesModal(cleanupBox) {
  const body = h('div', h('div.skel', { style: 'height:120px' }));
  const close = () => ov.remove();
  const ov = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === ov) close(); } },
    h('div.box.glass', { style: 'width:min(760px,100%);max-height:85vh;display:flex;flex-direction:column;gap:12px' },
      h('h3', 'Toutes les images Docker'),
      body,
      h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Fermer'))));
  document.body.append(ov);

  const load = async () => {
    let imgs;
    try { imgs = await api('GET', '/api/images'); } catch (e) { fill(body, h('p.error', e.message)); return; }
    if (!Array.isArray(imgs) || !imgs.length) { fill(body, h('p.faint', 'Aucune image présente.')); return; }
    fill(body, h('div', { style: 'max-height:60vh;overflow:auto' }, imgs.map(i => {
      const label = i.tags?.length ? i.tags.join(', ') : i.id.slice(7, 19);
      const del = h('button.ib.halt', {
        type: 'button',
        disabled: !!i.inUse || !!i.readOnly,
        title: i.inUse ? 'Image utilisée par un conteneur' : 'Supprimer cette image',
        onclick: async () => {
          if (!await confirmBox({ title: 'Supprimer cette image ?', text: label, ok: 'Supprimer', danger: true })) return;
          try {
            await api('DELETE', `/api/images/${encodeURIComponent(i.id)}`, undefined, { node: i.nodeId || S.node });
            toast(`Image supprimée : ${label}`, 'ok');
            load();
            loadCleanup(cleanupBox);
          } catch (e) { toast(e.message, 'err'); }
        },
      }, icon('trash'));
      return h('div.imgrow',
        h('div.name',
          h('div.mono', label),
          h('div.faint', { style: 'font-size:12px' },
            i.inUse ? `Utilisée par : ${(i.containers || []).join(', ')}` : 'Inutilisée',
            S.node === 'all' && i.nodeName ? ` · ${i.nodeName}` : '')),
        h('span.size', bytes(i.size || 0)),
        del);
    })));
  };
  load();
}

function openPullImageModal(box) {
  const input = h('input.input.mono', { placeholder: 'ex. nginx:latest ou ghcr.io/org/app:1.0' });
  const close = () => ov.remove();
  const submit = async () => {
    const ref = input.value.trim();
    if (!ref) { toast('Indiquez une référence d’image.', 'err'); return; }
    await busy(goBtn, async () => {
      try {
        await api('POST', '/api/images/pull', { ref });
        toast(`Image téléchargée : ${ref}`, 'ok');
        close();
        loadCleanup(box);
      } catch (e) { toast(e.message, 'err'); }
    });
  };
  const goBtn = h('button.btn.primary', { type: 'button', onclick: submit }, icon('arrow-down'), 'Télécharger');
  const ov = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === ov) close(); } },
    h('div.box.glass',
      h('h3', 'Télécharger une image Docker'),
      h('p.faint', 'Tire une image depuis le registre configuré (Docker Hub, GHCR, registre privé…).'),
      h('div.field', h('label', 'Image & tag'), input),
      h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler'), goBtn)));
  document.body.append(ov);
  input.focus();
}

async function loadCleanup(box) {
  const targetNode = S.node;
  const isAll = targetNode === 'all';
  let imgs;
  try { imgs = await api('GET', '/api/images/unused'); } catch (e) { if (S.node === targetNode) fill(box, h('div.glass.empty', icon('alert', 'big'), h('h3', 'Liste indisponible'), h('p', e.message))); return; }
  if (S.node !== targetNode) return;
  if (!imgs.length) { fill(box, h('div.glass.empty', icon('sparkles', 'big'), h('h3', 'Rien à nettoyer'), h('p', 'Toutes les images servent à au moins un conteneur.'))); return; }
  const keyOf = i => isAll ? `${i.nodeId || 'local'}:${i.id}` : i.id;
  const writable = imgs.filter(i => !i.readOnly);
  const picked = new Set(writable.map(keyOf));
  const total = h('b'), go = h('button.btn.danger');
  const refresh = () => {
    const size = imgs.filter(i => picked.has(keyOf(i))).reduce((a, i) => a + i.size, 0);
    total.textContent = `${plural(picked.size, 'image sélectionnée', 'images sélectionnées')} · ${bytes(size)}`;
    fill(go, icon('broom'), 'Supprimer');
    go.disabled = !picked.size;
  };
  const rowCbs = [];
  const all = h('input.check', { type: 'checkbox', checked: writable.length > 0, disabled: !writable.length, onchange: e => {
    for (const i of writable) e.target.checked ? picked.add(keyOf(i)) : picked.delete(keyOf(i));
    for (const cb of rowCbs) cb.checked = e.target.checked;
    refresh();
  } });
  const rows = imgs.map(i => {
    const k = keyOf(i);
    const cb = h('input.check', { type: 'checkbox', checked: !i.readOnly, disabled: !!i.readOnly, onchange: e => { e.target.checked ? picked.add(k) : picked.delete(k); refresh(); } });
    if (!i.readOnly) rowCbs.push(cb);
    return h('label.imgrow', cb,
      h('div.name',
        h('div.who-top',
          i.tags.length ? h('div', i.tags.map(t => h('div.mono', t)))
            : i.origin ? h('div', 'Ancienne version de ', h('span.mono', i.origin))
            : h('div.faint', 'Origine inconnue'),
          isAll && i.nodeName ? h('span.chip.srvtag', i.nodeName) : null,
          i.readOnly ? h('span.chip.warn', icon('lock'), 'Lecture seule') : null),
        h('div.faint', { style: 'font-size:12px' }, `créée ${ago(i.created)}${i.tags.length ? '' : ` · ${i.id.slice(7, 19)}`}`)),
      h('span.size', bytes(i.size)));
  });
  go.onclick = async () => {
    if (!await confirmBox({ title: 'Supprimer ces images ?', text: `${total.textContent}. Si un jour un conteneur en a de nouveau besoin, Docker la retéléchargera.`, ok: 'Supprimer', danger: true })) return;
    await busy(go, async () => {
      try {
        let r;
        if (isAll) {
          const byNode = new Map();
          for (const i of imgs) {
            if (!picked.has(keyOf(i))) continue;
            const nid = i.nodeId || 'local';
            if (!byNode.has(nid)) byNode.set(nid, []);
            byNode.get(nid).push(i.id);
          }
          const targets = [...byNode.entries()].map(([node, ids]) => ({ node, ids }));
          r = await api('POST', '/api/images/prune', { targets });
        } else {
          r = await api('POST', '/api/images/prune', { ids: [...picked] });
        }
        toast(`${plural(r.removed, 'image supprimée', 'images supprimées')} · ${bytes(r.freed)} libérés`, 'ok');
        for (const e of r.errors) toast(e, 'err', 8000);
        loadCleanup(box);
      } catch (e) { toast(e.message, 'err'); }
    });
  };
  refresh();
  fill(box, h('div.glass', { style: 'border-radius:var(--r2)' }, h('label.imgrow', { style: 'cursor:pointer' }, all, h('div.name', h('b', 'Tout sélectionner'))), rows),
    h('div.sticky-bar.glass', total, h('span.spacer'), go));
}
