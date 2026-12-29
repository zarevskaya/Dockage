'use strict';
/* Point d'entrée : serveur HTTP, vérifications communes à toutes les requêtes, routes, arrêt.
   Pour ajouter une fonction : une route dans src/routes/ (ou un nouveau fichier ajouté à ROUTES). */
const http = require('http');
const config = require('./config');
const { clientIp, isHttps, hostAllowed, sameOrigin } = require('./net');
const { flushLog } = require('./store');
const sessions = require('./sessions');
const { serveAsset } = require('./assets');
const { createRouter } = require('./router');
const scheduler = require('./scheduler');
const docker = require('./docker');
const { BOOT_ID } = require('./core');
const agents = require('./agents');
const execWs = require('./exec-ws');

const router = createRouter();
for (const name of ['auth', 'containers', 'stacks', 'resources', 'registries', 'updates', 'images', 'backups', 'notify', 'ui', 'agents', 'cve', 'tokens', 'webhooks', 'passkeys']) require('./routes/' + name)(router);

const SECURITY_HEADERS = {
  'Content-Security-Policy': ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
    "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex, nofollow',
};
const BODY_MAX = 65536;

async function readJson(req, max = BODY_MAX) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > max) return null; chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('Requête invalide'), { status: 400 }); }
}

/* Nom non autorisé sans DOMAIN (protection contre le « DNS rebinding », audit 2, point 4). La page dit quoi faire si
   c'est bien l'utilisateur qui passe par ce nom. Le nom vient de la requête : il est échappé. */
const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
function refuseHost(req, res, path, send) {
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '').slice(0, 253);
  const msg = `Nom « ${host} » non autorisé. Si c’est bien vous qui l’utilisez pour joindre Dockage, ajoutez ALLOWED_HOSTS=${host} dans le fichier .env, puis docker compose up -d.`;
  if (path.startsWith('/api/') || !['GET', 'HEAD'].includes(req.method)) return send(421, { error: msg });
  res.writeHead(421, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!DOCTYPE html><html lang="fr"><meta charset="utf-8"><title>Dockage : nom non autorisé</title>
<body style="font-family:system-ui,sans-serif;background:#0a0a12;color:#e8e8f0;max-width:640px;margin:10vh auto;padding:0 20px;line-height:1.6">
<h1 style="font-size:22px">Nom non autorisé</h1>
<p>Dockage n’accepte que les adresses IP (par exemple <code>http://192.168.1.20:3088</code>) et les noms locaux : c’est une protection contre les sites piégés.</p>
<p>Si c’est bien vous qui utilisez le nom <code>${esc(host)}</code> pour joindre Dockage, ajoutez dans son fichier <code>.env</code> la ligne :</p>
<pre style="background:#05050a;padding:10px 14px;border-radius:8px">ALLOWED_HOSTS=${esc(host)}</pre>
<p>puis relancez : <code>docker compose up -d</code>.</p></body></html>`);
}

const server = http.createServer(async (req, res) => {
  const send = (code, body = {}, headers = {}) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };
  try {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const path = req.url.split('?')[0];
    if (path === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Dockage-Boot': BOOT_ID, 'Cache-Control': 'no-store' }); return res.end('ok'); }   // contrôle de santé Docker

    // 1. Bon nom d'hôte (avec DOMAIN) ; sinon redirection vers l'adresse officielle.
    if (!hostAllowed(req) && !config.DOMAIN) return refuseHost(req, res, path, send);
    if (!hostAllowed(req)) {
      if ((req.method === 'GET' || req.method === 'HEAD') && !path.startsWith('/api/')) {
        res.writeHead(308, { Location: `https://${config.DOMAIN}${req.url.startsWith('/') ? req.url : '/'}` }); return res.end();
      }
      return send(421, { error: `Utilisez https://${config.DOMAIN}` });
    }
    if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');

    // 2. Fichiers de l'interface.
    if (serveAsset(req, res, path)) return;

    // 3. Toute requête qui modifie quelque chose doit venir de la page elle-même (protection CSRF en plus de SameSite),
    //    sauf webhook public (/api/hooks/:id) ou authentification par jeton API (Bearer dk_...).
    const ip = clientIp(req);
    const lim = sessions.limiter(ip);
    const tokensMod = require('./tokens');
    const isPublicHook = req.method === 'POST' && /^\/api\/hooks\/[a-f0-9]{20}$/.test(path);
    let apiToken = null;
    if (!isPublicHook && tokensMod.hasBearerHeader(req)) {
      if (!lim.attempt()) return send(429, { error: 'Trop d’essais, réessayez dans 15 minutes' });
      apiToken = tokensMod.verifyRequest(req);
      if (!apiToken) {
        lim.failed();
        return send(401, { error: 'Jeton API invalide ou expiré' });
      }
      lim.succeeded();
    }
    if (!['GET', 'HEAD'].includes(req.method) && !apiToken && !isPublicHook && !sameOrigin(req)) return send(403, { error: 'Origine refusée' });

    // 4. Route, session, corps de la requête.
    const sid = sessions.token(req);
    const found = router.match(req.method, path);
    const loggedIn = !!apiToken || sessions.authed(req);
    if (!found) return send(loggedIn ? 404 : 401);
    if (!found.route.public && !loggedIn) return send(401, {}, sid ? { 'Set-Cookie': sessions.clearCookie(req) } : {});
    if (apiToken && !found.route.public && !tokensMod.isRouteAllowedForToken(apiToken, req.method, path)) {
      return send(403, { error: apiToken.scope === 'read' ? 'Jeton API en lecture seule' : 'Route réservée à une session administrateur interactive' });
    }
    const q = new URL(req.url, 'http://x').searchParams;
    if (!apiToken && loggedIn && q.get('passive') !== '1') sessions.touch(sid);   // le rafraîchissement automatique ne compte pas comme activité
    let body = {};
    const hasJsonCt = !!req.headers['content-type']?.startsWith('application/json');
    if (req.method === 'POST' || req.method === 'PUT' || (req.method === 'DELETE' && hasJsonCt)) {
      if (!hasJsonCt) return send(415);
      const slow = setTimeout(() => req.destroy(), 30e3);
      try { body = await readJson(req, found.route.maxBody || BODY_MAX); } finally { clearTimeout(slow); }
      if (body === null) return send(413, { error: 'Requête trop volumineuse' }, { Connection: 'close' });
      if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
    }
    await found.route.handler({ req, res, send, body, q, path, params: found.params, ip, sid, ...lim });
  } catch (e) {
    if (res.headersSent) return res.destroy();
    const st = e?.status >= 400 && e.status < 500 ? e.status : 500;
    console.error(e?.message || e);
    send(st, { error: st === 500 ? 'Erreur interne' : (e.message || 'Requête invalide') });
  }
});

