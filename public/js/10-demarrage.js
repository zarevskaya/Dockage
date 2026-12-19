/* Démarrage : session encore valable → application, sinon écran de connexion. */
(async () => {
  loadUi();
  try {
    const st = await (await fetch('/api/status')).json();
    if (st.loggedIn) startApp(); else showAuth();
  } catch { showAuth(); }
})();
