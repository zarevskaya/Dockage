/* Page « Stacks » (inspirée d'Arcane) :
   - Découverte automatique (STACKS_DIRS + labels Compose Docker), statuts Running / Partial / Stopped / Orphaned.
   - Création de nouvelle stack (sélection d'hôte, dossier cible, éditeur CodeMirror YAML + .env).
   - Fiche stack : services/conteneurs, éditeur Compose & .env* (masquage des secrets + validation YAML),
     actions (Up/Deploy, Stop, Restart, Pull, Update, Down avec options), logs agrégés temps réel. */

const STACK_VIEWS = { liste: ['rows', 'Lignes'], cartes: ['grid', 'Cartes'] };
const STACK_FILTER = {
  query: '', status: 'all',
  view: (() => { try { const v = localStorage.getItem('dockage.stacksView'); return STACK_VIEWS[v] ? v : 'liste'; } catch { return 'liste'; } })(),
};
const STACK_STATUS_FR = {
  running: ['Running', 'ok'],
  partial: ['Partial', 'warn'],
  stopped: ['Stopped', 'err'],
  orphaned: ['Orphaned', 'auto'],
};

function paintStacksViewOpts() {
  const box = $('#stacks-viewopts'); if (!box) return;
  fill(box, h('div.seg.views', { role: 'radiogroup', 'aria-label': 'Affichage des stacks' },
    Object.entries(STACK_VIEWS).map(([k, [ic, label]]) =>
      h('button.viewbtn' + (STACK_FILTER.view === k ? '.on' : ''), {
        type: 'button', title: `Vue ${label.toLowerCase()}`, 'aria-label': `Vue ${label.toLowerCase()}`,
        role: 'radio', 'aria-checked': String(STACK_FILTER.view === k),
        onclick: () => {
          STACK_FILTER.view = k;
          try { localStorage.setItem('dockage.stacksView', k); } catch {}
          paintStacksViewOpts();
          paintStacksList();
        },
      }, icon(ic), h('span.vlabel', label)))));
}

function renderStacks(sub) {
  const page = $('#page');
  if (sub) {
    renderStackDetail(page, decodeURIComponent(sub));
    return;
  }

  const secBtn = h('button.btn', { type: 'button', onclick: () => openSecretsAuditModal() }, icon('shield'), 'Audit Secrets');
  const tplBtn = h('button.btn', { type: 'button', onclick: () => openTemplatesModal() }, icon('sparkles'), 'Modèles');
  const runBtn = h('button.btn', { type: 'button', onclick: () => openDockerRunModal() }, icon('terminal'), 'docker run');
  const syncBtn = h('button.btn', { type: 'button', onclick: () => openGitSyncModal() }, icon('update'), 'Synchro Git');
  const gitBtn = h('button.btn', { type: 'button', onclick: () => openGitImportModal() }, icon('git'), 'Depuis Git');
  const newBtn = h('button.btn.primary', { type: 'button', onclick: () => openCreateStackModal() }, icon('layers'), 'Nouvelle stack');
  const refreshBtn = h('button.btn.ghost', { type: 'button', onclick: e => busy(e.currentTarget, loadStacksList) }, icon('update'), 'Rescanner');
  const search = h('div.search', icon('search'), h('input.input', { placeholder: 'Rechercher une stack, un dossier…', value: STACK_FILTER.query,
    oninput: e => { STACK_FILTER.query = e.target.value; paintStacksList(); } }));
  const seg = h('div.seg', [
    ['all', 'Toutes'],
    ['running', 'Running'],
    ['partial', 'Partial'],
    ['stopped', 'Stopped'],
    ['orphaned', 'Orphaned'],
  ].map(([k, l]) => h('button' + (STACK_FILTER.status === k ? '.on' : ''), {
    type: 'button',
    onclick: e => {
      STACK_FILTER.status = k;
      for (const b of seg.children) b.classList.toggle('on', b === e.currentTarget);
      paintStacksList();
    },
  }, l)));

  page.append(h('div.page',
    pageHead('Stacks', h('span#stacks-sub', 'Découverte Compose (local & agents)'), refreshBtn, secBtn, tplBtn, runBtn, syncBtn, gitBtn, newBtn),
    h('div#stacktabs'),
    h('div#stacks-notice'),
    h('div.toolbar', search, seg, h('span.spacer'), h('div.viewopts#stacks-viewopts')),
    h('div#stacks-list', h('div.skel', { style: 'height:140px' }))));

  paintNodeTabs('#stacktabs');
  paintStacksViewOpts();
  loadStacksList();
}

let LAST_STACKS = { dirs: [], stacks: [] };
let stacksLoadSeq = 0;

async function loadStacksList() {
  const box = $('#stacks-list');
  if (!box) return;
  const seq = ++stacksLoadSeq;
  const targetNode = S.node;
  try {
    const data = await api('GET', '/api/stacks');
    if (seq !== stacksLoadSeq || targetNode !== S.node || !box.isConnected) return;
    LAST_STACKS = data || { dirs: [], stacks: [] };
    paintStacksList();
  } catch (e) {
    if (seq !== stacksLoadSeq || targetNode !== S.node || !box.isConnected) return;
    const notice = $('#stacks-notice');
    const isOldAgent = S.node !== 'local' && S.node !== 'all' && /non autorisée|stacks\.list/i.test(e.message || '');
    if (notice && isOldAgent) {
      fill(notice, h('div.ibanner.glass', h('div.ihead', h('div.iglow', icon('server')),
        h('div', h('h3', 'Agent distant à mettre à jour'),
          h('p', 'Cet agent utilise une version antérieure sans support des stacks Compose. Mettez-le à jour depuis la page Serveurs.')))));
    }
    fill(box, h('div.glass.empty', icon('alert', 'big'), h('h3', 'Stacks indisponibles'), h('p', e.message)));
  }
}

