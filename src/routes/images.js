'use strict';
// Nettoyage des images inutilisées (local, serveur distant ou multi-serveurs).
const core = require('../core');
const { db, audit } = require('../store');
const agents = require('../agents');
const { nodeOf, failNode, FANOUT_TIMEOUT_MS } = require('./containers');

module.exports = router => {
  router.get('/api/images/unused', async ({ send, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      const online = agents.listAgents().filter(a => a.online);
      const [localImgs, ...remoteImgs] = await Promise.all([
        core.listUnusedImages(db.replaced).then(l => l.map(i => ({ ...i, nodeId: 'local', nodeName: agents.getLocalName(), readOnly: false })), () => []),
        ...online.map(a => agents.call(a.id, 'images.unused', {}, { timeout: FANOUT_TIMEOUT_MS }).then(
          l => (Array.isArray(l) ? l : []).map(i => ({ ...i, nodeId: a.id, nodeName: a.name, readOnly: a.readOnly })),
          () => [],
        )),
      ]);
      return send(200, [...localImgs, ...remoteImgs.flat()].sort((a, b) => b.size - a.size));
    }
    if (node) { try { return send(200, await agents.call(node, 'images.unused')); } catch (e) { return failNode(send, e); } }
    try { send(200, await core.listUnusedImages(db.replaced)); } catch (e) { send(502, { error: e.message }); }
  });

  router.post('/api/images/prune', async ({ req, send, body, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      if (!Array.isArray(body.targets) || body.targets.length > 65) {
        return send(400, { error: 'Liste de serveurs invalide' });
      }
      let removed = 0, freed = 0;
      const errors = [];
      await Promise.all(body.targets.map(async t => {
        if (!t || typeof t !== 'object' || typeof t.node !== 'string' || !Array.isArray(t.ids)) return;
        if (t.node === 'local') {
          try {
            const r = await core.pruneUnusedImages(t.ids, db.replaced);
            removed += r.removed;
            freed += r.freed;
            for (const er of r.errors) errors.push(`[Local] ${er}`);
          } catch (e) { errors.push(`[Local] ${e.message}`); }
          return;
        }
        if (!agents.AGENT_ID_RE.test(t.node)) return;
        const a = agents.getAgent(t.node);
        const label = a?.name || t.node;
        try {
          const r = await agents.call(t.node, 'images.prune', { ids: t.ids }, { timeout: 60000 });
          removed += r?.removed || 0;
          freed += r?.freed || 0;
          for (const er of r?.errors || []) errors.push(`[${label}] ${er}`);
        } catch (e) { errors.push(`[${label}] ${e.message}`); }
      }));
      if (removed) audit(req, 'nettoyage des images (multi-serveurs)', `${removed} image(s), ${Math.round(freed / 1048576)} Mo libérés`, 'ok');
      return send(200, { removed, freed, errors });
    }
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'images.prune', { ids: body.ids }, { timeout: 60000 });
        if (r?.removed) audit(req, 'nettoyage des images', `[${a?.name || node}] ${r.removed} image(s), ${Math.round(r.freed / 1048576)} Mo libérés`, 'ok');
        return send(200, r);
      } catch (e) { return failNode(send, e); }
    }
    const r = await core.pruneUnusedImages(body.ids, db.replaced);
    if (r.removed) audit(req, 'nettoyage des images', `${r.removed} image(s), ${Math.round(r.freed / 1048576)} Mo libérés`, 'ok');
    send(200, r);
  });
};
