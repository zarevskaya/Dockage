'use strict';
/* Tests multi-serveurs : WebSocket RFC 6455, enrôlement par jeton unique, authentification Ed25519,
   proxying RPC + journaux SSE, verrou lecture seule (central + physique côté agent) et révocation. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createFakeDocker } = require('./fake-docker');
const { connectWs } = require('../src/ws');

function httpReq(port, method, urlPath, { body, cookie, origin } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = { Host: `127.0.0.1:${port}` };
    if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = data.length; }
    if (cookie) headers.Cookie = cookie;
    if (origin) headers.Origin = origin;
    const req = http.request({ hostname: '127.0.0.1', port, method, path: urlPath, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, data: json });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

function startCentral({ dockerSocket, dataDir, port }) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: {
        ...process.env,
        DOCKER_SOCKET: dockerSocket,
        DATA_DIR: dataDir,
        LISTEN_PORT: String(port),
        NO_SCHEDULER: '1',
        DOCKAGE_TEST_TIMING: '1',
        DOMAIN: '',
        ALLOWED_HOSTS: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '', ready = false;
    let setupCode = null;
    proc.stdout.on('data', d => {
      out += d.toString();
      const m = /Code d['’]installation\s*:\s*(\S+)/i.exec(out);
      if (m) setupCode = m[1];
      if (!ready && /joignable|Dockage sur le port/.test(out) && setupCode) {
        ready = true;
        resolve({ proc, getSetupCode: () => setupCode, stop: () => { proc.kill('SIGTERM'); } });
      }
    });
    proc.stderr.on('data', d => { err += d.toString(); });
    proc.on('exit', code => { if (!ready) reject(new Error(`Central exited ${code}: ${err || out}`)); });
  });
}

test('ws client : refuse ws:// sans allowInsecure et rejette une empreinte TLS invalide', async () => {
  await assert.rejects(
    () => connectWs('ws://127.0.0.1:9999/api/agent/ws'),
    /non chiffrée/i,
  );
  await assert.rejects(
    () => connectWs('wss://127.0.0.1:9999/api/agent/ws', { pinSha256: 'pas-du-hex' }),
    /invalide/i,
  );
});

test('agents distants : enrôlement Ed25519, RPC + SSE, reconnexion, lecture seule et révocation', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-agents-test-'));
  const centralData = path.join(dir, 'central-data');
  const agentData = path.join(dir, 'agent-data');
  const agentRoData = path.join(dir, 'agent-ro-data');
  const sockPath = path.join(dir, 'docker.sock');

  const fake = createFakeDocker(sockPath);
  await fake.listen();
  fake.addImage('nginx:latest');
  const c1 = fake.run('web-distant', { Image: 'nginx:latest', Labels: { 'com.docker.compose.project': 'prod' } });
  c1.logs.push('bonjour depuis le serveur distant');
  const cSelf = fake.run('dockage-agent', { Image: 'nginx:latest', Labels: { 'dockage.agent': 'true' } });

  // Port libre
  const port = await new Promise((resolve, reject) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });

  const central = await startCentral({ dockerSocket: sockPath, dataDir: centralData, port });
  const origin = `http://127.0.0.1:${port}`;
  let agent = null;
  let agentRo = null;

  t.after(async () => {
    agent?.stop();
    agentRo?.stop();
    central.stop();
    await new Promise(r => setTimeout(r, 150));
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // 1. Sans session : /api/agents est fermé
  assert.equal((await httpReq(port, 'GET', '/api/agents')).status, 401);

  // Installation du compte central
  const st = await httpReq(port, 'GET', '/api/status');
  assert.equal(st.data.setup, true);
  // Attend que le code d'installation soit imprimé
  for (let i = 0; i < 20 && !central.getSetupCode(); i++) await new Promise(r => setTimeout(r, 50));
  const setup = await httpReq(port, 'POST', '/api/setup', {
    origin,
    body: { code: central.getSetupCode(), username: 'admin', password: 'SuperPassword123!' },
  });
  assert.equal(setup.status, 200);
  const cookie = (setup.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');

  // 2. Génération d'un jeton d'enrôlement à usage unique
  const enr = await httpReq(port, 'POST', '/api/agents/enroll', {
    cookie, origin,
    body: { name: 'VPS-Test', readOnly: false },
  });
  assert.equal(enr.status, 200);
  assert.match(enr.data.token, /^dkg_enr_/);
  assert.ok(enr.data.compose.includes(enr.data.token));

  // 3. Démarrage du vrai agent pointant sur le central + fake Docker
  process.env.DOCKER_SOCKET = sockPath;
  const { createAgentRuntime } = require('../agent/agent');
  agent = createAgentRuntime({
    url: `http://127.0.0.1:${port}`,
    enrollToken: enr.data.token,
    allowInsecure: true,
    dataDir: agentData,
    aliveFile: path.join(dir, 'agent.alive'),
    silent: true,
  });
  const enrolled = await agent.start();
  assert.ok(enrolled.agentId, 'agentId reçu après enrôlement');
  assert.equal(enrolled.name, 'VPS-Test');

  // Vérifie que identity.json existe en 0600
  const idFile = path.join(agentData, 'identity.json');
  assert.equal(fs.statSync(idFile).mode & 0o777, 0o600);

  // 4. Liste des agents : VPS-Test en ligne avec empreinte Ed25519
  const list1 = await httpReq(port, 'GET', '/api/agents', { cookie });
  assert.equal(list1.status, 200);
  assert.equal(list1.data.agents.length, 1);
  assert.equal(list1.data.agents[0].online, true);
  assert.equal(list1.data.agents[0].fingerprint.length, 64);

  // 5. Appels distants via ?node=<agentId> : overview, inspect, stats, restart, logs SSE
  const ov = await httpReq(port, 'GET', `/api/overview?node=${enrolled.agentId}`, { cookie });
  assert.equal(ov.status, 200);
  assert.equal(ov.data.node.name, 'VPS-Test');
  assert.ok(ov.data.containers.some(c => c.name === 'web-distant'));

  const det = await httpReq(port, 'GET', `/api/containers/${c1.Id}?node=${enrolled.agentId}`, { cookie });
  assert.equal(det.status, 200);
  assert.equal(det.data.name, 'web-distant');

  const rst = await httpReq(port, 'POST', `/api/containers/${c1.Id}/restart?node=${enrolled.agentId}`, {
    cookie, origin, body: {},
  });
  assert.equal(rst.status, 200);

  // Flux SSE distant
  const sseText = await new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port, method: 'GET',
      path: `/api/containers/${c1.Id}/logs?node=${enrolled.agentId}&passive=1`,
      headers: { Host: `127.0.0.1:${port}`, Cookie: cookie },
    }, res => {
      let buf = '';
      res.on('data', d => {
        buf += d.toString('utf8');
        if (buf.includes('bonjour depuis le serveur distant')) {
          req.destroy();
          resolve(buf);
        }
      });
      res.on('end', () => resolve(buf));
    });
    req.on('error', e => { if (e.code !== 'ECONNRESET') reject(e); });
    req.end();
  });
  assert.ok(sseText.includes('bonjour depuis le serveur distant'), 'les logs SSE transitent via le tunnel agent');

  // 5b. Protection dockage.agent : impossible d'arrêter l'agent à distance (409)
  const stopSelf = await httpReq(port, 'POST', `/api/containers/${cSelf.Id}/stop?node=${enrolled.agentId}`, {
    cookie, origin, body: {},
  });
  assert.equal(stopSelf.status, 409);

  // 5c. WebSocket /api/agent/ws refuse un en-tête Origin navigateur (403)
  await assert.rejects(
    () => connectWs(`ws://127.0.0.1:${port}/api/agent/ws`, { allowInsecure: true, headers: { Origin: 'https://evil.example' } }),
    /HTTP 403/,
  );

  // 5d. Jeton d'enrôlement à usage unique : une réutilisation doit être refusée
  {
    const { publicKey } = require('crypto').generateKeyPairSync('ed25519');
    const pubDer = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const ws2 = await connectWs(`ws://127.0.0.1:${port}/api/agent/ws`, { allowInsecure: true });
    const reply = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), 3000);
      ws2.on('message', raw => {
        const m = JSON.parse(raw.toString('utf8'));
        if (m.type === 'hello') ws2.sendJson({ type: 'enroll', token: enr.data.token, publicKey: pubDer });
        else { clearTimeout(t); resolve(m); }
      });
    });
    assert.equal(reply.type, 'error');
    ws2.close();
  }

  // 6. Persistance des vérifications de mises à jour au redémarrage de l'agent (state.json + cache central)
  const chkRes = await httpReq(port, 'POST', `/api/updates/check?node=${enrolled.agentId}`, { cookie, origin, body: {} });
  assert.equal(chkRes.status, 200);
  const stateFile = path.join(agentData, 'state.json');
  assert.ok(fs.existsSync(stateFile), 'state.json persisté côté agent');
  const ovBefore = await httpReq(port, 'GET', `/api/overview?node=${enrolled.agentId}`, { cookie });
  assert.ok(ovBefore.data.lastCheck > 0, 'lastCheck enregistré avant redémarrage');
  const prevState = ovBefore.data.containers.find(c => c.name === 'web-distant')?.check?.state;
  assert.ok(prevState, 'état de vérification présent avant redémarrage');

  // Reconnexion Ed25519 SANS ENROLL_TOKEN (prouve que le jeton n'est plus nécessaire et que state.json est rechargé)
  agent.stop();
  await new Promise(r => setTimeout(r, 150));
  agent = createAgentRuntime({
    url: `http://127.0.0.1:${port}`,
    enrollToken: '',
    allowInsecure: true,
    dataDir: agentData,
    aliveFile: path.join(dir, 'agent.alive'),
    silent: true,
  });
  const reauthed = await agent.start();
  assert.equal(reauthed.agentId, enrolled.agentId);
  const ovAfter = await httpReq(port, 'GET', `/api/overview?node=${enrolled.agentId}`, { cookie });
  assert.equal(ovAfter.data.lastCheck, ovBefore.data.lastCheck, 'lastCheck conservé après redémarrage de l’agent');
  assert.equal(ovAfter.data.containers.find(c => c.name === 'web-distant')?.check?.state, prevState, 'résultat de màj conservé après redémarrage');

  // 7. Verrou lecture seule côté central -> bloque restart (403) mais laisse passer overview (200)
  const upd = await httpReq(port, 'PUT', `/api/agents/${enrolled.agentId}`, {
    cookie, origin, body: { name: 'VPS-Prod', readOnly: true },
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.data.name, 'VPS-Prod');
  assert.equal(upd.data.readOnly, true);

  const blocked = await httpReq(port, 'POST', `/api/containers/${c1.Id}/restart?node=${enrolled.agentId}`, {
    cookie, origin, body: {},
  });
  assert.equal(blocked.status, 403);
  assert.equal((await httpReq(port, 'GET', `/api/overview?node=${enrolled.agentId}`, { cookie })).status, 200);

  // 8. Deuxième agent avec READ_ONLY=true physique côté agent (même si policy central=false)
  const enrRo = await httpReq(port, 'POST', '/api/agents/enroll', {
    cookie, origin, body: { name: 'Serveur-RO', readOnly: false },
  });
  agentRo = createAgentRuntime({
    url: `http://127.0.0.1:${port}`,
    enrollToken: enrRo.data.token,
    readOnly: true,
    allowInsecure: true,
    dataDir: agentRoData,
    aliveFile: path.join(dir, 'agent-ro.alive'),
    silent: true,
  });
  const enrolledRo = await agentRo.start();
  const blockedByAgent = await httpReq(port, 'POST', `/api/containers/${c1.Id}/stop?node=${enrolledRo.agentId}`, {
    cookie, origin, body: {},
  });
  assert.equal(blockedByAgent.status, 403);

  // 8b. Mode agrégé ?node=all : overview, stats, jobs, images, validation targets et auto distant refusé
  const ovAll = await httpReq(port, 'GET', '/api/overview?node=all', { cookie });
  assert.equal(ovAll.status, 200);
  assert.equal(ovAll.data.node.id, 'all');
  assert.equal(ovAll.data.nodes.length, 3, 'Local + VPS-Prod + Serveur-RO');
  assert.ok(ovAll.data.nodes.some(n => n.id === 'local' && n.online));
  assert.ok(ovAll.data.nodes.some(n => n.id === enrolled.agentId && n.online && n.readOnly));
  assert.ok(ovAll.data.nodes.some(n => n.id === enrolledRo.agentId && n.online && n.readOnly));
  assert.ok(ovAll.data.containers.some(c => c.nodeId === 'local' && c.nodeName === 'Local'));
  assert.ok(ovAll.data.containers.some(c => c.nodeId === enrolled.agentId && c.nodeName === 'VPS-Prod' && c.readOnly === true));

  const jobsAll = await httpReq(port, 'GET', '/api/jobs?node=all', { cookie });
  assert.equal(jobsAll.status, 200);
  assert.ok(Array.isArray(jobsAll.data));

  const statsAll = await httpReq(port, 'GET', '/api/stats?node=all', { cookie });
  assert.equal(statsAll.status, 200);

  const unusedAll = await httpReq(port, 'GET', '/api/images/unused?node=all', { cookie });
  assert.equal(unusedAll.status, 200);
  assert.ok(Array.isArray(unusedAll.data));

  const badTargets = await httpReq(port, 'POST', '/api/updates/all?node=all', {
    cookie, origin, body: { targets: [{ node: '../evil', names: ['web'] }] },
  });
  assert.equal(badTargets.status, 400);

  const okAll = await httpReq(port, 'POST', '/api/updates/all?node=all', {
    cookie, origin, body: { targets: [{ node: 'local', names: [] }] },
  });
  assert.equal(okAll.status, 200);
  assert.deepEqual(okAll.data.queued, []);

  // Mise à jour auto nocturne refusée (403) sur un nœud distant en lecture seule
  const badAuto = await httpReq(port, 'PUT', `/api/containers/web-distant/auto?node=${enrolled.agentId}`, {
    cookie, origin, body: { auto: true },
  });
  assert.equal(badAuto.status, 403);

  // 8c. Tableau de bord /api/servers/summary : local + agents avec statistiques
  const sum = await httpReq(port, 'GET', '/api/servers/summary', { cookie });
  assert.equal(sum.status, 200);
  assert.equal(sum.data.local.id, 'local');
  assert.equal(sum.data.local.online, true);
  assert.equal(sum.data.agents.length, 2);
  assert.ok(sum.data.agents.some(a => a.id === enrolled.agentId && a.online && a.containers >= 2));

  // 9. Révocation : supprime l'agent et coupe immédiatement l'accès
  const rev = await httpReq(port, 'DELETE', `/api/agents/${enrolled.agentId}`, { cookie, origin });
  assert.equal(rev.status, 200);
  const afterRev = await httpReq(port, 'GET', `/api/overview?node=${enrolled.agentId}`, { cookie });
  assert.equal(afterRev.status, 404);
});

test('garde-fou : Dockerfile.agent copie tous les modules src/*.js requis au chargement de agent/agent.js et self-update.js', () => {
  const root = path.join(__dirname, '..');
  const df = fs.readFileSync(path.join(root, 'Dockerfile.agent'), 'utf8');
  const m = /^COPY\s+((?:src\/\S+\s+)+)\.\/src\/$/m.exec(df);
  assert.ok(m, 'ligne COPY src/... présente dans Dockerfile.agent');
  const copied = m[1].trim().split(/\s+/);
  assert.ok(df.includes('agent/self-update.js'), 'Dockerfile.agent doit copier agent/self-update.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-agent-df-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'agent'), { recursive: true });
    fs.copyFileSync(path.join(root, 'package.json'), path.join(tmp, 'package.json'));
    fs.copyFileSync(path.join(root, 'agent', 'agent.js'), path.join(tmp, 'agent', 'agent.js'));
    fs.copyFileSync(path.join(root, 'agent', 'self-update.js'), path.join(tmp, 'agent', 'self-update.js'));
    for (const rel of copied) fs.copyFileSync(path.join(root, rel), path.join(tmp, rel));
    const r = require('child_process').spawnSync(process.execPath, ['-e', "require('./agent/agent.js'); require('./agent/self-update.js')"], { cwd: tmp, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('auto-mise à jour agent : refusée sans ALLOW_SELF_UPDATE et mauvais mot de passe ; flux WSS + SHA-256 + remplacement et rollback', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-agent-su-'));
  const centralData = path.join(dir, 'central-data');
  const agentData = path.join(dir, 'agent-data');
  const centralSock = path.join(dir, 'central-docker.sock');
  const remoteSock = path.join(dir, 'remote-docker.sock');

  const centralDocker = createFakeDocker(centralSock);
  const remoteDocker = createFakeDocker(remoteSock);
  await centralDocker.listen();
  await remoteDocker.listen();

  // Image v1 sur le serveur distant, image v2 plus récente sur le serveur central
  const v1Id = remoteDocker.addImage('dockage-agent:latest', { config: { Labels: { 'org.opencontainers.image.title': 'dockage-agent' } }, local: true });
  const cRemoteAgent = remoteDocker.run('dockage-agent', { Image: 'dockage-agent:latest', Labels: { 'dockage.agent': 'true' } });
  const v2Id = centralDocker.addImage('dockage-agent:latest', { config: { Labels: { 'org.opencontainers.image.title': 'dockage-agent' } }, local: true });
  assert.notEqual(v1Id, v2Id);

  const port = await new Promise((resolve, reject) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });

  const central = await startCentral({ dockerSocket: centralSock, dataDir: centralData, port });
  const origin = `http://127.0.0.1:${port}`;
  let agent = null;

  t.after(async () => {
    agent?.stop();
    central.stop();
    await new Promise(r => setTimeout(r, 150));
    await centralDocker.close();
    await remoteDocker.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  for (let i = 0; i < 20 && !central.getSetupCode(); i++) await new Promise(r => setTimeout(r, 50));
  const setup = await httpReq(port, 'POST', '/api/setup', {
    origin,
    body: { code: central.getSetupCode(), username: 'admin', password: 'SuperPassword123!' },
  });
  assert.equal(setup.status, 200);
  const cookie = (setup.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');

  const enr = await httpReq(port, 'POST', '/api/agents/enroll', {
    cookie, origin,
    body: { name: 'Streambox-SU', readOnly: false, allowSelfUpdate: true },
  });
  assert.equal(enr.status, 200);
  assert.ok(enr.data.compose.includes('ALLOW_SELF_UPDATE: "true"'));

  // Recharge agent.js sur la socket distante
  process.env.DOCKER_SOCKET = remoteSock;
  for (const mod of ['../src/config', '../src/docker', '../src/core', '../src/stats', '../agent/agent', '../agent/self-update']) {
    delete require.cache[require.resolve(mod)];
  }
  const { createAgentRuntime } = require('../agent/agent');
  const { runSelfUpdate } = require('../agent/self-update');

  // 1) Sans ALLOW_SELF_UPDATE : refusé (403)
  agent = createAgentRuntime({
    url: `http://127.0.0.1:${port}`,
    enrollToken: enr.data.token,
    allowInsecure: true,
    allowSelfUpdate: false,
    dataDir: agentData,
    aliveFile: path.join(dir, 'agent.alive'),
    silent: true,
  });
  const enrolled = await agent.start();
  const deniedOff = await httpReq(port, 'POST', `/api/agents/${enrolled.agentId}/self-update`, {
    cookie, origin, body: { password: 'SuperPassword123!' },
  });
  assert.equal(deniedOff.status, 403);

  // 2) Reconnexion avec ALLOW_SELF_UPDATE=true
  agent.stop();
  await new Promise(r => setTimeout(r, 150));
  let helperResult = null;
  agent = createAgentRuntime({
    url: `http://127.0.0.1:${port}`,
    enrollToken: '',
    allowInsecure: true,
    allowSelfUpdate: true,
    dataDir: agentData,
    aliveFile: path.join(dir, 'agent.alive'),
    silent: true,
    onSelfUpdate: async ({ targetContainerId, targetImageId }) => {
      helperResult = await runSelfUpdate({
        targetContainerId,
        targetImageId,
        timing: { poll: 15, grace: 60, healthMax: 300, delay: 10 },
        log: () => {},
      });
    },
  });
  await agent.start();

  // Mauvais mot de passe : 403
  const badPw = await httpReq(port, 'POST', `/api/agents/${enrolled.agentId}/self-update`, {
    cookie, origin, body: { password: 'wrong-password' },
  });
  assert.equal(badPw.status, 403);

  // Vérifie que /api/agents expose localAgentImage + imageId différent + allowSelfUpdate: true
  const agList = await httpReq(port, 'GET', '/api/agents', { cookie });
  assert.equal(agList.data.localAgentImage.id, v2Id);
  assert.equal(agList.data.agents[0].imageId, v1Id);
  assert.equal(agList.data.agents[0].allowSelfUpdate, true);

  // Lancement réussi de la mise à jour en streaming WSS
  const launch = await httpReq(port, 'POST', `/api/agents/${enrolled.agentId}/self-update`, {
    cookie, origin, body: { password: 'SuperPassword123!' },
  });
  assert.equal(launch.status, 200);
  assert.equal(launch.data.started, true);

  // Attend la fin du transfert + remplacement par runSelfUpdate
  for (let i = 0; i < 60 && !helperResult; i++) await new Promise(r => setTimeout(r, 50));
  assert.ok(helperResult, 'le helper de remplacement a bien tourné');
  assert.equal(helperResult.imageId, v2Id);
  assert.notEqual(helperResult.newId, cRemoteAgent.Id);
  const replaced = remoteDocker.findContainer('dockage-agent');
  assert.ok(replaced && replaced.Image === v2Id && replaced.State.Running, 'le nouveau conteneur dockage-agent tourne sur v2');
  assert.equal(remoteDocker.findContainer('dockage-agent-dockage-ancien'), undefined, 'l’ancien conteneur a été nettoyé');

  // 3) Test de rollback automatique si une image v3 plante au démarrage
  const v3CrashId = remoteDocker.addImage('dockage-agent:latest', { config: { Labels: { 'org.opencontainers.image.title': 'dockage-agent' } }, local: true, crash: true });
  await assert.rejects(
    () => runSelfUpdate({ targetContainerId: replaced.Id, targetImageId: v3CrashId, timing: { poll: 15, grace: 60, healthMax: 300, delay: 10 }, log: () => {} }),
    e => e.rolledBack === true,
  );
  const afterRollback = remoteDocker.findContainer('dockage-agent');
  assert.ok(afterRollback && afterRollback.Image === v2Id && afterRollback.State.Running, 'rollback automatique réussi vers v2');

  // 4) Enchaînement MAJ Dockage + agents après redémarrage du central (pendingSelfUpdate.agentIds)
  const v4Id = centralDocker.addImage('dockage-agent:latest', {
    config: { Labels: { 'org.opencontainers.image.title': 'dockage-agent' } },
    local: true,
  });
  const dockageDigest = centralDocker.publish('ghcr.io/zarevskaya/dockage:latest', {
    config: { Labels: { 'org.opencontainers.image.title': 'dockage' } },
  });
  const dockageV2Id = centralDocker.addImage('ghcr.io/zarevskaya/dockage:latest', {
    config: { Labels: { 'org.opencontainers.image.title': 'dockage' } },
    digest: dockageDigest,
  });
  centralDocker.run('dockage', { Image: 'ghcr.io/zarevskaya/dockage:latest', Labels: { 'dockage.self': 'true' } });

  // Arrête central + agent, injecte pendingSelfUpdate.agentIds dans db.json puis redémarre central sur dockageV2Id
  agent.stop();
  central.stop();
  await new Promise(r => setTimeout(r, 200));

  const dbFile = path.join(centralData, 'db.json');
  const dbJson = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  dbJson.pendingSelfUpdate = {
    name: 'dockage',
    from: 'sha256:' + '0'.repeat(64),
    to: dockageV2Id,
    at: Date.now(),
    agentIds: [enrolled.agentId],
  };
  fs.writeFileSync(dbFile, JSON.stringify(dbJson));

  // Redémarre central (sans code d'installation puisque admin existe déjà)
  const central2 = await new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: {
        ...process.env,
        DOCKER_SOCKET: centralSock,
        DATA_DIR: centralData,
        LISTEN_PORT: String(port),
        NO_SCHEDULER: '1',
        DOCKAGE_TEST_TIMING: '1',
        DOMAIN: '',
        ALLOWED_HOSTS: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '', ready = false;
    proc.stdout.on('data', d => {
      out += d.toString();
      if (!ready && /joignable/.test(out)) {
        ready = true;
        resolve({ proc, stop: () => proc.kill('SIGTERM') });
      }
    });
    proc.stderr.on('data', d => { err += d.toString(); });
    proc.on('exit', code => { if (!ready) reject(new Error(`Central2 exited ${code}: ${err || out}`)); });
  });
  t.after(() => central2.stop());

  // Reconnecte l'agent : le central doit déclencher automatiquement sa MAJ vers v4Id sans nouvel appel API
  let chainedResult = null;
  agent = createAgentRuntime({
    url: `http://127.0.0.1:${port}`,
    enrollToken: '',
    allowInsecure: true,
    allowSelfUpdate: true,
    dataDir: agentData,
    aliveFile: path.join(dir, 'agent.alive'),
    silent: true,
    onSelfUpdate: async ({ targetContainerId, targetImageId }) => {
      chainedResult = await runSelfUpdate({
        targetContainerId,
        targetImageId,
        timing: { poll: 15, grace: 60, healthMax: 300, delay: 10 },
        log: () => {},
      });
    },
  });
  await agent.start();

  for (let i = 0; i < 80 && !chainedResult; i++) await new Promise(r => setTimeout(r, 50));
  assert.ok(chainedResult, 'l’agent a été mis à jour automatiquement après redémarrage de Dockage');
  assert.equal(chainedResult.imageId, v4Id);
  const afterChain = remoteDocker.findContainer('dockage-agent');
  assert.ok(afterChain && afterChain.Image === v4Id && afterChain.State.Running, 'le conteneur agent tourne désormais sur v4');

  // 5) Garde-fou rollback : si Dockage n'est pas sur target.to au redémarrage, les agents ne sont PAS mis à jour
  const v5Id = centralDocker.addImage('dockage-agent:latest', {
    config: { Labels: { 'org.opencontainers.image.title': 'dockage-agent' } },
    local: true,
  });
  agent.stop();
  central2.stop();
  await new Promise(r => setTimeout(r, 200));

  const dbRollback = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  dbRollback.pendingSelfUpdate = {
    name: 'dockage',
    from: dockageV2Id,
    to: 'sha256:' + 'f'.repeat(64), // ne correspond pas à dockageV2Id (simule un rollback de Dockage)
    at: Date.now(),
    agentIds: [enrolled.agentId],
  };
  fs.writeFileSync(dbFile, JSON.stringify(dbRollback));

  const central3 = await new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: {
        ...process.env,
        DOCKER_SOCKET: centralSock,
        DATA_DIR: centralData,
        LISTEN_PORT: String(port),
        NO_SCHEDULER: '1',
        DOCKAGE_TEST_TIMING: '1',
        DOMAIN: '',
        ALLOWED_HOSTS: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '', ready = false;
    proc.stdout.on('data', d => {
      out += d.toString();
      if (!ready && /joignable/.test(out)) {
        ready = true;
        resolve({ proc, stop: () => proc.kill('SIGTERM') });
      }
    });
    proc.stderr.on('data', d => { err += d.toString(); });
    proc.on('exit', code => { if (!ready) reject(new Error(`Central3 exited ${code}: ${err || out}`)); });
  });
  t.after(() => central3.stop());

  let unexpectedUpdate = false;
  agent = createAgentRuntime({
    url: `http://127.0.0.1:${port}`,
    enrollToken: '',
    allowInsecure: true,
    allowSelfUpdate: true,
    dataDir: agentData,
    aliveFile: path.join(dir, 'agent.alive'),
    silent: true,
    onSelfUpdate: async () => { unexpectedUpdate = true; },
  });
  await agent.start();
  await new Promise(r => setTimeout(r, 400));
  assert.equal(unexpectedUpdate, false, 'aucune MAJ agent déclenchée si Dockage a fait un rollback');

  // 6) POST /api/self-update avec agentIds quand Dockage est déjà à jour : lance l'agent v5 et déduplique les IDs
  const login3 = await httpReq(port, 'POST', '/api/login', {
    origin,
    body: { username: 'admin', password: 'SuperPassword123!' },
  });
  assert.equal(login3.status, 200);
  const cookie3 = (login3.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');
  let directResult = null;
  agent.stop();
  await new Promise(r => setTimeout(r, 150));
  agent = createAgentRuntime({
    url: `http://127.0.0.1:${port}`,
    enrollToken: '',
    allowInsecure: true,
    allowSelfUpdate: true,
    dataDir: agentData,
    aliveFile: path.join(dir, 'agent.alive'),
    silent: true,
    onSelfUpdate: async ({ targetContainerId, targetImageId }) => {
      directResult = await runSelfUpdate({
        targetContainerId,
        targetImageId,
        timing: { poll: 15, grace: 60, healthMax: 300, delay: 10 },
        log: () => {},
      });
    },
  });
  await agent.start();

  const upToDateRes = await httpReq(port, 'POST', '/api/self-update', {
    cookie: cookie3,
    origin,
    body: { password: 'SuperPassword123!', agentIds: [enrolled.agentId, enrolled.agentId, 'id-invalide'] },
  });
  assert.equal(upToDateRes.status, 200);
  assert.equal(upToDateRes.data.upToDate, true);
  assert.equal(upToDateRes.data.agentsStarted, 1);
  assert.equal(upToDateRes.data.agentErrors, undefined);
  for (let i = 0; i < 80 && !directResult; i++) await new Promise(r => setTimeout(r, 50));
  assert.ok(directResult && directResult.imageId === v5Id, 'agent mis à jour vers v5 via POST /api/self-update');
});