function paintStacksList() {
  const box = $('#stacks-list');
  const sub = $('#stacks-sub');
  const notice = $('#stacks-notice');
  if (!box) return;

  const dirs = LAST_STACKS.dirs || [];
  if (sub) sub.textContent = dirs.length ? `Dossiers scannés : ${dirs.join(', ')}` : 'Aucun STACKS_DIRS configuré (labels Docker seuls)';
  if (notice && S.node !== 'all' && !dirs.length) {
    fill(notice, h('div.ibanner.glass', h('div.ihead', h('div.iglow', icon('layers')),
      h('div', h('h3', 'Configurez STACKS_DIRS pour éditer et créer des stacks'),
        h('p', 'Ajoutez vos dossiers de stacks (montés en 1:1 en lecture/écriture) dans Paramètres › Mises à jour ou dans votre docker-compose.yml (ex. STACKS_DIRS=/opt/stacks).')))));
  } else if (notice && !notice.dataset.keep) {
    clear(notice);
  }

  const q = STACK_FILTER.query.trim().toLowerCase();
  const list = (LAST_STACKS.stacks || []).filter(s => {
    if (STACK_FILTER.status !== 'all' && s.status !== STACK_FILTER.status) return false;
    if (!q) return true;
    return s.project.toLowerCase().includes(q)
      || (s.dir || '').toLowerCase().includes(q)
      || (s.workingDir || '').toLowerCase().includes(q)
      || (s.services || []).some(x => x.toLowerCase().includes(q));
  });

  if (!list.length) {
    fill(box, h('div.glass.empty', icon('layers', 'big'),
      h('h3', 'Aucune stack trouvée'),
      h('p', (LAST_STACKS.stacks || []).length ? 'Essayez de modifier le filtre ou la recherche.' : 'Créez une nouvelle stack ou configurez STACKS_DIRS.')));
    return;
  }

  if (STACK_FILTER.view === 'liste') {
    const rows = list.map(s => {
      const [lbl, cls] = STACK_STATUS_FR[s.status] || [s.status, ''];
      const open = () => {
        if (S.node === 'all' && s.nodeId && s.nodeId !== 'all') {
          S.node = s.nodeId;
          try { sessionStorage.setItem('dockage.node', s.nodeId); } catch {}
          S.overview = null; S.stats = {}; S.jobs = [];
          refreshOverview();
        }
        location.hash = `#/stacks/${encodeURIComponent(s.project)}`;
      };
      const warnFlags = [
        s.mountMismatch ? h('span.chip.warn', { title: 'Le chemin monté diffère de com.docker.compose.project.working_dir' }, 'Montage ≠') : null,
        s.hasFile && !s.writable ? h('span.chip', { title: 'Fichier non modifiable par PUID/PGID' }, 'Lecture seule') : null,
        s.self ? h('span.chip.auto', 'Protégée') : null,
      ];
      return h('div.srow', { onclick: open, tabIndex: 0, role: 'button', onkeydown: e => { if (e.key === 'Enter') open(); } },
        h('div.srow-main',
          h('span.dot.' + (s.status === 'running' ? 'running' : s.status === 'partial' ? 'restarting' : 'exited')),
          h('div.srow-info',
            h('div.srow-title', h('b', s.project), S.node === 'all' && s.nodeName ? h('span.chip.srvtag', s.nodeName) : null),
            h('div.srow-path.mono.faint', s.dir || s.workingDir || 'Dossier compose introuvable'))),
        h('div.srow-meta',
          h('span.srow-cnt', `${s.runningCount}/${s.totalCount} actif${s.totalCount > 1 ? 's' : ''}`),
          s.composeFile ? h('span.chip.mono', s.composeFile) : h('span.faint', 'sans fichier'),
          s.envFiles?.length ? h('span.chip', `${s.envFiles.length} .env`) : null,
          ...warnFlags,
          h('span.chip.' + cls, lbl),
          icon('chevron', 'srow-chev')));
    });
    fill(box, h('div.stack-rows.glass', rows));
    return;
  }

  const cards = list.map(s => {
    const [lbl, cls] = STACK_STATUS_FR[s.status] || [s.status, ''];
    const open = () => {
      if (S.node === 'all' && s.nodeId && s.nodeId !== 'all') {
        S.node = s.nodeId;
        try { sessionStorage.setItem('dockage.node', s.nodeId); } catch {}
        S.overview = null; S.stats = {}; S.jobs = [];
        refreshOverview();
      }
      location.hash = `#/stacks/${encodeURIComponent(s.project)}`;
    };
    const warnFlags = [
      s.mountMismatch ? h('span.chip.warn', { title: 'Le chemin monté diffère de com.docker.compose.project.working_dir' }, 'Montage ≠') : null,
      s.hasFile && !s.writable ? h('span.chip', { title: 'Fichier non modifiable par PUID/PGID' }, 'Lecture seule') : null,
      s.self ? h('span.chip.auto', 'Protégée') : null,
    ];
    return h('article.scard.glass', { onclick: open, tabIndex: 0, onkeydown: e => { if (e.key === 'Enter') open(); } },
      h('div.scard-top',
        h('div.scard-title', icon('layers'), h('b', s.project), S.node === 'all' && s.nodeName ? h('span.chip.srvtag', s.nodeName) : null),
        h('span.chip.' + cls, lbl)),
      h('div.scard-path.mono.faint', s.dir || s.workingDir || 'Dossier compose introuvable'),
      h('div.scard-meta',
        h('span', `${s.runningCount}/${s.totalCount} actif${s.totalCount > 1 ? 's' : ''}`),
        s.composeFile ? h('span.mono.faint', s.composeFile) : h('span.faint', 'sans fichier'),
        s.envFiles?.length ? h('span.chip', `${s.envFiles.length} .env`) : null,
        ...warnFlags));
  });

  fill(box, h('div.stack-grid', cards));
}

const STACK_EDITOR_BGS = [
  ['neutre', 'Fond neutre'],
  ['guides', 'Guides (2 esp.)'],
  ['quadrillage', 'Quadrillage'],
  ['points', 'Points'],
  ['lignes', 'Lignes'],
];

