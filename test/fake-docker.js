'use strict';
/* Faux Docker pour les tests : imite, en mémoire, la partie de l'API Docker qu'utilise Dockage, sur une prise Unix.
   Et un faux registre d'images (avec autorisation par jeton, comme Docker Hub). */
const http = require('http'), crypto = require('crypto'), fs = require('fs');

const hex = () => crypto.randomBytes(32).toString('hex');
const norm = ref => { const s = ref.lastIndexOf('/'), c = ref.lastIndexOf(':'); return c > s ? ref : ref + ':latest'; };
const repoOf = ref => norm(ref).replace(/:[^:/]+$/, '');

function createFakeDocker(socketPath) {
  const images = new Map();      // id → image
  const containers = new Map();  // id → inspect
  const remote = new Map();      // « repo:tag » → { digest, config, crash } : ce qu'un pull téléchargerait
  const calls = [];              // historique des requêtes (pour les vérifications)
  const createBodies = [];

  function addImage(ref, { config = {}, digest = 'sha256:' + hex(), local = false, crash = false } = {}) {
    const id = 'sha256:' + hex();
    for (const img of images.values()) img.RepoTags = img.RepoTags.filter(t => t !== norm(ref));
    images.set(id, { Id: id, RepoTags: [norm(ref)], RepoDigests: local ? [] : [`${repoOf(ref)}@${digest}`], Created: Math.floor(Date.now() / 1000),
      Size: 50e6, Config: { Env: ['PATH=/usr/bin'], Cmd: ['run'], Labels: {}, ExposedPorts: {}, Volumes: null, ...config }, crash });
    return id;
  }
  const findImage = ref => images.get(ref) || [...images.values()].find(i => i.RepoTags.includes(norm(ref)));
  const findContainer = key => containers.get(key) || [...containers.values()].find(c => c.Name === '/' + key || c.Id.startsWith(key) && key.length >= 12);

  function addContainer(name, body) {
    const img = findImage(body.Image);
    if (!img) throw Object.assign(new Error(`No such image: ${body.Image}`), { status: 404 });
    if (findContainer(name)) throw Object.assign(new Error(`Conflict. The container name "/${name}" is already in use`), { status: 409 });
    const id = hex(), ic = img.Config;
    const env = new Map([...(ic.Env || []), ...(body.Env || [])].map(e => [e.split('=')[0], e]));
    const host = body.HostConfig || {};
    const mode = host.NetworkMode || 'default';
    const nets = {};
    const special = mode === 'host' || mode === 'none' || mode.startsWith('container:');
    if (!special) {
      const ep = body.NetworkingConfig?.EndpointsConfig || { [mode === 'default' ? 'bridge' : mode]: {} };
      for (const [n, e] of Object.entries(ep)) nets[n] = { ...e, Aliases: [...(e.Aliases || []), id.slice(0, 12)], NetworkID: 'net-' + n, IPAddress: '172.20.0.' + (containers.size + 2) };
    }
    // Volumes anonymes : ceux de l'image qui ne sont pas couverts par un montage reçoivent un nouveau volume.
    const mounts = [];
    for (const b of host.Binds || []) { const [src, dest] = b.split(':'); mounts.push({ Type: src.startsWith('/') ? 'bind' : 'volume', Name: src.startsWith('/') ? undefined : src, Source: src, Destination: dest, RW: !b.endsWith(':ro') }); }
    for (const v of Object.keys({ ...(ic.Volumes || {}), ...(body.Volumes || {}) })) if (!mounts.some(m => m.Destination === v)) mounts.push({ Type: 'volume', Name: hex(), Destination: v, RW: true });
    const c = {
      Id: id, Name: '/' + name, Image: img.Id, Created: new Date().toISOString(), Mounts: mounts,
      Config: { Hostname: body.Hostname || id.slice(0, 12), Image: body.Image, Env: [...env.values()], Cmd: body.Cmd || ic.Cmd,
        Labels: { ...(ic.Labels || {}), ...(body.Labels || {}) }, ExposedPorts: { ...(ic.ExposedPorts || {}), ...(body.ExposedPorts || {}) },
        Volumes: { ...(ic.Volumes || {}), ...(body.Volumes || {}) }, Tty: !!body.Tty, StopTimeout: body.StopTimeout },
      HostConfig: { NetworkMode: 'default', RestartPolicy: { Name: 'no' }, Binds: null, ...host },
      NetworkSettings: { Networks: nets },
      State: { Status: 'created', Running: false, Restarting: false, ExitCode: 0, StartedAt: '' },
      logs: ['démarrage', 'prêt'], crash: img.crash,
    };
    containers.set(id, c);
    return c;
  }
  function list() {
    return [...containers.values()].map(c => ({
      Id: c.Id, Names: [c.Name], Image: c.Config.Image, ImageID: c.Image, Labels: c.Config.Labels, State: c.State.Status,
      Status: c.State.Running ? 'Up 2 minutes' : 'Exited (0) 1 minute ago', Created: 1, Ports: [], HostConfig: { NetworkMode: c.HostConfig.NetworkMode },
    }));
  }
  function start(c) {
    if (c.crash) { c.State = { ...c.State, Status: 'exited', Running: false, ExitCode: 1, StartedAt: new Date().toISOString() }; c.logs.push('erreur fatale : configuration illisible'); return; }
    c.State = { ...c.State, Status: 'running', Running: true, ExitCode: 0, StartedAt: new Date().toISOString() };
  }
  const frame = (stream, text) => { const b = Buffer.from(text); const h = Buffer.alloc(8); h[0] = stream; h.writeUInt32BE(b.length, 4); return Buffer.concat([h, b]); };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), p = u.pathname.replace(/^\/v[\d.]+/, ''), m = req.method;
    calls.push(`${m} ${p}${u.search}`);
    if (fake.slow) await new Promise(ok => setTimeout(ok, fake.slow));   // Docker lent (tests)
    let body = '';
    for await (const c of req) body += c;
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
    const err = (code, message) => json(code, { message });
    let r;
    try {
      if (p === '/_ping') { res.end('OK'); return; }
      if (p === '/version') return json(200, { Version: '27.0.0-faux' });
      if (p === '/info') return json(200, { Name: 'nas-test', ServerVersion: '27.0.0-faux', OperatingSystem: 'Debian', NCPU: 4, MemTotal: 8e9, Images: images.size });
      if (p === '/containers/json') return json(200, list());
      if (p === '/images/json') return json(200, [...images.values()].map(i => ({ Id: i.Id, RepoTags: i.RepoTags.length ? i.RepoTags : ['<none>:<none>'], RepoDigests: i.RepoDigests, Labels: i.Config.Labels || null, Size: i.Size, Created: i.Created })));
      if (m === 'POST' && p === '/images/create') {
        const ref = `${u.searchParams.get('fromImage')}:${u.searchParams.get('tag')}`;
        const r2 = remote.get(norm(ref));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (!r2) { res.end(JSON.stringify({ error: `pull access denied for ${ref}` }) + '\n'); return; }
        const cur = findImage(ref);
        if (!cur || !cur.RepoDigests.includes(`${repoOf(ref)}@${r2.digest}`)) addImage(ref, { config: r2.config, digest: r2.digest, crash: r2.crash });
        res.write(JSON.stringify({ status: 'Downloading', progressDetail: { current: 1, total: 2 } }) + '\n');
        res.end(JSON.stringify({ status: `Status: Downloaded newer image for ${ref}` }) + '\n');
        return;
      }
      if (m === 'POST' && p === '/images/load') {
        try {
          const parsed = JSON.parse(body);
          if (!parsed?.Id || !parsed?.Config) return err(400, 'archive d’image invalide');
          for (const tag of parsed.RepoTags || []) {
            for (const img of images.values()) img.RepoTags = img.RepoTags.filter(t => t !== tag);
          }
          images.set(parsed.Id, parsed);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ stream: `Loaded image: ${(parsed.RepoTags || [parsed.Id])[0]}\n` }) + '\n');
          return;
        } catch (e) { return err(400, e.message); }
      }
      if (m === 'GET' && (r = /^\/images\/(.+)\/get$/.exec(p))) {
        const i = findImage(decodeURIComponent(r[1]));
        if (!i) return err(404, 'No such image');
        res.writeHead(200, { 'Content-Type': 'application/x-tar' });
        res.end(JSON.stringify(i));
        return;
      }
      if ((r = /^\/images\/(.+)\/json$/.exec(p))) { const i = findImage(decodeURIComponent(r[1])); return i ? json(200, i) : err(404, 'No such image'); }
      if (m === 'DELETE' && (r = /^\/images\/(.+)$/.exec(p))) {
        const ref = decodeURIComponent(r[1]), i = findImage(ref);
        if (!i) return err(404, 'No such image');
        if ([...containers.values()].some(c => c.Image === i.Id)) return err(409, 'image is being used by a container');
        if (ref.startsWith('sha256:') || i.RepoTags.length <= 1) images.delete(i.Id); else i.RepoTags = i.RepoTags.filter(t => t !== norm(ref));
        return json(200, [{ Deleted: i.Id }]);
      }
      if (m === 'POST' && p === '/containers/create') {
        const b = JSON.parse(body); createBodies.push(b);
        try { const c = addContainer(u.searchParams.get('name'), b); return json(201, { Id: c.Id, Warnings: [] }); }
        catch (e) { return err(e.status || 500, e.message); }
      }
      if ((r = /^\/networks\/([^/]+)\/connect$/.exec(p))) {
        const b = JSON.parse(body), c = findContainer(b.Container);
        if (!c) return err(404, 'No such container');
        c.NetworkSettings.Networks[decodeURIComponent(r[1])] = { ...b.EndpointConfig, NetworkID: 'net-' + r[1] };
        return json(200);
      }
      if (!(r = /^\/containers\/([^/]+)(?:\/(\w+))?$/.exec(p))) return err(404, 'page not found');
      const c = findContainer(decodeURIComponent(r[1])), action = r[2];
      if (!c) return err(404, `No such container: ${r[1]}`);
      if (m === 'GET' && action === 'json') { const { logs, crash, ...pub } = c; return json(200, pub); }
      if (m === 'DELETE' && !action) {
        if (c.State.Running && u.searchParams.get('force') !== '1') return err(409, 'container is running');
        containers.delete(c.Id); return json(204);
      }
      if (action === 'start') { if (c.State.Running) return json(304); start(c); return json(204); }
      if (action === 'stop') { if (!c.State.Running) return json(304); c.State = { ...c.State, Status: 'exited', Running: false }; return json(204); }
      if (action === 'restart') { start(c); return json(204); }
      if (action === 'rename') {
        const n = u.searchParams.get('name');
        if (findContainer(n)) return err(409, 'name in use');
        c.Name = '/' + n; return json(204);
      }
      if (action === 'logs') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.docker.raw-stream' });
        for (const l of c.logs) res.write(c.Config.Tty ? `2026-12-13T10:00:00.000000000Z ${l}\n` : frame(l.startsWith('erreur') ? 2 : 1, `2026-12-13T10:00:00.000000000Z ${l}\n`));
        if (u.searchParams.get('follow') === '1') { const t = setInterval(() => res.write(frame(1, `2026-12-13T10:00:01.000000000Z tic\n`)), 100); req.on('close', () => clearInterval(t)); res.on('close', () => clearInterval(t)); return; }
        return res.end();
      }
      if (action === 'stats') return json(200, {
        cpu_stats: { cpu_usage: { total_usage: 2e9 }, system_cpu_usage: 100e9, online_cpus: 4 },
        precpu_stats: { cpu_usage: { total_usage: 1e9 }, system_cpu_usage: 90e9 },
        memory_stats: { usage: 120e6, limit: 8e9, stats: { inactive_file: 20e6 } }, networks: { eth0: { rx_bytes: 1000, tx_bytes: 500 } },
      });
      return err(404, 'page not found');
    } catch (e) { return err(500, e.message); }
  });

  const fake = {
    slow: 0, images, containers, remote, calls, createBodies, addImage, addContainer, findContainer, findImage, start,
    // Un conteneur en marche, comme si on l'avait lancé avec docker run / compose.
    run(name, body) { const c = addContainer(name, body); start(c); return c; },
    // Publie une nouvelle version d'une image sur le « registre » (ce que pull téléchargera).
    publish(ref, { config, crash = false } = {}) { const digest = 'sha256:' + hex(); remote.set(norm(ref), { digest, config, crash }); return digest; },
    listen: () => new Promise(ok => { try { fs.unlinkSync(socketPath); } catch {} server.listen(socketPath, ok); }),
    close: () => new Promise(ok => { server.closeAllConnections?.(); server.close(ok); }),
  };
  return fake;
}

