/* Page « Activité » : journal de ce qui s'est passé (mises à jour, démarrages, connexions…)
   + export CSV/JSON + événements Docker en temps réel. */

async function renderActivity() {
  const page = $('#page');
  let mode = 'audit';
  const box = h('div', h('div.skel', { style: 'height:240px' }));
  const seg = h('div.seg',
    h('button.on', { type: 'button', onclick: e => { mode = 'audit'; toggleSeg(e.currentTarget); load(); } }, 'Journal Dockage'),
    h('button', { type: 'button', onclick: e => { mode = 'events'; toggleSeg(e.currentTarget); load(); } }, 'Événements Docker'));
  const toggleSeg = btn => { for (const b of seg.children) b.classList.toggle('on', b === btn); };
  const csvBtn = h('a.btn.ghost', { href: '/api/log/export?format=csv', download: 'dockage-audit.csv' }, icon('arrow-down'), 'CSV');
  const jsonBtn = h('a.btn.ghost', { href: '/api/log/export?format=json', download: 'dockage-audit.json' }, icon('arrow-down'), 'JSON');

  page.append(h('div.page',
    pageHead('Activité', 'Ce qui a été fait, par vous ou automatiquement.', csvBtn, jsonBtn),
    h('div.toolbar', seg),
    box));

  async function load() {
    fill(box, h('div.skel', { style: 'height:240px' }));
    if (mode === 'events') {
      let data;
      try { data = await api('GET', '/api/events?limit=150'); } catch (e) { fill(box, h('p.error', e.message)); return; }
      const evs = data.events || [];
      if (!evs.length) { fill(box, h('div.glass.empty', icon('activity', 'big'), h('h3', 'Aucun événement Docker récent'))); return; }
      fill(box, h('div.glass', { style: 'border-radius:var(--r2)' }, evs.map(ev => {
        const isErr = ev.action === 'oom' || ev.action === 'health_status: unhealthy' || (ev.action === 'die' && ev.exitCode);
        return h('div.logrow',
          h('time', dateTime(ev.at)),
          h('span.lv.' + (isErr ? 'err' : 'info')),
          h('div', h('b', ev.action), ev.container ? h('span.tg', ' · ', ev.container) : null, ev.exitCode !== null && ev.exitCode !== undefined ? h('span.faint', ` (code ${ev.exitCode})`) : null),
          h('span.ip.mono', ev.id || ''));
      })));
      return;
    }
    let log;
    try { log = await api('GET', '/api/log'); } catch (e) { fill(box, h('p.error', e.message)); return; }
    if (!log.length) { fill(box, h('div.glass.empty', icon('activity', 'big'), h('h3', 'Rien pour l’instant'))); return; }
    fill(box, h('div.glass', { style: 'border-radius:var(--r2)' }, log.map(l =>
      h('div.logrow', h('time', dateTime(l.at)), h('span.lv.' + (l.level || 'info')), h('div', h('b', l.action), l.target ? h('span.tg', ' · ', l.target) : null), h('span.ip', l.ip || '')))));
  }

  await load();
}
