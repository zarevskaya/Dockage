'use strict';
/* « Mettre à jour la sélection » : le serveur ne garde, parmi les noms demandés, que ceux qui ont vraiment une mise à jour
   (jamais Dockage lui-même, jamais un nom inventé). Sans liste : toutes, comme avant. */
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { pickUpdates } = require('../src/pick');

test('sélection : seulement les noms qui ont une mise à jour ; sans liste, toutes', () => {
  const available = ['jellyfin', 'sonarr', 'radarr'];
  assert.deepEqual(pickUpdates(available, undefined), available);
  assert.deepEqual(pickUpdates(available, ['sonarr', 'jellyfin']), ['jellyfin', 'sonarr']);
  assert.deepEqual(pickUpdates(available, ['sonarr', 'sonarr', 'inconnu', 'dockage']), ['sonarr'], 'doublon, inconnu, Dockage : écartés');
  assert.deepEqual(pickUpdates(available, []), []);
});

test('sélection mal formée : refusée (400)', () => {
  for (const bad of ['jellyfin', 42, [1, 2], [{}], Array(201).fill('a'), ['a'.repeat(300)]])
    assert.throws(() => pickUpdates(['a'], bad), e => e.status === 400, JSON.stringify(bad).slice(0, 40));
});

test('la route « mettre à jour » utilise ce tri', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'updates.js'), 'utf8');
  assert.match(src, /pickUpdates\(available, body\.names\)/);
});
