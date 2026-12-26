/* Tiroir de détails d'un conteneur : aperçu (graphiques, réglages), journaux en direct, mise à jour. */

function closeDrawer() {
  if (!S.drawer) return;
  S.drawer.close();
  S.drawer = null;
}

async function openDrawer(id, tab = 'apercu', nodeId = null) {
  closeDrawer();
  const c = () => S.overview?.containers.find(x => x.id === id && (!nodeId || (x.nodeId || S.node || 'local') === nodeId));
  const initial = c();
  if (!initial) return;
  const targetNode = S.node === 'all' ? (nodeId || initial.nodeId || 'local') : (S.node || 'local');
  const isLocalNode = targetNode === 'local';
  const body = h('div.drawer-body');
  const tabsEl = h('div.tabs');
  const head = h('div.drawer-head');
  const scrim = h('div.scrim', { onclick: () => closeDrawer() });
  const panel = h('aside.drawer', { role: 'dialog', 'aria-label': initial.name }, head, tabsEl, body);
  const key = e => { if (e.key === 'Escape' && !document.querySelector('.modal')) closeDrawer(); };
  document.addEventListener('keydown', key);
  document.body.append(scrim, panel);
  let stopTab = null, detail = null;
  const D = S.drawer = {
    id,
    close() { stopTab?.(); scrim.remove(); panel.remove(); document.removeEventListener('keydown', key); },
  };

  const renderHead = () => {
    const x = c(); if (!x) return;
    fill(head, h('span.dot.' + safeDotState(x.health === 'unhealthy' ? 'unhealthy' : x.state)),
      h('div', { style: 'flex:1' },
        h('div.who-top', h('h2', x.name), S.node === 'all' && x.nodeName ? h('span.chip.srvtag', x.nodeName) : null),
        h('div.img', x.image)),
      h('div.chips', statusChips(x)),
      h('button.ib', { onclick: () => closeDrawer(), 'aria-label': 'Fermer' }, icon('x')));
  };
  const TABS = { apercu: 'Aperçu', logs: 'Journaux', inspect: 'Inspect', console: 'Console', maj: 'Mise à jour', cve: 'Sécurité' };
  const show = t => {
    stopTab?.(); stopTab = null; D.onStats = null; D.onJobs = null;
    fill(tabsEl, ...Object.entries(TABS).map(([k, l]) => h('button' + (k === t ? '.on' : ''), { onclick: () => show(k) }, l)));
    clear(body);
    if (t === 'apercu') overviewTab();
    if (t === 'logs') stopTab = logsTab(body, id, targetNode);
    if (t === 'inspect') inspectTab();
    if (t === 'console') stopTab = consoleTab();
    if (t === 'maj') updateTab();
    if (t === 'cve') stopTab = cveTab();
  };

  async function loadDetail() {
    if (detail) return detail;
    try { detail = await api('GET', `/api/containers/${encodeURIComponent(id)}`, undefined, { node: targetNode }); } catch (e) { toast(e.message, 'err'); }
    return detail;
  }

  function overviewTab() {
    const charts = h('div.charts');
    const drawCharts = () => {
      const x = c();
      const cores = x?.nodeCpus || cpuCores();
      const hist = S.stats[id] || [], last = hist.at(-1);
      const rxRates = [], txRates = [];
      for (let i = 1; i < hist.length; i++) {
        const dt = Math.max(0.5, ((hist[i].t || 0) - (hist[i - 1].t || 0)) / 1000);
        rxRates.push(Math.max(0, ((hist[i].rx || 0) - (hist[i - 1].rx || 0)) / dt));
        txRates.push(Math.max(0, ((hist[i].tx || 0) - (hist[i - 1].tx || 0)) / dt));
      }
      const chart = (lbl, val, sub, values) => h('div.chart.glass', h('div.lbl', h('span', lbl), h('span.faint', sub)), h('div.big', val), sparkline(values, { height: 70 }));
      fill(charts, 
        chart('Processeur', pctCpu(last?.cpu, cores), `3 dernières minutes · sur ${plural(cores, 'cœur', 'cœurs')}`, hist.map(v => v.cpu)),
        chart('Mémoire', bytes(last?.mem), last?.memLimit ? `limite ${bytes(last.memLimit, 0)}` : '', hist.map(v => v.mem)),
        chart('Réseau Rx / Tx', last ? `↓ ${bytes(last.rx || 0)} · ↑ ${bytes(last.tx || 0)}` : '—',
          rxRates.length ? `débit ↓ ${bytes(rxRates.at(-1))}/s · ↑ ${bytes(txRates.at(-1))}/s` : 'cumul depuis démarrage',
          rxRates.length ? rxRates : [0]));
    };
    drawCharts();
    D.onStats = () => { renderHead(); drawCharts(); };
    const info = h('div', h('div.skel', { style: 'height:120px;margin-top:20px' }));
    body.append(h('div.section-title', 'Consommation'), charts, info);
    loadDetail().then(d => {
      if (!d || !info.isConnected) return;
      const kv = (...pairs) => h('dl.kv', pairs.filter(p => p[1] !== null && p[1] !== undefined && p[1] !== '').map(([k, v]) => [h('dt', k), h('dd', v)]));
      const RESTART = { no: 'jamais', always: 'toujours', 'unless-stopped': 'sauf arrêt manuel', 'on-failure': 'en cas d’erreur' };
      fill(info, 
        h('div.section-title', 'Informations'),
        kv(['État', `${STATE_FR[d.state] || d.state}${d.state !== 'running' && d.exitCode ? ` (code ${d.exitCode})` : ''}`],
          ['Santé', d.health ? { healthy: 'bonne', unhealthy: 'mauvaise', starting: 'en démarrage' }[d.health] : null],
          ['Démarré', d.state === 'running' && d.started ? `${dateTime(d.started)} (${ago(d.started)})` : null],
          ['Créé', dateTime(d.created)],
          ['Image', h('code', d.image)],
          ['Redémarrage auto', RESTART[d.restart] || d.restart],
          ['Compose', d.compose ? [d.compose.project, ' › ', d.compose.service, d.compose.dir ? h('div.faint.mono', d.compose.dir) : null] : null],
          ['Identifiant', h('code', d.id.slice(0, 12))]),
        d.ports.length ? [h('div.section-title', 'Ports'), h('div.chips', d.ports.map(p => h('span.chip.mono', `${p.ip && p.ip !== '0.0.0.0' && p.ip !== '::' ? p.ip + ':' : ''}${p.host} → ${p.container}`)))] : null,
        h('div.section-title', 'Réseau'),
        h('div.list', d.networks.length ? d.networks.map(n => h('div.it', icon('layers'), h('b', n.name), h('span.spacer'), h('span.mono.faint', n.ip || ''))) : h('div.it', d.networkMode)),
        d.mounts.length ? [h('div.section-title', 'Données'), h('div.list', d.mounts.map(m => h('div.it', h('span.chip', m.type === 'bind' ? 'dossier' : m.type === 'volume' ? 'volume' : m.type),
          h('span.mono', { style: 'flex:1', title: m.source }, m.source || '(temporaire)'), '→', h('span.mono', m.dest), m.rw ? null : h('span.chip', 'lecture seule'))))] : null,
        d.env.length ? [h('div.section-title', 'Variables d’environnement'), h('div.chips', d.env.map(e => h('span.chip.mono', e))),
          h('p.faint', { style: 'font-size:12px;margin-top:8px' }, 'Seuls les noms sont affichés : les valeurs peuvent contenir des mots de passe.')] : null);
    });
  }

  function updateTab() {
    const box = h('div');
    body.append(box);
    const draw = () => {
      if (!box.isConnected) return;
      const x = c(); if (!x) return;
      const chk = x.check;
      const STATE = {
        update: ['Nouvelle version disponible', 'Une image plus récente a été publiée pour cette étiquette.'],
        uptodate: ['À jour', 'Le conteneur utilise la dernière image publiée.'],
        local: ['Image locale', 'Cette image a été construite sur le NAS (docker build) : il n’y a rien à télécharger. Mettez-la à jour en la reconstruisant dans son dossier : docker compose build --pull, puis docker compose up -d (--pull récupère aussi les correctifs de sécurité de l’image de base).'],
        pinned: ['Version figée', 'L’image est désignée par son empreinte (@sha256:…) : elle ne change jamais.'],
        error: ['Version inconnue', chk?.error || ''],
      };
      const [title, text] = STATE[chk?.state] || ['Pas encore vérifié', 'La première recherche se fait quelques secondes après le démarrage de Dockage.'];
      const jobs = S.jobs.filter(j => j.name === x.name && (j.nodeId || S.node || 'local') === targetNode);
      const active = jobs.find(j => j.state === 'running' || j.state === 'queued');
      const isRo = !!(x.readOnly || (S.node !== 'all' && S.overview?.node?.readOnly));
      const upBtn = h('button.btn.primary', { onclick: e => askUpdate(x.name, e.currentTarget, targetNode) }, icon('up'), chk?.state === 'update' ? 'Mettre à jour maintenant' : 'Forcer la mise à jour');
      const autoBox = h('input', { type: 'checkbox', checked: x.auto, onchange: async e => {
        try { await api('PUT', `/api/containers/${encodeURIComponent(x.name)}/auto`, { auto: e.target.checked }, { node: targetNode }); await refreshOverview(); toast(e.target.checked ? `${x.name} sera mis à jour automatiquement` : 'Mise à jour automatique désactivée', 'ok'); }
        catch (er) { toast(er.message, 'err'); e.target.checked = !e.target.checked; }
      } });
      const pinModeSel = h('select.input', { style: 'width:auto' },
        h('option', { value: '', selected: !x.pin }, 'Aucune restriction'),
        h('option', { value: 'patch', selected: x.pin?.mode === 'patch' }, 'Correctifs uniquement (patch)'),
        h('option', { value: 'minor', selected: x.pin?.mode === 'minor' }, 'Bloquer majeures (minor)'),
        h('option', { value: 'ignore', selected: x.pin?.mode === 'ignore' }, 'Ignorer (ne pas mettre à jour)'));
      const pinNoteIn = h('input.input', { placeholder: 'Note (ex. dépendance BDD)…', value: x.pin?.note || '', style: 'flex:1;min-width:140px' });
      const pinSaveBtn = h('button.btn.sm.primary', {
        type: 'button',
        onclick: () => busy(pinSaveBtn, async () => {
          try {
            await api('PUT', `/api/containers/${encodeURIComponent(x.name)}/pin`, { mode: pinModeSel.value || null, note: pinNoteIn.value.trim() }, { node: targetNode });
            await refreshOverview();
            toast(pinModeSel.value ? 'Politique de mise à jour enregistrée' : 'Restriction retirée', 'ok');
          } catch (er) { toast(er.message, 'err'); }
        }),
      }, 'Enregistrer');
      const editBtn = !x.self && !isRo ? h('button.btn.sm', {
        type: 'button',
        onclick: () => openEditContainerModal(x, detail, targetNode),
      }, icon('settings'), 'Éditer') : null;
      fill(box, 
        h('div.banner.glass', h('div.glow', icon(chk?.state === 'update' ? 'sparkles' : chk?.state === 'uptodate' ? 'check' : 'box')),
          h('div', { style: 'flex:1' }, h('h3', title), h('p', text), chk?.at ? h('p.faint', { style: 'font-size:12px;margin-top:4px' }, `Vérifié ${ago(chk.at)}`) : null)),
        x.self ? h('div.card.glass', h('h3', icon(isLocalNode && chk?.state === 'update' ? 'sparkles' : 'alert'), isLocalNode ? 'C’est Dockage lui-même' : 'C’est l’agent Dockage'),
          h('p', isLocalNode
            ? 'Dockage se met à jour en 1 clic via un conteneur helper éphémère (protégé par mot de passe + 2FA, avec retour en arrière automatique en cas d’échec).'
            : 'Pour mettre à jour cet agent distant, utilisez le bouton sur sa carte dans Serveurs ou Mises à jour.'),
          isLocalNode ? h('div.row', { style: 'margin-top:12px' },
            h('button.btn.sm.primary', { type: 'button', onclick: () => openSelfUpdateModal() }, icon('update'), chk?.state === 'update' ? 'Mettre à jour Dockage maintenant' : 'Vérifier et mettre à jour Dockage')) : null)
          : detail?.blocker ? h('div.card.glass', h('h3', icon('alert'), 'Mise à jour impossible'), h('p', detail.blocker))
          : isRo ? h('div.card.glass', h('h3', icon('lock'), 'Serveur en lecture seule'), h('p', 'Les mises à jour sont désactivées sur ce serveur.'))
          : h('div.row', { style: 'margin-bottom:18px;flex-wrap:wrap' }, active ? h('div.upprog-inline',
              h('div.upprog-head',
                h('b', active.state === 'running' ? jobPhase(active) : 'En attente de son tour…'),
                h('span.upprog-pct', `${jobPct(active)} %`)),
              progressBar(jobPct(active)))
            : (chk?.state === 'update' || chk?.state === 'uptodate' || chk?.state === 'error') ? upBtn : null,
            editBtn,
            h('span.spacer'),
            chk?.state !== 'local' && chk?.state !== 'pinned' ? h('label.switch', autoBox, h('span.t'), `Automatique, chaque nuit à ${S.overview?.schedule?.autoTime || '04:00'}`) : null),
        !x.self && !isRo ? h('div.card.glass', { style: 'margin-top:12px' },
          h('h3', icon('lock'), 'Épinglage / exclusion de mise à jour'),
          h('div.row', { style: 'gap:8px;flex-wrap:wrap;margin-top:8px' }, pinModeSel, pinNoteIn, pinSaveBtn)) : null,
        jobs.length ? [h('div.section-title', 'Dernières opérations'), h('div.glass', { style: 'border-radius:var(--r2)' }, jobs.slice(0, 5).map(jobView))] : null);
    };
    loadDetail().then(draw);
    draw();
    D.onJobs = draw;
  }

  function cveTab() {
    const box = h('div', h('div.skel', { style: 'height:120px' }));
    body.append(box);
    let poll = null, stopped = false;
    const load = async () => {
      try {
        const data = await api('GET', `/api/containers/${encodeURIComponent(id)}/cve`, undefined, { node: targetNode });
        if (stopped || !box.isConnected) return;
        paint(data);
        clearTimeout(poll);
        if (data.scanning) poll = setTimeout(load, 2500);
      } catch (e) {
        if (!stopped && box.isConnected) {
          const msg = !isLocalNode && /non autorisée|cve\.detail/i.test(e.message || '')
            ? 'Cet agent distant utilise une ancienne version : mettez à jour dockage-agent pour activer l’analyse CVE sur ce serveur.'
            : e.message;
          fill(box, h('div.card.glass', h('h3', icon('shield'), 'Analyse CVE indisponible'), h('p', msg)));
        }
      }
    };
    const triggerScan = async btn => {
      await busy(btn, async () => {
        try {
          await api('POST', `/api/containers/${encodeURIComponent(id)}/cve/scan`, {}, { node: targetNode });
          toast('Analyse CVE lancée…', 'info');
          await load();
        } catch (e) { toast(e.message, 'err'); }
      });
    };
    const paint = data => {
      const x = c();
      const isRo = !!(data.readOnly || x?.readOnly || (S.node !== 'all' && S.overview?.node?.readOnly));
      if (!data.enabled) {
        fill(box, h('div.card.glass', h('h3', icon('shield'), 'Analyse des failles CVE désactivée'),
          h('p', 'Activez l’analyse CVE (Trivy) dans Paramètres › Mises à jour pour détecter les vulnérabilités de vos images et accélérer les correctifs.'),
          h('button.btn.primary', { type: 'button', onclick: () => { closeDrawer(); location.hash = '#/reglages/mises-a-jour'; } }, icon('settings'), 'Ouvrir les paramètres')));
        return;
      }
      const scan = data.scan;
      const counts = scan?.counts;
      const urgent = counts && ((counts.critical || 0) > 0 || (counts.high || 0) > 0);
      const scanBtn = !isRo ? h('button.btn.sm', { type: 'button', disabled: !!data.scanning, onclick: e => triggerScan(e.currentTarget) },
        icon('shield'), data.scanning ? 'Analyse en cours…' : 'Analyser cette image') : null;
      const patchBtn = !isRo && urgent && data.updateAvailable && !data.self && x
        ? h('button.btn.sm.primary', { type: 'button', onclick: e => askUpdate(x.name, e.currentTarget, targetNode) }, icon('up'), 'Patcher maintenant')
        : null;
      const checkBtn = urgent && !data.updateAvailable && !data.self
        ? h('button.btn.sm.ghost', { type: 'button', onclick: async e => {
            await busy(e.currentTarget, async () => {
              try { await api('POST', '/api/updates/check', {}, { node: targetNode }); await refreshOverview(); await load(); }
              catch (er) { toast(er.message, 'err'); }
            });
          } }, icon('update'), 'Vérifier les mises à jour')
        : null;

      let banner;
      if (data.scanning) {
        banner = h('div.banner.glass', h('div.glow', icon('shield')),
          h('div', { style: 'flex:1' }, h('h3', 'Analyse Trivy en cours…'),
            h('p', 'Un conteneur éphémère Trivy analyse cette image. Le premier scan télécharge la base CVE (quelques dizaines de secondes).')));
      } else if (scan?.error) {
        banner = h('div.banner.glass', h('div.glow', icon('alert')),
          h('div', { style: 'flex:1' }, h('h3', 'Dernière analyse en erreur'), h('p', scan.error),
            scan.at ? h('p.faint', { style: 'font-size:12px;margin-top:4px' }, `Tenté ${ago(scan.at)}`) : null),
          scanBtn);
      } else if (!counts) {
        banner = h('div.banner.glass', h('div.glow', icon('shield')),
          h('div', { style: 'flex:1' }, h('h3', 'Image pas encore analysée'),
            h('p', 'Lancez une analyse ponctuelle ou attendez le prochain cycle automatique.')),
          scanBtn);
      } else if (urgent) {
        banner = h('div.banner.glass', h('div.glow', icon('alert')),
          h('div', { style: 'flex:1' },
            h('h3', `${counts.critical ? plural(counts.critical, 'faille critique', 'failles critiques') : plural(counts.high, 'faille haute', 'failles hautes')} détectée${(counts.critical || counts.high) > 1 ? 's' : ''}`),
            h('p', data.updateAvailable && !data.self
              ? 'Une nouvelle image est disponible sur le registre : vous pouvez patcher ce conteneur maintenant (avec retour en arrière automatique).'
              : data.self
                ? 'Pour mettre à jour Dockage lui-même, ouvrez Paramètres › Dockage › Mettre à jour Dockage.'
                : 'Aucune nouvelle image publiée pour cette étiquette pour le moment.'),
            h('p.faint', { style: 'font-size:12px;margin-top:4px' }, `Analysé ${ago(scan.at)} · ${counts.fixable || 0} avec correctif amont`)),
          h('div.row', { style: 'flex-wrap:wrap;justify-content:flex-end' }, patchBtn, checkBtn, scanBtn));
      } else {
        banner = h('div.banner.glass', h('div.glow', icon('check')),
          h('div', { style: 'flex:1' },
            h('h3', 'Aucune faille critique ou haute'),
            h('p', `${counts.medium || 0} moyenne(s), ${counts.low || 0} basse(s).`),
            h('p.faint', { style: 'font-size:12px;margin-top:4px' }, `Analysé ${ago(scan.at)}`)),
          scanBtn);
      }

      const summaryGrid = counts ? h('div.cve-grid',
        h('div.cve-stat.crit', h('b', String(counts.critical || 0)), h('span', 'Critiques')),
        h('div.cve-stat.high', h('b', String(counts.high || 0)), h('span', 'Hautes')),
        h('div.cve-stat.med', h('b', String(counts.medium || 0)), h('span', 'Moyennes')),
        h('div.cve-stat.low', h('b', String(counts.low || 0)), h('span', 'Basses'))) : null;

      const SEV_FR = { CRITICAL: 'Critique', HIGH: 'Haute', MEDIUM: 'Moyenne', LOW: 'Basse' };
      const vulns = Array.isArray(scan?.vulns) ? scan.vulns : [];
      const listEl = vulns.length ? [
        h('div.section-title', `Vulnérabilités (${vulns.length}${counts && (counts.critical + counts.high + counts.medium + counts.low) > vulns.length ? '+' : ''})`),
        h('div.cve-list.glass', vulns.map(v => {
          const safeId = /^CVE-\d{4}-\d+$/i.test(v.id) ? v.id : null;
          const idEl = safeId
            ? h('a.mono.cve-id', { href: `https://avd.aquasec.com/nvd/${encodeURIComponent(safeId.toLowerCase())}`, target: '_blank', rel: 'noopener noreferrer' }, v.id)
            : h('span.mono.cve-id', v.id);
          return h('div.cve-item',
            h('div.cve-top',
              h('span.cve-sev.' + v.severity.toLowerCase(), SEV_FR[v.severity] || v.severity),
              idEl,
              h('span.mono.cve-pkg', v.pkg),
              h('span.spacer'),
              v.fixed ? h('span.chip.ok', `Fix : ${v.fixed}`) : h('span.chip', 'Sans correctif')),
            h('div.cve-meta',
              h('span.mono.faint', `Installé : ${v.installed || '—'}`),
              v.title ? h('span.muted', ` · ${v.title}`) : null));
        })),
      ] : null;

      fill(box, banner, summaryGrid, listEl);
    };
    load();
    return () => { stopped = true; clearTimeout(poll); };
  }

  function inspectTab() {
    const box = h('div', h('div.skel', { style: 'height:160px' }));
    body.append(box);
    let showSecrets = false;
    let rawData = null;
    const render = (qText = '') => {
      if (!rawData || !box.isConnected) return;
      const needle = qText.trim().toLowerCase();
      const clone = JSON.parse(JSON.stringify(rawData));
      if (!showSecrets && Array.isArray(clone.Config?.Env)) {
        clone.Config.Env = clone.Config.Env.map(e => {
          const i = String(e).indexOf('=');
          if (i < 0) return e;
          const k = e.slice(0, i);
          return SENSITIVE_ENV_RE.test(k) ? `${k}=••••••••` : e;
        });
      }
      const jsonStr = JSON.stringify(clone, null, 2);
      const lines = jsonStr.split('\n');
      const filtered = needle ? lines.filter(ln => ln.toLowerCase().includes(needle)) : lines;
      const pre = h('pre.inspect-pre.mono', filtered.join('\n') || 'Aucun résultat.');
      const searchInp = h('input.input', { placeholder: 'Rechercher dans le JSON (env, mount, IP, label…)…', value: qText,
        oninput: e => {
          const s = e.target.value.trim().toLowerCase();
          pre.textContent = (s ? lines.filter(ln => ln.toLowerCase().includes(s)) : lines).join('\n') || 'Aucun résultat.';
        } });
      fill(box,
        h('div.logbar',
          h('div.search', icon('search'), searchInp),
          h('button.btn.sm', { type: 'button', onclick: () => { showSecrets = !showSecrets; render(searchInp.value); } },
            icon('lock'), showSecrets ? 'Masquer secrets' : 'Afficher secrets'),
          h('button.btn.sm', { type: 'button', onclick: async () => {
            try { await navigator.clipboard.writeText(jsonStr); toast('JSON copié', 'ok'); }
            catch { toast('Copie impossible', 'err'); }
          } }, icon('check'), 'Copier')),
        pre);
    };
    api('GET', `/api/containers/${encodeURIComponent(id)}?raw=1`, undefined, { node: targetNode })
      .then(d => { rawData = d; render(); })
      .catch(e => { if (box.isConnected) fill(box, h('div.card.glass', h('h3', icon('alert'), 'Inspect indisponible'), h('p', e.message))); });
  }

  function consoleTab() {
    const x = c();
    const isRo = !!(x?.readOnly || (S.node !== 'all' && S.overview?.node?.readOnly));
    if (x?.self) {
      body.append(h('div.card.glass', h('h3', icon('lock'), 'Console désactivée'),
        h('p', 'Par sécurité, l’ouverture d’une console interactive sur le conteneur Dockage ou l’agent est interdite.')));
      return () => {};
    }
    if (isRo) {
      body.append(h('div.card.glass', h('h3', icon('lock'), 'Serveur en lecture seule'),
        h('p', 'La console interactive est désactivée sur ce serveur.')));
      return () => {};
    }
    if (x?.state !== 'running') {
      body.append(h('div.card.glass', h('h3', icon('alert'), 'Conteneur arrêté'),
        h('p', 'Démarrez ce conteneur pour ouvrir une console interactive.')));
      return () => {};
    }

    let shell = '/bin/sh';
    let term = null, fitAddon = null, ws = null, ro = null, dataSub = null, disposed = false;
    const shellSel = h('select.input', { style: 'width:auto', onchange: e => { shell = e.target.value; } },
      h('option', { value: '/bin/sh' }, '/bin/sh'),
      h('option', { value: '/bin/bash' }, '/bin/bash'),
      h('option', { value: '/bin/ash' }, '/bin/ash'));
    const statusEl = h('span.faint', { style: 'font-size:12px' }, 'Déconnecté');
    const host = h('div.term-host');
    const connectBtn = h('button.btn.sm.primary', { type: 'button', onclick: () => connect() }, icon('play'), 'Connecter');
    body.append(h('div.logbar', shellSel, connectBtn, statusEl, h('span.spacer')), host);

    const teardown = () => {
      try { dataSub?.dispose(); } catch {}
      dataSub = null;
      try { ws?.close(); } catch {}
      ws = null;
      try { ro?.disconnect(); } catch {}
      ro = null;
    };

    const readTermTheme = () => {
      const cs = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement) : null;
      const bg = cs?.getPropertyValue('--code-bg').trim() || '#06060b';
      const fg = cs?.getPropertyValue('--code-text').trim() || '#d4d4e4';
      const accent = cs?.getPropertyValue('--v').trim() || '#8b7bff';
      const vRgb = cs?.getPropertyValue('--v-rgb').trim() || '139,123,255';
      return {
        background: bg,
        foreground: fg,
        cursor: accent,
        cursorAccent: bg,
        selectionBackground: `rgba(${vRgb}, 0.35)`,
      };
    };

    let mo = null;
    if (typeof MutationObserver === 'function') {
      mo = new MutationObserver(() => {
        if (term) term.options.theme = readTermTheme();
      });
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-accent', 'data-mode', 'data-bg', 'data-surface'] });
    }

    let connSeq = 0;
    const connect = async () => {
      const seq = ++connSeq;
      teardown();
      statusEl.textContent = 'Connexion…';
      try {
        await Promise.all([
          loadCssOnce('/vendor/xterm.css'),
          loadScriptOnce('/vendor/xterm.js'),
          loadScriptOnce('/vendor/xterm-fit.js'),
        ]);
        if (disposed || seq !== connSeq || !host.isConnected) return;
        if (!term) {
          term = new window.Terminal({
            cursorBlink: true,
            fontSize: 13,
            fontFamily: '"Geist Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            theme: readTermTheme(),
          });
          fitAddon = new window.FitAddon.FitAddon();
          term.loadAddon(fitAddon);
          term.open(host);
        } else {
          term.clear();
        }
        fitAddon.fit();
        const ticketRes = await api('POST', `/api/containers/${encodeURIComponent(id)}/exec/ticket`, { shell }, { node: targetNode });
        if (disposed || seq !== connSeq || !host.isConnected) return;
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(`${proto}//${location.host}/api/exec/ws?ticket=${encodeURIComponent(ticketRes.ticket)}&cols=${term.cols}&rows=${term.rows}`);
        ws.onmessage = ev => {
          let msg; try { msg = JSON.parse(ev.data); } catch { return; }
          if (msg.type === 'ready') {
            statusEl.textContent = `Connecté (${shell})`;
            term.focus();
          } else if (msg.type === 'out') {
            term.write(msg.data);
          } else if (msg.type === 'error') {
            statusEl.textContent = `Erreur : ${msg.error}`;
            toast(msg.error, 'err', 7000);
          } else if (msg.type === 'end') {
            statusEl.textContent = 'Session terminée';
          }
        };
        ws.onclose = () => {
          if (statusEl.textContent.startsWith('Connecté')) statusEl.textContent = 'Déconnecté';
        };
        ws.onerror = () => { statusEl.textContent = 'Erreur de connexion WebSocket'; };
        dataSub = term.onData(data => {
          if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'in', data }));
        });
        ro = new ResizeObserver(() => {
          if (!fitAddon || !term || !host.isConnected) return;
          try {
            fitAddon.fit();
            if (ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
            }
          } catch {}
        });
        ro.observe(host);
      } catch (e) {
        statusEl.textContent = `Erreur : ${e.message}`;
        toast(e.message, 'err', 7000);
      }
    };

    connect();
    return () => {
      disposed = true;
      teardown();
      try { mo?.disconnect(); } catch {}
      mo = null;
      try { term?.dispose(); } catch {}
      term = null;
    };
  }

  renderHead();
  show(tab);
}