async function renderStackDetail(page, project) {
  const wrap = h('div.page.sed-page', h('div.skel', { style: 'height:220px' }));
  page.append(wrap);

  let stackData = null;
  let activeEditor = null;
  let stopLogs = null;
  let jobTimer = null;
  let activeView = 'editor'; // 'editor' | 'logs' | 'services'
  let activeFileTab = 'compose';
  let hideSecrets = true;
  let editorBg = (() => {
    try {
      const v = localStorage.getItem('dockage.stackEditorBg');
      return STACK_EDITOR_BGS.some(([k]) => k === v) ? v : 'neutre';
    } catch { return 'neutre'; }
  })();
  let sidebarOpen = (() => {
    try { const v = localStorage.getItem('dockage.stackSidebar'); return v === null ? true : v === '1'; } catch { return true; }
  })();
  let disposed = false;
  let saveRef = null;
  let dirtyFiles = new Set();

  const onKeyDown = e => {
    if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 's') {
      if (document.querySelector('.modal')) return;
      if (activeView === 'editor' && saveRef) {
        e.preventDefault();
        saveRef(false);
      }
    }
  };
  document.addEventListener('keydown', onKeyDown);

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(jobTimer);
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('hashchange', onHash);
    document.querySelector('.ctxmenu.stack-menu')?.remove();
    try { activeEditor?.destroy(); } catch {}
    activeEditor = null;
    try { stopLogs?.(); } catch {}
    stopLogs = null;
  };
  const onHash = () => cleanup();
  window.addEventListener('hashchange', onHash);
  S.pageCleanup = cleanup;

  const load = async () => {
    try {
      stackData = await api('GET', `/api/stacks/${encodeURIComponent(project)}`);
      if (!disposed) {
        if (!stackData.hasFile || stackData.self) activeView = 'services';
        draw();
      }
    } catch (e) {
      if (!disposed) {
        fill(wrap,
          pageHead(project, '', h('a.btn', { href: '#/stacks' }, '← Retour aux stacks')),
          h('div.glass.empty', icon('alert', 'big'), h('h3', 'Stack introuvable'), h('p', e.message)));
      }
    }
  };

  const opBox = h('div#stack-op-box');
  const pollJob = jobId => {
    clearTimeout(jobTimer);
    const tick = async () => {
      if (disposed) return;
      try {
        const j = await api('GET', `/api/stacks/${encodeURIComponent(project)}/jobs/${encodeURIComponent(jobId)}`);
        const cls = j.state === 'ok' ? 'ok' : j.state === 'err' ? 'err' : 'update';
        const lbl = j.state === 'ok' ? 'Terminé' : j.state === 'err' ? 'Échec' : 'En cours…';
        fill(opBox, h('div.sed-op.glass',
          h('div.sed-op-head',
            h('span.dot.' + (j.state === 'ok' ? 'running' : j.state === 'err' ? 'exited' : 'restarting')),
            h('b', `Compose ${j.op}`),
            h('span.chip.' + cls, lbl),
            h('span.spacer'),
            j.state !== 'running' ? h('button.ib', { type: 'button', title: 'Fermer', onclick: () => clear(opBox) }, icon('x')) : null),
          h('pre.sed-op-pre.mono', (j.lines || []).map(x => x.l).join('\n') || 'Démarrage…')));
        if (j.state === 'running') jobTimer = setTimeout(tick, 700);
        else {
          toast(`Stack ${project} : ${j.op} ${j.state === 'ok' ? 'réussi' : 'échoué'}`, j.state === 'ok' ? 'ok' : 'err');
          await refreshOverview(true);
          load();
        }
      } catch {}
    };
    tick();
  };

  const runAction = async (op, opts = {}) => {
    if (op === 'down') {
      const choice = await confirmStackDown(project);
      if (!choice) return;
      opts = choice;
    }
    try {
      const r = await api('POST', `/api/stacks/${encodeURIComponent(project)}/action`, { action: op, ...opts });
      if (r?.jobId) pollJob(r.jobId);
    } catch (e) {
      toast(e.message, 'err', 8000);
    }
  };

  const openActionsMenu = (anchor, s) => {
    const existing = document.querySelector('.ctxmenu.stack-menu');
    document.querySelector('.ctxmenu')?.remove();
    if (existing) {
      anchor.setAttribute('aria-expanded', 'false');
      return;
    }
    const item = (ic, text, cls, op) => h('button.ctxitem' + (cls || ''), {
      type: 'button',
      onclick: () => { detach(); menu.remove(); anchor.setAttribute('aria-expanded', 'false'); runAction(op); },
    }, icon(ic), text);
    const menu = h('div.ctxmenu.stack-menu.glass',
      !s.hasFile ? item('play', 'Démarrer', '', 'up') : null,
      s.hasFile ? item('arrow-down', 'Pull des images', '', 'pull') : null,
      s.hasFile ? item('update', 'Update (pull + up)', '', 'update') : null,
      item('restart', 'Redémarrer (Restart)', '', 'restart'),
      item('stop', 'Arrêter (Stop)', '', 'stop'),
      s.hasFile ? item('x', 'Down (retirer la stack)', '.danger', 'down') : null);
    document.body.append(menu);
    anchor.setAttribute('aria-expanded', 'true');
    const r = anchor.getBoundingClientRect();
    menu.style.top = Math.min(window.innerHeight - menu.offsetHeight - 10, r.bottom + 6) + 'px';
    menu.style.left = Math.max(10, Math.min(window.innerWidth - menu.offsetWidth - 10, r.right - menu.offsetWidth)) + 'px';
    const detach = () => { document.removeEventListener('click', close); document.removeEventListener('keydown', onEsc); };
    const close = ev => { if (!menu.isConnected) { detach(); return; } if (!menu.contains(ev.target)) { menu.remove(); anchor.setAttribute('aria-expanded', 'false'); detach(); } };
    const onEsc = ev => { if (ev.key === 'Escape') { menu.remove(); anchor.setAttribute('aria-expanded', 'false'); detach(); } };
    setTimeout(() => { document.addEventListener('click', close); document.addEventListener('keydown', onEsc); }, 0);
  };

  const draw = () => {
    try { activeEditor?.destroy(); } catch {}
    activeEditor = null;
    try { stopLogs?.(); } catch {}
    stopLogs = null;
    saveRef = null;
    dirtyFiles = new Set();

    const s = stackData;
    const [statusLbl, statusCls] = STACK_STATUS_FR[s.status] || [s.status, ''];
    const canAct = !s.self && !s.readOnly;
    const canEdit = canAct && s.hasFile && s.writable;
    const hostLabel = s.nodeName || (s.nodeId === 'local' ? (S.localName || 'Local') : (S.localName || 'Local'));
    const stackPath = s.dir || s.workingDir || 'Dossier compose introuvable';
    const statusDotState = s.status === 'running' ? 'running' : s.status === 'partial' ? 'restarting' : s.status === 'stopped' ? 'exited' : 'paused';

    // Prépare les fichiers éditables
    const fileDefs = [];
    if (s.hasFile && !s.self) {
      if (s.files?.compose) fileDefs.push({ key: 'compose', name: s.files.compose.name, mode: 'yaml', content: s.files.compose.content ?? '', writable: s.files.compose.writable });
      for (const ef of s.files?.envs || []) {
        fileDefs.push({ key: ef.name, name: ef.name, mode: 'env', content: ef.content ?? '', writable: ef.writable });
      }
      if (!fileDefs.some(f => f.name === '.env') && s.writable && !s.readOnly) {
        fileDefs.push({ key: '.env', name: '.env', mode: 'env', content: '', writable: true, isNew: true });
      }
    }
    const originals = Object.fromEntries(fileDefs.map(f => [f.key, f.content]));
    const drafts = Object.fromEntries(fileDefs.map(f => [f.key, f.content]));

    // Éléments d'état dynamiques dans l'en-tête
    const dirtyBadge = h('span.sed-dirty', { hidden: true }, h('span.sed-dirty-dot'), 'Modifications non enregistrées');
    const saveDeployBtn = canEdit
      ? h('button.btn.sm.primary', { type: 'button', onclick: () => saveRef?.(true) }, icon('play'), 'Sauvegarder & Redéployer')
      : canAct
        ? h('button.btn.sm.primary', { type: 'button', onclick: () => runAction('up') }, icon('play'), 'Up / Deploy')
        : null;
    const saveBtn = canEdit
      ? h('button.btn.sm', { type: 'button', disabled: true, title: 'Enregistrer (Ctrl+S)', onclick: () => saveRef?.(false) }, icon('check'), 'Sauvegarder')
      : null;
    const moreBtn = canAct
      ? h('button.btn.sm', { type: 'button', title: 'Actions sur la stack', onclick: e => { e.stopPropagation(); openActionsMenu(e.currentTarget, s); } }, icon('menu'), 'Actions')
      : null;

    const header = h('header.sed-header.glass',
      h('div.sed-head-left',
        h('a.ib.sed-back', { href: '#/stacks', title: 'Retour aux stacks', 'aria-label': 'Retour aux stacks' }, icon('x')),
        h('div.sed-title-wrap',
          h('div.sed-title-row',
            h('h1', s.project),
            h('span.chip.' + statusCls, h('span.dot.' + statusDotState, { style: 'width:7px;height:7px' }), statusLbl),
            s.self ? h('span.chip.auto', icon('lock'), 'Protégée') : null,
            s.hasFile && !s.writable && !s.self ? h('span.chip.warn', icon('lock'), 'Lecture seule') : null,
            dirtyBadge),
          h('div.sed-meta-row',
            h('span.sed-host', icon('server'), hostLabel),
            h('span.sed-sep', '·'),
            h('span.sed-path.mono', { title: stackPath }, stackPath),
            s.dir || s.workingDir ? h('button.sed-copy', {
              type: 'button',
              title: 'Copier le chemin',
              'aria-label': 'Copier le chemin',
              onclick: async () => {
                try { await navigator.clipboard.writeText(stackPath); toast('Chemin copié', 'ok'); }
                catch { toast('Copie impossible', 'err'); }
              },
            }, icon('logs')) : null))),
      h('div.sed-head-acts', saveBtn, saveDeployBtn, moreBtn));

    // Barre latérale repliable des services (contexte persistant sur desktop)
    const sidebar = h('aside.sed-sidebar.glass', { hidden: !sidebarOpen },
      h('div.sed-side-head',
        h('span', `Services (${s.totalCount})`),
        h('button.ib', { type: 'button', title: 'Replier le panneau', onclick: () => toggleSidebar() }, icon('x'))),
      s.containers.length
        ? h('div.sed-side-list', s.containers.map(c =>
            h('div.sed-svc', { onclick: () => openDrawer(c.id, 'apercu', s.nodeId), title: `Ouvrir ${c.name}` },
              h('div.sed-svc-top',
                dotOf(c),
                h('b', c.service || c.name),
                h('span.spacer'),
                h('div.sed-svc-acts',
                  h('button.ib', { title: 'Journaux', onclick: e => { e.stopPropagation(); openDrawer(c.id, 'logs', s.nodeId); } }, icon('logs')),
                  c.state === 'running' && !c.self && !s.readOnly ? h('button.ib', { title: 'Console', onclick: e => { e.stopPropagation(); openDrawer(c.id, 'console', s.nodeId); } }, icon('terminal')) : null)),
              h('div.sed-svc-img.mono', { title: c.image }, c.image),
              c.ports?.length ? h('div.sed-svc-ports', c.ports.slice(0, 3).map(p => h('span.chip.mono', `${p.public}→${p.private}`))) : null)))
        : h('div.sed-side-empty', icon('box'), h('span', 'Aucun conteneur créé')));

    const toggleSidebar = () => {
      sidebarOpen = !sidebarOpen;
      try { localStorage.setItem('dockage.stackSidebar', sidebarOpen ? '1' : '0'); } catch {}
      sidebar.hidden = !sidebarOpen;
      paintToolbar();
    };

    const workspace = h('div.sed-workspace');
    const mainPane = h('div.sed-main.glass');
    const toolbar = h('div.sed-toolbar');
    const bodyPane = h('div.sed-body');
    const statusBar = h('div.sed-statusbar');
    mainPane.append(toolbar, bodyPane, statusBar);
    workspace.append(mainPane, sidebar);

    let syncingEditor = false;
    let yamlValidation = { ok: true, services: s.services || [] };

    const updateDirtyState = () => {
      dirtyFiles = new Set();
      for (const f of fileDefs) {
        if ((drafts[f.key] ?? '') !== (originals[f.key] ?? '')) dirtyFiles.add(f.key);
      }
      const hasDirty = dirtyFiles.size > 0;
      dirtyBadge.hidden = !hasDirty;
      if (saveBtn) saveBtn.disabled = !hasDirty || !yamlValidation.ok;
      if (saveDeployBtn && canEdit) saveDeployBtn.disabled = !yamlValidation.ok;
      // Met à jour les pastilles sur les onglets de fichiers
      for (const btn of toolbar.querySelectorAll('[data-fkey]')) {
        const dot = btn.querySelector('.sed-tab-dot');
        if (dot) dot.hidden = !dirtyFiles.has(btn.dataset.fkey);
      }
    };

    const flushActiveDraft = () => {
      const cur = fileDefs.find(f => f.key === activeFileTab);
      if (activeEditor && cur && !(cur.mode === 'env' && hideSecrets)) {
        drafts[cur.key] = activeEditor.getValue();
      }
    };

    const paintStatusBar = () => {
      if (activeView !== 'editor' || !fileDefs.length) {
        statusBar.hidden = true;
        return;
      }
      statusBar.hidden = false;
      const cur = fileDefs.find(f => f.key === activeFileTab) || fileDefs[0];
      const text = drafts[cur.key] ?? '';
      const lines = text ? text.split('\n').length : 0;
      const isMasked = cur.mode === 'env' && hideSecrets;
      const valEl = cur.mode === 'yaml'
        ? (yamlValidation.ok
            ? h('span.sed-st.ok', icon('check'), `YAML valide${yamlValidation.services?.length ? ` · ${yamlValidation.services.length} service${yamlValidation.services.length > 1 ? 's' : ''}` : ''}`)
            : h('span.sed-st.err', icon('alert'), yamlValidation.error))
        : (isMasked
            ? h('span.sed-st.warn', icon('lock'), 'Valeurs sensibles masquées (lecture seule)')
            : h('span.sed-st.ok', icon('check'), 'Édition .env active'));
      fill(statusBar,
        h('span.sed-st-lang.mono', cur.mode === 'yaml' ? 'YAML' : 'ENV'),
        valEl,
        !cur.writable ? h('span.sed-st.warn', icon('lock'), 'Lecture seule') : null,
        h('span.spacer'),
        h('span.sed-st.faint.mono', `${lines} ligne${lines > 1 ? 's' : ''}`),
        h('span.sed-st.faint', 'UTF-8'),
        canEdit ? h('span.sed-st.faint.sed-kbd', 'Ctrl+S') : null);
    };

    const paintToolbar = () => {
      const fileButtons = fileDefs.map(f => {
        const isOn = activeView === 'editor' && f.key === activeFileTab;
        const label = f.isNew && !drafts[f.key] ? '+ .env' : f.name;
        return h('button.sed-tab' + (isOn ? '.on' : ''), {
          type: 'button',
          'data-fkey': f.key,
          onclick: () => {
            if (activeView === 'editor') flushActiveDraft();
            activeFileTab = f.key;
            showView('editor');
          },
        },
          h('span.sed-ftag.' + (f.mode === 'yaml' ? 'yaml' : 'env'), f.mode === 'yaml' ? 'Y' : 'E'),
          h('span.mono', label),
          h('span.sed-tab-dot', { hidden: !dirtyFiles.has(f.key) }));
      });

      const cur = fileDefs.find(f => f.key === activeFileTab);
      const showSecretToggle = activeView === 'editor' && cur && cur.mode === 'env';

      fill(toolbar,
        h('div.sed-tabs',
          ...fileButtons,
          !fileDefs.length ? h('button.sed-tab' + (activeView === 'services' ? '.on' : ''), { type: 'button', onclick: () => showView('services') }, icon('box'), `Services (${s.totalCount})`) : null,
          h('button.sed-tab' + (activeView === 'logs' ? '.on' : ''), { type: 'button', onclick: () => { if (activeView === 'editor') flushActiveDraft(); showView('logs'); } }, icon('logs'), 'Journaux')),
        h('span.spacer'),
        h('div.sed-tool-right',
          showSecretToggle ? h('button.btn.sm' + (hideSecrets ? '.primary' : ''), {
            type: 'button',
            onclick: () => {
              flushActiveDraft();
              hideSecrets = !hideSecrets;
              mountEditor();
            },
          }, icon('lock'), hideSecrets ? 'Afficher les secrets' : 'Masquer les secrets') : null,
          activeView === 'editor' && fileDefs.length ? h('select.input.sed-bg-sel', {
            title: 'Fond de l’éditeur',
            'aria-label': 'Fond de l’éditeur',
            onchange: e => {
              editorBg = e.target.value;
              try { localStorage.setItem('dockage.stackEditorBg', editorBg); } catch {}
              const host = bodyPane.querySelector('.sed-cm-host');
              if (host) host.dataset.editorBg = editorBg;
            },
          }, STACK_EDITOR_BGS.map(([k, lbl]) => h('option', { value: k, selected: k === editorBg }, lbl))) : null,
          h('button.btn.sm.ghost.sed-side-toggle', {
            type: 'button',
            title: sidebarOpen ? 'Masquer les services' : 'Afficher les services',
            onclick: toggleSidebar,
          }, icon('layers'), `${s.totalCount}`)));
    };

    const errBanner = h('div.sed-err', { hidden: true });

    const mountEditor = () => {
      if (s.self) {
        fill(bodyPane, h('div.sed-empty-pane', icon('lock', 'big'), h('h3', 'Stack protégée'),
          h('p', 'Par sécurité, l’édition du fichier compose et du .env de Dockage ou de l’agent est désactivée depuis l’interface web.')));
        paintToolbar();
        paintStatusBar();
        return;
      }
      if (!s.hasFile || !fileDefs.length) {
        fill(bodyPane, h('div.sed-empty-pane', icon('alert', 'big'), h('h3', 'Fichier compose introuvable'),
          h('p', `Le dossier « ${s.workingDir || 'inconnu'} » n’est pas monté dans Dockage ou ne contient aucun fichier compose.`)));
        paintToolbar();
        paintStatusBar();
        return;
      }

      const cur = fileDefs.find(f => f.key === activeFileTab) || fileDefs[0];
      activeFileTab = cur.key;
      const isMasked = cur.mode === 'env' && hideSecrets;
      const textToShow = isMasked ? maskSensitiveEnvText(drafts[cur.key]) : drafts[cur.key];
      const ro = !cur.writable || s.readOnly || isMasked;

      const editorHost = bodyPane.querySelector('.sed-cm-host') || h('div.sed-cm-host', { 'data-editor-bg': editorBg });
      editorHost.dataset.editorBg = editorBg;
      if (!editorHost.isConnected) {
        fill(bodyPane, errBanner, editorHost);
      }

      if (!s.writable && cur.key === 'compose') {
        errBanner.hidden = false;
        errBanner.textContent = 'Dossier ou fichier en lecture seule pour l’utilisateur de Dockage (vérifiez PUID/PGID et le montage :rw).';
      } else {
        errBanner.hidden = true;
        errBanner.textContent = '';
      }

      paintToolbar();
      paintStatusBar();

      loadScriptOnce('/vendor/codemirror.js').then(() => {
        if (disposed || !editorHost.isConnected) return;
        const composeDef = fileDefs.find(f => f.key === 'compose');
        if (composeDef) yamlValidation = window.DockageEditor.validateYaml(drafts.compose);
        if (!activeEditor) {
          clear(editorHost);
          activeEditor = window.DockageEditor.createEditor(editorHost, {
            value: textToShow,
            mode: cur.mode,
            readOnly: ro,
            onChange: val => {
              if (syncingEditor) return;
              const live = fileDefs.find(f => f.key === activeFileTab);
              if (!live || (live.mode === 'env' && hideSecrets)) return;
              drafts[live.key] = val;
              if (live.mode === 'yaml') {
                yamlValidation = window.DockageEditor.validateYaml(val);
              }
              updateDirtyState();
              paintStatusBar();
            },
          });
        } else {
          syncingEditor = true;
          try {
            activeEditor.setMode(cur.mode);
            activeEditor.setReadOnly(ro);
            activeEditor.setValue(textToShow);
          } finally {
            syncingEditor = false;
          }
        }
        updateDirtyState();
        paintStatusBar();
      }).catch(e => {
        errBanner.hidden = false;
        errBanner.textContent = e.message;
      });
    };

    const showView = v => {
      if (v !== 'editor') {
        try { activeEditor?.destroy(); } catch {}
        activeEditor = null;
      }
      if (v !== 'logs') {
        try { stopLogs?.(); } catch {}
        stopLogs = null;
      }
      activeView = v;
      paintToolbar();
      if (v === 'editor') {
        mountEditor();
      } else if (v === 'logs') {
        errBanner.hidden = true;
        clear(bodyPane);
        const logWrap = h('div.sed-log-pane');
        bodyPane.append(logWrap);
        stopLogs = renderStackLogsTab(logWrap, s.project, s.nodeId);
        paintStatusBar();
      } else if (v === 'services') {
        clear(bodyPane);
        if (!s.containers.length) {
          bodyPane.append(h('div.sed-empty-pane', icon('box', 'big'), h('h3', 'Aucun conteneur actif ou créé'), h('p', 'Cliquez sur « Up / Deploy » pour démarrer cette stack.')));
        } else {
          bodyPane.append(h('div.sed-services-list', s.containers.map(c =>
            h('div.crow', { onclick: () => openDrawer(c.id, 'apercu', s.nodeId) },
              h('div.cname', dotOf(c), h('div', h('b', c.name), h('span.img', c.image))),
              h('div.chips', h('span.chip', c.service), ...(c.networks || []).slice(0, 2).map(n => h('span.chip.mono', n))),
              h('div.cactions', h('button.ib', { title: 'Journaux', onclick: e => { e.stopPropagation(); openDrawer(c.id, 'logs', s.nodeId); } }, icon('logs')),
                c.state === 'running' && !c.self && !s.readOnly ? h('button.ib', { title: 'Console', onclick: e => { e.stopPropagation(); openDrawer(c.id, 'console', s.nodeId); } }, icon('terminal')) : null)))));
        }
        paintStatusBar();
      }
    };

    saveRef = async deployAfter => {
      if (!canEdit) return;
      flushActiveDraft();
      const composeDef = fileDefs.find(f => f.key === 'compose');
      if (composeDef && window.DockageEditor) {
        yamlValidation = window.DockageEditor.validateYaml(drafts.compose);
        if (!yamlValidation.ok) {
          errBanner.hidden = false;
          errBanner.textContent = yamlValidation.error;
          paintStatusBar();
          toast(yamlValidation.error, 'err');
          return;
        }
      }
      errBanner.hidden = true;
      const envsPayload = fileDefs
        .filter(f => f.mode === 'env' && (!f.isNew || drafts[f.key].length > 0))
        .map(f => ({ name: f.name, content: drafts[f.key] }));
      const targetBtn = deployAfter ? saveDeployBtn : saveBtn;
      await busy(targetBtn, async () => {
        try {
          const updated = await api('PUT', `/api/stacks/${encodeURIComponent(s.project)}/files`, {
            composeFile: composeDef?.name,
            composeContent: drafts.compose,
            envs: envsPayload,
          });
          stackData = updated;
          for (const f of fileDefs) originals[f.key] = drafts[f.key];
          updateDirtyState();
          paintStatusBar();
          toast(deployAfter ? 'Fichiers sauvegardés — redéploiement lancé…' : 'Fichiers enregistrés (droits préservés)', 'ok');
          const targetProject = updated?.project || s.project;
          if (deployAfter) {
            const r = await api('POST', `/api/stacks/${encodeURIComponent(targetProject)}/action`, { action: 'up' });
            if (targetProject !== s.project) {
              location.hash = `#/stacks/${encodeURIComponent(targetProject)}`;
              return;
            }
            if (r?.jobId) pollJob(r.jobId);
          } else if (targetProject !== s.project) {
            location.hash = `#/stacks/${encodeURIComponent(targetProject)}`;
          }
        } catch (e) {
          errBanner.hidden = false;
          errBanner.textContent = e.message;
          toast(e.message, 'err', 8000);
        }
      });
    };

    fill(wrap, header, opBox, workspace);
    if (s.activeJob?.id && s.activeJob.state === 'running') pollJob(s.activeJob.id);
    showView(activeView);
  };

  load();
}

