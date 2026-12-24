'use strict';
/* Audit & Assistant de protection des secrets dans les fichiers Docker Compose.
   - Analyse lecture seule des variables sensibles écrites en clair.
   - Deux modes sûrs :
       1. 'env' (recommandé par défaut, 100 % compatible) : extrait vers .env (chmod 600) + ${VAR}.
       2. 'docker_secret' (uniquement pour images officiellement compatibles *_FILE) : ./secrets/<nom> (chmod 600).
   - Sauvegarde automatique avant écriture + validation `docker compose config --quiet` + rollback automatique si erreur. */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const yaml = require('yaml');

const SENSITIVE_KEY_RE = /(?:^|_)(?:PASS|PASSWD|PASSWORD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|AUTH_?KEY|JWT_?SECRET|ENCRYPTION_?KEY|SIGNING_?KEY|CLIENT_?SECRET|MASTER_?KEY|DB_?PASS|SMTP_?PASS|REDIS_?PASS|SESSION_?SECRET|COOKIE_?SECRET)(?:$|_)/i;
const IGNORE_KEY_SUFFIX_RE = /(?:_FILE|_ENABLED|_DISABLE|_DISABLED|_PORT|_HOST|_USER|_USERNAME|_URL|_URI|_PATH|_DIR|_MODE|_TTL|_EXPIRE|_EXPIRES|_TIMEOUT|_LENGTH|_ROUNDS|_TYPE|_POLICY|_HEADER|_NAME|_EMAIL|_ALGO|_ALGORITHM|_FORMAT|_LEVEL|_INTERVAL)$/i;
const INTERPOLATED_RE = /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/;

// Liste blanche vérifiée des images supportant nativement <VAR>_FILE=/run/secrets/<name>
const DOCKER_SECRET_COMPAT = [
  { imageRe: /(?:^|\/)postgres(?:[:@]|$)/i, keys: new Set(['POSTGRES_PASSWORD']) },
  { imageRe: /(?:^|\/)(?:mariadb|mysql)(?:[:@]|$)/i, keys: new Set(['MYSQL_ROOT_PASSWORD', 'MYSQL_PASSWORD', 'MARIADB_ROOT_PASSWORD', 'MARIADB_PASSWORD']) },
  { imageRe: /(?:^|\/)wordpress(?:[:@]|$)/i, keys: new Set(['WORDPRESS_DB_PASSWORD', 'WORDPRESS_AUTH_KEY', 'WORDPRESS_SECURE_AUTH_KEY', 'WORDPRESS_LOGGED_IN_KEY', 'WORDPRESS_NONCE_KEY']) },
  { imageRe: /(?:^|\/)nextcloud(?:[:@]|$)/i, keys: new Set(['POSTGRES_PASSWORD', 'MYSQL_PASSWORD', 'NEXTCLOUD_ADMIN_PASSWORD', 'REDIS_HOST_PASSWORD']) },
  { imageRe: /(?:^|\/)vaultwarden\/server(?:[:@]|$)/i, keys: new Set(['ADMIN_TOKEN']) },
];

const BACKUP_COMPOSE = '.dockage-secrets-compose.bak';
const BACKUP_ENV = '.dockage-secrets-env.bak';

function isSensitiveKey(key) {
  if (!key || typeof key !== 'string') return false;
  if (IGNORE_KEY_SUFFIX_RE.test(key)) return false;
  return SENSITIVE_KEY_RE.test(key);
}

function isPlaintextSecretValue(val) {
  if (val === null || val === undefined) return false;
  if (typeof val === 'boolean' || typeof val === 'number') return false;
  const s = String(val).trim();
  if (!s || s.length < 3) return false;
  if (/^(true|false|yes|no|on|off|null|none|auto|\d+)$/i.test(s)) return false;
  if (INTERPOLATED_RE.test(s)) return false;
  if (s.startsWith('/run/secrets/') || s.startsWith('/etc/') || s.startsWith('/var/')) return false;
  return true;
}

function maskValue(val) {
  const s = String(val ?? '');
  if (s.length <= 4) return '••••';
  return s.slice(0, 2) + '••••••' + s.slice(-2);
}

function supportsDockerSecret(image, key) {
  if (!image || !key) return false;
  for (const entry of DOCKER_SECRET_COMPAT) {
    if (entry.imageRe.test(image) && entry.keys.has(key)) return true;
  }
  return false;
}

function sanitizeEnvKey(service, key, usedKeys) {
  let candidate = key.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase();
  if (!usedKeys.has(candidate)) {
    usedKeys.add(candidate);
    return candidate;
  }
  const prefixed = `${service}_${key}`.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase();
  let finalKey = prefixed;
  let n = 2;
  while (usedKeys.has(finalKey)) {
    finalKey = `${prefixed}_${n++}`;
  }
  usedKeys.add(finalKey);
  return finalKey;
}