/* Journaux en direct : flux SSE, filtre, nombre de lignes, suivi automatique du bas. Renvoie la fonction qui arrête le flux. */
function logsTab(body, id, targetNode) {
  const out = h('div.logs');
  let follow = true, filter = '', count = 0, es = null, tail = 300;
  const MAX = 5000;
  const followBtn = h('button.btn.sm', { onclick: () => { follow = !follow; paint(); if (follow) out.scrollTop = out.scrollHeight; } });
  const paint = () => { fill(followBtn, icon(follow ? 'pause' : 'arrow-down'), follow ? 'Suivi automatique' : 'Reprendre le suivi'); };
  paint();
  const tailSel = h('select.input', { style: 'width:auto', title: 'Nombre de lignes initiales', onchange: e => {
    tail = Number(e.target.value) || 300;
    es?.close();
    clear(out);
    count = 0;
    open();
  } }, [100, 300, 1000, 5000].map(n => h('option', { value: String(n), selected: n === 300 }, `${n} lignes`)));
  const input = h('input.input', { placeholder: 'Filtrer les lignes…', oninput: e => { filter = e.target.value.toLowerCase(); applyFilter(); } });
  const applyFilter = () => { for (const ln of out.querySelectorAll('.ln')) ln.hidden = !!filter && !ln.dataset.t.includes(filter); };
  const dlBtn = !targetNode || targetNode === 'local'
    ? h('a.btn.sm.ghost', { href: `/api/containers/${encodeURIComponent(id)}/logs?download=1&tail=${tail}`, download: '' }, icon('arrow-down'), '.log')
    : null;
  body.append(h('div.logbar', h('div.search', icon('search'), input), tailSel, followBtn, dlBtn), out);
  out.addEventListener('scroll', () => {
    const atBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 40;
    if (!atBottom && follow) { follow = false; paint(); } else if (atBottom && !follow) { follow = true; paint(); }
  });
  const note = (...kids) => out.append(h('div.note', kids));
  const open = () => {
    es = new EventSource(nodeUrl(`/api/containers/${encodeURIComponent(id)}/logs?tail=${tail}&passive=1`, targetNode));
    es.onmessage = onLine;
    es.addEventListener('end', () => { note('— fin du journal (conteneur arrêté) —'); es.close(); });
    // Pas de reconnexion automatique : elle renverrait les dernières lignes en double.
    es.onerror = () => { es.close(); note('— connexion perdue — ', h('button.btn.sm', { onclick: () => { clear(out); count = 0; open(); } }, 'Recharger')); };
  };
  const onLine = e => {
    let parsed;
    try { parsed = JSON.parse(e.data); } catch { return; }
    const { t, s, l } = parsed;
    const ln = h('div.ln' + (s === 2 ? '.e' : ''), t ? h('time', timeOnly(t)) : null, h('span', l));
    ln.dataset.t = l.toLowerCase();
    if (filter && !ln.dataset.t.includes(filter)) ln.hidden = true;
    out.append(ln);
    if (++count > MAX) out.querySelector('.ln')?.remove();
    if (follow) out.scrollTop = out.scrollHeight;
  };
  open();
  return () => es?.close();
}