function renderStackLogsTab(container, project, nodeId) {
  const out = h('div.logs');
  let follow = true, filter = '', count = 0, es = null, tail = 200;
  const MAX = 4000;
  const SVC_COLORS = ['var(--svc-c0)', 'var(--svc-c1)', 'var(--svc-c2)', 'var(--svc-c3)', 'var(--svc-c4)', 'var(--svc-c5)'];
  const svcMap = new Map();
  const svcColor = svc => {
    if (!svcMap.has(svc)) svcMap.set(svc, SVC_COLORS[svcMap.size % SVC_COLORS.length]);
    return svcMap.get(svc);
  };
  const followBtn = h('button.btn.sm', { type: 'button', onclick: () => { follow = !follow; paint(); if (follow) out.scrollTop = out.scrollHeight; } });
  const paint = () => fill(followBtn, icon(follow ? 'pause' : 'arrow-down'), follow ? 'Suivi auto' : 'Reprendre');
  paint();
  const input = h('input.input', { placeholder: 'Filtrer par service ou texte…', oninput: e => {
    filter = e.target.value.toLowerCase();
    for (const ln of out.querySelectorAll('.ln')) ln.hidden = !!filter && !ln.dataset.t.includes(filter);
  } });
  const tailSel = h('select.input', { style: 'width:auto', onchange: e => {
    tail = Number(e.target.value) || 200;
    es?.close(); clear(out); count = 0; open();
  } }, [100, 200, 500, 1000].map(n => h('option', { value: String(n), selected: n === 200 }, `${n} lignes`)));

  container.append(h('div.card.glass', h('div.logbar', h('div.search', icon('search'), input), tailSel, followBtn), out));

  const open = () => {
    es = new EventSource(nodeUrl(`/api/stacks/${encodeURIComponent(project)}/logs?tail=${tail}&passive=1`, nodeId));
    es.onmessage = e => {
      let d; try { d = JSON.parse(e.data); } catch { return; }
      const svc = d.svc || '';
      const ln = h('div.ln' + (d.s === 2 ? '.e' : ''),
        d.t ? h('time', timeOnly(d.t)) : null,
        svc ? h('span.svc-tag.mono', { style: `color:${svcColor(svc)}` }, svc) : null,
        h('span', d.l));
      ln.dataset.t = `${svc} ${d.l}`.toLowerCase();
      if (filter && !ln.dataset.t.includes(filter)) ln.hidden = true;
      out.append(ln);
      if (++count > MAX) out.querySelector('.ln')?.remove();
      if (follow) out.scrollTop = out.scrollHeight;
    };
    es.addEventListener('end', () => { out.append(h('div.note', '— fin des journaux —')); es.close(); });
    es.onerror = () => {
      es.close();
      out.append(h('div.note', '— connexion aux journaux interrompue — ', h('a', { href: '#', onclick: e => { e.preventDefault(); open(); } }, 'Recharger')));
    };
  };
  open();
  return () => es?.close();
}