/* Faux registre : /v2/<dépôt>/manifests/<étiquette>. Avec auth=true, il exige un jeton obtenu sur /token (comme Docker Hub). */
function createFakeRegistry({ auth = true, realm = null, tokenSize = 0, redirect = null } = {}) {
  const tags = new Map();   // « dépôt:étiquette » → digest
  let base = '';
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/token') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      // Registre piégé : réponse énorme (tokenSize octets de plus).
      return res.end(JSON.stringify({ token: 'jeton-' + u.searchParams.get('scope'), expires_in: 300, pad: 'x'.repeat(tokenSize) }));
    }
    if (redirect) { res.writeHead(307, { Location: redirect }); return res.end(); }
    const r = /^\/v2\/(.+)\/manifests\/([^/]+)$/.exec(u.pathname);
    if (!r) { res.writeHead(404); return res.end(); }
    const scope = `repository:${r[1]}:pull`;
    if (auth && req.headers.authorization !== `Bearer jeton-${scope}`) {
      res.writeHead(401, { 'WWW-Authenticate': `Bearer realm="${realm || base + '/token'}",service="faux",scope="${scope}"` }); return res.end();
    }
    const d = tags.get(`${r[1]}:${r[2]}`);
    if (!d) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Docker-Content-Digest': d, 'Content-Type': 'application/vnd.oci.image.index.v1+json' });
    res.end(req.method === 'HEAD' ? undefined : '{}');
  });
  return {
    tags,
    listen: () => new Promise(ok => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; ok(`127.0.0.1:${server.address().port}`); })),
    close: () => new Promise(ok => { server.closeAllConnections?.(); server.close(ok); }),
  };
}

module.exports = { createFakeDocker, createFakeRegistry };
