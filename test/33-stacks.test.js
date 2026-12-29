'use strict';
/* Tests du module Stacks Compose & Exec (sécurité chemins, YAML, permissions, statuts, auto-protection). */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-stacks-'));
process.env.DOCKER_SOCKET = path.join(dir, 'docker.sock');
process.env.DATA_DIR = path.join(dir, 'data');

const { createFakeDocker } = require('./fake-docker');
const stacksMod = require('../src/stacks');
const execMod = require('../src/exec');
const core = require('../src/core');

const fake = createFakeDocker(process.env.DOCKER_SOCKET);
const stacksRoot = path.join(dir, 'stacks');
const outsideDir = path.join(dir, 'outside');
fs.mkdirSync(stacksRoot, { recursive: true });
fs.mkdirSync(outsideDir, { recursive: true });

test.before(async () => { await fake.listen(); });
test.after(async () => { await fake.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('parseStacksDirs et anti-path-traversal (.., symlink sortant)', () => {
  assert.deepEqual(stacksMod.parseStacksDirs('/opt/stacks, /srv/docker , /opt/../etc , relative , /'), ['/opt/stacks', '/srv/docker']);
  assert.throws(() => stacksMod.assertSafeDir(path.join(stacksRoot, '..', 'outside'), [stacksRoot]), /« \.\. »|hors/);
  assert.throws(() => stacksMod.assertSafeDir(outsideDir, [stacksRoot]), /hors des répertoires autorisés/);

  const stackDir = path.join(stacksRoot, 'linktest');
  fs.mkdirSync(stackDir, { recursive: true });
  const secretFile = path.join(outsideDir, 'secret.env');
  fs.writeFileSync(secretFile, 'SECRET=123\n');
  fs.symlinkSync(secretFile, path.join(stackDir, '.env'));

  assert.throws(() => stacksMod.assertSafeFile(stackDir, '.env', [stacksRoot], { forWrite: true }), /lien symbolique/);
  assert.throws(() => stacksMod.assertSafeFile(stackDir, '.env', [stacksRoot], { forWrite: false }), /hors périmètre/);
  assert.throws(() => stacksMod.assertSafeFile(stackDir, '../outside/secret.env', [stacksRoot]), /invalide/);
});

test('validation YAML et écriture atomique préservant les permissions', () => {
  assert.equal(stacksMod.validateComposeYaml('services:\n  web:\n    image: nginx\n').ok, true);
  assert.equal(stacksMod.validateComposeYaml('services: [unclosed').ok, false);
  assert.equal(stacksMod.validateComposeYaml('version: "3"\n').ok, false);

  const file = path.join(stacksRoot, 'perm.env');
  fs.writeFileSync(file, 'FOO=bar\n', { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  stacksMod.atomicWritePreserve(file, 'FOO=baz\n', { defaultMode: 0o644 });
  assert.equal(fs.readFileSync(file, 'utf8'), 'FOO=baz\n');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'permissions 0600 préservées');
});

test('découverte stacks : Running, Partial, Stopped, Orphaned et protection dockage.self', async () => {
  // Stack stopped (sur disque, aucun conteneur)
  const sStopped = path.join(stacksRoot, 'media');
  fs.mkdirSync(sStopped, { recursive: true });
  fs.writeFileSync(path.join(sStopped, 'compose.yaml'), 'services:\n  plex:\n    image: nginx:latest\n');
  fs.writeFileSync(path.join(sStopped, '.env'), 'TZ=Europe/Paris\n');

  // Stack running
  const sRun = path.join(stacksRoot, 'webstack');
  fs.mkdirSync(sRun, { recursive: true });
  fs.writeFileSync(path.join(sRun, 'compose.yaml'), 'services:\n  web:\n    image: nginx:latest\n');
  fake.addImage('nginx:latest');
  fake.run('web-1', {
    Image: 'nginx:latest',
    Labels: {
      'com.docker.compose.project': 'webstack',
      'com.docker.compose.service': 'web',
      'com.docker.compose.project.working_dir': sRun,
    },
  });

  // Stack orphaned (conteneur actif sans fichier compose)
  fake.run('orphan-1', {
    Image: 'nginx:latest',
    Labels: {
      'com.docker.compose.project': 'ghost',
      'com.docker.compose.service': 'api',
      'com.docker.compose.project.working_dir': '/nonexistent/ghost',
    },
  });

  // Stack self protégée
  const sSelf = path.join(stacksRoot, 'dockage-self');
  fs.mkdirSync(sSelf, { recursive: true });
  fs.writeFileSync(path.join(sSelf, 'compose.yaml'), 'services:\n  dockage:\n    image: nginx:latest\n');
  fake.run('dockage-main', {
    Image: 'nginx:latest',
    Labels: {
      'dockage.self': 'true',
      'com.docker.compose.project': 'dockage-self',
      'com.docker.compose.service': 'dockage',
      'com.docker.compose.project.working_dir': sSelf,
    },
  });

  const mgr = stacksMod.createStackManager({
    getStacksDirs: () => [stacksRoot],
    composeRunner: async (cwd, args, { onLine }) => { onLine(`mock ${args.join(' ')}`); },
  });

  const res = await mgr.list();
  const byName = Object.fromEntries(res.stacks.map(s => [s.project, s]));
  assert.equal(byName.media.status, 'stopped');
  assert.equal(byName.webstack.status, 'running');
  assert.equal(byName.ghost.status, 'orphaned');
  assert.equal(byName['dockage-self'].self, true);

  // Refus d'édition et d'action sur dockage.self
  await assert.rejects(() => mgr.saveFiles('dockage-self', { composeContent: 'services:\n  x:\n    image: nginx\n' }), /Impossible de modifier/);
  await assert.rejects(() => mgr.action('dockage-self', 'down'), /interdite/);

  // Création + action mockée
  const created = await mgr.create({
    rootDir: stacksRoot,
    name: 'demo-app',
    composeContent: 'services:\n  app:\n    image: nginx:alpine\n',
    envContent: 'APP_SECRET=xyz\n',
  });
  assert.equal(created.project, 'demo-app');
  const job = await mgr.action('demo-app', 'up', { wait: true });
  assert.equal(job.state, 'ok');

  // Sécurité STACKS_DIRS : un conteneur dont working_dir pointe hors STACKS_DIRS reste Orphaned (fichiers non lus/éditables)
  const outStack = path.join(outsideDir, 'leak-attempt');
  fs.mkdirSync(outStack, { recursive: true });
  fs.writeFileSync(path.join(outStack, 'compose.yaml'), 'services:\n  s:\n    image: nginx:latest\n');
  fs.writeFileSync(path.join(outStack, '.env'), 'TOP_SECRET=forbidden\n');
  fake.run('leak-1', {
    Image: 'nginx:latest',
    Labels: {
      'com.docker.compose.project': 'leak-attempt',
      'com.docker.compose.service': 's',
      'com.docker.compose.project.working_dir': outStack,
    },
  });
  const leakInfo = await mgr.get('leak-attempt');
  assert.equal(leakInfo.status, 'orphaned', 'working_dir hors STACKS_DIRS reste orphaned');
  assert.equal(leakInfo.hasFile, false);
  assert.equal(leakInfo.files.compose, null);
  assert.deepEqual(leakInfo.files.envs, []);
  await assert.rejects(() => mgr.saveFiles('leak-attempt', { composeContent: 'services:\n  s:\n    image: nginx\n' }), /introuvable/);

  // Création et sauvegarde avec champ YAML « name: » différent du dossier (pas de 404)
  const named = await mgr.create({
    rootDir: stacksRoot,
    name: 'folder-slug',
    composeContent: 'name: custom-proj\nservices:\n  app:\n    image: nginx:alpine\n',
  });
  assert.equal(named.project, 'custom-proj');
  const renamed = await mgr.saveFiles('custom-proj', {
    composeContent: 'name: renamed-proj\nservices:\n  app:\n    image: nginx:alpine\n',
  });
  assert.equal(renamed.project, 'renamed-proj');

  // Deux sous-dossiers de même nom dans STACKS_DIRS ne s'écrasent pas silencieusement
  for (const envName of ['prod', 'staging']) {
    const sub = path.join(stacksRoot, envName, 'identique');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'compose.yaml'), 'services:\n  w:\n    image: nginx:alpine\n');
  }
  const afterDup = (await mgr.list()).stacks.map(s => s.project);
  assert.equal(afterDup.filter(p => p === 'identique' || p.endsWith('-identique')).length, 2, 'les deux stacks homonymes sont préservées');
});

test('tickets exec à usage unique et masquage Env sur inspect.raw pour dockage.self', () => {
  const id = 'a'.repeat(64);
  const { ticket } = execMod.issueTicket({ id, node: 'local', shell: '/bin/sh', sid: 's1' });
  const c1 = execMod.consumeTicket(ticket);
  assert.equal(c1.id, id);
  assert.equal(execMod.consumeTicket(ticket), null, 'ticket à usage unique');

  const rawSelf = core.sanitizeInspectRaw({
    Config: { Labels: { 'dockage.self': 'true' }, Env: ['SECRET_KEY=supersecret', 'TZ=UTC'] },
  });
  assert.deepEqual(rawSelf.Config.Env, ['SECRET_KEY=[masqué]', 'TZ=[masqué]']);
});