function confirmStackDown(project) {
  return new Promise(resolve => {
    const orphans = h('input', { type: 'checkbox', checked: true });
    const vols = h('input', { type: 'checkbox', checked: false });
    const finish = val => { m.remove(); document.removeEventListener('keydown', key); resolve(val); };
    const key = e => { if (e.key === 'Escape') finish(null); };
    const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) finish(null); } },
      h('div.box.glass', { style: 'width:min(480px,100%)' },
        h('h3', `Arrêter et retirer la stack « ${project} » ?`),
        h('p', { style: 'margin-bottom:14px' }, 'Les conteneurs et réseaux créés par ce fichier compose seront supprimés.'),
        h('label.switch', { style: 'margin-bottom:10px' }, orphans, h('span.t'), 'Retirer les conteneurs orphelins (--remove-orphans)'),
        h('label.switch', { style: 'margin-bottom:6px' }, vols, h('span.t'), h('span', 'Supprimer définitivement les volumes (-v) ', h('b.danger-txt', '(irréversible)'))),
        h('div.acts',
          h('button.btn.ghost', { type: 'button', onclick: () => finish(null) }, 'Annuler'),
          h('button.btn.danger', { type: 'button', onclick: () => finish({ removeOrphans: orphans.checked, removeVolumes: vols.checked }) }, 'Down'))));
    document.addEventListener('keydown', key);
    document.body.append(m);
  });
}

