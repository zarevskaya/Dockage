'use strict';
/* Implémentation WebSocket RFC 6455 minimale et autonome (serveur + client), sans dépendance externe.
   Supporte : trames texte fragmentées, ping/pong, close, masquage RFC 6455, plafond de taille anti-DoS,
   TLS strict et épinglage d'empreinte SHA-256 de certificat (DOCKAGE_TLS_PIN). */
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const { EventEmitter } = require('events');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_MAX_PAYLOAD = 4 * 1024 * 1024; // 4 Mo
const MAX_FRAGMENTS = 1024;

function computeAccept(key) {
  return crypto.createHash('sha1').update(String(key) + WS_GUID).digest('base64');
}

function normalizePin(pin) {
  if (!pin) return '';
  return String(pin).trim().replace(/^sha256:/i, '').replace(/:/g, '').toLowerCase();
}

function encodeFrame(opcode, payloadBuf, mask) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ''), 'utf8');
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len < 65536) headerLen += 2;
  else if (len >= 65536) headerLen += 8;
  const maskLen = mask ? 4 : 0;
  const out = Buffer.allocUnsafe(headerLen + maskLen + len);

  out[0] = 0x80 | (opcode & 0x0f);
  let off = 2;
  if (len < 126) {
    out[1] = (mask ? 0x80 : 0) | len;
  } else if (len < 65536) {
    out[1] = (mask ? 0x80 : 0) | 126;
    out.writeUInt16BE(len, 2);
    off = 4;
  } else {
    out[1] = (mask ? 0x80 : 0) | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
    off = 10;
  }

  if (mask) {
    const key = crypto.randomBytes(4);
    key.copy(out, off);
    off += 4;
    for (let i = 0; i < len; i++) out[off + i] = payload[i] ^ key[i & 3];
  } else {
    payload.copy(out, off);
  }
  return out;
}

class WsConn extends EventEmitter {
  constructor(socket, { isClient = false, maxPayload = DEFAULT_MAX_PAYLOAD } = {}) {
    super();
    this.socket = socket;
    this.isClient = isClient;
    this.maxPayload = maxPayload;
    this.closed = false;
    this.buf = Buffer.alloc(0);
    this.fragOpcode = 0;
    this.fragChunks = [];
    this.fragLen = 0;

    socket.setNoDelay(true);
    socket.on('data', chunk => this._onData(chunk));
    socket.on('close', () => this._markClosed(1006, ''));
    socket.on('error', err => {
      if (!this.closed) this.emit('error', err);
      this._markClosed(1006, '');
    });
  }

  feed(head) {
    if (head && head.length) this._onData(head);
  }

