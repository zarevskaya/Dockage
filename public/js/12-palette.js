/* Palette de commandes globale (Ctrl+K / ⌘K) : saut instantané vers conteneurs, journaux, console, pages et serveurs. */

function openCommandPalette() {
  if ($('#cmdk')) { $('#cmdk input')?.focus(); return; }
  let active = 0;
  let items = [];

  const close = () => {
    wrap.remove();
    document.removeEventListener('keydown', onKey);
  };

  const buildItems = q => {
    const out = [];
    const s = q.trim().toLowerCase();
    const containers = S.overview?.containers || [];

    // 1. Conteneurs (+ raccourcis directs Journaux / Console / Redémarrer)
    for (const c of containers) {
      const hay = `${c.name} ${c.image} ${c.project || ''} ${c.nodeName || ''}`.toLowerCase();
      if (!s || hay.includes(s) || (`journaux ${c.name}`).includes(s) || (`logs ${c.name}`).includes(s) || (`console ${c.name}`).includes(s)) {
        const cNode = S.node === 'all' ? (c.nodeId || 'local') : (S.node || 'local');
        const sub = [c.nodeName, c.project, c.image].filter(Boolean).join(' · ');
        out.push({
          group: 'Conteneurs',
          ic: 'box',
          dot: safeDotState(c.health === 'unhealthy' ? 'unhealthy' : c.state),
          title: c.name,
          sub,
          run: () => openDrawer(c.id, 'apercu', cNode),
          extras: [
            { ic: 'logs', title: 'Journaux', run: () => openDrawer(c.id, 'logs', cNode) },
            c.state === 'running' ? { ic: 'terminal', title: 'Console', run: () => openDrawer(c.id, 'console', cNode) } : null,
            { ic: 'search', title: 'Inspect', run: () => openDrawer(c.id, 'inspect', cNode) },
          ].filter(Boolean),
        });
      }
    }

    // 2. Pages
    for (const [k, p] of Object.entries(PAGES)) {
      if (!s || p.title.toLowerCase().includes(s) || k.includes(s)) {
        out.push({
          group: 'Navigation',
          ic: p.icon,
          title: p.title,
          sub: `#/${k}`,
          run: () => { location.hash = `#/${k}`; },
        });
      }
    }

    // 3. Serveurs / Agents
    if (S.agents?.length) {
      const nodes = [
        { id: 'all', name: 'Tous les serveurs', sub: 'Vue consolidée' },
        { id: 'local', name: S.localName || 'Local', sub: 'Serveur local' },
        ...S.agents.map(a => ({ id: a.id, name: a.name, sub: a.online ? 'En ligne' : 'Hors ligne' })),
      ];
      for (const n of nodes) {
        if (!s || n.name.toLowerCase().includes(s) || n.sub.toLowerCase().includes(s)) {
          out.push({
            group: 'Serveurs',
            ic: 'server',
            title: n.name,
            sub: n.sub,
            run: () => selectNode(n.id),
          });
        }
      }
    }

    // 4. Actions rapides
    const actions = [
      { ic: 'update', title: 'Rechercher les mises à jour', sub: 'Interroger les registres maintenant', run: () => checkNow() },
      { ic: 'network', title: 'Ouvrir Réseaux Docker', sub: 'Réseaux & Volumes', run: () => { location.hash = '#/ressources/networks'; } },
      { ic: 'database', title: 'Ouvrir Volumes Docker', sub: 'Réseaux & Volumes', run: () => { location.hash = '#/ressources/volumes'; } },
    ];
    for (const a of actions) {
      if (!s || a.title.toLowerCase().includes(s) || a.sub.toLowerCase().includes(s)) {
        out.push({ group: 'Actions', ...a });
      }
    }

    return out.slice(0, 24);
  };

  const listBox = h('div.cmdk-list');
  const inp = h('input.cmdk-in', {
    placeholder: 'Rechercher un conteneur, une page, un serveur ou une action…',
    'aria-label': 'Palette de commandes',
    oninput: () => { active = 0; paint(); },
  });

  const exec = idx => {
    const it = items[idx];
    if (!it) return;
    close();
    it.run();
  };

  const paint = () => {
    items = buildItems(inp.value);
    if (active >= items.length) active = Math.max(0, items.length - 1);
    if (!items.length) {
      fill(listBox, h('div.cmdk-empty', 'Aucun résultat'));
      return;
    }
    let lastGroup = '';
    const nodes = [];
    items.forEach((it, idx) => {
      if (it.group !== lastGroup) {
        lastGroup = it.group;
        nodes.push(h('div.cmdk-grp', it.group));
      }
      nodes.push(h('div.cmdk-item' + (idx === active ? '.on' : ''), {
        role: 'option',
        'aria-selected': String(idx === active),
        onmouseenter: () => {
          active = idx;
          for (const el of listBox.querySelectorAll('.cmdk-item')) el.classList.remove('on');
          listBox.querySelectorAll('.cmdk-item')[idx]?.classList.add('on');
        },
        onclick: () => exec(idx),
      },
        it.dot ? h('span.dot.' + it.dot) : null,
        icon(it.ic),
        h('div.cmdk-txt', h('b', it.title), it.sub ? h('span.faint', it.sub) : null),
        it.extras?.length ? h('div.cmdk-extras', it.extras.map(ex => h('button.ib.sm', {
          type: 'button',
          title: ex.title,
          onclick: e => { e.stopPropagation(); close(); ex.run(); },
        }, icon(ex.ic)))) : null));
    });
    fill(listBox, nodes);
  };

  const onKey = e => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); if (items.length) { active = (active + 1) % items.length; paint(); } }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (items.length) { active = (active - 1 + items.length) % items.length; paint(); } }
    else if (e.key === 'Enter') { e.preventDefault(); exec(active); }
  };

  const wrap = h('div.modal.cmdk-modal#cmdk', {
    role: 'dialog',
    'aria-modal': 'true',
    onclick: e => { if (e.target === wrap) close(); },
  },
    h('div.cmdk-box.glass',
      h('div.cmdk-head', icon('search'), inp, h('kbd.cmdk-kbd', 'Échap')),
      listBox,
      h('div.cmdk-foot',
        h('span', h('kbd', '↑↓'), ' naviguer'),
        h('span', h('kbd', '↵'), ' ouvrir'),
        h('span', h('kbd', 'Ctrl+K'), ' basculer'))));

  document.addEventListener('keydown', onKey);
  document.body.append(wrap);
  paint();
  wrap._close = close;
  inp.focus();
}

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'k') {
      if (typeof UI !== 'undefined' && UI.screen === 'login') return;
      e.preventDefault();
      const existing = $('#cmdk');
      if (existing) (existing._close ? existing._close() : existing.remove());
      else openCommandPalette();
    }
  });
}
