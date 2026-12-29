'use strict';
// Images sans nom (anciennes versions) : retrouver de quelle appli elles viennent.
const test = require('node:test'), assert = require('node:assert');
const { imageOrigin } = require('../src/images');

test('image téléchargée : son ancienne adresse donne le nom', () => {
  assert.equal(imageOrigin({ Id: 'sha256:1', RepoDigests: ['jellyfin/jellyfin@sha256:abc'] }), 'jellyfin/jellyfin');
  assert.equal(imageOrigin({ Id: 'sha256:1', RepoDigests: ['lscr.io/linuxserver/sonarr@sha256:abc'] }), 'lscr.io/linuxserver/sonarr');
});

test('image construite par compose : projet et service', () => {
  assert.equal(imageOrigin({ Id: 'sha256:2', RepoDigests: [], Labels: { 'com.docker.compose.project': 'media', 'com.docker.compose.service': 'web' } }), 'web (projet media)');
  assert.equal(imageOrigin({ Id: 'sha256:2', RepoDigests: [], Labels: { 'com.docker.compose.project': 'dockage', 'com.docker.compose.service': 'dockage' } }), 'dockage');
});

test('étiquette de titre de l’image', () => {
  assert.equal(imageOrigin({ Id: 'sha256:3', Labels: { 'org.opencontainers.image.title': 'Dockage' } }), 'Dockage');
});

test('mémoire de Dockage : l’image remplacée lors d’une mise à jour', () => {
  assert.equal(imageOrigin({ Id: 'sha256:4' }, { 'sha256:4': 'homeassistant' }), 'homeassistant');
});

test('aucune trace : null', () => {
  assert.equal(imageOrigin({ Id: 'sha256:5', RepoDigests: null, Labels: null }), null);
});
