'use strict';
/* Envoi d'un e-mail par SMTP, sans dépendance : connexion chiffrée d'emblée (port 465, « tls ») ou passage au chiffrement
   (port 587, « starttls »), authentification PLAIN ou LOGIN, un message texte en UTF-8.
   Sans chiffrement (« none », relais local), aucun mot de passe n'est envoyé : il circulerait en clair sur le réseau.
   Le certificat du serveur est vérifié, comme dans un navigateur. */
const net = require('net'), tls = require('tls'), crypto = require('crypto');

const ADDRESS = /^[^\s<>@,;:"()\[\]\\]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,63}$/i;
const validAddress = a => typeof a === 'string' && a.length <= 254 && ADDRESS.test(a);
const TIMEOUT = 20000;

// Lecteur de réponses SMTP : « 250-… » continue, « 250 … » termine.
function reader(sock) {
  let buf = '', waiting = null, lines = [], failure = null;
  const flush = () => {
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
      lines.push(line);
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
        const done = { code: Number(line.slice(0, 3)), lines: lines.map(l => l.slice(4)) };
        lines = [];
        if (waiting) { const w = waiting; waiting = null; w.resolve(done); } else pending.push(done);
      }
    }
  };
  const pending = [];
  const onData = d => { buf += d.toString('utf8'); if (buf.length > 65536) buf = buf.slice(-65536); flush(); };
  const onEnd = e => { failure = e || new Error('connexion fermée par le serveur'); if (waiting) { const w = waiting; waiting = null; w.reject(failure); } };
  sock.on('data', onData); sock.on('error', onEnd); sock.on('close', () => onEnd());
  return {
    next: () => pending.length ? Promise.resolve(pending.shift()) : failure ? Promise.reject(failure)
      : new Promise((resolve, reject) => { waiting = { resolve, reject }; }),
    detach: () => { sock.off('data', onData); sock.off('error', onEnd); sock.removeAllListeners('close'); },
  };
}

