/* Page « Stacks » (inspirée d'Arcane) :
   - Découverte automatique (STACKS_DIRS + labels Compose Docker), statuts Running / Partial / Stopped / Orphaned.
   - Création de nouvelle stack (sélection d'hôte, dossier cible, éditeur CodeMirror YAML + .env).
   - Fiche stack : services/conteneurs, éditeur Compose & .env* (masquage des secrets + validation YAML),
     actions (Up/Deploy, Stop, Restart, Pull, Update, Down avec options), logs agrégés temps réel. */

const STACK_FILTER = { query: '', status: 'all' };
const STACK_STATUS_FR = {
  running: ['Running', 'ok'],
  partial: ['Partial', 'warn'],
  stopped: ['Stopped', 'err'],
  orphaned: ['Orphaned', 'auto'],
};

function renderStacks(sub) {
  const page = $('#page');
  if (sub) {
    renderStackDetail(page, decodeURIComponent(sub));
    return;
  }

  const newBtn = h('button.btn.primary', { type: 'button', onclick: () => openCreateStackModal() }, icon('layers'), 'Nouvelle stack');
  const refreshBtn = h('button.btn', { type: 'button', onclick: e => busy(e.currentTarget, loadStacksList) }, icon('update'), 'Rescanner');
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
    pageHead('Stacks', h('span#stacks-sub', 'Découverte Compose (local & agents)'), refreshBtn, newBtn),
    h('div#stacktabs'),
    h('div#stacks-notice'),
    h('div.toolbar', search, seg, h('span.spacer')),
    h('div#stacks-list', h('div.skel', { style: 'height:140px' }))));

  paintNodeTabs('#stacktabs');
  loadStacksList();
}

let LAST_STACKS = { dirs: [], stacks: [] };

