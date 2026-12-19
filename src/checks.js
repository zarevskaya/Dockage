'use strict';
/* Recherche des mises à jour sur le serveur local : délègue au cœur partagé (core.js) et persiste dans db.checks. */
const { checkOne, createCheckRunner, SELF_LABEL } = require('./core');
const { db, save } = require('./store');

db.checks = Object.assign(Object.create(null), db.checks || {});
let lastRun = db.lastCheck || 0;

const runner = createCheckRunner({
  getChecks: () => db.checks,
  setCheck: (name, r) => { db.checks[name] = r; },
  deleteCheck: name => { delete db.checks[name]; },
  selfLabels: [SELF_LABEL],
  onDone: ts => {
    lastRun = db.lastCheck = ts;
    save();
    return db.checks;
  },
});

function markUpdated(name) {
  const c = db.checks[name];
  if (c) { c.state = 'uptodate'; c.at = Date.now(); save(); }
}

module.exports = {
  checkOne,
  checkAll: runner.checkAll,
  markUpdated,
  status: () => ({ checks: db.checks, lastRun, running: runner.isRunning() }),
};