  send(text) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      this.socket.write(encodeFrame(0x01, Buffer.from(String(text), 'utf8'), this.isClient));
      return true;
    } catch {
      return false;
    }
  }

  sendJson(obj) {
    return this.send(JSON.stringify(obj));
  }

  ping(payload = '') {
    if (this.closed || this.socket.destroyed) return false;
    try {
      this.socket.write(encodeFrame(0x09, Buffer.from(String(payload)).subarray(0, 125), this.isClient));
      return true;
    } catch {
      return false;
    }
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const r = Buffer.from(String(reason || ''), 'utf8').subarray(0, 120);
    const body = Buffer.allocUnsafe(2 + r.length);
    body.writeUInt16BE(code, 0);
    r.copy(body, 2);
    try {
      if (!this.socket.destroyed) this.socket.write(encodeFrame(0x08, body, this.isClient));
    } catch {}
    this._markClosed(code, reason);
    try { this.socket.end(); } catch {}
    setTimeout(() => { if (!this.socket.destroyed) this.socket.destroy(); }, 500).unref();
  }

  destroy() {
    this._markClosed(1006, '');
    try { this.socket.destroy(); } catch {}
  }

  _markClosed(code, reason) {
    if (this.closed) return;
    this.closed = true;
    this.buf = Buffer.alloc(0);
    this.fragChunks = [];
    this.emit('close', code, reason);
  }

  _onData(chunk) {
    if (this.closed || !chunk?.length) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    if (this.buf.length > this.maxPayload + 65536) {
      this.close(1009, 'message too large');
      return;
    }

    while (this.buf.length >= 2 && !this.closed) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;

      if (rsv !== 0) { this.close(1002, 'unexpected rsv'); return; }
      if (!this.isClient && !masked) { this.close(1002, 'client frame must be masked'); return; }
      if (this.isClient && masked) { this.close(1002, 'server frame must not be masked'); return; }

      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(this.maxPayload)) { this.close(1009, 'message too large'); return; }
        len = Number(big);
        off = 10;
      }

      if (len > this.maxPayload) { this.close(1009, 'message too large'); return; }
      const total = off + (masked ? 4 : 0) + len;
      if (this.buf.length < total) return;

      let payload;
      if (masked) {
        const maskKey = this.buf.subarray(off, off + 4);
        const raw = this.buf.subarray(off + 4, total);
        payload = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) payload[i] = raw[i] ^ maskKey[i & 3];
      } else {
        payload = Buffer.from(this.buf.subarray(off, total));
      }
      this.buf = total === this.buf.length ? Buffer.alloc(0) : this.buf.subarray(total);
      if (this.buf.length > 0 && this.buf.buffer.byteLength > 262144 && this.buf.length < 32768) {
        this.buf = Buffer.from(this.buf);
      }

      // Trames de contrôle (ne peuvent pas être fragmentées)
      if (opcode >= 0x08) {
        if (!fin || len > 125) { this.close(1002, 'invalid control frame'); return; }
        if (opcode === 0x08) {
          const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
          const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
          this.close(code, reason);
          return;
        }
        if (opcode === 0x09) {
          if (!this.closed && !this.socket.destroyed) {
            try { this.socket.write(encodeFrame(0x0a, payload, this.isClient)); } catch {}
          }
          continue;
        }
        if (opcode === 0x0a) {
          this.emit('pong', payload);
          continue;
        }
        this.close(1002, 'unknown control opcode');
        return;
      }

      if (opcode === 0x01 || opcode === 0x02) {
        if (this.fragOpcode) { this.close(1002, 'unexpected data frame'); return; }
        if (fin) {
          if (opcode === 0x01) this.emit('message', payload.toString('utf8'));
          else this.emit('binary', payload);
        } else {
          this.fragOpcode = opcode;
          this.fragChunks = [payload];
          this.fragLen = payload.length;
        }
      } else if (opcode === 0x00) {
        if (!this.fragOpcode) { this.close(1002, 'unexpected continuation'); return; }
        this.fragLen += payload.length;
        if (this.fragLen > this.maxPayload || this.fragChunks.length >= MAX_FRAGMENTS) { this.close(1009, 'message too large'); return; }
        this.fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragChunks, this.fragLen);
          const op = this.fragOpcode;
          this.fragOpcode = 0; this.fragChunks = []; this.fragLen = 0;
          if (op === 0x01) this.emit('message', full.toString('utf8'));
          else this.emit('binary', full);
        }
      } else {
        this.close(1002, 'unsupported opcode');
        return;
      }
    }
  }
}

