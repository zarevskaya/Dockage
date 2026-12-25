'use strict';
// Nettoyage des images inutilisées (local, serveur distant ou multi-serveurs).
const core = require('../core');
const docker = require('../docker');
const { db, audit } = require('../store');
const agents = require('../agents');
const { nodeOf, fail, failNode, FANOUT_TIMEOUT_MS } = require('./containers');

async function listLocalImages() {
  const [imgs, ctrs] = await Promise.all([docker.images(), docker.containers()]);
  const usedBy = new Map();
  for (const c of ctrs || []) {
    if (!usedBy.has(c.ImageID)) usedBy.set(c.ImageID, []);
    usedBy.get(c.ImageID).push(core.nameOf(c));
  }
  return (imgs || []).map(i => ({
    id: i.Id,
    tags: (i.RepoTags || []).filter(t => t !== '<none>:<none>'),
    size: i.Size || 0,
    created: i.Created || 0,
    inUse: usedBy.has(i.Id),
    containers: (usedBy.get(i.Id) || []).sort(),
  })).sort((a, b) => Number(b.inUse) - Number(a.inUse) || b.size - a.size);
}

module.exports = router => {
  router.get('/api/images', async ({ send, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      const online = agents.listAgents().filter(a => a.online);
      const [localImgs, ...remoteImgs] = await Promise.all([
        listLocalImages().then(l => l.map(i => ({ ...i, nodeId: 'local', nodeName: agents.getLocalName(), readOnly: false })), () => []),
        ...online.map(a => agents.call(a.id, 'images.list', {}, { timeout: FANOUT_TIMEOUT_MS }).then(
          l => (Array.isArray(l) ? l : []).map(i => ({ ...i, nodeId: a.id, nodeName: a.name, readOnly: a.readOnly })),
          () => [],
        )),
      ]);
      return send(200, [...localImgs, ...remoteImgs.flat()]);
    }
    if (node) { try { return send(200, await agents.call(node, 'images.list')); } catch (e) { return failNode(send, e); } }
    try { send(200, await listLocalImages()); } catch (e) { fail(send, e); }
  });

  router.post('/api/images/pull', async ({ req, send, body, q }) => {
    const ref = String(body.ref || '').trim();
    if (!ref || ref.length > 300 || /\s/.test(ref)) return send(400, { error: 'Référence d’image invalide (ex. nginx:latest)' });
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'images.pull', { ref }, { timeout: 300000 });
        audit(req, 'image téléchargée', `[${a?.name || node}] ${ref}`, 'ok');
        return send(200, r);
      } catch (e) { return failNode(send, e); }
    }
    try {
      await docker.pull(ref);
      audit(req, 'image téléchargée', ref, 'ok');
      send(200, { pulled: ref });
    } catch (e) { fail(send, e); }
  });

  router.delete(/^\/api\/images\/([A-Za-z0-9:._-]{7,128})$/, async ({ req, send, params: [id], q }) => {
    const force = q.get('force') === '1';
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'images.remove', { id, force });
        audit(req, 'image supprimée', `[${a?.name || node}] ${id.slice(0, 20)}`, 'ok');
        return send(200, r);
      } catch (e) { return failNode(send, e); }
    }
    try {
      await docker.removeImage(id, force);
      audit(req, 'image supprimée', id.slice(0, 20), 'ok');
      send(200, { removed: id });
    } catch (e) { fail(send, e); }
  });

  router.post('/api/images/build-cache/prune', async ({ req, send, body, q }) => {
    const all = !!body.all;
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'images.buildCachePrune', { all }, { timeout: 120000 });
        audit(req, 'cache de build nettoyé', `[${a?.name || node}] ${Math.round((r?.reclaimed || 0) / 1048576)} Mo libérés`, 'ok');
        return send(200, r);
      } catch (e) { return failNode(send, e); }
    }
    try {
      const r = await docker.pruneBuildCache(all);
      const reclaimed = r?.SpaceReclaimed || 0;
      audit(req, 'cache de build nettoyé', `${Math.round(reclaimed / 1048576)} Mo libérés`, 'ok');
      send(200, { reclaimed, cachesDeleted: r?.CachesDeleted || [] });
    } catch (e) { fail(send, e); }
  });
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
