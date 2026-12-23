'use strict';
/* Catalogue de modèles Docker Compose prêts à l'emploi + import HTTPS sécurisé depuis GitHub / GitLab / URL raw. */
const https = require('https');
const { isPrivateIp, isReservedIp, resolveTarget, pinnedLookup } = require('./net');

const TEMPLATES = [
  {
    id: 'uptime-kuma',
    name: 'Uptime Kuma',
    category: 'Supervision',
    desc: 'Monitoring moderne de sites, APIs, ports et conteneurs Docker.',
    project: 'uptime-kuma',
    compose: `services:
  uptime-kuma:
    image: louislam/uptime-kuma:1
    container_name: uptime-kuma
    restart: unless-stopped
    ports:
      - "3001:3001"
    volumes:
      - uptime_kuma_data:/app/data

volumes:
  uptime_kuma_data:
`,
    env: 'TZ=Europe/Paris\n',
  },
  {
    id: 'nginx-proxy-manager',
    name: 'Nginx Proxy Manager',
    category: 'Réseau',
    desc: 'Reverse proxy HTTPS (Let’s Encrypt) avec interface web simple.',
    project: 'nginx-proxy-manager',
    compose: `services:
  app:
    image: jc21/nginx-proxy-manager:latest
    container_name: nginx-proxy-manager
    restart: unless-stopped
    ports:
      - "80:80"
      - "81:81"
      - "443:443"
    volumes:
      - npm_data:/data
      - npm_letsencrypt:/etc/letsencrypt

volumes:
  npm_data:
  npm_letsencrypt:
`,
    env: 'TZ=Europe/Paris\n',
  },
  {
    id: 'jellyfin',
    name: 'Jellyfin',
    category: 'Média',
    desc: 'Serveur multimédia open-source pour films, séries et musique.',
    project: 'jellyfin',
    compose: `services:
  jellyfin:
    image: jellyfin/jellyfin:latest
    container_name: jellyfin
    restart: unless-stopped
    ports:
      - "8096:8096"
    environment:
      - TZ=\${TZ:-Europe/Paris}
    volumes:
      - jellyfin_config:/config
      - jellyfin_cache:/cache
      - ./media:/media:ro

volumes:
  jellyfin_config:
  jellyfin_cache:
`,
    env: 'TZ=Europe/Paris\n',
  },
  {
    id: 'vaultwarden',
    name: 'Vaultwarden',
    category: 'Sécurité',
    desc: 'Serveur Bitwarden léger et auto-hébergé en Rust.',
    project: 'vaultwarden',
    compose: `services:
  vaultwarden:
    image: vaultwarden/server:latest
    container_name: vaultwarden
    restart: unless-stopped
    ports:
      - "8080:80"
    environment:
      - DOMAIN=\${DOMAIN:-https://vault.exemple.fr}
      - SIGNUPS_ALLOWED=\${SIGNUPS_ALLOWED:-false}
    volumes:
      - vw_data:/data

volumes:
  vw_data:
`,
    env: 'DOMAIN=https://vault.exemple.fr\nSIGNUPS_ALLOWED=false\n',
  },
  {
    id: 'dozzle',
    name: 'Dozzle',
    category: 'Supervision',
    desc: 'Visionneuse de journaux Docker en temps réel ultra-légère.',
    project: 'dozzle',
    compose: `services:
  dozzle:
    image: amir20/dozzle:latest
    container_name: dozzle
    restart: unless-stopped
    ports:
      - "8088:8080"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
`,
    env: '',
  },
  {
    id: 'memos',
    name: 'Memos',
    category: 'Productivité',
    desc: 'Prise de notes rapide, légère et privée (Markdown).',
    project: 'memos',
    compose: `services:
  memos:
    image: neosmemo/memos:stable
    container_name: memos
    restart: unless-stopped
    ports:
      - "5230:5230"
    volumes:
      - memos_data:/var/opt/memos

volumes:
  memos_data:
`,
    env: 'TZ=Europe/Paris\n',
  },
  {
    id: 'postgres-adminer',
    name: 'PostgreSQL + Adminer',
    category: 'Base de données',
    desc: 'Base PostgreSQL 16 prête à l’emploi avec interface Adminer.',
    project: 'postgres-stack',
    compose: `services:
  postgres:
    image: postgres:16-alpine
    container_name: postgres
    restart: unless-stopped
    environment:
      POSTGRES_USER: \${POSTGRES_USER:-app}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:-changeme}
      POSTGRES_DB: \${POSTGRES_DB:-app}
    volumes:
      - pg_data:/var/lib/postgresql/data
  adminer:
    image: adminer:latest
    container_name: adminer
    restart: unless-stopped
    ports:
      - "8085:8080"

volumes:
  pg_data:
`,
    env: 'POSTGRES_USER=app\nPOSTGRES_PASSWORD=changeme_secret\nPOSTGRES_DB=app\n',
  },
  {
    id: 'valkey',
    name: 'Valkey (Redis)',
    category: 'Base de données',
    desc: 'Cache mémoire haute performance compatible Redis.',
    project: 'valkey',
    compose: `services:
  valkey:
    image: valkey/valkey:8-alpine
    container_name: valkey
    restart: unless-stopped
    command: valkey-server --appendonly yes
    ports:
      - "6379:6379"
    volumes:
      - valkey_data:/data

volumes:
  valkey_data:
`,
    env: '',
  },
];