const b64 = s => Buffer.from(s, 'utf8').toString('base64');
const wrap = s => s.replace(/.{1,76}/g, '$&\r\n');
const header = s => /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`;

function message({ from, to, subject, text }) {
  const clean = s => String(s).replace(/[\r\n]+/g, ' ').slice(0, 300);
  return [
    `From: Dockage <${from}>`, `To: ${to.join(', ')}`, `Subject: ${header(clean(subject))}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@dockage>`, 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', 'X-Mailer: Dockage', '',
    wrap(b64(String(text).replace(/\r?\n/g, '\r\n'))).trimEnd(), '',
  ].join('\r\n');
}

/* Envoie un message. Renvoie { ok, security } ou { ok: false, error } (jamais d'exception).
   security « auto » : TLS puis STARTTLS (STARTTLS d'abord sur les ports 587 et 25). On ne passe à l'autre méthode que si la
   connexion chiffrée n'a pas pu s'établir ; jamais de repli sans chiffrement, et une erreur d'identifiants ou d'adresse arrête là. */
async function sendMail(o) {
  if (o.security !== 'auto') return attempt(o, TIMEOUT);
  const order = [587, 25].includes(o.port) ? ['starttls', 'tls'] : ['tls', 'starttls'];
  let first;
  for (const security of order) {
    const r = await attempt({ ...o, security }, 8000);
    if (r.ok || !r.retry) return r;
    first ||= r;
  }
  return { ok: false, error: `aucune connexion chiffrée possible (${first.error}). Vérifiez le serveur et le port : 465 ou 587 le plus souvent` };
}

async function attempt({ host, lookup, port, security, user, pass, from, to, subject, text }, limit) {
  let sock;
  const timer = setTimeout(() => sock?.destroy(new Error('délai dépassé')), limit);
  let secured = security === 'none';
  try {
    const servername = net.isIP(host) ? undefined : host;   // une adresse IP n'est pas un nom de certificat
    const opts = { host, port, ...(lookup && { lookup, autoSelectFamily: true }) };
    sock = security === 'tls' ? tls.connect({ ...opts, servername }) : net.connect(opts);
    let r = reader(sock);
    /* Le texte du serveur n'est repris dans l'erreur qu'une fois qu'il s'est présenté comme un serveur d'e-mails (accueil 220
       et réponse à EHLO). Avant, ce pourrait être n'importe quel service visé exprès : sa bannière ne doit pas fuiter (F7). */
    let smtp = false;
    const expect = async (codes, step) => {
      const res = await r.next();
      if (!codes.includes(res.code)) {
        if (!smtp) throw Object.assign(new Error('ce serveur ne répond pas comme un serveur d’envoi d’e-mails (SMTP) : vérifiez le serveur et le port'), { final: true });
        throw Object.assign(new Error(`${step} : ${res.code} ${res.lines.join(' ').slice(0, 200)}`), { smtp: res.code, step });
      }
      if (step === 'EHLO') smtp = true;
      return res;
    };
    const cmd = (line, codes, step) => { sock.write(line + '\r\n'); return expect(codes, step); };
    if (security === 'tls') await new Promise((ok, ko) => { sock.once('secureConnect', ok); sock.once('error', ko); });
    await expect([220], 'accueil');
    if (security === 'tls') secured = true;
    let ehlo = await cmd('EHLO dockage', [250], 'EHLO');
    if (security === 'starttls') {
      if (!ehlo.lines.some(l => /^STARTTLS\b/i.test(l))) throw new Error('le serveur ne propose pas STARTTLS : essayez le port 465 avec « TLS »');
      await cmd('STARTTLS', [220], 'STARTTLS');
      r.detach();
      sock = tls.connect({ socket: sock, servername });
      await new Promise((ok, ko) => { sock.once('secureConnect', ok); sock.once('error', ko); });
      r = reader(sock);
      secured = true;
      ehlo = await cmd('EHLO dockage', [250], 'EHLO');
    }
    if (user) {
      if (security === 'none') throw Object.assign(new Error('mot de passe refusé sans chiffrement : choisissez TLS ou STARTTLS'), { final: true });
      const auth = ehlo.lines.find(l => /^AUTH\b/i.test(l)) || '';
      if (/\bPLAIN\b/i.test(auth) || !/\bLOGIN\b/i.test(auth)) await cmd('AUTH PLAIN ' + b64(`\0${user}\0${pass}`), [235], 'authentification');
      else { await cmd('AUTH LOGIN', [334], 'authentification'); await cmd(b64(user), [334], 'authentification'); await cmd(b64(pass), [235], 'authentification'); }
    }
    await cmd(`MAIL FROM:<${from}>`, [250], 'expéditeur');
    for (const t of to) await cmd(`RCPT TO:<${t}>`, [250, 251], 'destinataire');
    await cmd('DATA', [354], 'envoi');
    sock.write(message({ from, to, subject, text }) + '\r\n.\r\n');
    await expect([250], 'envoi');
    sock.write('QUIT\r\n');
    return { ok: true, security };
  } catch (e) {
    // Échec avant d'avoir une connexion chiffrée (mauvaise méthode pour ce port) : l'autre méthode peut réussir.
    return { ok: false, error: explain(e), retry: !secured && !e.final };
  } finally {
    clearTimeout(timer);
    setTimeout(() => sock?.destroy(), 500).unref?.();
  }
}

// Erreurs en clair, avec la piste la plus probable.
function explain(e) {
  const m = e.message || '', code = e.code || e.cause?.code;
  if (e.step === 'authentification' || e.smtp === 535 || e.smtp === 534) return 'identifiant ou mot de passe refusé. Gmail, iCloud, Outlook : il faut un « mot de passe d’application », pas votre mot de passe habituel';
  if (e.step === 'expéditeur') return `adresse d’expédition refusée (${m.replace(/^expéditeur : /, '')}) : utilisez l’adresse du compte`;
  if (e.step === 'destinataire') return `destinataire refusé (${m.replace(/^destinataire : /, '')})`;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'serveur d’envoi introuvable : vérifiez son nom';
  if (code === 'ECONNREFUSED') return 'connexion refusée : vérifiez le port';
  if (code === 'ETIMEDOUT' || /délai dépassé/.test(m)) return 'pas de réponse du serveur d’envoi (port bloqué, ou mauvais choix entre TLS et STARTTLS ?)';
  if (/certificate|self.signed|CERT_|unable to verify/i.test(m) || /CERT/.test(code || '')) return 'certificat du serveur d’envoi refusé (nom ou certificat invalide)';
  if (/wrong version number|packet length too long|EPROTO/i.test(m) || code === 'EPROTO' || code === 'ERR_SSL_WRONG_VERSION_NUMBER') return 'chiffrement inattendu : essayez STARTTLS avec le port 587, ou TLS avec le port 465';
  if (code === 'ECONNRESET' || /connexion fermée/.test(m)) return 'connexion coupée par le serveur d’envoi (mauvais choix entre TLS et STARTTLS ?)';
  return m;
}

module.exports = { sendMail, validAddress, message };