async function openTemplatesModal() {
  const listBox = h('div.tplgrid', h('div.skel', { style: 'height:80px' }));
  const close = () => { m.remove(); document.removeEventListener('keydown', onEsc); };
  const onEsc = e => { if (e.key === 'Escape') close(); };
  const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) close(); } },
    h('div.box.glass', { style: 'width:min(760px,100%)' },
      h('h3', icon('sparkles'), ' Modèles de stacks Compose'),
      h('p.muted', { style: 'margin-bottom:14px' }, 'Choisissez un modèle prêt à l’emploi : vous pourrez le personnaliser avant de le déployer.'),
      listBox,
      h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Fermer'))));
  document.addEventListener('keydown', onEsc);
  document.body.append(m);
  try {
    const r = await api('GET', '/api/stacks/templates');
    const tpls = r?.templates || [];
    fill(listBox, tpls.map(t => h('button.tplcard', {
      type: 'button',
      onclick: () => { close(); openCreateStackModal({ project: t.project, compose: t.compose, env: t.env }); },
    },
      h('div.tpl-top', h('b', t.name), h('span.tag', t.category)),
      h('span.faint', t.desc))));
  } catch (e) { fill(listBox, h('p.error', e.message)); }
}

function openGitImportModal() {
  const urlIn = h('input.input.mono', { placeholder: 'https://github.com/utilisateur/depot (ou URL raw HTTPS)', required: true });
  const brIn = h('input.input.mono', { value: 'main', placeholder: 'main' });
  const fileIn = h('input.input.mono', { value: 'docker-compose.yml', placeholder: 'docker-compose.yml' });
  const err = h('p.error');
  const goBtn = h('button.btn.primary', { type: 'submit' }, icon('git'), 'Importer');
  const close = () => { m.remove(); document.removeEventListener('keydown', onEsc); };
  const onEsc = e => { if (e.key === 'Escape') close(); };
  const submit = async e => {
    e.preventDefault(); err.textContent = '';
    await busy(goBtn, async () => {
      try {
        const r = await api('POST', '/api/stacks/git-fetch', {
          repoUrl: urlIn.value.trim(),
          branch: brIn.value.trim() || 'main',
          composePath: fileIn.value.trim() || 'docker-compose.yml',
        });
        close();
        openCreateStackModal({ project: r.project, compose: r.compose, env: r.env || '' });
      } catch (x) { err.textContent = x.message; }
    });
  };
  const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) close(); } },
    h('form.box.glass', { style: 'width:min(560px,100%)', onsubmit: submit },
      h('h3', icon('git'), ' Importer une stack depuis Git'),
      h('p.muted', { style: 'margin-bottom:14px' }, 'Récupère le fichier Compose depuis GitHub, GitLab ou une URL HTTPS directe pour le pré-remplir dans l’éditeur.'),
      h('div.field', h('label', 'URL du dépôt ou du fichier HTTPS'), urlIn),
      h('div.row', { style: 'gap:10px;flex-wrap:wrap' },
        h('div.field', { style: 'flex:1;min-width:120px' }, h('label', 'Branche'), brIn),
        h('div.field', { style: 'flex:1.6;min-width:180px' }, h('label', 'Chemin du fichier Compose'), fileIn)),
      err,
      h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler'), goBtn)));
  document.addEventListener('keydown', onEsc);
  document.body.append(m);
  urlIn.focus();
}

async function openCreateStackModal(preset = null) {
  const nameInp = h('input.input', { placeholder: 'ex: mon-service', value: preset?.project || '' });
  const rootSel = h('select.input');
  const nodeOptions = [
    { id: 'local', name: S.localName || 'Local' },
    ...S.agents.filter(a => a.online && !a.readOnly).map(a => ({ id: a.id, name: a.name })),
  ];
  const initialNode = S.node !== 'all' && nodeOptions.some(n => n.id === S.node) ? S.node : 'local';
  const nodeSel = h('select.input', { onchange: () => syncNodeDirs(nodeSel.value) },
    nodeOptions.map(n => h('option', { value: n.id, selected: n.id === initialNode }, n.name)));
  const envInp = h('textarea.input.mono', { rows: 3, placeholder: 'TZ=Europe/Paris\n# Variables d’environnement optionnelles', value: preset?.env || '' });
  const editorHost = h('div.editor-host', { style: 'height:240px' });
  const errEl = h('p.error');
  const createBtn = h('button.btn', { type: 'button', onclick: () => submit(false) }, 'Créer');
  const deployBtn = h('button.btn.primary', { type: 'button', onclick: () => submit(true) }, 'Créer & Déployer');
  let ed = null, closed = false, dirSeq = 0;

  async function syncNodeDirs(targetNode) {
    const seq = ++dirSeq;
    errEl.textContent = '';
    createBtn.disabled = true;
    deployBtn.disabled = true;
    fill(rootSel, h('option', { value: '' }, 'Chargement…'));
    try {
      const data = (targetNode === S.node && S.node !== 'all' && Array.isArray(LAST_STACKS.dirs))
        ? LAST_STACKS
        : await api('GET', '/api/stacks', undefined, { node: targetNode });
      if (closed || seq !== dirSeq) return;
      const dirs = Array.isArray(data?.dirs) ? data.dirs : [];
      if (!dirs.length) {
        fill(rootSel, h('option', { value: '' }, 'Aucun STACKS_DIRS configuré'));
        errEl.textContent = targetNode === 'local'
          ? 'Aucun STACKS_DIRS configuré sur le serveur local (Paramètres › Mises à jour ou .env).'
          : 'Aucun STACKS_DIRS configuré sur cet agent distant (ajoutez STACKS_DIRS dans son docker-compose.yml).';
        return;
      }
      fill(rootSel, dirs.map(d => h('option', { value: d }, d)));
      createBtn.disabled = false;
      deployBtn.disabled = false;
    } catch (e) {
      if (closed || seq !== dirSeq) return;
      fill(rootSel, h('option', { value: '' }, 'Indisponible'));
      errEl.textContent = e.message;
    }
  }

  const sample = `services:\n  app:\n    image: nginx:alpine\n    restart: unless-stopped\n    ports:\n      - "8080:80"\n`;
  const close = () => { closed = true; document.removeEventListener('keydown', onEsc); try { ed?.destroy(); } catch {} m.remove(); };
  const onEsc = e => { if (e.key === 'Escape') close(); };
  const submit = async deploy => {
    errEl.textContent = '';
    if (!rootSel.value) { errEl.textContent = 'Choisissez un serveur disposant d’un dossier STACKS_DIRS.'; return; }
    const yamlText = ed ? ed.getValue() : sample;
    if (window.DockageEditor) {
      const v = window.DockageEditor.validateYaml(yamlText);
      if (!v.ok) { errEl.textContent = v.error; return; }
    }
    try {
      const targetNode = nodeSel.value;
      const r = await api('POST', '/api/stacks', {
        name: nameInp.value.trim(),
        rootDir: rootSel.value,
        composeContent: yamlText,
        envContent: envInp.value,
        deploy,
      }, { node: targetNode });
      toast(`Stack « ${r.stack.project} » créée`, 'ok');
      close();
      if (S.node !== targetNode) {
        S.node = targetNode;
        try { sessionStorage.setItem('dockage.node', targetNode); } catch {}
        S.overview = null; S.stats = {}; S.jobs = [];
        refreshOverview();
      }
      location.hash = `#/stacks/${encodeURIComponent(r.stack.project)}`;
    } catch (e) {
      errEl.textContent = e.message;
    }
  };

  const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) close(); } },
    h('div.box.glass', { style: 'width:min(720px,100%)' },
      h('h3', 'Nouvelle stack Compose'),
      h('div.row', { style: 'gap:10px;flex-wrap:wrap;margin-bottom:10px' },
        h('div.field', { style: 'flex:1;min-width:140px;margin:0' }, h('label', 'Serveur'), nodeSel),
        h('div.field', { style: 'flex:1;min-width:160px;margin:0' }, h('label', 'Nom de la stack'), nameInp),
        h('div.field', { style: 'flex:1.4;min-width:180px;margin:0' }, h('label', 'Dossier racine'), rootSel)),
      h('div.field', h('label', 'compose.yaml'), editorHost),
      h('div.field', h('label', '.env (optionnel)'), envInp),
      errEl,
      h('div.acts',
        h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler'),
        createBtn,
        deployBtn)));

  document.addEventListener('keydown', onEsc);
  document.body.append(m);
  syncNodeDirs(initialNode);
  loadScriptOnce('/vendor/codemirror.js').then(() => {
    if (!closed && editorHost.isConnected) {
      ed = window.DockageEditor.createEditor(editorHost, { value: preset?.compose || sample, mode: 'yaml' });
    }
  }).catch(e => { if (!closed) errEl.textContent = e.message; });
}