function jobView(j) {
  const STATE = { queued: ['En attente', ''], running: ['En cours', '.update'], ok: ['Réussie', '.ok'], err: ['Échec', '.err'] };
  const [lbl, cls] = STATE[j.state];
  const pctVal = jobPct(j);
  return h('div.job',
    h('div.row', h('b', j.name), S.node === 'all' && j.nodeName ? h('span.chip.srvtag', j.nodeName) : null, h('span.chip' + cls, j.state === 'running' ? `${lbl} · ${pctVal} %` : lbl), j.by === 'automatique' ? h('span.chip.auto', 'automatique') : null, h('span.spacer'), h('span.faint', { style: 'font-size:12px' }, dateTime(j.at))),
    j.state === 'running' ? h('div.job-prog', h('span.faint', jobPhase(j)), progressBar(pctVal)) : null,
    j.steps.length ? h('div.steps', j.steps.map(s => h('div', h('time', timeOnly(s.at)), s.text))) : null,
    j.result && j.state === 'ok' ? h('p.muted', { style: 'margin-top:8px;font-size:13px' }, `Résultat : ${j.result}`) : null,
    j.error ? h('p.error', { style: 'margin-top:8px' }, j.error) : null,
    j.logs?.length ? h('pre', j.logs.join('\n')) : null);
}

