'use strict';
/* Mises à jour interrompues (point 7 de l'audit) : délègue au cœur partagé (core.js). */
const { createInterrupted } = require('./core');
const jobs = require('./jobs');
const { db, save } = require('./store');

module.exports = createInterrupted({
  isBusy: name => jobs.busy(name),
  getPending: name => db.pending?.[name],
  clearPending: name => {
    if (db.pending?.[name]) { delete db.pending[name]; save(); }
  },
});
