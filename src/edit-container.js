'use strict';
/* Édition d'un conteneur existant (variables d'environnement fusionnées par clé, ports publiés,
   politique de redémarrage, limites CPU/RAM) suivie d'une recréation sécurisée avec rollback automatique. */
const docker = require('./docker');
const { createConfig, health } = require('./recreate');
const { blocker, SELF_LABELS } = require('./core');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const TEST_TIMING = process.env.DOCKAGE_TEST_TIMING === '1' ? { poll: 20, grace: 80, healthMax: 500 } : {};

function mergeEnvList(currentEnv, patchEnv) {
  if (!Array.isArray(patchEnv)) return currentEnv;
  const map = new Map();
  for (const entry of currentEnv || []) {
    const s = String(entry || '');
    const eq = s.indexOf('=');
    if (eq > 0) map.set(s.slice(0, eq), s.slice(eq + 1));
  }
  for (const raw of patchEnv) {
    const s = String(raw || '').trim();
    if (!s) continue;
    // Syntaxe « -CLE » pour retirer explicitement une variable existante
    if (s.startsWith('-') && !s.includes('=')) {
      const rmKey = s.slice(1).trim();
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(rmKey)) map.delete(rmKey);
      continue;
    }
    const eq = s.indexOf('=');
    if (eq <= 0) continue;
    const key = s.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    map.set(key, s.slice(eq + 1));
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`);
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
  let oldImage = null;
  try { oldImage = await docker.inspectImage(info.Image); } catch {}
  const { body, networks } = createConfig(info, oldImage);

  // Env : fusion non destructive (les variables existantes non citées sont préservées)
  if (patch.env !== undefined) {
    body.Env = mergeEnvList(body.Env, patch.env);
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
      body.ExposedPorts = { ...(body.ExposedPorts || {}), ...parsed.exposed };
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

  if (wasRunning) await docker.stop(info.Id, info.Config?.StopTimeout ?? 15).catch(() => {});
  await docker.remove(backupName, true).catch(() => {});
  await docker.rename(info.Id, backupName);

  let newId = null;
  try {
    const created = await docker.create(name, body);
    newId = created.Id;
    for (const n of networks) {
      await docker.connect(n.name, newId, n.endpoint);
    }
    if (wasRunning) {
      await docker.start(newId);
      const t = { ...TEST_TIMING, ...timing };
      const since = Date.now();
      const poll = t.poll ?? 250;
      const checkTiming = { grace: t.grace ?? 1500, healthMax: t.healthMax ?? 30000 };
      for (;;) {
        await sleep(poll);
        const verdict = health(await docker.inspect(newId), since, Date.now(), checkTiming);
        if (verdict === 'ok') break;
        if (verdict !== 'wait') throw new Error(`le conteneur recréé ${verdict}`);
      }
    }
    await docker.remove(backupName, true).catch(() => {});
    return { name, newId };
  } catch (e) {
    if (newId) await docker.remove(newId, true).catch(() => {});
    else await docker.remove(name, true).catch(() => {});
    await docker.rename(info.Id, name).catch(() => {});
    if (wasRunning) await docker.start(info.Id).catch(() => {});
    throw e;
  }
}

module.exports = { editAndRecreate, mergeEnvList, parsePortBindings };
