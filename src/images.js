'use strict';
/* D'où vient une image sans nom (ancienne version laissée par une mise à jour ou une reconstruction) ?
   Par ordre de précision :
   1. la mémoire de Dockage : il note à qui appartenait l'image remplacée lors d'une mise à jour (known : id → nom du conteneur) ;
   2. l'adresse d'où Docker l'a téléchargée (gardée même quand le nom est parti) ;
   3. les étiquettes posées par docker compose à la construction (projet, service) ;
   4. le titre que beaucoup d'images publiques déclarent.
   Renvoie un texte, ou null si aucune trace. */
function imageOrigin(img, known = {}) {
  if (known[img.Id]) return known[img.Id];
  const d = (img.RepoDigests || []).find(x => x && x.includes('@') && !x.startsWith('<none>'));
  if (d) return d.slice(0, d.indexOf('@'));
  const L = img.Labels || {};
  const project = L['com.docker.compose.project'], service = L['com.docker.compose.service'];
  if (service) return project && project !== service ? `${service} (projet ${project})` : service;
  if (project) return `projet ${project}`;
  return L['org.opencontainers.image.title'] || null;
}

module.exports = { imageOrigin };
