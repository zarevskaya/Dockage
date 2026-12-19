/* Page « Activité » : journal de ce qui s'est passé (mises à jour, démarrages, connexions…). */

async function renderActivity() {
  const page = $('#page');
  const box = h('div', h('div.skel', { style: 'height:240px' }));
  page.append(h('div.page', pageHead('Activité', 'Ce qui a été fait, par vous ou automatiquement.'), box));
  let log;
  try { log = await api('GET', '/api/log'); } catch (e) { fill(box, h('p.error', e.message)); return; }
  if (!log.length) { fill(box, h('div.glass.empty', icon('activity', 'big'), h('h3', 'Rien pour l’instant'))); return; }
  fill(box, h('div.glass', { style: 'border-radius:var(--r2)' }, log.map(l =>
    h('div.logrow', h('time', dateTime(l.at)), h('span.lv.' + (l.level || 'info')), h('div', h('b', l.action), l.target ? h('span.tg', ' · ', l.target) : null), h('span.ip', l.ip || '')))));
}
