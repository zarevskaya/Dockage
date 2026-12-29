'use strict';
/* Faux serveurs pour les alertes (repris du banc de CometSSH) :
   - fauxGotify : http, ou https avec un certificat de test pour « localhost » (à donner à Dockage par NODE_EXTRA_CA_CERTS) ;
     option redirectTo : répond par une redirection. Chaque requête reçue est notée dans .requests.
   - fauxSmtp : serveur d'e-mails minimal qui accepte tout ; les messages reçus sont notés dans .messages. */
const http = require('http'), https = require('https'), net = require('net');
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

function certificat() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-cert-'));
  const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  return { dir, key, cert };
}

function fauxGotify({ tls = null, redirectTo = null } = {}) {
  const requests = [];
  const handler = (req, res) => {
    let body = ''; req.on('data', d => body += d);
    req.on('end', () => {
      requests.push({ path: req.url, token: req.headers['x-gotify-key'] || null, ua: req.headers['user-agent'] || null, body: (() => { try { return JSON.parse(body); } catch { return body; } })() });
      if (redirectTo) { res.writeHead(307, { Location: redirectTo }); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"id":1}');
    });
  };
  const server = tls ? https.createServer({ key: fs.readFileSync(tls.key), cert: fs.readFileSync(tls.cert) }, handler) : http.createServer(handler);
  server.requests = requests;
  return new Promise(ok => server.listen(0, '127.0.0.1', () => ok(server)));
}

function fauxSmtp() {
  const messages = [];
  const server = net.createServer(c => {
    c.on('error', () => {});
    c.write('220 faux.exemple.fr ESMTP\r\n');
    let data = null, buf = '';
    c.on('data', d => {
      buf += d;
      if (data !== null) {
        const end = buf.indexOf('\r\n.\r\n');
        if (end < 0) return;
        messages.push(buf.slice(0, end)); buf = ''; data = null; c.write('250 reçu\r\n'); return;
      }
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const l = buf.slice(0, i); buf = buf.slice(i + 2);
        if (/^EHLO/i.test(l)) c.write('250-faux.exemple.fr\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (/^DATA/i.test(l)) { data = ''; c.write('354 go\r\n'); return; }
        else if (/^QUIT/i.test(l)) { c.write('221 bye\r\n'); c.end(); }
        else c.write('250 ok\r\n');
      }
    });
  });
  server.messages = messages;
  return new Promise(ok => server.listen(0, '127.0.0.1', () => ok(server)));
}

module.exports = { certificat, fauxGotify, fauxSmtp };