/* Assistant d'audit & de protection des secrets dans les fichiers Compose */
async function openSecretsAuditModal(initialProject = null) {
  const body = h('div', h('div.skel', { style: 'height:110px' }));
  const close = () => { m.remove(); document.removeEventListener('keydown', onEsc); };
  const onEsc = e => { if (e.key === 'Escape') close(); };
  const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) close(); } },
    h('div.box.glass', { style: 'width:min(820px,100%);max-height:88vh;overflow:auto' },
      h('h3', { style: 'display:flex;align-items:center;gap:8px' }, icon('shield'), 'Assistant Secrets · Protection des mots de passe'),
      h('p.muted', { style: 'margin-bottom:14px;font-size:12.5px' },
        'Analyse vos fichiers docker-compose.yml (local et agents distants) pour repérer les mots de passe ou jetons écrits en clair et les déplacer proprement sans casser vos applications.'),
      body,
      h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Fermer'))));
  document.addEventListener('keydown', onEsc);
  document.body.append(m);

  let auditData = null;

  const loadAudit = async () => {
    fill(body, h('div.skel', { style: 'height:110px' }));
    try {
      auditData = await api('GET', '/api/stacks/secrets-audit');
      if (initialProject) {
        const match = (auditData.stacks || []).find(s => s.project === initialProject);
        if (match) { renderStackWizard(match); return; }
      }
      renderOverview();
    } catch (e) {
      fill(body, h('p.error', e.message));
    }
  };

  const renderOverview = () => {
    const stacks = auditData?.stacks || [];
    const total = auditData?.totalExposed || 0;
    const exposedStacks = stacks.filter(s => s.exposedCount > 0);
    const backedUp = stacks.filter(s => s.hasBackup);

    const banner = total > 0
      ? h('div.sec-banner.warn', icon('shield'),
          h('div',
            h('b', `${total} secret${total > 1 ? 's' : ''} en clair détecté${total > 1 ? 's' : ''}`),
            ` sur ${exposedStacks.length} stack${exposedStacks.length > 1 ? 's' : ''}. Sélectionnez une stack pour la sécuriser.`))
      : h('div.sec-banner.ok', icon('shield'),
          h('div', h('b', 'Tout est propre ! '), 'Aucun mot de passe ni jeton en clair détecté dans vos fichiers Compose.'));

    const listEl = stacks.length === 0
      ? h('p.muted', { style: 'text-align:center;padding:18px 0;font-size:13px' }, 'Aucune stack configurée dans STACKS_DIRS sur ce périmètre.')
      : h('div', { style: 'display:grid;gap:8px' }, stacks.map(s => {
          const hasExp = s.exposedCount > 0;
          const sNode = s.nodeId || S.node || 'local';
          return h('div.glass', {
            style: `padding:12px 14px;border-radius:var(--r2);display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;border:1px solid ${hasExp ? 'rgba(251,191,36,.35)' : 'rgba(var(--fg-rgb),.08)'}`,
          },
            h('div', { style: 'min-width:0' },
              h('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' },
                h('b', s.project),
                S.node === 'all' && s.nodeName ? h('span.chip.srvtag', s.nodeName) : null,
                hasExp
                  ? h('span.tag.warn', `${s.exposedCount} secret${s.exposedCount > 1 ? 's' : ''} en clair`)
                  : h('span.tag.ok', 'Propre'),
                s.readOnly ? h('span.tag', 'Lecture seule') : null,
                s.hasBackup ? h('span.tag', 'Sauvegarde dispo') : null),
              h('div.faint.mono', { style: 'font-size:11px;margin-top:2px' }, `${s.dir}/${s.composeFile}`)),
            h('div', { style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap' },
              s.hasBackup && !s.readOnly ? h('button.btn.ghost', {
                type: 'button',
                onclick: async e => {
                  await busy(e.currentTarget, async () => {
                    await api('POST', `/api/stacks/${encodeURIComponent(s.project)}/secrets/restore`, {}, { node: sNode });
                    toast(`Sauvegarde restaurée pour « ${s.project} »`, 'ok');
                    await loadAudit();
                  });
                },
              }, 'Restaurer') : null,
              hasExp && !s.readOnly ? h('button.btn.primary', {
                type: 'button',
                onclick: () => renderStackWizard(s),
              }, 'Sécuriser →') : null));
        }));

    fill(body, banner, listEl, backedUp.length ? h('p.faint', { style: 'font-size:11.5px;margin-top:10px' }, 'Une sauvegarde automatique (.bak) est conservée dans le dossier de chaque stack migrée.') : null);
  };

  const renderStackWizard = st => {
    const selected = new Set((st.findings || []).map(f => f.id));
    const anyDockerSecretCompat = (st.findings || []).some(f => f.supportsDockerSecret);
    let mode = 'env';
    const previewBox = h('div');
    const errBox = h('p.error', { style: 'margin:8px 0 0' });

    const modeRadios = h('div.sec-modes');
    const renderModeCards = () => {
      fill(modeRadios,
        h('button.sec-mode' + (mode === 'env' ? '.on' : ''), {
          type: 'button',
          onclick: () => { mode = 'env'; renderModeCards(); clear(previewBox); },
        },
          h('div.sec-mode-head',
            h('span.sec-mode-title', h('span.sec-mode-radio'), 'Fichier .env protégé'),
            h('span.tag.ok', 'Recommandé')),
          h('div.sec-mode-desc',
            'Déplace les mots de passe dans un fichier .env (droits 600) et met ${VAR} dans le compose. Compatible avec 100 % des apps, sans risque.')),
        h('button.sec-mode' + (mode === 'docker_secret' ? '.on' : ''), {
          type: 'button',
          disabled: !anyDockerSecretCompat,
          onclick: () => { if (!anyDockerSecretCompat) return; mode = 'docker_secret'; renderModeCards(); clear(previewBox); },
        },
          h('div.sec-mode-head',
            h('span.sec-mode-title', h('span.sec-mode-radio'), 'Docker Secrets natifs'),
            h('span.tag' + (anyDockerSecretCompat ? '.ok' : ''), anyDockerSecretCompat ? 'Compatible' : 'Indisponible')),
          h('div.sec-mode-desc', anyDockerSecretCompat
            ? 'Stocke les secrets compatibles dans ./secrets/ (masqués même dans docker inspect) et utilise .env pour les autres.'
            : 'Non géré par les images de cette stack. Utilisez le fichier .env protégé ci-contre.')));
    };
    renderModeCards();

    const findingsList = h('div.sec-list', (st.findings || []).map(f => {
      const chk = h('input', {
        type: 'checkbox',
        checked: true,
        onchange: () => {
          if (chk.checked) selected.add(f.id); else selected.delete(f.id);
          clear(previewBox);
        },
      });
      return h('label.sec-row',
        h('div.sec-row-l',
          chk,
          h('div', { style: 'min-width:0' },
            h('div.sec-row-meta',
              h('span.tag', f.service),
              h('b.mono', f.key),
              f.supportsDockerSecret ? h('span.tag.ok', 'Docker Secret') : null),
            h('div.sec-row-sub',
              h('span.sec-mask', f.masked),
              h('span', '→'),
              h('span', `\${${f.suggestedEnvKey}}`)))),
        h('span.faint', { style: 'font-size:11px;flex:none' }, `${f.length} car.`));
    }));

    const stNode = st.nodeId || S.node || 'local';
    const doPreview = async btn => {
      errBox.textContent = '';
      if (!selected.size) { errBox.textContent = 'Sélectionnez au moins un secret.'; return; }
      await busy(btn, async () => {
        try {
          const r = await api('POST', `/api/stacks/${encodeURIComponent(st.project)}/secrets/preview`, {
            ids: Array.from(selected),
            mode,
          }, { node: stNode });
          fill(previewBox,
            h('div', { style: 'margin:12px 0' },
              h('div.faint', { style: 'font-size:12px' },
                h('b', { style: 'color:var(--fg)' }, 'Résumé : '),
                r.envCount ? `${r.envCount} variable(s) dans .env (${r.envKeys.join(', ')})` : '',
                r.envCount && r.dockerSecretCount ? ' · ' : '',
                r.dockerSecretCount ? `${r.dockerSecretCount} fichier(s) dans ./secrets/ (${r.secretNames.join(', ')})` : ''),
              h('div.sec-diff',
                h('div.sec-diff-pane',
                  h('div.sec-diff-head', 'Avant (valeurs masquées)'),
                  h('pre.mono', r.maskedBefore)),
                h('div.sec-diff-pane',
                  h('div.sec-diff-head.ok', 'Après (propre, sans secret en clair)'),
                  h('pre.mono', r.maskedAfter)))));
        } catch (e) { errBox.textContent = e.message; }
      });
    };

    const doApply = async (btn, redeploy) => {
      errBox.textContent = '';
      if (!selected.size) { errBox.textContent = 'Sélectionnez au moins un secret.'; return; }
      await busy(btn, async () => {
        try {
          const r = await api('POST', `/api/stacks/${encodeURIComponent(st.project)}/secrets/apply`, {
            ids: Array.from(selected),
            mode,
            redeploy,
          }, { node: stNode });
          toast(`${r.migratedCount} secret(s) sécurisé(s) sur « ${st.project} »${redeploy ? ' · Redéploiement lancé' : ' (sauvegarde .bak créée)'}`, 'ok');
          await loadAudit();
          if (typeof loadStacksList === 'function') loadStacksList();
        } catch (e) { errBox.textContent = e.message; }
      });
    };

    fill(body,
      h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap' },
        h('button.btn.ghost', { type: 'button', onclick: renderOverview }, '← Retour à la liste'),
        h('span.mono.faint', { style: 'font-size:12px' }, `${st.project} · ${st.dir}/${st.composeFile}`)),
      h('div.sec-section-title', '1. Méthode de protection'),
      modeRadios,
      h('div.sec-section-title', `2. Secrets détectés (${st.findings.length})`),
      findingsList,
      previewBox,
      errBox,
      h('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;margin-top:12px' },
        h('button.btn', { type: 'button', onclick: e => doPreview(e.currentTarget) }, 'Prévisualiser Avant / Après'),
        h('button.btn', { type: 'button', onclick: e => doApply(e.currentTarget, false) }, 'Enregistrer (sans couper l’app)'),
        h('button.btn.primary', { type: 'button', onclick: e => doApply(e.currentTarget, true) }, 'Enregistrer & redéployer')));
  };

  await loadAudit();
}

