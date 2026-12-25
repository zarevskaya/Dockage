'use strict';
/* Édition d'un conteneur existant (variables d'environnement, ports publiés, politique de redémarrage,
   limites CPU/RAM) suivie d'une recréation sécurisée avec conservation du reste de la configuration. */
const docker = require('./docker');
const { createConfig } = require('./recreate');
const { sleep, blocker, SELF_LABELS } = require('./core');

function parseEnvList(env) {
  if (!Array.isArray(env)) return null;
  const out = [];
  for (const line of env) {
    const s = String(line || '');
    if (!s || !s.includes('=')) continue;
    const eq = s.indexOf('=');
    const key = s.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    out.push(`${key}=${s.slice(eq + 1)}`);
  }
  return out;
}

function parsePortBindings(ports) {
  if (!Array.isArray(ports)) return null;
  const bindings = {};
  const exposed = {};
  for (const p of ports) {
    if (!p || typeof p !== 'object') continue;
    const priv = Number(p.private || p.container);
    const pub = Number(p.public || p.host);
    const proto = String(p.type || p.proto || 'tcp').toLowerCase() === 'udp' ? 'udp' : 'tcp';
    if (!Number.isInteger(priv) || priv < 1 || priv > 65535) continue;
    const key = `${priv}/${proto}`;
    exposed[key] = {};
    if (Number.isInteger(pub) && pub >= 1 && pub <= 65535) {
      if (!bindings[key]) bindings[key] = [];
      bindings[key].push({ HostIp: String(p.ip || '0.0.0.0'), HostPort: String(pub) });
    }
  }
  return { bindings, exposed };
}

const VALID_RESTART = new Set(['no', 'always', 'unless-stopped', 'on-failure']);

async function editAndRecreate(info, patch = {}, { selfLabels = SELF_LABELS, timing = {} } = {}) {
  const why = blocker(info, { selfLabels });
  if (why) throw Object.assign(new Error(`Édition impossible : ${why}`), { status: 409 });

  const name = String(info.Name || '').replace(/^\//, '');
  const body = createConfig(info, info.Image);

  // Env
  if (patch.env !== undefined) {
    const nextEnv = parseEnvList(patch.env);
    if (nextEnv) body.Env = nextEnv;
  }

  // RestartPolicy
  if (patch.restart !== undefined) {
    const rp = String(patch.restart || 'no');
    if (VALID_RESTART.has(rp)) {
      body.HostConfig = body.HostConfig || {};
      body.HostConfig.RestartPolicy = { Name: rp, ...(rp === 'on-failure' ? { MaximumRetryCount: 5 } : {}) };
    }
  }

  // Ports
  if (patch.ports !== undefined) {
    const parsed = parsePortBindings(patch.ports);
    if (parsed) {
      body.ExposedPorts = parsed.exposed;
      body.HostConfig = body.HostConfig || {};
      body.HostConfig.PortBindings = parsed.bindings;
    }
  }

  // Limites CPU / RAM
  if (patch.memLimitMb !== undefined) {
    const mb = Number(patch.memLimitMb);
    body.HostConfig = body.HostConfig || {};
    body.HostConfig.Memory = Number.isFinite(mb) && mb > 0 ? Math.round(mb * 1024 * 1024) : 0;
  }
  if (patch.cpus !== undefined) {
    const cpus = Number(patch.cpus);
    body.HostConfig = body.HostConfig || {};
    body.HostConfig.NanoCpus = Number.isFinite(cpus) && cpus > 0 ? Math.round(cpus * 1e9) : 0;
  }

  const backupName = `${name}-dockage-edit-old`;
  const wasRunning = !!info.State?.Running;
  const nets = Object.entries(info.NetworkSettings?.Networks || {});

  // 1. Arrêt et renommage temporaire de l'ancien conteneur
  if (wasRunning) await docker.stop(info.Id, 15).catch(() => {});
  await docker.remove(backupName, true).catch(() => {});
  await docker.rename(info.Id, backupName);

  let newId = null;
  try {
    const created = await docker.create(name, body);
    newId = created.Id;
    // Reconnecter aux réseaux secondaires
    const primaryNet = body.HostConfig?.NetworkMode;
    for (const [netName, netInfo] of nets) {
      if (netName === primaryNet || netName === 'none' || netName === 'host') continue;
      const ep = {};
      if (Array.isArray(netInfo.Aliases) && netInfo.Aliases.length) ep.Aliases = netInfo.Aliases;
      await docker.connect(netName, newId, ep).catch(() => {});
    }
    if (wasRunning) {
      await docker.start(newId);
      await sleep(timing.grace ?? 400);
    }
    await docker.remove(backupName, true).catch(() => {});
    return { name, newId };
  } catch (e) {
    // Rollback complet en cas d'erreur
    if (newId) await docker.remove(newId, true).catch(() => {});
    await docker.rename(info.Id, name).catch(() => {});
    if (wasRunning) await docker.start(info.Id).catch(() => {});
    throw e;
  }
}

module.exports = { editAndRecreate, parseEnvList, parsePortBindings };
