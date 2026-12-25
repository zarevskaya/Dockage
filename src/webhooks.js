'use strict';
/* Webhooks entrants GitOps légers : déclenchent un pull + redeploy (update) d'une stack
   locale ou distante via POST /api/hooks/:id protégé par en-tête X-Dockage-Token (ou Authorization: Bearer)
   et anti-rebond (cooldown 10 s par webhook). */
const crypto = require('crypto');
const { db, save, saveDeferred } = require('./store');

const MAX_HOOKS = 64;
const HOOK_COOLDOWN_MS = 10 * 1000;
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');

function ensure() {
  if (!Array.isArray(db.webhooks)) db.webhooks = [];
  return db.webhooks;
}

function list() {
  return ensure().map(w => ({
    id: w.id,
    name: w.name,
    project: w.project,
    nodeId: w.nodeId || 'local',
    action: w.action || 'update',
    createdAt: w.createdAt,
    lastTriggeredAt: w.lastTriggeredAt || 0,
    triggerCount: w.triggerCount || 0,
  }));
}

function create({ name, project, nodeId = 'local', action = 'update' } = {}) {
  const arr = ensure();
  const cleanName = String(name || project || '').trim().slice(0, 64);
  const cleanProject = String(project || '').trim();
  if (!cleanName || !cleanProject) throw Object.assign(new Error('Nom et stack requis'), { status: 400 });
  if (arr.length >= MAX_HOOKS) throw Object.assign(new Error(`Limite atteinte (${MAX_HOOKS} webhooks max)`), { status: 400 });
  const allowedAction = action === 'pull' || action === 'up' || action === 'restart' ? action : 'update';
  const id = crypto.randomBytes(10).toString('hex');
  const secret = crypto.randomBytes(24).toString('base64url');
  const entry = {
    id,
    name: cleanName,
    project: cleanProject,
    nodeId: nodeId && nodeId !== 'local' ? String(nodeId) : 'local',
    action: allowedAction,
    secretHash: sha256(secret),
    createdAt: Date.now(),
    lastTriggeredAt: 0,
    triggerCount: 0,
  };
  arr.push(entry);
  save();
  return {
    secret,
    hook: {
      id: entry.id, name: entry.name, project: entry.project, nodeId: entry.nodeId,
      action: entry.action, createdAt: entry.createdAt,
    },
  };
}

function remove(id) {
  const arr = ensure();
  const idx = arr.findIndex(w => w.id === id);
  if (idx < 0) return false;
  arr.splice(idx, 1);
  save();
  return true;
}

function findAndVerify(id, providedSecret) {
  const hook = ensure().find(w => w.id === id);
  if (!hook || !providedSecret || typeof providedSecret !== 'string') return null;
  const a = Buffer.from(sha256(providedSecret), 'hex');
  const b = Buffer.from(String(hook.secretHash || ''), 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return hook;
}

function checkCooldown(hook, now = Date.now()) {
  if (!hook) return false;
  return !hook.lastTriggeredAt || (now - hook.lastTriggeredAt >= HOOK_COOLDOWN_MS);
}

function markTriggered(id) {
  const hook = ensure().find(w => w.id === id);
  if (!hook) return;
  hook.lastTriggeredAt = Date.now();
  hook.triggerCount = (hook.triggerCount || 0) + 1;
  saveDeferred(5000);
}

module.exports = { HOOK_COOLDOWN_MS, list, create, remove, findAndVerify, checkCooldown, markTriggered };
