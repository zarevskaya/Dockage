'use strict';
/* Table des routes de l'API. Chaque route déclare sa méthode, son chemin (texte exact ou expression régulière dont les
   groupes deviennent ctx.params) et ses options : public (accessible sans session), stream (réponse en flux). */
function createRouter() {
  const routes = [];
  const add = method => (pattern, handler, opts = {}) => { routes.push({ method, pattern, handler, ...opts }); };
  function match(method, path) {
    for (const r of routes) {
      if (r.method !== method) continue;
      if (typeof r.pattern === 'string') { if (r.pattern === path) return { route: r, params: [] }; continue; }
      const m = r.pattern.exec(path);
      if (m) {
        try { return { route: r, params: m.slice(1).map(decodeURIComponent) }; }
        catch { throw Object.assign(new Error('Chemin URL invalide'), { status: 400 }); }
      }
    }
    return null;
  }
  return { get: add('GET'), post: add('POST'), put: add('PUT'), delete: add('DELETE'), match };
}
module.exports = { createRouter };