function sanitizeSecretName(service, key) {
  return `${service}_${key}`.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/_+/g, '_').slice(0, 48);
}

/**
 * Analyse un fichier docker-compose.yml (en lecture seule) et retourne la liste des secrets en clair.
 */
function scanComposeText(composeText) {
  const findings = [];
  let parsed;
  try {
    parsed = yaml.parse(composeText);
  } catch {
    return findings;
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.services || typeof parsed.services !== 'object') {
    return findings;
  }

  const usedEnvKeys = new Set();
  for (const [svcName, svc] of Object.entries(parsed.services)) {
    if (!svc || typeof svc !== 'object' || !svc.environment) continue;
    const image = typeof svc.image === 'string' ? svc.image : '';
    const envEntries = [];

    if (Array.isArray(svc.environment)) {
      for (const item of svc.environment) {
        if (typeof item !== 'string') continue;
        const eq = item.indexOf('=');
        if (eq <= 0) continue;
        envEntries.push([item.slice(0, eq).trim(), item.slice(eq + 1)]);
      }
    } else if (typeof svc.environment === 'object') {
      for (const [k, v] of Object.entries(svc.environment)) {
        envEntries.push([k, v]);
      }
    }

    for (const [key, rawVal] of envEntries) {
      if (!isSensitiveKey(key) || !isPlaintextSecretValue(rawVal)) continue;
      const val = String(rawVal);
      const dockerSecretOk = supportsDockerSecret(image, key);
      findings.push({
        id: `${svcName}:${key}`,
        service: svcName,
        image,
        key,
        masked: maskValue(val),
        length: val.length,
        supportsDockerSecret: dockerSecretOk,
        suggestedEnvKey: sanitizeEnvKey(svcName, key, usedEnvKeys),
        suggestedSecretName: sanitizeSecretName(svcName, key),
        _rawValue: val,
      });
    }
  }
  return findings;
}

/**
 * Version publique des findings (sans _rawValue).
 */
function publicFindings(findings) {
  return findings.map(({ _rawValue, ...rest }) => rest);
}