server.requestTimeout = 0;          // journaux en direct : connexions longues
server.headersTimeout = 20000;
server.keepAliveTimeout = 5000;
server.maxConnections = 512;
server.on('upgrade', (req, socket, head) => {
  const path = String(req.url || '').split('?')[0];
  if (path === '/api/exec/ws') {
    execWs.handleUpgrade(req, socket, head).catch(() => { try { socket.destroy(); } catch {} });
    return;
  }
  agents.handleUpgrade(req, socket, head);
});

process.on('unhandledRejection', e => console.error('Erreur non traitée :', e?.stack || e));
process.on('uncaughtException', e => { console.error('Erreur fatale :', e?.stack || e); flushLog(); process.exit(1); });
let stopping = false;
function shutdown(signal) {
  if (stopping) return; stopping = true;
  console.log(`${signal} reçu : arrêt de Dockage…`);
  agents.closeAll();
  server.close();
  server.closeAllConnections?.();
  scheduler.stop();
  try { require('./events').stop(); } catch {}
  try { require('./git-sync').stop(); } catch {}
  flushLog();
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

const PORT = +process.env.LISTEN_PORT || 3000;   // LISTEN_PORT ne sert qu'aux tests ; le port se règle avec PORT dans .env
server.listen(PORT, async () => {
  console.log(`Dockage sur le port ${PORT}`);
  if (!config.DOMAIN) console.log('  ATTENTION : HTTP sans chiffrement (DOMAIN non défini). Mot de passe, session et journaux circulent en clair\n'
    + '  sur le réseau, et une session donne la main sur tout le serveur. Passez en HTTPS (DOMAIN + reverse proxy) ou par un VPN.');
  else console.log(`  Domaine : https://${config.DOMAIN} (les accès par un autre nom ou l'IP y sont redirigés)`);
  try {
    const v = await docker.version(); console.log(`  Docker ${v.Version} joignable`);
    const list = await docker.containers();
    // Si une auto-mise à jour vient d'aboutir, marque immédiatement Dockage « à jour » sans attendre le 1er check (20 s)
    // et restaure la session qui vient de valider mot de passe + 2FA (bornée à 5 min).
    const { db, save } = require('./store');
    if (db.pendingSelfUpdate && typeof db.pendingSelfUpdate === 'object') {
      const me = require('./core').findSelfContainer(list, ['dockage.self']);
      const target = db.pendingSelfUpdate;
      const fresh = Date.now() - (Number(target.at) || 0) <= 5 * 60 * 1000;
      if (me && me.ImageID === target.to) {
        require('./checks').markUpdated(target.name || (me.Names?.[0] || '').replace(/^\//, ''));
        if (fresh && Array.isArray(target.agentIds) && target.agentIds.length) {
          agents.schedulePostRebootUpdates(target.agentIds);
        }
      }
      if (target.session && fresh) {
        sessions.restore(target.session);
      }
      delete db.pendingSelfUpdate;
      save();
    }
    // Nettoie les éventuels helpers d'auto-mise à jour terminés (laissés sans AutoRemove pour pouvoir lire leurs logs en cas d'erreur).
    setTimeout(async () => {
      try {
        for (const c of await docker.containers()) {
          if (c.Labels?.['dockage.self.updater'] && c.State !== 'running') {
            await docker.remove(c.Id, true).catch(() => {});
          }
        }
      } catch {}
    }, 15000).unref();
    // Mise à jour interrompue par un arrêt de Dockage (coupure…) : alerte, le service est peut-être à l'arrêt.
    const cut = require('./interrupted').list(list);
    if (cut.length) require('./notify').alert('interrupted', { title: `Mise à jour interrompue : ${cut.map(i => i.name).join(', ')}`, priority: 8,
      message: `Conteneur${cut.length > 1 ? 's' : ''} concerné${cut.length > 1 ? 's' : ''} : ${cut.map(i => i.name).join(', ')}.\nDockage s’est arrêté au milieu d’une mise à jour (coupure de courant, redémarrage…). Le service est peut-être à l’arrêt.\nOuvrez la page Conteneurs de Dockage : un bandeau propose de remettre l’ancien conteneur en place ou de garder la nouvelle version.` });
  } catch (e) { console.log(`  ATTENTION : ${e.message}`); }
  if (process.env.NO_SCHEDULER !== '1') {
    scheduler.start();
    require('./disks').watch((...a) => require('./notify').alert(...a));
    require('./backup').watch();
    require('./events').start();
    require('./git-sync').start();
  }
});
