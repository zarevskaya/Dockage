'use strict';
/* « Mettre à jour la sélection » : parmi les noms demandés, seulement ceux qui ont vraiment une mise à jour (available),
   dans l'ordre de available, sans doublon. Sans liste (undefined) : toutes, comme « Tout mettre à jour ». */
function pickUpdates(available, requested) {
  if (requested === undefined) return [...available];
  const bad = () => Object.assign(new Error('Sélection invalide'), { status: 400 });
  if (!Array.isArray(requested) || requested.length > 200) throw bad();
  for (const n of requested) if (typeof n !== 'string' || !n || n.length > 128) throw bad();
  const want = new Set(requested);
  return available.filter(n => want.has(n));
}
module.exports = { pickUpdates };