function formatEnvValue(val) {
  const s = String(val);
  if (/[\s#"'`$\\]/.test(s)) {
    return "'" + s.replace(/'/g, "'\\''") + "'";
  }
  return s;
}

function mergeEnvText(existingEnv, pairs) {
  const lines = existingEnv ? existingEnv.replace(/\r\n/g, '\n').split('\n') : [];
  const existingKeys = new Map();
  lines.forEach((line, idx) => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (m) existingKeys.set(m[1], idx);
  });
  for (const [k, v] of pairs) {
    const formatted = `${k}=${formatEnvValue(v)}`;
    if (existingKeys.has(k)) {
      lines[existingKeys.get(k)] = formatted;
    } else {
      lines.push(formatted);
    }
  }
  return lines.filter((l, i) => !(i === lines.length - 1 && l === '')).join('\n') + '\n';
}

/**
 * Calcule les fichiers mis à jour (compose, .env, ./secrets/*) sans rien écrire sur disque.
 */
function buildMigration(composeText, existingEnvText, selectedIds, mode = 'env') {
  const all = scanComposeText(composeText);
  const idSet = new Set(Array.isArray(selectedIds) && selectedIds.length ? selectedIds : all.map(f => f.id));
  const chosen = all.filter(f => idSet.has(f.id));
  if (!chosen.length) {
    throw Object.assign(new Error('Aucun secret sélectionné à migrer'), { status: 400 });
  }

  const doc = yaml.parseDocument(composeText);
  const envPairs = [];
  const secretFiles = []; // [{ name, value }]
  const byId = new Map(chosen.map(f => [f.id, f]));

  const servicesNode = doc.get('services', true);
  if (!servicesNode || !yaml.isMap(servicesNode)) {
    throw Object.assign(new Error('Section services introuvable dans le fichier Compose'), { status: 400 });
  }

  const usedTopSecrets = new Map();

  for (const f of chosen) {
    const useDockerSecret = mode === 'docker_secret' && f.supportsDockerSecret;
    const svcNode = servicesNode.get(f.service, true);
    if (!svcNode || !yaml.isMap(svcNode)) continue;
    const envNode = svcNode.get('environment', true);
    if (!envNode) continue;

    if (useDockerSecret) {
      const secretName = f.suggestedSecretName;
      secretFiles.push({ name: secretName, value: f._rawValue });
      usedTopSecrets.set(secretName, `./secrets/${secretName}`);

      // Remplace KEY par KEY_FILE: /run/secrets/<secretName>
      const fileKey = `${f.key}_FILE`;
      const fileVal = `/run/secrets/${secretName}`;
      if (yaml.isSeq(envNode)) {
        for (let i = 0; i < envNode.items.length; i++) {
          const item = envNode.items[i];
          const str = String(item?.value ?? '');
          const eq = str.indexOf('=');
          if (eq > 0 && str.slice(0, eq).trim() === f.key) {
            item.value = `${fileKey}=${fileVal}`;
            break;
          }
        }
      } else if (yaml.isMap(envNode)) {
        envNode.delete(f.key);
        envNode.set(fileKey, fileVal);
      }

      // Ajoute secrets: [secretName] au service
      let svcSecrets = svcNode.get('secrets', true);
      if (!svcSecrets) {
        svcSecrets = doc.createNode([secretName]);
        svcNode.set('secrets', svcSecrets);
      } else if (yaml.isSeq(svcSecrets)) {
        const exists = svcSecrets.items.some(it => String(it?.value ?? '') === secretName);
        if (!exists) svcSecrets.add(secretName);
      }
    } else {
      // Mode .env protégé (universel)
      const envKey = f.suggestedEnvKey;
      envPairs.push([envKey, f._rawValue]);
      const ref = `\${${envKey}}`;

      if (yaml.isSeq(envNode)) {
        for (let i = 0; i < envNode.items.length; i++) {
          const item = envNode.items[i];
          const str = String(item?.value ?? '');
          const eq = str.indexOf('=');
          if (eq > 0 && str.slice(0, eq).trim() === f.key) {
            item.value = `${f.key}=${ref}`;
            break;
          }
        }
      } else if (yaml.isMap(envNode)) {
        envNode.set(f.key, ref);
      }
    }
  }

  if (usedTopSecrets.size > 0) {
    let topSecrets = doc.get('secrets', true);
    if (!topSecrets || !yaml.isMap(topSecrets)) {
      topSecrets = doc.createNode({});
      doc.set('secrets', topSecrets);
    }
    for (const [secName, secPath] of usedTopSecrets.entries()) {
      topSecrets.set(secName, doc.createNode({ file: secPath }));
    }
  }

  const nextCompose = doc.toString({ lineWidth: 0 });
  const nextEnv = envPairs.length ? mergeEnvText(existingEnvText, envPairs) : existingEnvText;

  // Masque les valeurs brutes dans l'aperçu avant/après
  let maskedBefore = composeText;
  for (const f of byId.values()) {
    if (f._rawValue.length >= 3) {
      maskedBefore = maskedBefore.split(f._rawValue).join(f.masked);
    }
  }

  return {
    nextCompose,
    maskedBefore,
    maskedAfter: nextCompose,
    nextEnv,
    envKeys: envPairs.map(([k]) => k),
    secretFiles,
    migratedCount: chosen.length,
    envCount: envPairs.length,
    dockerSecretCount: secretFiles.length,
  };
}

function assertNotSymlink(p) {
  try {
    if (fs.lstatSync(p).isSymbolicLink()) {
      throw Object.assign(new Error(`Lien symbolique refusé : ${path.basename(p)}`), { status: 400 });
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}

function writeFileSecure(filePath, content, mode = 0o600) {
  assertNotSymlink(filePath);
  const tmp = `${filePath}.dockage-tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, { mode, encoding: 'utf8' });
  try { fs.chmodSync(tmp, mode); } catch {}
  fs.renameSync(tmp, filePath);
}

function ensureGitignore(realDir, entries) {
  const giPath = path.join(realDir, '.gitignore');
  if (!fs.existsSync(giPath)) return;
  try {
    if (fs.lstatSync(giPath).isSymbolicLink()) return;
    const raw = fs.readFileSync(giPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    let changed = false;
    for (const entry of entries) {
      if (!lines.some(l => l.trim() === entry)) {
        lines.push(entry);
        changed = true;
      }
    }
    if (changed) {
      let mode = 0o644;
      try { mode = fs.statSync(giPath).mode & 0o777; } catch {}
      writeFileSecure(giPath, lines.join('\n').replace(/\n*$/, '\n'), mode);
    }
  } catch {}
}

function validateComposeDir(realDir, composeFile, composeCmd) {
  const args = [...(composeCmd.prefix || []), '-f', composeFile, 'config', '--quiet'];
  const dockerSock = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
  const res = spawnSync(composeCmd.bin, args, {
    cwd: realDir,
    encoding: 'utf8',
    timeout: 15000,
    shell: false,
    env: {
      PATH: process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      HOME: '/tmp',
      TMPDIR: '/tmp',
      DOCKER_HOST: `unix://${dockerSock}`,
      GOMEMLIMIT: '64MiB',
    },
  });
  if (res.error) {
    // Si docker-compose n'est pas disponible dans le conteneur, on a déjà validé le YAML avec `yaml.parse`
    if (res.error.code === 'ENOENT') return { ok: true, skipped: true };
    return { ok: false, error: res.error.message };
  }
  if (res.status !== 0) {
    return { ok: false, error: (res.stderr || res.stdout || `code ${res.status}`).trim() };
  }
  return { ok: true };
}

