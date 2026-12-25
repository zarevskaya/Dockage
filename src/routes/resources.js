'use strict';
// Réseaux et volumes Docker : inventaire, création, suppression et nettoyage (local, distant ou multi-serveurs).
const docker = require('../docker');
const core = require('../core');
const { audit } = require('../store');
const agents = require('../agents');
const { nodeOf, fail, failNode, FANOUT_TIMEOUT_MS } = require('./containers');

const SYSTEM_NETS = new Set(['bridge', 'host', 'none']);
const RES_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const NET_DRIVERS = new Set(['bridge', 'overlay', 'macvlan', 'ipvlan', 'null']);
const CIDR_RE = /^[0-9a-fA-F:.]{3,45}\/\d{1,3}$/;
const IP_RE = /^[0-9a-fA-F:.]{3,45}$/;

async function listLocalNetworks() {
  const [nets, containers] = await Promise.all([
    docker.networks(),
    docker.containers().catch(() => []),
  ]);
  const byNet = new Map();
  for (const c of containers || []) {
    const cname = core.nameOf(c);
    const nw = c.NetworkSettings?.Networks || {};
    for (const [nName, info] of Object.entries(nw)) {
      const key = info?.NetworkID || nName;
      if (!byNet.has(key)) byNet.set(key, []);
      byNet.get(key).push({
        id: c.Id,
        name: cname,
        state: c.State || 'exited',
        ipv4: info?.IPAddress || '',
      });
    }
  }
  return (Array.isArray(nets) ? nets : []).map(n => {
    const cfg = n.IPAM?.Config?.[0] || {};
    const attached = byNet.get(n.Id) || byNet.get(n.Name) || Object.entries(n.Containers || {}).map(([id, v]) => ({
      id,
      name: String(v?.Name || id.slice(0, 12)).replace(/^\//, ''),
      state: 'running',
      ipv4: String(v?.IPv4Address || '').split('/')[0],
    }));
    return {
      id: n.Id,
      name: n.Name,
      driver: n.Driver || 'bridge',
      scope: n.Scope || 'local',
      internal: !!n.Internal,
      attachable: !!n.Attachable,
      subnet: cfg.Subnet || '',
      gateway: cfg.Gateway || '',
      created: n.Created || '',
      system: SYSTEM_NETS.has(n.Name),
      containers: attached.sort((a, b) => a.name.localeCompare(b.name)),
    };
  }).sort((a, b) => Number(a.system) - Number(b.system) || a.name.localeCompare(b.name));
}

async function listLocalVolumes() {
  const [volRes, containers, df] = await Promise.all([
    docker.volumes(),
    docker.containers().catch(() => []),
    docker.systemDf().catch(() => null),
  ]);
  const usageByName = new Map();
  for (const v of df?.Volumes || []) {
    if (v?.Name) usageByName.set(v.Name, { size: v.UsageData?.Size ?? -1, refCount: v.UsageData?.RefCount ?? 0 });
  }
  const byVol = new Map();
  for (const c of containers || []) {
    const cname = core.nameOf(c);
    for (const m of c.Mounts || []) {
      if (m?.Type === 'volume' && m.Name) {
        if (!byVol.has(m.Name)) byVol.set(m.Name, []);
        byVol.get(m.Name).push({ id: c.Id, name: cname, state: c.State || 'exited', rw: m.RW !== false });
      }
    }
  }
  return (volRes?.Volumes || []).map(v => {
    const u = usageByName.get(v.Name);
    const attached = byVol.get(v.Name) || [];
    const size = Number.isFinite(v.UsageData?.Size) && v.UsageData.Size >= 0
      ? v.UsageData.Size
      : (u && u.size >= 0 ? u.size : null);
    const refCount = Math.max(attached.length, u?.refCount || 0, v.UsageData?.RefCount || 0);
    return {
      name: v.Name,
      driver: v.Driver || 'local',
      scope: v.Scope || 'local',
      mountpoint: v.Mountpoint || '',
      created: v.CreatedAt || '',
      size,
      refCount,
      inUse: refCount > 0,
      containers: attached.sort((a, b) => a.name.localeCompare(b.name)),
    };
  }).sort((a, b) => Number(b.inUse) - Number(a.inUse) || a.name.localeCompare(b.name));
}

module.exports = router => {
  /* ---------- Réseaux ---------- */
  router.get('/api/networks', async ({ send, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      const online = agents.listAgents().filter(a => a.online);
      const [localList, ...remoteLists] = await Promise.all([
        listLocalNetworks().then(l => l.map(x => ({ ...x, nodeId: 'local', nodeName: agents.getLocalName(), readOnly: false })), () => []),
        ...online.map(a => agents.call(a.id, 'networks.list', {}, { timeout: FANOUT_TIMEOUT_MS }).then(
          l => (Array.isArray(l) ? l : []).map(x => ({ ...x, nodeId: a.id, nodeName: a.name, readOnly: a.readOnly })),
          () => [],
        )),
      ]);
      return send(200, [...localList, ...remoteLists.flat()]);
    }
    if (node) {
      try {
        const a = agents.getAgent(node);
        const l = await agents.call(node, 'networks.list');
        return send(200, (Array.isArray(l) ? l : []).map(x => ({ ...x, nodeId: node, nodeName: a?.name || node, readOnly: !!a?.readOnly })));
      } catch (e) { return failNode(send, e); }
    }
    try { send(200, await listLocalNetworks()); } catch (e) { fail(send, e); }
  });

  router.post('/api/networks', async ({ req, send, body, q }) => {
    const name = String(body.name || '').trim();
    const driver = String(body.driver || 'bridge').trim();
    const subnet = String(body.subnet || '').trim();
    const gateway = String(body.gateway || '').trim();
    const internal = !!body.internal;
    if (!RES_NAME_RE.test(name)) return send(400, { error: 'Nom de réseau invalide (lettres, chiffres, . _ -)' });
    if (!NET_DRIVERS.has(driver)) return send(400, { error: 'Pilote réseau non supporté' });
    if (subnet && !CIDR_RE.test(subnet)) return send(400, { error: 'Sous-réseau CIDR invalide (ex. 172.30.0.0/16)' });
    if (gateway && !IP_RE.test(gateway)) return send(400, { error: 'Passerelle IP invalide' });
    const payload = {
      Name: name,
      Driver: driver,
      Internal: internal,
      CheckDuplicate: true,
      ...(subnet ? { IPAM: { Config: [{ Subnet: subnet, ...(gateway ? { Gateway: gateway } : {}) }] } } : {}),
    };
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'networks.create', { payload });
        audit(req, 'réseau créé', `[${a?.name || node}] ${name} (${driver})`, 'ok');
        return send(200, r || { ok: true });
      } catch (e) { return failNode(send, e); }
    }
    try {
      const r = await docker.createNetwork(payload);
      audit(req, 'réseau créé', `${name} (${driver})`, 'ok');
      send(200, { id: r?.Id || '', name });
    } catch (e) { fail(send, e); }
  });

  router.get(/^\/api\/networks\/([a-f0-9]{12,64})$/, async ({ send, params: [id], q }) => {
    const node = nodeOf(q);
    if (node) {
      try { return send(200, await agents.call(node, 'networks.inspect', { id })); }
      catch (e) { return failNode(send, e); }
    }
    try { send(200, await docker.inspectNetwork(id)); } catch (e) { fail(send, e); }
  });

  router.post(/^\/api\/networks\/([a-f0-9]{12,64})\/connect$/, async ({ req, send, params: [id], body, q }) => {
    const containerId = String(body.containerId || '').trim();
    if (!core.ID_RE.test(containerId) && !core.NAME_RE.test(containerId)) {
      return send(400, { error: 'Identifiant ou nom de conteneur invalide' });
    }
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        await agents.call(node, 'networks.connect', { netId: id, containerId });
        audit(req, 'conteneur connecté au réseau', `[${a?.name || node}] ${containerId.slice(0, 12)} → ${id.slice(0, 12)}`, 'ok');
        return send(200, {});
      } catch (e) { return failNode(send, e); }
    }
    try {
      await docker.connect(id, containerId, {});
      audit(req, 'conteneur connecté au réseau', `${containerId.slice(0, 12)} → ${id.slice(0, 12)}`, 'ok');
      send(200, {});
    } catch (e) { fail(send, e); }
  });

  router.post(/^\/api\/networks\/([a-f0-9]{12,64})\/disconnect$/, async ({ req, send, params: [id], body, q }) => {
    const containerId = String(body.containerId || '').trim();
    if (!core.ID_RE.test(containerId) && !core.NAME_RE.test(containerId)) {
      return send(400, { error: 'Identifiant ou nom de conteneur invalide' });
    }
    const force = !!body.force;
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        await agents.call(node, 'networks.disconnect', { netId: id, containerId, force });
        audit(req, 'conteneur déconnecté du réseau', `[${a?.name || node}] ${containerId.slice(0, 12)} ← ${id.slice(0, 12)}`, 'ok');
        return send(200, {});
      } catch (e) { return failNode(send, e); }
    }
    try {
      await docker.disconnect(id, containerId, force);
      audit(req, 'conteneur déconnecté du réseau', `${containerId.slice(0, 12)} ← ${id.slice(0, 12)}`, 'ok');
      send(200, {});
    } catch (e) { fail(send, e); }
  });

  router.delete(/^\/api\/networks\/([a-f0-9]{12,64})$/, async ({ req, send, params: [id], q }) => {
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        await agents.call(node, 'networks.remove', { id });
        audit(req, 'réseau supprimé', `[${a?.name || node}] ${id.slice(0, 12)}`, 'ok');
        return send(200, {});
      } catch (e) { return failNode(send, e); }
    }
    try {
      const info = await docker.inspectNetwork(id).catch(() => null);
      if (info && SYSTEM_NETS.has(info.Name)) return send(409, { error: 'Impossible de supprimer un réseau système Docker.' });
      await docker.removeNetwork(id);
      audit(req, 'réseau supprimé', info?.Name || id.slice(0, 12), 'ok');
      send(200, {});
    } catch (e) { fail(send, e); }
  });

  router.post('/api/networks/prune', async ({ req, send, q }) => {
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'networks.prune');
        const n = r?.NetworksDeleted?.length || 0;
        if (n) audit(req, 'nettoyage des réseaux', `[${a?.name || node}] ${n} réseau(x)`, 'ok');
        return send(200, { removed: n, names: r?.NetworksDeleted || [] });
      } catch (e) { return failNode(send, e); }
    }
    try {
      const r = await docker.pruneNetworks();
      const names = r?.NetworksDeleted || [];
      if (names.length) audit(req, 'nettoyage des réseaux', `${names.length} réseau(x)`, 'ok');
      send(200, { removed: names.length, names });
    } catch (e) { fail(send, e); }
  });

  /* ---------- Volumes ---------- */
  router.get('/api/volumes', async ({ send, q }) => {
    const node = nodeOf(q);
    if (node === 'all') {
      const online = agents.listAgents().filter(a => a.online);
      const [localList, ...remoteLists] = await Promise.all([
        listLocalVolumes().then(l => l.map(x => ({ ...x, nodeId: 'local', nodeName: agents.getLocalName(), readOnly: false })), () => []),
        ...online.map(a => agents.call(a.id, 'volumes.list', {}, { timeout: FANOUT_TIMEOUT_MS }).then(
          l => (Array.isArray(l) ? l : []).map(x => ({ ...x, nodeId: a.id, nodeName: a.name, readOnly: a.readOnly })),
          () => [],
        )),
      ]);
      return send(200, [...localList, ...remoteLists.flat()]);
    }
    if (node) {
      try {
        const a = agents.getAgent(node);
        const l = await agents.call(node, 'volumes.list');
        return send(200, (Array.isArray(l) ? l : []).map(x => ({ ...x, nodeId: node, nodeName: a?.name || node, readOnly: !!a?.readOnly })));
      } catch (e) { return failNode(send, e); }
    }
    try { send(200, await listLocalVolumes()); } catch (e) { fail(send, e); }
  });

  router.post('/api/volumes', async ({ req, send, body, q }) => {
    const name = String(body.name || '').trim();
    const driver = String(body.driver || 'local').trim();
    if (!RES_NAME_RE.test(name)) return send(400, { error: 'Nom de volume invalide (lettres, chiffres, . _ -)' });
    if (!/^[a-z0-9_.-]{1,40}$/i.test(driver)) return send(400, { error: 'Pilote de volume invalide' });
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'volumes.create', { Name: name, Driver: driver });
        audit(req, 'volume créé', `[${a?.name || node}] ${name}`, 'ok');
        return send(200, r || { name });
      } catch (e) { return failNode(send, e); }
    }
    try {
      const r = await docker.createVolume({ Name: name, Driver: driver });
      audit(req, 'volume créé', `${name} (${driver})`, 'ok');
      send(200, { name: r?.Name || name });
    } catch (e) { fail(send, e); }
  });

  router.get(/^\/api\/volumes\/([A-Za-z0-9][A-Za-z0-9_.-]{0,127})$/, async ({ send, params: [name], q }) => {
    const node = nodeOf(q);
    if (node) {
      try { return send(200, await agents.call(node, 'volumes.inspect', { name })); }
      catch (e) { return failNode(send, e); }
    }
    try { send(200, await docker.inspectVolume(name)); } catch (e) { fail(send, e); }
  });

  router.delete(/^\/api\/volumes\/([A-Za-z0-9][A-Za-z0-9_.-]{0,127})$/, async ({ req, send, params: [name], q }) => {
    const force = q.get('force') === '1';
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        await agents.call(node, 'volumes.remove', { name, force });
        audit(req, 'volume supprimé', `[${a?.name || node}] ${name}`, 'ok');
        return send(200, {});
      } catch (e) { return failNode(send, e); }
    }
    try {
      await docker.removeVolume(name, force);
      audit(req, 'volume supprimé', name, 'ok');
      send(200, {});
    } catch (e) { fail(send, e); }
  });

  router.post('/api/volumes/prune', async ({ req, send, q }) => {
    const node = nodeOf(q);
    if (node) {
      try {
        const a = agents.getAgent(node);
        const r = await agents.call(node, 'volumes.prune');
        const n = r?.VolumesDeleted?.length || 0;
        const freed = r?.SpaceReclaimed || 0;
        if (n) audit(req, 'nettoyage des volumes', `[${a?.name || node}] ${n} volume(s)`, 'ok');
        return send(200, { removed: n, freed, names: r?.VolumesDeleted || [] });
      } catch (e) { return failNode(send, e); }
    }
    try {
      const r = await docker.pruneVolumes();
      const names = r?.VolumesDeleted || [];
      const freed = r?.SpaceReclaimed || 0;
      if (names.length) audit(req, 'nettoyage des volumes', `${names.length} volume(s), ${Math.round(freed / 1048576)} Mo libérés`, 'ok');
      send(200, { removed: names.length, freed, names });
    } catch (e) { fail(send, e); }
  });
};

module.exports.listLocalNetworks = listLocalNetworks;
module.exports.listLocalVolumes = listLocalVolumes;
