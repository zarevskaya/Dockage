'use strict';
/* Processeur du NAS entier, cœur par cœur, d'après /proc/stat (dans un conteneur Docker, ce fichier donne les
   compteurs de toute la machine). Lecture seule, aucun droit en plus. Relevé seulement quand une page le demande,
   au plus toutes les 2 secondes ; on garde les 60 derniers relevés pour les petits graphiques. */
const fs = require('fs');

const KEEP = 60;
let prev = null, last = 0, pending = null, cores = 0, memTotal = 0;
const history = [];

/* Ligne « cpuN user nice system idle iowait irq softirq steal guest guest_nice » (en centièmes de seconde).
   guest et guest_nice sont déjà comptés dans user et nice : on s'arrête à steal. L'attente disque (iowait) est du repos. */
function parse(text) {
  const out = { total: null, cores: new Map() };
  for (const line of String(text).split('\n')) {
    const m = /^cpu(\d*)\s+(\d+(?:\s+\d+){3,})/.exec(line);
    if (!m) continue;
    const f = m[2].split(/\s+/).slice(0, 8).map(Number);
    const all = f.reduce((a, x) => a + x, 0), busy = all - f[3] - (f[4] || 0);
    if (m[1] === '') out.total = { busy, all }; else out.cores.set(+m[1], { busy, all });
  }
  return out.total ? out : null;
}

// Pourcentage (0 à 100) entre deux lectures ; null si rien de sûr (fichier abîmé, compteurs remis à zéro, aucun temps écoulé).
function share(a, b) {
  const all = b.all - a.all, busy = b.busy - a.busy;
  if (!(all > 0) || busy < 0) return null;
  return Math.round(Math.min(100, Math.max(0, busy / all * 100)) * 10) / 10;
}
function usage(a, b) {
  if (!a || !b) return null;
  const total = share(a.total, b.total);
  if (total === null) return null;
  const list = [];
  for (const [n, c] of [...b.cores].sort((x, y) => x[0] - y[0])) {
    if (!a.cores.has(n)) continue;
    const v = share(a.cores.get(n), c);
    list.push(v === null ? 0 : v);
  }
  return { total, cores: list };
}

/* Mémoire du NAS d'après /proc/meminfo (en ko) : utilisée = totale − disponible. Le cache de fichiers, que Linux
   libère dès qu'un programme en a besoin, compte comme disponible (c'est ce que montrent « free » et les NAS). */
function parseMem(text) {
  const kb = k => { const m = new RegExp(`^${k}:\\s+(\\d+) kB`, 'm').exec(String(text)); return m ? +m[1] * 1024 : null; };
  const total = kb('MemTotal'), avail = kb('MemAvailable');
  if (!total || avail === null) return null;
  return { total, used: Math.max(0, total - avail) };
}
const readMem = () => fs.promises.readFile('/proc/meminfo', 'utf8').then(parseMem).catch(() => null);

async function tick() {
  if (pending) return pending;
  if (Date.now() - last < 2000) return;
  pending = Promise.all([fs.promises.readFile('/proc/stat', 'utf8'), readMem()]).then(([text, mem]) => {
    const cur = parse(text);
    if (!cur) return;
    cores = cur.cores.size;
    const u = usage(prev, cur);
    prev = cur;
    if (!u) return;
    memTotal = mem?.total || 0;
    history.push({ t: Date.now(), ...u, ...(mem && { mem: mem.used }) });
    if (history.length > KEEP) history.shift();
  }).catch(() => {}).finally(() => { last = Date.now(); pending = null; });   // pas de /proc/stat (autre système) : simplement rien à montrer
  return pending;
}
async function snapshot() { await tick(); return { cores, memTotal, history }; }

module.exports = { parse, usage, parseMem, snapshot };