function openDockerRunModal() {
  const ta = h('textarea.input.mono', {
    rows: 6,
    placeholder: 'docker run -d --name nginx -p 8080:80 -v /data:/usr/share/nginx/html --restart unless-stopped nginx:latest',
  });
  const close = () => ov.remove();
  const convert = async () => {
    const cmd = ta.value.trim();
    if (!cmd) { toast('Collez une commande docker run.', 'err'); return; }
    await busy(goBtn, async () => {
      try {
        const r = await api('POST', '/api/stacks/from-run', { command: cmd });
        close();
        openCreateStackModal({ project: r.project, compose: r.yaml });
      } catch (e) { toast(e.message, 'err'); }
    });
  };
  const goBtn = h('button.btn.primary', { type: 'button', onclick: convert }, icon('sparkles'), 'Convertir en Compose');
  const ov = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === ov) close(); } },
    h('div.box.glass', { style: 'width:min(600px,100%)' },
      h('h3', 'Convertir docker run → Compose'),
      h('p.faint', 'Collez une commande docker run pour générer automatiquement un docker-compose.yml prêt à déployer.'),
      h('div.field', h('label', 'Commande docker run'), ta),
      h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler'), goBtn)));
  document.body.append(ov);
  ta.focus();
}

async function openGitSyncModal() {
  const body = h('div', h('div.skel', { style: 'height:90px' }));
  const close = () => ov.remove();
  const ov = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === ov) close(); } },
    h('div.box.glass', { style: 'width:min(680px,100%)' },
      h('h3', 'Synchronisation Git automatique'),
      h('p.faint', 'Vérifie périodiquement les fichiers Compose distants (HTTPS) et redéploie en cas de changement.'),
      body,
      h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Fermer'))));
  document.body.append(ov);

  const load = async () => {
    let data;
    try { data = await api('GET', '/api/stacks/git-sync'); } catch (e) { fill(body, h('p.error', e.message)); return; }
    const list = data.list || [];
    const projIn = h('input.input.mono', { placeholder: 'Stack locale' });
    const urlIn = h('input.input.mono', { placeholder: 'https://github.com/org/repo' });
    const branchIn = h('input.input.mono', { placeholder: 'main', value: 'main', style: 'width:110px' });
    const intIn = h('input.input', { type: 'number', min: 5, max: 1440, value: '60', style: 'width:90px' });
    const addBtn = h('button.btn.primary', {
      type: 'button',
      onclick: () => busy(addBtn, async () => {
        try {
          await api('POST', '/api/stacks/git-sync', {
            project: projIn.value.trim(),
            repoUrl: urlIn.value.trim(),
            branch: branchIn.value.trim() || 'main',
            intervalMinutes: Number(intIn.value) || 60,
            autoDeploy: true,
          });
          toast('Synchro Git enregistrée', 'ok');
          load();
        } catch (e) { toast(e.message, 'err'); }
      }),
    }, icon('plus'), 'Ajouter');
    fill(body,
      list.length ? h('div', { style: 'margin-bottom:12px' }, list.map(item =>
        h('div.devrow',
          h('div.devmain',
            h('b', item.project),
            h('span.mono.faint', ` · ${item.repoUrl} (${item.branch}) · ${item.intervalMinutes} min`),
            item.lastError ? h('div.error', { style: 'font-size:12px' }, item.lastError) : null),
          h('div.row', { style: 'gap:6px' },
            h('button.btn.sm', {
              type: 'button',
              onclick: async e => {
                await busy(e.currentTarget, async () => {
                  try {
                    const r = await api('POST', '/api/stacks/git-sync/now', { project: item.project });
                    toast(r.changed ? `${item.project} mis à jour` : `${item.project} déjà à jour`, 'ok');
                    load();
                  } catch (err) { toast(err.message, 'err'); }
                });
              },
            }, 'Sync'),
            h('button.ib.halt', {
              type: 'button',
              title: 'Supprimer',
              onclick: async () => {
                await api('DELETE', `/api/stacks/git-sync/${encodeURIComponent(item.project)}`).catch(e => toast(e.message, 'err'));
                load();
              },
            }, icon('trash')))))) : h('p.faint', 'Aucune stack synchronisée.'),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:8px' }, projIn, urlIn, branchIn, intIn, addBtn));
  };
  load();
}
