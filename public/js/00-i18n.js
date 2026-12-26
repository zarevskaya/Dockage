/* Internationalisation légère (FR / EN) : stockage localStorage 'dockage.lang'.
   Utilisable dans tout le frontend via tr('Texte FR', 'Text EN'). */

const I18N_DICT = {
  'Tableau de bord': 'Dashboard',
  'Conteneurs': 'Containers',
  'Stacks': 'Stacks',
  'Réseaux & Volumes': 'Networks & Volumes',
  'Réseaux': 'Networks',
  'Volumes': 'Volumes',
  'Mises à jour': 'Updates',
  'Sécurité': 'Security',
  'Nettoyage': 'Cleanup',
  'Serveurs': 'Servers',
  'Activité': 'Activity',
  'Réglages': 'Settings',
  'Déconnexion': 'Log out',
  'Nouvelle stack': 'New stack',
  'Rescanner': 'Rescan',
  'Supprimer': 'Delete',
  'Annuler': 'Cancel',
  'Enregistrer': 'Save',
  'Fermer': 'Close',
};

function getDockageLang() {
  try { return localStorage.getItem('dockage.lang') === 'en' ? 'en' : 'fr'; } catch { return 'fr'; }
}

function setDockageLang(lang) {
  const clean = lang === 'en' ? 'en' : 'fr';
  try { localStorage.setItem('dockage.lang', clean); } catch {}
  document.documentElement.lang = clean;
  return clean;
}

function tr(fr, en) {
  if (getDockageLang() !== 'en') return fr;
  return en !== undefined ? en : (I18N_DICT[fr] || fr);
}
