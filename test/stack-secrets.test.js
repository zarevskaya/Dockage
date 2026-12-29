'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ss = require('../src/stack-secrets');

const SAMPLE_COMPOSE = `services:
  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: appuser
      POSTGRES_PASSWORD: SuperSecretDbPassword123
      POSTGRES_DB: mydb
  app:
    image: ghcr.io/example/myapp:1.0
    environment:
      - API_TOKEN=tok_live_9876543210abcdef
      - EXISTING_SECRET=\${ALREADY_IN_ENV}
      - AUTH_ENABLED=true
      - PORT=8080
`;

describe('stack-secrets', () => {
  it('detects plaintext secrets and ignores safe/interpolated/non-secret keys', () => {
    const findings = ss.scanComposeText(SAMPLE_COMPOSE);
    assert.equal(findings.length, 2);

    const dbPass = findings.find(f => f.service === 'db' && f.key === 'POSTGRES_PASSWORD');
    assert.ok(dbPass);
    assert.equal(dbPass.supportsDockerSecret, true);
    assert.equal(dbPass.suggestedEnvKey, 'POSTGRES_PASSWORD');

    const apiTok = findings.find(f => f.service === 'app' && f.key === 'API_TOKEN');
    assert.ok(apiTok);
    assert.equal(apiTok.supportsDockerSecret, false);
    assert.equal(apiTok.suggestedEnvKey, 'API_TOKEN');

    // Vérifie que publicFindings ne fuite jamais _rawValue
    const pub = ss.publicFindings(findings);
    assert.equal('_rawValue' in pub[0], false);
  });

  it('builds .env migration without losing YAML structure', () => {
    const mig = ss.buildMigration(SAMPLE_COMPOSE, 'EXISTING_VAR=hello\n', null, 'env');
    assert.equal(mig.migratedCount, 2);
    assert.equal(mig.envCount, 2);
    assert.equal(mig.dockerSecretCount, 0);
    assert.match(mig.nextCompose, /POSTGRES_PASSWORD:\s*\$\{POSTGRES_PASSWORD\}/);
    assert.match(mig.nextCompose, /API_TOKEN=\$\{API_TOKEN\}/);
    assert.doesNotMatch(mig.nextCompose, /SuperSecretDbPassword123/);
    assert.doesNotMatch(mig.nextCompose, /tok_live_9876543210abcdef/);
    assert.match(mig.nextEnv, /EXISTING_VAR=hello/);
    assert.match(mig.nextEnv, /POSTGRES_PASSWORD=SuperSecretDbPassword123/);
    assert.match(mig.nextEnv, /API_TOKEN=tok_live_9876543210abcdef/);
  });

  it('builds hybrid Docker Secrets + .env migration for compatible images only', () => {
    const mig = ss.buildMigration(SAMPLE_COMPOSE, '', null, 'docker_secret');
    assert.equal(mig.migratedCount, 2);
    assert.equal(mig.dockerSecretCount, 1);
    assert.equal(mig.envCount, 1);
    assert.match(mig.nextCompose, /POSTGRES_PASSWORD_FILE:\s*\/run\/secrets\/db_postgres_password/);
    assert.match(mig.nextCompose, /file:\s*\.\/secrets\/db_postgres_password/);
    assert.match(mig.nextCompose, /API_TOKEN=\$\{API_TOKEN\}/);
  });

  it('applies migration with chmod 600, backup, and 1-click restore', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-sec-'));
    try {
      const composePath = path.join(dir, 'docker-compose.yml');
      fs.writeFileSync(composePath, SAMPLE_COMPOSE, 'utf8');

      const res = ss.applyMigration(dir, 'docker-compose.yml', null, 'docker_secret', null);
      assert.equal(res.ok, true);
      assert.equal(res.dockerSecretCount, 1);
      assert.equal(res.envCount, 1);
      assert.equal(ss.hasBackup(dir), true);

      const envMode = fs.statSync(path.join(dir, '.env')).mode & 0o777;
      assert.equal(envMode, 0o600);
      const secMode = fs.statSync(path.join(dir, 'secrets', 'db_postgres_password')).mode & 0o777;
      assert.equal(secMode, 0o600);
      assert.equal(fs.readFileSync(path.join(dir, 'secrets', 'db_postgres_password'), 'utf8').trim(), 'SuperSecretDbPassword123');

      // Restauration 1-clic
      ss.restoreBackup(dir, 'docker-compose.yml');
      assert.equal(ss.hasBackup(dir), false);
      assert.equal(fs.readFileSync(composePath, 'utf8'), SAMPLE_COMPOSE);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
