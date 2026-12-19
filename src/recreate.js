'use strict';
/* Recréer un conteneur à l'identique sur une nouvelle image : ce que fait « docker compose up -d » après un pull,
   mais pour n'importe quel conteneur (compose, plugin Compose d'OMV, Cosmos, docker run…).
   Ce fichier ne contient que des calculs (aucun appel à Docker) : il est testé à part. */

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/* Configuration de création à partir de l'inspection du conteneur (info) et de son image actuelle (oldImage).
   L'inspection mélange les réglages du conteneur et ceux hérités de l'image : on retire ce qui vient de l'ancienne
   image (variables, commande, étiquettes, ports, volumes déclarés…) pour que la nouvelle image apporte les siens.
   Renvoie { name, body, networks } : networks = réseaux à brancher après la création (le premier l'est dès la création). */
function createConfig(info, oldImage, { networkMode } = {}) {
  const img = oldImage?.Config || {};
  const cfg = structuredClone(info.Config || {});
  const host = structuredClone(info.HostConfig || {});
  const shortId = String(info.Id || '').slice(0, 12);
  if (networkMode) host.NetworkMode = networkMode;
  const mode = host.NetworkMode || 'default';
  const joined = mode.startsWith('container:'), hostNet = mode === 'host';

  // Nom d'hôte : celui donné par Docker (l'identifiant court) ne doit pas être recopié.
  if (cfg.Hostname === shortId || joined || hostNet) delete cfg.Hostname;
  if (joined || hostNet) delete cfg.Domainname;
  // Ce qui vient de l'image : la nouvelle image apportera ses propres valeurs.
  if (Array.isArray(cfg.Env)) { const inImg = new Set(img.Env || []); cfg.Env = cfg.Env.filter(e => !inImg.has(e)); }
  for (const k of ['Cmd', 'Entrypoint', 'WorkingDir', 'User', 'Healthcheck', 'StopSignal', 'Shell', 'OnBuild'])
    if (k in cfg && same(cfg[k], img[k])) delete cfg[k];
  if (cfg.Labels) for (const [k, v] of Object.entries(img.Labels || {})) if (cfg.Labels[k] === v) delete cfg.Labels[k];
  if (cfg.ExposedPorts) for (const p of Object.keys(img.ExposedPorts || {})) delete cfg.ExposedPorts[p];
  if (cfg.Volumes) for (const v of Object.keys(img.Volumes || {})) delete cfg.Volumes[v];
  for (const k of ['ExposedPorts', 'Volumes', 'Labels']) if (cfg[k] && !Object.keys(cfg[k]).length) delete cfg[k];
  delete cfg.MacAddress;   // ancien emplacement, refusé par les Docker récents (l'adresse MAC reste dans les réseaux)

  // Réseau partagé avec un autre conteneur : ports, DNS et hôtes sont ceux de l'autre, Docker refuse de les recevoir.
  if (joined) {
    delete cfg.ExposedPorts;
    for (const k of ['PortBindings', 'PublishAllPorts', 'Dns', 'DnsOptions', 'DnsSearch', 'ExtraHosts', 'Links']) delete host[k];
  }

  /* Volumes anonymes (déclarés par l'image, sans nom choisi) : sans précaution, le nouveau conteneur en recevrait des
     vides et les données (une base de données par exemple) sembleraient perdues. On les rebranche explicitement,
     comme le fait docker compose. */
  const taken = new Set([
    ...(host.Binds || []).map(b => b.split(':')[1]),
    ...(host.Mounts || []).map(m => m.Target),
    ...Object.keys(host.Tmpfs || {}),
  ]);
  for (const m of info.Mounts || []) {
    if (m.Type !== 'volume' || !m.Name || taken.has(m.Destination)) continue;
    (host.Binds ||= []).push(`${m.Name}:${m.Destination}${m.RW === false ? ':ro' : ''}`);
    taken.add(m.Destination);
  }

  // Réseaux : le principal à la création, les autres branchés ensuite (compatible avec les anciennes versions de Docker).
  const endpoint = (n) => {
    const e = {};
    const aliases = (n.Aliases || []).filter(a => a !== shortId && a !== info.Id);
    if (aliases.length) e.Aliases = aliases;
    if (n.IPAMConfig && Object.values(n.IPAMConfig).some(v => v && (!Array.isArray(v) || v.length))) e.IPAMConfig = n.IPAMConfig;
    if (n.Links?.length) e.Links = n.Links;
    if (n.DriverOpts && Object.keys(n.DriverOpts).length) e.DriverOpts = n.DriverOpts;
    return e;
  };
  const nets = Object.entries(info.NetworkSettings?.Networks || {});
  const special = joined || hostNet || mode === 'none';
  const primaryName = special ? null : (mode === 'default' ? 'bridge' : mode);
  let primary = special ? null : nets.find(([n, v]) => n === primaryName || v.NetworkID === primaryName);
  if (!special && !primary && nets.length) primary = nets[0];
  const body = { ...cfg, Image: cfg.Image, HostConfig: host };
  if (primary) body.NetworkingConfig = { EndpointsConfig: { [primary[0]]: endpoint(primary[1]) } };
  const networks = special ? [] : nets.filter(n => n !== primary).map(([name, v]) => ({ name, endpoint: endpoint(v) }));

  return { name: String(info.Name || '').replace(/^\//, ''), body, networks };
}

// Le conteneur tourne-t-il correctement ? 'ok', 'wait' (encore trop tôt) ou un message d'échec.
function health(info, since, now = Date.now(), { grace = 8000, healthMax = 90000 } = {}) {
  const s = info.State || {};
  if (s.Restarting) return now - since > grace ? `redémarre en boucle (code de sortie ${s.ExitCode ?? '?'})` : 'wait';
  if (!s.Running) return `s’est arrêté (code de sortie ${s.ExitCode ?? '?'})${s.Error ? ' : ' + s.Error : ''}`;
  const h = s.Health?.Status;
  if (h === 'unhealthy') return 'déclaré en mauvaise santé par son propre contrôle (healthcheck)';
  if (h === 'starting') return now - since > healthMax ? 'toujours « en démarrage » après 90 secondes' : 'wait';
  if (h === 'healthy') return 'ok';
  return now - since >= grace ? 'ok' : 'wait';
}

module.exports = { createConfig, health };
