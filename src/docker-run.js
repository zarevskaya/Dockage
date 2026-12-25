'use strict';
/* Convertisseur « docker run ... » → docker-compose.yml (YAML propre).
   Supporte les options courantes : --name, -p/--publish, -v/--volume, -e/--env,
   --restart, --network/--net, -u/--user, -w/--workdir, -l/--label,
   --hostname, --privileged, --read-only, --memory/-m, --cpus, --entrypoint, commande finale. */
const YAML = require('yaml');

function tokenize(input) {
  const s = String(input || '')
    .replace(/\\\r?\n/g, ' ')
    .trim();
  const tokens = [];
  let cur = '';
  let quote = null;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (esc) { cur += ch; esc = false; continue; }
    if (ch === '\\' && quote !== "'") { esc = true; continue; }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) {
      if (cur) { tokens.push(cur); cur = ''; }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function convertDockerRun(cmd) {
  const tokens = tokenize(cmd);
  if (!tokens.length) throw Object.assign(new Error('Commande docker run vide'), { status: 400 });

  let i = 0;
  if (tokens[i] === 'sudo') i++;
  if (tokens[i] === 'docker') i++;
  if (tokens[i] === 'container') i++;
  if (tokens[i] === 'run') i++;

  const svc = {};
  let name = '';
  const ports = [], volumes = [], env = [], labels = [], networks = [], extra = [];
  let image = '';

  const takeVal = (flag, idx) => {
    const eq = flag.indexOf('=');
    if (eq >= 0) return [flag.slice(eq + 1), idx];
    return [tokens[idx + 1] ?? '', idx + 1];
  };

  while (i < tokens.length) {
    const t = tokens[i];
    if (!image && t.startsWith('-')) {
      const key = t.split('=')[0];
      if (key === '--name') {
        [name, i] = takeVal(t, i);
      } else if (key === '-p' || key === '--publish') {
        let v; [v, i] = takeVal(t, i);
        if (v) ports.push(v);
      } else if (key === '-v' || key === '--volume') {
        let v; [v, i] = takeVal(t, i);
        if (v) volumes.push(v);
      } else if (key === '-e' || key === '--env') {
        let v; [v, i] = takeVal(t, i);
        if (v) env.push(v);
      } else if (key === '--restart') {
        let v; [v, i] = takeVal(t, i);
        if (v) svc.restart = v;
      } else if (key === '--network' || key === '--net') {
        let v; [v, i] = takeVal(t, i);
        if (v) networks.push(v);
      } else if (key === '-u' || key === '--user') {
        let v; [v, i] = takeVal(t, i);
        if (v) svc.user = v;
      } else if (key === '-w' || key === '--workdir') {
        let v; [v, i] = takeVal(t, i);
        if (v) svc.working_dir = v;
      } else if (key === '-l' || key === '--label') {
        let v; [v, i] = takeVal(t, i);
        if (v) labels.push(v);
      } else if (key === '-h' || key === '--hostname') {
        let v; [v, i] = takeVal(t, i);
        if (v) svc.hostname = v;
      } else if (key === '-m' || key === '--memory') {
        let v; [v, i] = takeVal(t, i);
        if (v) svc.mem_limit = v;
      } else if (key === '--cpus') {
        let v; [v, i] = takeVal(t, i);
        if (v) svc.cpus = Number(v) || v;
      } else if (key === '--entrypoint') {
        let v; [v, i] = takeVal(t, i);
        if (v) svc.entrypoint = v;
      } else if (key === '--privileged') {
        svc.privileged = true;
      } else if (key === '--read-only') {
        svc.read_only = true;
      } else if (key === '-it' || key === '-ti' || key === '-t' || key === '--tty') {
        svc.tty = true;
      } else if (key === '-i' || key === '--interactive') {
        svc.stdin_open = true;
      } else if (key === '-d' || key === '--detach' || key === '--rm') {
        // Ignorés (par défaut en Compose)
      }
      i++;
      continue;
    }
    if (!image) {
      image = t;
    } else {
      extra.push(t);
    }
    i++;
  }

  if (!image) throw Object.assign(new Error('Image Docker introuvable dans la commande.'), { status: 400 });

  const serviceName = (name || image.split('/').pop().split(':')[0] || 'app')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/^-+|-+$/g, '') || 'app';

  const ordered = { image };
  if (name) ordered.container_name = name;
  if (svc.restart) ordered.restart = svc.restart;
  if (ports.length) ordered.ports = ports;
  if (env.length) ordered.environment = env;
  if (volumes.length) ordered.volumes = volumes;
  if (labels.length) ordered.labels = labels;
  if (networks.length) ordered.networks = networks;
  for (const k of ['user', 'working_dir', 'hostname', 'mem_limit', 'cpus', 'entrypoint', 'privileged', 'read_only', 'tty', 'stdin_open']) {
    if (svc[k] !== undefined) ordered[k] = svc[k];
  }
  if (extra.length) ordered.command = extra.join(' ');

  const doc = { services: { [serviceName]: ordered } };
  if (networks.length) {
    doc.networks = {};
    for (const n of networks) {
      if (n !== 'host' && n !== 'none' && n !== 'bridge') doc.networks[n] = { external: true };
    }
    if (!Object.keys(doc.networks).length) delete doc.networks;
  }

  return {
    project: serviceName,
    service: serviceName,
    yaml: YAML.stringify(doc),
  };
}

module.exports = { convertDockerRun, tokenize };