function resolveRawUrl(repoUrl, branch = 'main', composePath = 'docker-compose.yml') {
  const raw = String(repoUrl || '').trim();
  let u;
  try { u = new URL(raw); } catch { throw Object.assign(new Error('URL invalide (HTTPS requis)'), { status: 400 }); }
  if (u.protocol !== 'https:') throw Object.assign(new Error('Seules les URLs HTTPS sont autorisées'), { status: 400 });
  if (u.username || u.password) throw Object.assign(new Error('URL avec identifiants refusée'), { status: 400 });
  const cleanBranch = String(branch || 'main').trim().replace(/[^A-Za-z0-9._/-]/g, '') || 'main';
  const cleanFile = String(composePath || 'docker-compose.yml').trim().replace(/^\/+/, '').replace(/\.\./g, '') || 'docker-compose.yml';

  const gh = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(u.pathname);
  if (u.hostname === 'github.com' && gh) {
    return {
      url: `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}/${cleanBranch}/${cleanFile}`,
      project: gh[2].toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
    };
  }
  const gl = /^\/([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+?)(?:\.git)?\/?$/.exec(u.pathname);
  if (u.hostname === 'gitlab.com' && gl && !u.pathname.includes('/-/raw/')) {
    const slug = gl[1].split('/').pop();
    return {
      url: `https://gitlab.com/${gl[1]}/-/raw/${cleanBranch}/${cleanFile}`,
      project: slug.toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
    };
  }
  const baseName = u.pathname.split('/').filter(Boolean).slice(-2, -1)[0] || 'git-stack';
  return {
    url: u.toString(),
    project: baseName.toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
  };
}

async function fetchHttpsText(url, maxBytes = 256 * 1024) {
  let cur = url;
  for (let hop = 0; hop <= 3; hop++) {
    const u = new URL(cur);
    if (u.protocol !== 'https:') throw Object.assign(new Error('Redirection non HTTPS refusée'), { status: 400 });
    if (isReservedIp(u.hostname) || u.hostname === 'localhost' || isPrivateIp(u.hostname)) {
      throw Object.assign(new Error('Adresse privée ou locale refusée'), { status: 400 });
    }
    const target = await resolveTarget(u.hostname);
    if (target.error) throw Object.assign(new Error(`Hôte injoignable : ${target.error}`), { status: 502 });
    if (target.addrs.some(a => isPrivateIp(a.address))) {
      throw Object.assign(new Error('Adresse IP privée refusée'), { status: 400 });
    }
    const res = await new Promise((resolve, reject) => {
      const req = https.request({
        hostname: u.hostname,
        port: u.port || 443,
        path: (u.pathname || '/') + (u.search || ''),
        method: 'GET',
        headers: { 'User-Agent': 'Dockage' },
        lookup: pinnedLookup(target.addrs),
        autoSelectFamily: true,
      }, resolve);
      req.setTimeout(15000, () => req.destroy(new Error('Délai dépassé')));
      req.on('error', reject);
      req.end();
    });
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      cur = new URL(res.headers.location, cur).toString();
      continue;
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      res.resume();
      throw Object.assign(new Error(`Téléchargement impossible (HTTP ${res.statusCode})`), { status: res.statusCode === 404 ? 404 : 502 });
    }
    const chunks = []; let size = 0;
    for await (const c of res) {
      size += c.length;
      if (size > maxBytes) { res.destroy(); throw Object.assign(new Error('Fichier trop volumineux (> 256 Ko)'), { status: 413 }); }
      chunks.push(c);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  throw Object.assign(new Error('Trop de redirections'), { status: 502 });
}

async function fetchGitCompose({ repoUrl, branch, composePath }) {
  const { url, project } = resolveRawUrl(repoUrl, branch, composePath);
  const compose = await fetchHttpsText(url);
  if (!compose.trim()) throw Object.assign(new Error('Le fichier récupéré est vide'), { status: 400 });
  return { project, url, compose, env: '' };
}

module.exports = { TEMPLATES, resolveRawUrl, fetchGitCompose };
