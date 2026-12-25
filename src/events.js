'use strict';
/* Surveillance temps réel des événements Docker (GET /events) et des agents hors ligne.
   - Conserve les 200 derniers événements en mémoire (oom, die, start, stop, health_status, restart).
   - Détecte les crash-loops (>= 3 arrêts anormaux en 5 minutes) et les passages en unhealthy.
   - Déclenche des alertes anti-bruit (délai de grâce par conteneur / agent). */
const docker = require('./docker');
const { record } = require('./store');

const MAX_EVENTS = 200;
const CRASH_WINDOW_MS = 5 * 60 * 1000;
const ALERT_COOLDOWN_MS = 15 * 60 * 1000;

const events = [];
const crashes = new Map();       // containerName -> number[] timestamps
const lastAlert = new Map();     // key -> timestamp
const offlineSince = new Map();  // agentId -> timestamp

let running = false;
let currentRes = null;
let reconnectTimer = null;
let agentTimer = null;

function canAlert(key) {
  const now = Date.now();
  const prev = lastAlert.get(key) || 0;
  if (now - prev < ALERT_COOLDOWN_MS) return false;
  lastAlert.set(key, now);
  return true;
}

function pushEvent(ev) {
  events.unshift(ev);
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
}

function notifySafe(event, payload) {
  try { require('./notify').alert(event, payload); } catch {}
}

function handleDockerEvent(raw) {
  const type = String(raw.Type || '');
  const action = String(raw.Action || '');
  const actor = raw.Actor || {};
  const attrs = actor.Attributes || {};
  const name = String(attrs.name || actor.ID?.slice(0, 12) || '');
  const exitCode = attrs.exitCode !== undefined ? Number(attrs.exitCode) : null;
  const ts = raw.timeNano ? Math.floor(Number(raw.timeNano) / 1e6) : (raw.time ? Number(raw.time) * 1000 : Date.now());

  if (type !== 'container') return;
  const important = action === 'oom' || action === 'die' || action === 'start' || action === 'stop'
    || action === 'restart' || action.startsWith('health_status');
  if (!important) return;

  const entry = {
    at: new Date(ts).toISOString(),
    type,
    action,
    container: name,
    image: String(attrs.image || ''),
    exitCode: Number.isFinite(exitCode) ? exitCode : null,
    id: String(actor.ID || '').slice(0, 12),
  };
  pushEvent(entry);

  if (action === 'oom') {
    record('conteneur OOMKilled', name, '', 'err');
    if (canAlert(`oom:${name}`)) {
      notifySafe('health', {
        title: `OOMKill détecté : ${name}`,
        priority: 8,
        message: `Le conteneur ${name} a été arrêté par le noyau (mémoire insuffisante).`,
      });
    }
  } else if (action === 'health_status: unhealthy') {
    record('conteneur unhealthy', name, '', 'err');
    if (canAlert(`unhealthy:${name}`)) {
      notifySafe('health', {
        title: `Conteneur unhealthy : ${name}`,
        priority: 7,
        message: `Le contrôle de santé de ${name} est passé en erreur (unhealthy).`,
      });
    }
  } else if (action === 'die' && exitCode !== null && exitCode !== 0) {
    const now = Date.now();
    const list = (crashes.get(name) || []).filter(t => now - t < CRASH_WINDOW_MS);
    list.push(now);
    crashes.set(name, list);
    if (list.length >= 3 && canAlert(`crashloop:${name}`)) {
      record('crash-loop détecté', `${name} (${list.length} arrêts en 5 min)`, '', 'err');
      notifySafe('health', {
        title: `Crash-loop : ${name}`,
        priority: 8,
        message: `Le conteneur ${name} s’est arrêté avec un code d’erreur ${list.length} fois en moins de 5 minutes (dernier code : ${exitCode}).`,
      });
    }
  }
}

async function connectLoop() {
  if (!running) return;
  try {
    const res = await docker.eventsStream({ filters: { type: ['container'] } });
    currentRes = res;
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', chunk => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try { handleDockerEvent(JSON.parse(line)); } catch {}
      }
    });
    res.on('end', () => scheduleReconnect());
    res.on('error', () => scheduleReconnect());
  } catch {
    scheduleReconnect();
  }
}

function scheduleReconnect() {
  if (!running) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => { void connectLoop(); }, 10000);
  reconnectTimer.unref?.();
}

function checkAgentsOffline() {
  try {
    const agents = require('./agents');
    const now = Date.now();
    for (const a of agents.listAgents()) {
      if (a.online) {
        offlineSince.delete(a.id);
      } else {
        const since = offlineSince.get(a.id) || now;
        offlineSince.set(a.id, since);
        // Alerte après 2 minutes hors ligne pour éviter les micro-coupures
        if (now - since >= 2 * 60 * 1000 && canAlert(`offline:${a.id}`)) {
          record('agent hors ligne prolongé', a.name, '', 'err');
          notifySafe('agentOffline', {
            title: `Serveur hors ligne : ${a.name}`,
            priority: 7,
            message: `L’agent distant ${a.name} ne répond plus depuis plus de 2 minutes.`,
          });
        }
      }
    }
  } catch {}
}

function start() {
  if (running) return;
  running = true;
  void connectLoop();
  agentTimer = setInterval(checkAgentsOffline, 60000);
  agentTimer.unref?.();
}

function stop() {
  running = false;
  clearTimeout(reconnectTimer);
  clearInterval(agentTimer);
  try { currentRes?.destroy(); } catch {}
  currentRes = null;
}

const list = (limit = 100) => events.slice(0, Math.max(1, Math.min(MAX_EVENTS, Number(limit) || 100)));

module.exports = { start, stop, list, handleDockerEvent };
