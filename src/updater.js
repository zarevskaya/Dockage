'use strict';
/* Mise à jour d'un conteneur sur le serveur local : délègue la logique Docker au cœur partagé (core.js)
   et persiste db.pending sur disque pour la reprise après coupure (interrupted.js). */
const { createUpdater, pullTracker, SELF_LABEL, BACKUP_SUFFIX } = require('./core');
const { db, save } = require('./store');

const setPending = (name, v) => {
  db.pending = Object.assign(Object.create(null), db.pending || {});
  if (v) db.pending[name] = v;
  else delete db.pending[name];
  save();
};

const TEST_TIMING = process.env.DOCKAGE_TEST_TIMING === '1' ? { poll: 20, grace: 100, healthMax: 500 } : {};
const { update, recreate, blocker } = createUpdater({
  setPending,
  selfLabels: [SELF_LABEL],
  defaultTiming: TEST_TIMING,
});

module.exports = { update, recreate, blocker, pullTracker, SELF_LABEL, BACKUP_SUFFIX };