function openEditContainerModal(c, detail, targetNode) {
  const rpSel = h('select.input',
    ['unless-stopped', 'always', 'on-failure', 'no'].map(v =>
      h('option', { value: v, selected: (detail?.restart || 'no') === v }, v)));
  const memIn = h('input.input', { type: 'number', min: 0, placeholder: 'ex. 512 (0 = illimité)' });
  const cpuIn = h('input.input', { type: 'number', min: 0, step: 0.25, placeholder: 'ex. 1.5 (0 = illimité)' });
  const envTa = h('textarea.input.mono', { rows: 5, placeholder: 'Variables existantes conservées.\nAjouter/modifier : CLE=VALEUR\nSupprimer une clé : -CLE' });
  const close = () => ov.remove();
  const saveBtn = h('button.btn.primary', {
    type: 'button',
    onclick: () => busy(saveBtn, async () => {
      try {
        const patch = { restart: rpSel.value };
        if (memIn.value !== '') patch.memLimitMb = Number(memIn.value) || 0;
        if (cpuIn.value !== '') patch.cpus = Number(cpuIn.value) || 0;
        if (envTa.value.trim()) patch.env = envTa.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        await api('POST', `/api/containers/${encodeURIComponent(c.id)}/edit`, patch, { node: targetNode });
        toast(`Conteneur ${c.name} recréé avec les nouveaux réglages`, 'ok');
        close();
        closeDrawer();
        await refreshOverview();
      } catch (e) { toast(e.message, 'err'); }
    }),
  }, icon('check'), 'Appliquer & recréer');
  const ov = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === ov) close(); } },
    h('div.box.glass', { style: 'width:min(540px,100%)' },
      h('h3', `Éditer ${c.name}`),
      h('p.faint', 'Recrée le conteneur avec ces nouveaux paramètres (rollback automatique en cas d’échec).'),
      h('div.field', h('label', 'Politique de redémarrage'), rpSel),
      h('div.row', { style: 'gap:10px' },
        h('div.field', { style: 'flex:1' }, h('label', 'Limite RAM (Mo)'), memIn),
        h('div.field', { style: 'flex:1' }, h('label', 'Limite CPU (cœurs)'), cpuIn)),
      h('div.field', h('label', 'Variables d’environnement (optionnel)'), envTa),
      h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler'), saveBtn)));
  document.body.append(ov);
}
