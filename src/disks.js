'use strict';
/* Disques du NAS : place libre de chacun, et alerte quand l'un se remplit.
   docker-compose.yml montre /srv (là où OpenMediaVault range ses disques) à Dockage en lecture seule, dans /host/srv.
   Dockage ne fait que mesurer la place (statfs) : il n'ouvre aucun fichier. Les disques réseau (NFS, partages Windows,
   SSH…) sont ignorés : un partage qui ne répond plus bloquerait la mesure. */
const fs = require('fs');

const SKIP = /^(proc|sysfs|tmpfs|devtmpfs|devpts|mqueue|cgroup2?|overlay|squashfs|nsfs|autofs|debugfs|tracefs|securityfs|pstore|bpf|binfmt_misc|configfs|fusectl|hugetlbfs|ramfs|efivarfs|fuse\.lxcfs|nfs4?|cifs|smb3?|smbfs|fuse\.sshfs|sshfs|9p|ceph|glusterfs|fuse\.glusterfs|fuse\.rclone|davfs|fuse\.davfs2?|afs)$/;
const unescape = s => s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));

// Points de montage sous root (root compris), d'après /proc/self/mountinfo : « … point_de_montage … - type source … ».
function parseMountinfo(text, root) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const [left, right] = line.split(' - ');
    if (!right) continue;
    const mount = unescape(left.split(' ')[4] || ''), type = right.split(' ')[0];
    if (!(mount === root || mount.startsWith(root + '/')) || SKIP.test(type)) continue;
    if (!out.some(m => m.mount === mount)) out.push({ mount, fs: type });
  }
  return out;
}

// « Disque système », l'étiquette du disque, ou le début de son identifiant.
function nameOf(mount, root) {
  if (mount === root) return 'Disque système';
  const rel = mount.slice(root.length + 1);
  let m = /^dev-disk-by-label-(.+)$/.exec(rel); if (m) return m[1];
  m = /^dev-disk-by-uuid-([0-9a-fA-F]{1,8})/.exec(rel); if (m) return `Disque ${m[1]}`;
  return rel;
}

/* Mesure abandonnée au bout de 3 s. Un disque qui n'a pas répondu est mis de côté une heure : chaque mesure bloquée
   occupe une des 4 « mains » de Node pour les fichiers, et sans elles Dockage ne pourrait plus rien enregistrer. */
const STUCK_MS = 3600e3, stuck = new Map();   // chemin → mis de côté jusqu'à
const timed = (p, what) => Promise.race([p, new Promise((_, ko) => setTimeout(() => ko(Object.assign(new Error('trop long'), { stuck: what })), 3000).unref())]);
async function measureSafe(p, measure) {
  if (stuck.get(p) > Date.now()) throw new Error('mis de côté');
  try { return await timed(measure(p), p); }
  catch (e) { if (e.stuck) stuck.set(p, Date.now() + STUCK_MS); throw e; }
}
function sizes(s) {
  const size = s.blocks * s.bsize, avail = s.bavail * s.bsize, used = size - s.bfree * s.bsize;
  const pct = used + avail > 0 ? Math.round(used / (used + avail) * 1000) / 10 : 0;   // comme « df »
  return { size, used, free: avail, pct };
}

async function scan({ root, nasPath, mountinfo, measure = fs.promises.statfs }) {
  const visible = (() => { try { return fs.statSync(root).isDirectory(); } catch { return false; } })();
  const list = [], devs = new Set();
  if (visible) {
    const mounts = parseMountinfo(mountinfo, root);
    if (!mounts.some(m => m.mount === root)) mounts.unshift({ mount: root, fs: '' });
    for (const m of mounts) {
      try {
        if (stuck.get(m.mount) > Date.now()) continue;
        const dev = (await measureSafe(m.mount, x => fs.promises.stat(x))).dev;
        if (devs.has(dev)) continue;   // même disque vu deux fois (dossier partagé, sous-volume…)
        const s = sizes(await measureSafe(m.mount, measure));
        if (!s.size) continue;
        devs.add(dev);
        list.push({ key: m.mount.slice(root.length) || '/', name: nameOf(m.mount, root), path: nasPath + m.mount.slice(root.length), fs: m.fs, ...s, docker: false, _dev: dev });
      } catch {}
    }
  }
  // Disque de Docker (images et conteneurs) : celui qui porte le conteneur de Dockage.
  try {
    const rootDev = (await measureSafe('/', x => fs.promises.stat(x))).dev;
    const d = sizes(await measureSafe('/', measure));
    const sameByDev = list.find(x => x._dev === rootDev);
    const same = sameByDev || (!devs.size ? null : list.find(x => x.size === d.size && x._dev === undefined));
    if (same) same.docker = true;
    else if (d.size) list.push({ key: 'docker', name: 'Docker (images et conteneurs)', path: null, fs: '', ...d, docker: true });
  } catch {}
  return { visible, list: list.map(({ _dev, ...x }) => x) };
}

/* Alerte une fois quand un disque dépasse le seuil ; de nouveau seulement après être redescendu de 3 points
   (sinon un disque qui oscille autour du seuil alerterait sans arrêt). */
function watcher() {
  const over = new Set();
  return (list, threshold) => {
    const fresh = [];
    for (const d of list) {
      if (d.pct >= threshold) { if (!over.has(d.key)) { over.add(d.key); fresh.push(d); } }
      else if (d.pct < threshold - 2) over.delete(d.key);
    }
    return fresh;
  };
}

const opts = () => ({ root: process.env.DISKS_ROOT_IN || '/host/srv', nasPath: require('./config').DISKS_PATH,
  mountinfo: (() => { try { return fs.readFileSync('/proc/self/mountinfo', 'utf8'); } catch { return ''; } })() });
let cache = null, cacheAt = 0, scanning = null;
async function snapshot() {
  if (!cache || Date.now() - cacheAt > 60e3) {
    scanning ??= scan(opts()).then(r => { cache = r; cacheAt = Date.now(); return r; }).finally(() => { scanning = null; });
    await scanning;
  }
  return { ...cache, alert: require('./config').DISK_ALERT };
}

const human = n => { const u = ['o', 'Ko', 'Mo', 'Go', 'To', 'Po']; let i = 0; while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; } return `${n.toFixed(i > 2 ? 1 : 0).replace('.', ',')} ${u[i]}`; };
// Surveillance de fond : toutes les 10 minutes, même sans page ouverte.
function watch(alertFn) {
  if (typeof alertFn !== 'function') return;
  const check = watcher();
  const run = async () => {
    const { list } = await scan(opts()).catch(() => ({ list: [] }));
    for (const d of check(list, require('./config').DISK_ALERT))
      alertFn('disks', { title: `Disque presque plein : ${d.name}`, priority: 7,
        message: `${d.name}${d.path ? ` (${d.path})` : ''} est rempli à ${String(d.pct).replace('.', ',')} % : il reste ${human(d.free)} sur ${human(d.size)}.` });
  };
  setTimeout(run, 60e3).unref();
  setInterval(run, 10 * 60e3).unref();
}

module.exports = { parseMountinfo, nameOf, scan, watcher, snapshot, watch };