function hasBackup(realDir) {
  return fs.existsSync(path.join(realDir, BACKUP_COMPOSE));
}

function applyMigration(realDir, composeFile, selectedIds, mode, composeCmd) {
  const composePath = path.join(realDir, composeFile);
  const envPath = path.join(realDir, '.env');
  assertNotSymlink(composePath);
  assertNotSymlink(envPath);
  let origComposeMode = 0o644;
  try { origComposeMode = fs.statSync(composePath).mode & 0o777; } catch {}
  const origCompose = fs.readFileSync(composePath, 'utf8');
  const hadEnv = fs.existsSync(envPath);
  const origEnv = hadEnv ? fs.readFileSync(envPath, 'utf8') : '';

  const mig = buildMigration(origCompose, origEnv, selectedIds, mode);

  // 1. Sauvegardes avant toute écriture
  writeFileSecure(path.join(realDir, BACKUP_COMPOSE), origCompose, 0o600);
  if (hadEnv) {
    writeFileSecure(path.join(realDir, BACKUP_ENV), origEnv, 0o600);
  } else {
    try { fs.unlinkSync(path.join(realDir, BACKUP_ENV)); } catch {}
  }

  const createdSecrets = [];
  let rolledBack = false;
  const rollback = () => {
    if (rolledBack) return;
    rolledBack = true;
    try { writeFileSecure(composePath, origCompose, origComposeMode); } catch {}
    if (hadEnv) {
      try { writeFileSecure(envPath, origEnv, 0o600); } catch {}
    } else {
      try { fs.unlinkSync(envPath); } catch {}
    }
    for (const sf of createdSecrets) {
      try { fs.unlinkSync(sf); } catch {}
    }
  };

  try {
    // 2. Écriture .env (0600)
    if (mig.envKeys.length > 0) {
      writeFileSecure(envPath, mig.nextEnv, 0o600);
    }
    // 3. Écriture ./secrets/* (dossier 0700, fichiers 0600)
    if (mig.secretFiles.length > 0) {
      const secDir = path.join(realDir, 'secrets');
      assertNotSymlink(secDir);
      fs.mkdirSync(secDir, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(secDir, 0o700); } catch {}
      for (const sf of mig.secretFiles) {
        const sp = path.join(secDir, sf.name);
        writeFileSecure(sp, sf.value + '\n', 0o600);
        createdSecrets.push(sp);
      }
    }
    // 4. Écriture du nouveau docker-compose.yml (préserve les permissions existantes)
    writeFileSecure(composePath, mig.nextCompose, origComposeMode);

    // 5. Validation automatique par `docker compose config --quiet`
    if (composeCmd) {
      const check = validateComposeDir(realDir, composeFile, composeCmd);
      if (!check.ok) {
        rollback();
        throw Object.assign(new Error(`Validation Compose échouée (sauvegarde restaurée automatiquement) : ${check.error}`), { status: 422 });
      }
    }

    ensureGitignore(realDir, ['.env', 'secrets/', BACKUP_COMPOSE, BACKUP_ENV]);
    return {
      ok: true,
      migratedCount: mig.migratedCount,
      envCount: mig.envCount,
      dockerSecretCount: mig.dockerSecretCount,
      envKeys: mig.envKeys,
      secretNames: mig.secretFiles.map(s => s.name),
      hasBackup: true,
    };
  } catch (e) {
    rollback();
    throw e;
  }
}

function restoreBackup(realDir, composeFile) {
  const bakCompose = path.join(realDir, BACKUP_COMPOSE);
  const bakEnv = path.join(realDir, BACKUP_ENV);
  if (!fs.existsSync(bakCompose)) {
    throw Object.assign(new Error('Aucune sauvegarde de migration disponible pour cette stack'), { status: 404 });
  }
  const composePath = path.join(realDir, composeFile);
  let composeMode = 0o644;
  try { composeMode = fs.statSync(composePath).mode & 0o777; } catch {}
  writeFileSecure(composePath, fs.readFileSync(bakCompose, 'utf8'), composeMode);
  if (fs.existsSync(bakEnv)) {
    writeFileSecure(path.join(realDir, '.env'), fs.readFileSync(bakEnv, 'utf8'), 0o600);
  }
  try { fs.unlinkSync(bakCompose); } catch {}
  try { fs.unlinkSync(bakEnv); } catch {}
  return { ok: true };
}

module.exports = {
  scanComposeText,
  publicFindings,
  buildMigration,
  applyMigration,
  restoreBackup,
  hasBackup,
  isSensitiveKey,
  isPlaintextSecretValue,
  supportsDockerSecret,
};