async function loadStacksList() {
  const box = $('#stacks-list');
  if (!box) return;
  try {
    const data = await api('GET', '/api/stacks');
    LAST_STACKS = data || { dirs: [], stacks: [] };
    paintStacksList();
  } catch (e) {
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
        h('p', 'Ajoutez vos dossiers de stacks (montés en 1:1 en lecture/écriture) dans Réglages › Mises à jour ou dans votre docker-compose.yml (ex. STACKS_DIRS=/opt/stacks).')))));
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

  const cards = list.map(s => {
    const [lbl, cls] = STACK_STATUS_FR[s.status] || [s.status, ''];
    const srvNode = s.nodeId || S.node || 'local';
    const open = () => {
      if (S.node === 'all' && s.nodeId && s.nodeId !== 'all') selectNode(s.nodeId);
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

async function renderStackDetail(page, project) {
  const wrap = h('div.page', h('div.skel', { style: 'height:180px' }));
  page.append(wrap);

  let stackData = null;
  let activeEditor = null;
  let stopLogs = null;
  let jobTimer = null;
  let activeFileTab = 'compose';
  let hideSecrets = true;
  let disposed = false;

  const cleanup = () => {
    disposed = true;
    clearTimeout(jobTimer);
    try { activeEditor?.destroy(); } catch {}
    activeEditor = null;
    try { stopLogs?.(); } catch {}
    stopLogs = null;
  };
  const onHash = () => { cleanup(); window.removeEventListener('hashchange', onHash); };
  window.addEventListener('hashchange', onHash);

  const load = async () => {
    try {
      stackData = await api('GET', `/api/stacks/${encodeURIComponent(project)}`);
      if (!disposed) draw();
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
        fill(opBox, h('div.card.glass.stack-op',
          h('div.row', h('b', `Action : ${j.op}`), h('span.chip.' + cls, lbl), h('span.spacer')),
          h('pre.inspect-pre.mono', { style: 'max-height:220px;margin-top:8px' }, (j.lines || []).map(x => x.l).join('\n') || 'Démarrage…')));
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

  const draw = () => {
    try { activeEditor?.destroy(); } catch {}
    activeEditor = null;
    try { stopLogs?.(); } catch {}
    stopLogs = null;

    const s = stackData;
    const [lbl, cls] = STACK_STATUS_FR[s.status] || [s.status, ''];
    const canAct = !s.self && !s.readOnly;

    const acts = canAct ? [
      h('button.btn.sm.primary', { type: 'button', onclick: () => runAction('up') }, icon('play'), 'Up / Deploy'),
      h('button.btn.sm', { type: 'button', onclick: () => runAction('restart') }, icon('restart'), 'Restart'),
      h('button.btn.sm', { type: 'button', onclick: () => runAction('stop') }, icon('stop'), 'Stop'),
      s.hasFile ? h('button.btn.sm', { type: 'button', onclick: () => runAction('pull') }, icon('arrow-down'), 'Pull') : null,
      s.hasFile ? h('button.btn.sm', { type: 'button', onclick: () => runAction('update') }, icon('update'), 'Update') : null,
      s.hasFile ? h('button.btn.sm.danger', { type: 'button', onclick: () => runAction('down') }, icon('x'), 'Down') : null,
    ] : [];

    const tabsEl = h('div.tabs', { style: 'margin-bottom:14px' });
    const contentEl = h('div');

    const TABS = [
      ['services', `Services (${s.totalCount})`],
      ['editor', 'Éditeur'],
      ['logs', 'Journaux'],
    ];

    const showTab = t => {
      try { activeEditor?.destroy(); } catch {}
      activeEditor = null;
      try { stopLogs?.(); } catch {}
      stopLogs = null;
      fill(tabsEl, TABS.map(([k, text]) => h('button' + (k === t ? '.on' : ''), { type: 'button', onclick: () => showTab(k) }, text)));
      clear(contentEl);

      if (t === 'services') {
        if (!s.containers.length) {
          contentEl.append(h('div.glass.empty', icon('box', 'big'), h('h3', 'Aucun conteneur actif ou créé'), h('p', 'Cliquez sur « Up / Deploy » pour démarrer cette stack.')));
        } else {
          contentEl.append(h('div.card.glass', s.containers.map(c =>
            h('div.crow', { onclick: () => openDrawer(c.id, 'apercu', s.nodeId) },
              h('div.cname', dotOf(c), h('div', h('b', c.name), h('span.img', c.image))),
              h('div.chips', h('span.chip', c.service), ...(c.networks || []).slice(0, 2).map(n => h('span.chip.mono', n))),
              h('div.cactions', h('button.ib', { title: 'Journaux', onclick: e => { e.stopPropagation(); openDrawer(c.id, 'logs', s.nodeId); } }, icon('logs')),
                c.state === 'running' && !c.self && !s.readOnly ? h('button.ib', { title: 'Console', onclick: e => { e.stopPropagation(); openDrawer(c.id, 'console', s.nodeId); } }, icon('layers')) : null)))));
        }
      }

      if (t === 'editor') {
        renderEditorTab(contentEl);
      }

      if (t === 'logs') {
        stopLogs = renderStackLogsTab(contentEl, s.project, s.nodeId);
      }
    };

    const renderEditorTab = container => {
      if (s.self) {
        container.append(h('div.card.glass', h('h3', icon('lock'), 'Stack protégée'),
          h('p', 'Par sécurité, l’édition du fichier compose et du .env de Dockage ou de l’agent est désactivée depuis l’interface web.')));
        return;
      }
      if (!s.hasFile) {
        container.append(h('div.card.glass', h('h3', icon('alert'), 'Fichier compose introuvable'),
          h('p', `Le dossier « ${s.workingDir || 'inconnu'} » n’est pas monté dans Dockage ou ne contient aucun fichier compose.`)));
        return;
      }

      const fileDefs = [];
      if (s.files?.compose) fileDefs.push({ key: 'compose', name: s.files.compose.name, mode: 'yaml', content: s.files.compose.content ?? '', writable: s.files.compose.writable });
      for (const ef of s.files?.envs || []) {
        fileDefs.push({ key: ef.name, name: ef.name, mode: 'env', content: ef.content ?? '', writable: ef.writable });
      }
      const drafts = Object.fromEntries(fileDefs.map(f => [f.key, f.content]));
      const errEl = h('p.error');
      const editorHost = h('div.editor-host');
      const fileTabsEl = h('div.row', { style: 'gap:6px;flex-wrap:wrap;margin-bottom:10px' });
      const secretToggle = h('button.btn.sm', { type: 'button', onclick: () => {
        hideSecrets = !hideSecrets;
        paintCurrent();
      } });

      const paintCurrent = () => {
        const cur = fileDefs.find(f => f.key === activeFileTab) || fileDefs[0];
        if (!cur) return;
        activeFileTab = cur.key;
        fill(fileTabsEl,
          fileDefs.map(f => h('button.btn.sm' + (f.key === cur.key ? '.primary' : '.ghost'), {
            type: 'button',
            onclick: () => {
              if (activeEditor && !(cur.mode === 'env' && hideSecrets)) drafts[cur.key] = activeEditor.getValue();
              activeFileTab = f.key;
              paintCurrent();
            },
          }, f.name)),
          h('span.spacer'),
          cur.mode === 'env' ? fill(secretToggle, icon('lock'), hideSecrets ? 'Afficher secrets' : 'Masquer secrets') : null);

        const isMasked = cur.mode === 'env' && hideSecrets;
        const textToShow = isMasked ? maskSensitiveEnvText(drafts[cur.key]) : drafts[cur.key];
        const ro = !cur.writable || s.readOnly || isMasked;
        errEl.textContent = isMasked ? 'Mode lecture masquée : cliquez sur « Afficher secrets » pour éditer ce fichier .env.' : '';

        loadScriptOnce('/vendor/codemirror.js').then(() => {
          if (disposed || !editorHost.isConnected) return;
          if (!activeEditor) {
            clear(editorHost);
            activeEditor = window.DockageEditor.createEditor(editorHost, {
              value: textToShow,
              mode: cur.mode,
              readOnly: ro,
              onChange: val => {
                if (activeFileTab === cur.key && !(cur.mode === 'env' && hideSecrets)) {
                  drafts[cur.key] = val;
                  if (cur.mode === 'yaml') {
                    const v = window.DockageEditor.validateYaml(val);
                    errEl.textContent = v.ok ? '' : v.error;
                  }
                }
              },
            });
          } else {
            activeEditor.setMode(cur.mode);
            activeEditor.setReadOnly(ro);
            activeEditor.setValue(textToShow);
          }
        }).catch(e => { errEl.textContent = e.message; });
      };

      const save = async deployAfter => {
        const cur = fileDefs.find(f => f.key === activeFileTab);
        if (activeEditor && cur && !(cur.mode === 'env' && hideSecrets)) drafts[cur.key] = activeEditor.getValue();
        const composeDef = fileDefs.find(f => f.key === 'compose');
        if (composeDef && window.DockageEditor) {
          const v = window.DockageEditor.validateYaml(drafts.compose);
          if (!v.ok) { errEl.textContent = v.error; toast(v.error, 'err'); return; }
        }
        const envsPayload = fileDefs.filter(f => f.mode === 'env').map(f => ({ name: f.name, content: drafts[f.key] }));
        try {
          stackData = await api('PUT', `/api/stacks/${encodeURIComponent(s.project)}/files`, {
            composeFile: composeDef?.name,
            composeContent: drafts.compose,
            envs: envsPayload,
          });
          toast('Fichiers enregistrés (droits préservés)', 'ok');
          if (deployAfter) {
            const r = await api('POST', `/api/stacks/${encodeURIComponent(s.project)}/action`, { action: 'up' });
            if (r?.jobId) pollJob(r.jobId);
          }
        } catch (e) {
          errEl.textContent = e.message;
          toast(e.message, 'err', 8000);
        }
      };

      const permWarn = !s.writable ? h('p.error', { style: 'margin-bottom:10px' }, 'Dossier ou fichier en lecture seule pour l’utilisateur de Dockage (vérifiez PUID/PGID et le montage :rw).') : null;
      const bar = h('div.row', { style: 'margin-top:12px;gap:8px;flex-wrap:wrap' },
        s.writable && !s.readOnly ? h('button.btn', { type: 'button', onclick: () => save(false) }, icon('check'), 'Sauvegarder') : null,
        s.writable && !s.readOnly ? h('button.btn.primary', { type: 'button', onclick: () => save(true) }, icon('play'), 'Sauvegarder & Redéployer') : null);
      container.append(h('div.card.glass', permWarn, fileTabsEl, editorHost, errEl, bar));
      paintCurrent();
    };

    fill(wrap,
      pageHead(s.project, h('span.mono', `${lbl} · ${s.dir || s.workingDir || 'orpheline'}`),
        h('a.btn.sm.ghost', { href: '#/stacks' }, '← Stacks'),
        ...acts),
      opBox,
      tabsEl,
      contentEl);
    if (s.activeJob?.id && s.activeJob.state === 'running') pollJob(s.activeJob.id);
    showTab(s.hasFile ? 'services' : 'services');
  };

  load();
}

function renderStackLogsTab(container, project, nodeId) {
  const out = h('div.logs');
  let follow = true, filter = '', count = 0, es = null, tail = 200;
  const MAX = 4000;
  const SVC_COLORS = ['#7cc7ff', '#9be9a8', '#f7b955', '#c4a7ff', '#ff9ec7', '#6ee7d8'];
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
    es.onerror = () => { es.close(); };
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
    const m = h('div.modal', { onclick: e => { if (e.target === m) finish(null); } },
      h('div.dialog.glass', { role: 'dialog', 'aria-modal': 'true' },
        h('h3', `Arrêter et retirer la stack « ${project} » ?`),
        h('p', 'Les conteneurs et réseaux créés par ce fichier compose seront supprimés.'),
        h('label.switch', { style: 'margin-bottom:10px' }, orphans, h('span.t'), 'Retirer les conteneurs orphelins (--remove-orphans)'),
        h('label.switch', { style: 'margin-bottom:14px' }, vols, h('span.t'), h('span', 'Supprimer définitivement les volumes (-v) ', h('b.danger-txt', '(irréversible)'))),
        h('div.row', { style: 'justify-content:flex-end' },
          h('button.btn', { type: 'button', onclick: () => finish(null) }, 'Annuler'),
          h('button.btn.danger', { type: 'button', onclick: () => finish({ removeOrphans: orphans.checked, removeVolumes: vols.checked }) }, 'Down'))));
    document.addEventListener('keydown', key);
    document.body.append(m);
  });
}

async function openCreateStackModal() {
  const dirs = LAST_STACKS.dirs || [];
  if (!dirs.length) {
    toast('Configurez d’abord STACKS_DIRS (dans Réglages › Mises à jour ou docker-compose.yml).', 'err', 7000);
    return;
  }
  const nameInp = h('input.input', { placeholder: 'ex: mon-service' });
  const rootSel = h('select.input', {}, dirs.map(d => h('option', { value: d }, d)));
  const nodeOptions = [
    { id: 'local', name: 'Local' },
    ...S.agents.filter(a => a.online && !a.readOnly).map(a => ({ id: a.id, name: a.name })),
  ];
  const nodeSel = h('select.input', {}, nodeOptions.map(n => h('option', { value: n.id, selected: n.id === (S.node === 'all' ? 'local' : S.node) }, n.name)));
  const envInp = h('textarea.input.mono', { rows: 3, placeholder: 'TZ=Europe/Paris\n# Variables d’environnement optionnelles' });
  const editorHost = h('div.editor-host', { style: 'height:240px' });
  const errEl = h('p.error');
  let ed = null;

  const sample = `services:\n  app:\n    image: nginx:alpine\n    restart: unless-stopped\n    ports:\n      - "8080:80"\n`;
  const close = () => { try { ed?.destroy(); } catch {} m.remove(); };
  const submit = async deploy => {
    errEl.textContent = '';
    const yamlText = ed ? ed.getValue() : sample;
    if (window.DockageEditor) {
      const v = window.DockageEditor.validateYaml(yamlText);
      if (!v.ok) { errEl.textContent = v.error; return; }
    }
    try {
      const r = await api('POST', '/api/stacks', {
        name: nameInp.value.trim(),
        rootDir: rootSel.value,
        composeContent: yamlText,
        envContent: envInp.value,
        deploy,
      }, { node: nodeSel.value });
      toast(`Stack « ${r.stack.project} » créée`, 'ok');
      close();
      selectNode(nodeSel.value);
      location.hash = `#/stacks/${encodeURIComponent(r.stack.project)}`;
    } catch (e) {
      errEl.textContent = e.message;
    }
  };

  const m = h('div.modal', { onclick: e => { if (e.target === m) close(); } },
    h('div.dialog.glass', { role: 'dialog', 'aria-modal': 'true', style: 'max-width:720px;width:95vw' },
      h('h3', 'Nouvelle stack Compose'),
      h('div.row', { style: 'gap:10px;flex-wrap:wrap;margin-bottom:10px' },
        h('div.field', { style: 'flex:1;min-width:140px;margin:0' }, h('label', 'Serveur'), nodeSel),
        h('div.field', { style: 'flex:1;min-width:160px;margin:0' }, h('label', 'Nom de la stack'), nameInp),
        h('div.field', { style: 'flex:1.4;min-width:180px;margin:0' }, h('label', 'Dossier racine'), rootSel)),
      h('div.field', h('label', 'compose.yaml'), editorHost),
      h('div.field', h('label', '.env (optionnel)'), envInp),
      errEl,
      h('div.row', { style: 'justify-content:flex-end;gap:8px;margin-top:12px' },
        h('button.btn', { type: 'button', onclick: close }, 'Annuler'),
        h('button.btn', { type: 'button', onclick: () => submit(false) }, 'Créer'),
        h('button.btn.primary', { type: 'button', onclick: () => submit(true) }, 'Créer & Déployer'))));

  document.body.append(m);
  loadScriptOnce('/vendor/codemirror.js').then(() => {
    if (editorHost.isConnected) {
      ed = window.DockageEditor.createEditor(editorHost, { value: sample, mode: 'yaml' });
    }
  }).catch(e => { errEl.textContent = e.message; });
}
