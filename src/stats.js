'use strict';
/* Consommation des conteneurs (processeur, mémoire, réseau), relevée seulement quand une page la demande.
   On garde les 60 derniers relevés de chaque conteneur pour dessiner les petits graphiques. */
const docker = require('./docker');

const history = new Map();   // id → [{ t, cpu, mem, memLimit, rx, tx }]
const KEEP = 60;
let lastSweep = 0, sweeping = null;

// Pourcentage du processeur (100 % = un cœur entier, comme « docker stats »).
function cpuPercent(s) {
  const cpu = s.cpu_stats, pre = s.precpu_stats;
  if (!cpu?.cpu_usage || !pre?.cpu_usage) return null;
  const dc = cpu.cpu_usage.total_usage - pre.cpu_usage.total_usage;
  const ds = (cpu.system_cpu_usage || 0) - (pre.system_cpu_usage || 0);
  const n = cpu.online_cpus || cpu.cpu_usage.percpu_usage?.length || 1;
  return ds > 0 && dc >= 0 ? (dc / ds) * n * 100 : null;
}
// Mémoire réellement utilisée (sans le cache de fichiers, comme « docker stats »).
function memUsed(m) {
  if (!m?.usage) return 0;
  const cache = m.stats?.inactive_file ?? m.stats?.total_inactive_file ?? 0;
  return Math.max(0, m.usage - cache);
}

/* Relève tous les conteneurs en marche, au plus toutes les 2 secondes quel que soit le nombre de pages ouvertes.
   Avec « one-shot », Docker ne donne pas l'écart de temps processeur : on le calcule avec le relevé précédent. */
const prevCpu = new Map();
const STATS_POOL = 8;
async function sweep() {
  if (sweeping) return sweeping;
  if (Date.now() - lastSweep < 2000) return;
  sweeping = (async () => {
    const list = (await docker.containers()).filter(c => c.State === 'running');
    const alive = new Set(list.map(c => c.Id));
    const queue = [...list];
    const workers = Math.min(STATS_POOL, queue.length);
    await Promise.all(Array.from({ length: workers }, async () => {
      for (let c; (c = queue.shift());) {
        try {
          const s = await docker.stats(c.Id);
          const prev = prevCpu.get(c.Id);
          if (prev && !s.precpu_stats?.system_cpu_usage) s.precpu_stats = prev;
          prevCpu.set(c.Id, s.cpu_stats);
          let rx = 0, tx = 0;
          for (const n of Object.values(s.networks || {})) { rx += n.rx_bytes || 0; tx += n.tx_bytes || 0; }
          const h = history.get(c.Id) || [];
          h.push({ t: Date.now(), cpu: cpuPercent(s), mem: memUsed(s.memory_stats), memLimit: s.memory_stats?.limit || 0, rx, tx });
          if (h.length > KEEP) h.shift();
          history.set(c.Id, h);
        } catch {}
      }
    }));
    for (const id of history.keys()) if (!alive.has(id)) { history.delete(id); prevCpu.delete(id); }
  })().catch(() => {}).finally(() => { lastSweep = Date.now(); sweeping = null; });
  return sweeping;
}

async function snapshot() {
  await sweep();
  return Object.fromEntries([...history].map(([id, h]) => [id, h]));
}

module.exports = { snapshot, cpuPercent, memUsed };