function rejectUpgrade(socket, status, text) {
  try {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {}
  setTimeout(() => { if (!socket.destroyed) socket.destroy(); }, 200).unref();
}

function acceptUpgrade(req, socket, head, opts = {}) {
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  const version = String(req.headers['sec-websocket-version'] || '');
  const key = String(req.headers['sec-websocket-key'] || '').trim();
  if (upgrade !== 'websocket' || version !== '13' || !key || Buffer.from(key, 'base64').length !== 16) {
    rejectUpgrade(socket, 400, 'Bad Request');
    return null;
  }
  const accept = computeAccept(key);
  const conn = new WsConn(socket, { isClient: false, maxPayload: opts.maxPayload });
  try {
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  } catch {
    try { socket.destroy(); } catch {}
    return null;
  }
  conn.feed(head);
  return conn;
}

function connectWs(urlStr, { pinSha256 = '', allowInsecure = false, headers = {}, timeout = 15000, maxPayload = DEFAULT_MAX_PAYLOAD } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch { return reject(new Error('URL WebSocket invalide')); }
    const isTls = u.protocol === 'wss:' || u.protocol === 'https:';
    const isPlain = u.protocol === 'ws:' || u.protocol === 'http:';
    if (!isTls && !isPlain) return reject(new Error(`Protocole non pris en charge : ${u.protocol}`));
    if (isPlain && !allowInsecure) {
      return reject(new Error('Connexion non chiffrée (ws://) refusée par défaut. Utilisez wss:// ou définissez ALLOW_INSECURE_WS=1 en LAN/test.'));
    }

    const pin = normalizePin(pinSha256);
    if (pin && !/^[a-f0-9]{64}$/.test(pin)) {
      return reject(new Error('Empreinte DOCKAGE_TLS_PIN invalide (64 caractères hexadécimaux SHA-256 attendus)'));
    }

    const key = crypto.randomBytes(16).toString('base64');
    const expectedAccept = computeAccept(key);
    const mod = isTls ? https : http;
    let settled = false;
    const done = (fn, val) => { if (!settled) { settled = true; clearTimeout(timer); fn(val); } };

    const reqOpts = {
      hostname: u.hostname,
      port: u.port || (isTls ? 443 : 80),
      path: (u.pathname || '/') + (u.search || ''),
      method: 'GET',
      agent: false,
      headers: {
        'User-Agent': 'dockage-agent/0.1.0',
        ...headers,
        Host: u.host,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
      },
    };
    let activeReq = null;
    let preSock = null;
    const timer = setTimeout(() => {
      if (activeReq) activeReq.destroy(new Error('Délai de connexion WebSocket dépassé'));
      else if (preSock) preSock.destroy(new Error('Délai de connexion WebSocket dépassé'));
      else done(reject, new Error('Délai de connexion WebSocket dépassé'));
    }, timeout);

    const startUpgrade = verifiedSock => {
      if (settled) { try { verifiedSock?.destroy(); } catch {} return; }
      if (verifiedSock) {
        reqOpts.createConnection = () => verifiedSock;
      } else if (isTls) {
        reqOpts.rejectUnauthorized = true;
      }
      const req = mod.request(reqOpts);
      activeReq = req;
      req.on('upgrade', (res, socket, head) => {
        if (isTls && pin) {
          const cert = socket.getPeerCertificate?.(true);
          if (!cert || !cert.raw) { socket.destroy(); return done(reject, new Error('Certificat TLS absent')); }
          const actual = crypto.createHash('sha256').update(cert.raw).digest('hex');
          if (!crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(pin, 'hex'))) {
            socket.destroy();
            return done(reject, new Error('Empreinte TLS refusée'));
          }
        }
        const got = String(res.headers['sec-websocket-accept'] || '');
        const ga = Buffer.from(got), ea = Buffer.from(expectedAccept);
        if (res.statusCode !== 101 || ga.length !== ea.length || !crypto.timingSafeEqual(ga, ea)) {
          socket.destroy();
          return done(reject, new Error('Poignée de main WebSocket invalide'));
        }
        const conn = new WsConn(socket, { isClient: true, maxPayload });
        conn.feed(head);
        done(resolve, conn);
      });
      req.on('response', res => {
        res.resume();
        done(reject, new Error(`Le serveur a refusé la connexion WebSocket (HTTP ${res.statusCode})`));
      });
      req.on('error', err => done(reject, err));
      req.end();
    };

    // Épinglage TLS : on vérifie l'empreinte SHA-256 AVANT d'émettre la moindre requête HTTP Upgrade.
    if (isTls && pin) {
      const sock = tls.connect({
        host: u.hostname,
        port: Number(u.port) || 443,
        servername: net.isIP(u.hostname) ? undefined : u.hostname,
        rejectUnauthorized: false,
      });
      preSock = sock;
      sock.once('error', err => done(reject, err));
      sock.once('secureConnect', () => {
        if (settled) { try { sock.destroy(); } catch {} return; }
        const cert = sock.getPeerCertificate(true);
        if (!cert || !cert.raw) {
          const err = new Error('Certificat serveur absent');
          sock.destroy(err);
          return done(reject, err);
        }
        const actual = crypto.createHash('sha256').update(cert.raw).digest('hex');
        const a = Buffer.from(actual, 'hex'), b = Buffer.from(pin, 'hex');
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          const err = new Error(`Empreinte TLS inattendue (${actual.slice(0, 16)}…)`);
          sock.destroy(err);
          return done(reject, err);
        }
        reqOpts.rejectUnauthorized = false;
        startUpgrade(sock);
      });
    } else {
      startUpgrade(null);
    }
  });
}

module.exports = { acceptUpgrade, rejectUpgrade, connectWs };
