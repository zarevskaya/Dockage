'use strict';
/* Alerte « essais refusés » : au plus une par quart d'heure (pas d'inondation). Les évènements suivants sont comptés,
   la mémoire utilisée reste bornée même sous une longue attaque, et ils sont envoyés à la fin du quart d'heure
   même si l'attaque s'est arrêtée. (Ici le quart d'heure est raccourci à 300 ms.) */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dockage-inondation-'));
const notify = require('../src/notify');

test('5000 blocages pendant le quart d’heure : 1 alerte tout de suite, mémoire bornée, puis 1 résumé à la fin', async () => {
  const sent = [];
  notify.alert = async (event, msg) => { sent.push({ event, ...msg }); };
  notify.quietMs = 300;
  notify.blocked('Adresse 10.0.0.1 bloquée');
  assert.equal(sent.length, 1);
  for (let i = 2; i <= 5001; i++) notify.blocked(`Adresse 10.0.${i >> 8}.${i & 255} bloquée`);
  assert.equal(sent.length, 1, 'rien de plus pendant le quart d’heure');
  assert.ok(notify.heldSize() <= 10, `mémoire bornée (${notify.heldSize()} gardés)`);
  await new Promise(ok => setTimeout(ok, 500));
  assert.equal(sent.length, 2, 'résumé envoyé à la fin du quart d’heure, sans nouveau blocage');
  assert.match(sent[1].message, /5000 évènements/);
  assert.equal(sent[1].event, 'blocked');
});
