'use strict';
// Lecture de la version publiée d'une image sur un registre (avec jeton, comme Docker Hub).
const test = require('node:test'), assert = require('node:assert');
const { createFakeRegistry } = require('./fake-docker');
const { parseRef, remoteDigest, parseChallenge } = require('../src/registry');

test('noms d’images', () => {
  assert.deepEqual(parseRef('nginx'), { host: 'docker.io', path: 'library/nginx', tag: 'latest', digest: null });
  assert.deepEqual(parseRef('registry.hub.docker.com/qmcgaw/gluetun'), { host: 'docker.io', path: 'qmcgaw/gluetun', tag: 'latest', digest: null });
  assert.deepEqual(parseRef('registry-1.docker.io/nginx:alpine'), { host: 'docker.io', path: 'library/nginx', tag: 'alpine', digest: null });
  assert.deepEqual(parseRef('linuxserver/sonarr:4'), { host: 'docker.io', path: 'linuxserver/sonarr', tag: '4', digest: null });
  assert.deepEqual(parseRef('lscr.io/linuxserver/sonarr:latest'), { host: 'lscr.io', path: 'linuxserver/sonarr', tag: 'latest', digest: null });
  assert.deepEqual(parseRef('ghcr.io/a/b@sha256:12'), { host: 'ghcr.io', path: 'a/b', tag: 'latest', digest: 'sha256:12' });
  assert.deepEqual(parseRef('localhost:5000/app:2'), { host: 'localhost:5000', path: 'app', tag: '2', digest: null });
  assert.deepEqual(parseChallenge('Bearer realm="https://auth.docker.io/token",service="registry.docker.io"'), { realm: 'https://auth.docker.io/token', service: 'registry.docker.io' });
});

test('empreinte lue avec un jeton ; étiquette inconnue expliquée', async () => {
  const reg = createFakeRegistry();
  const host = await reg.listen();
  try {
    reg.tags.set('equipe/app:1.2', 'sha256:abc');
    assert.equal(await remoteDigest(`${host}/equipe/app:1.2`), 'sha256:abc');
    await assert.rejects(remoteDigest(`${host}/equipe/app:9`), /étiquette « 9 » introuvable/);
  } finally { await reg.close(); }
});

test('registre injoignable : erreur, pas de plantage', async () => {
  await assert.rejects(remoteDigest('127.0.0.1:9/app:1'));
});

/* Audit, point 4 : un registre piégé ne doit pas pouvoir faire appeler par Dockage une autre adresse (un service du réseau
   local, les métadonnées d'un hébergeur…), ni lui envoyer une réponse énorme. */
const http = require('http');
const { realmAllowed } = require('../src/registry');

// Un « service interne » qui note s'il a été appelé.
async function internalService() {
  const hits = [];
  const srv = http.createServer((req, res) => { hits.push(req.url); res.end('{}'); });
  await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${srv.address().port}`, hits, close: () => new Promise(ok => srv.close(ok)) };
}

test('adresse d’autorisation : HTTPS seulement, sauf un registre local sur sa propre adresse exacte', () => {
  assert.equal(realmAllowed('https://auth.docker.io/token', 'https://registry-1.docker.io'), true);
  assert.equal(realmAllowed('http://auth.docker.io/token', 'https://registry-1.docker.io'), false);
  assert.equal(realmAllowed('http://169.254.169.254/latest/meta-data', 'https://ghcr.io'), false);
  assert.equal(realmAllowed('file:///etc/passwd', 'https://ghcr.io'), false);
  assert.equal(realmAllowed('pas une adresse', 'https://ghcr.io'), false);
  assert.equal(realmAllowed('http://127.0.0.1:5000/token', 'http://127.0.0.1:5000'), true);
  assert.equal(realmAllowed('http://127.0.0.1:8080/token', 'http://127.0.0.1:5000'), false, 'autre port du NAS : refusé');
});

test('registre piégé : l’autorisation vers un autre service est refusée, sans l’appeler', async () => {
  const svc = await internalService();
  const reg = createFakeRegistry({ realm: svc.url + '/admin/reset' });
  const host = await reg.listen();
  try {
    reg.tags.set('app:1', 'sha256:abc');
    await assert.rejects(remoteDigest(`${host}/app:1`), /autorisation.*refusée|adresse/);
    assert.deepEqual(svc.hits, [], 'le service interne n’a reçu aucune requête');
  } finally { await reg.close(); await svc.close(); }
});

test('registre piégé : une redirection vers un autre service est refusée, sans l’appeler', async () => {
  const svc = await internalService();
  const reg = createFakeRegistry({ auth: false, redirect: svc.url + '/secret' });
  const host = await reg.listen();
  try {
    await assert.rejects(remoteDigest(`${host}/app:1`), /redirection/);
    assert.deepEqual(svc.hits, []);
  } finally { await reg.close(); await svc.close(); }
});

test('registre piégé : réponse énorme refusée', async () => {
  const reg = createFakeRegistry({ tokenSize: 5 * 1024 * 1024 });
  const host = await reg.listen();
  try {
    reg.tags.set('app:1', 'sha256:abc');
    await assert.rejects(remoteDigest(`${host}/app:1`), /trop grande/);
  } finally { await reg.close(); }
});

test('erreur transitoire 503 : retentée automatiquement avant de conclure', async () => {
  let calls = 0;
  const srv = http.createServer((req, res) => {
    calls++;
    if (calls < 2) { res.writeHead(503); return res.end('temporarily unavailable'); }
    res.writeHead(200, { 'Docker-Content-Digest': 'sha256:flakyok' });
    res.end();
  });
  await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
  const host = `127.0.0.1:${srv.address().port}`;
  try {
    const d = await remoteDigest(`${host}/qmcgaw/gluetun:latest`, { retries: 2, baseDelay: 20 });
    assert.equal(d, 'sha256:flakyok');
    assert.equal(calls, 2, 'une nouvelle tentative a suffi');
  } finally { await new Promise(ok => srv.close(ok)); }
});

test('erreur DNS : message clair « registre injoignable (DNS : …) »', async () => {
  await assert.rejects(
    remoteDigest('registre-inexistant.invalid/app:latest', { retries: 0 }),
    /registre injoignable \(DNS : registre-inexistant\.invalid\)/,
  );
});
