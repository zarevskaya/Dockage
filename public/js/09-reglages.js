/* Page « Réglages », par catégories : Compte, Sécurité, Mises à jour, Dockage. La catégorie est dans l'adresse
   (#/reglages/securite) : on peut y revenir directement. */

const SETTINGS_CATS = [
  { key: 'securite', title: 'Compte & Sécurité', icon: 'shield', hint: 'Mot de passe, 2FA, appareils', render: settingsSecurity, alert: () => !!S.overview?.proxy || unsafeHttp() },
  { key: 'apparence', title: 'Apparence', icon: 'sparkles', hint: 'Thème, interface & connexion', render: settingsLook },
  { key: 'mises-a-jour', title: 'Mises à jour & CVE', icon: 'moon', hint: 'Horaires, délai, analyse Trivy', render: settingsUpdates },
  { key: 'alertes', title: 'Alertes', icon: 'alert', hint: 'Gotify, e-mail, ntfy, Discord, Telegram', render: settingsAlerts },
  { key: 'dockage', title: 'Système & Dockage', icon: 'box', hint: 'Version, stacks, sauvegardes', render: settingsDockage },
];

function renderSettings(sub) {
  const normalizedSub = sub === 'compte' ? 'securite' : sub;
  const cat = SETTINGS_CATS.find(c => c.key === normalizedSub) || SETTINGS_CATS[0];
  const nav = h('nav.setnav', SETTINGS_CATS.map(c => h('a.setlink' + (c === cat ? '.on' : ''), { href: `#/reglages/${c.key}` },
    h('span.seticon', icon(c.icon)),
    h('span.settext', h('b', c.title), h('span', c.hint)),
    c.alert?.() ? h('span.setalert', { title: 'À regarder' }) : null)));
  const body = h('div.setbody#setbody');
  $('#page').append(h('div.page', pageHead('Paramètres', typeof APP_VERSION === 'string' && APP_VERSION ? `Dockage v${APP_VERSION}` : ''), h('div.settings', nav, body)));
  body.append(h('div.sethead', h('h2', cat.title), h('p.muted', cat.hint)));
  cat.render(body);
}

// Page d'accueil ouverte après connexion (enregistrée dans db.json : suit sur tous les appareils).
const START_PAGE_OPTS = [
  ['tableau-de-bord', 'Tableau de bord', 'Synthèse de l’état global, ressources, alertes et activité récente.'],
  ['conteneurs', 'Conteneurs', 'Vue d’ensemble des conteneurs, CPU, mémoire et disques.'],
  ['stacks', 'Stacks', 'Gestion des stacks Docker Compose, éditeur YAML et .env.'],
  ['reseaux', 'Réseaux', 'Inventaire, création et nettoyage des réseaux Docker.'],
  ['volumes', 'Volumes', 'Inventaire, création et nettoyage des volumes Docker.'],
  ['mises-a-jour', 'Mises à jour', 'Nouvelles versions disponibles et mises à jour automatiques.'],
  ['securite', 'Sécurité', 'Jauge de gravité globale et failles CVE des images.'],
  ['nettoyage', 'Nettoyage', 'Anciennes images inutilisées à supprimer.'],
  ['serveurs', 'Serveurs', 'Vue d’ensemble et statistiques de vos serveurs Docker.'],
  ['activite', 'Activité', 'Journal des actions et mises à jour récentes.'],
  ['reglages', 'Paramètres', 'Compte, sécurité, alertes et horaires.'],
  ['last', 'Dernière page ouverte', 'Reprendre l’onglet qui était ouvert avant la déconnexion.'],
];

function settingsSecurity(body) {
  if (S.overview?.proxy) body.append(proxyWarnBox(S.overview.proxy));
  settingsAccountPassword(body);
  body.append(
    h('div.card.glass#card2fa', h('h3', icon('lock'), 'Double authentification'), h('div.skel', { style: 'height:60px' })),
    h('div.card.glass#cardpasskeys', h('h3', icon('key'), 'Passkeys (WebAuthn)'), h('div.skel', { style: 'height:40px' })),
    h('div.card.glass#carddevices', h('h3', icon('user'), 'Appareils reconnus'), h('div.skel', { style: 'height:60px' })),
    h('div.card.glass', h('h3', icon('shield'), 'Connexion'),
      h('p', unsafeHttp() ? h('span.chip.warn', 'Connexion non chiffrée (HTTP)') : h('span.chip.ok', icon('check'), 'Connexion chiffrée')),
      h('p', 'Dockage pilote Docker, donc tout le NAS : n’ouvrez jamais son port vers Internet. Depuis l’extérieur, passez par votre VPN, ou par votre reverse proxy HTTPS (DOMAIN dans .env).')));
  paint2fa();
  paintPasskeys();
  paintDevices();
}

function settingsAccountPassword(body) {
  const err = h('p.error');
  const cur = h('input.input', { type: 'password', autocomplete: 'current-password' });
  const pw = h('input.input', { type: 'password', autocomplete: 'new-password', placeholder: `${RULES.passwordMin} caractères minimum` });
  const pw2 = h('input.input', { type: 'password', autocomplete: 'new-password' });
  const code = h('input.input.code', { autocomplete: 'one-time-code', inputmode: 'numeric', placeholder: 'code ou code de secours', maxlength: 24 });
  const codeField = h('div.field', h('label', 'Code de double authentification'), code);
  codeField.hidden = true;
  const save = h('button.btn.primary', { type: 'submit' }, 'Changer le mot de passe');
  const form = h('form', { onsubmit: async e => {
    e.preventDefault(); err.textContent = '';
    if (pw.value !== pw2.value) { err.textContent = 'Les deux mots de passe sont différents'; return; }
    await busy(save, async () => {
      try {
        await api('POST', '/api/password', { current: cur.value, password: pw.value, ...(!codeField.hidden && { code: code.value }) });
        form.reset(); toast('Mot de passe changé. Les autres appareils sont déconnectés.', 'ok');
      } catch (x) { err.textContent = x.message; }
    });
  } },
    h('div.field', h('label', 'Mot de passe actuel'), cur), h('div.field', h('label', 'Nouveau mot de passe'), pw), h('div.field', h('label', 'Encore une fois'), pw2), codeField, err, save);
  body.append(
    h('div.card.glass', h('h3', icon('lock'), 'Mot de passe'),
      h('p', 'Pour vous connecter à Dockage. Le changer déconnecte vos autres appareils et leur fait oublier ce navigateur.'), form));
  api('GET', '/api/2fa').then(st => { if (st?.enabled && codeField.isConnected) codeField.hidden = false; }).catch(() => {});
}

/* ---------- Appareils reconnus ---------- */
// Nom lisible d'après le User-Agent : « Firefox · Windows ». Simple et sans prétention : le texte complet est en infobulle.
function deviceLabel(ua) {
  if (!ua) return 'Appareil inconnu';
  const nav = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl\//i.test(ua) ? 'curl' : 'Navigateur';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${nav} · ${os}` : nav;
}

async function paintDevices(list) {
  const card = $('#carddevices'); if (!card) return;
  const head = h('h3', icon('user'), 'Appareils reconnus');
  const intro = h('p.muted', { style: 'font-size:13px' }, 'Les navigateurs qui se sont connectés à Dockage ces 30 derniers jours. Un appareil oublié est déconnecté aussitôt et devra se reconnecter avec le mot de passe (et le code, si la double authentification est active).');
  if (!list) { try { list = await api('GET', '/api/devices'); } catch (e) { fill(card, head, h('p.error', e.message)); return; } }

  // Mot de passe demandé sous la ligne concernée, puis action.
  const ask = (where, label, run) => {
    const err = h('p.error');
    const pw = h('input.input', { type: 'password', autocomplete: 'current-password' });
    const go = h('button.btn.danger.sm', { type: 'submit' }, label);
    fill(where, h('form.devask', { onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      await busy(go, async () => { try { await run(pw.value); } catch (x) { err.textContent = x.message; } });
    } }, h('div.field', h('label', 'Mot de passe de Dockage'), pw), err,
      h('div.row', go, h('button.btn.ghost.sm', { type: 'button', onclick: () => paintDevices(list) }, 'Annuler'))));
    pw.focus?.();
  };

  const rows = list.map(d => {
    const zone = h('div.devzone');
    const forget = d.current ? h('span.chip.ok', 'Cet appareil')
      : h('button.btn.sm', { onclick: () => ask(zone, 'Oublier cet appareil', async pw => {
          await api('POST', `/api/devices/${encodeURIComponent(d.id)}/forget`, { current: pw });
          toast('Appareil oublié et déconnecté', 'ok'); paintDevices();
        }) }, 'Oublier');
    return h('div.devrow',
      h('div.devmain',
        h('div.devname', { title: d.ua || '' }, deviceLabel(d.ua)),
        h('div.devmeta', [d.ip ? `Adresse ${d.ip}` : 'Adresse non notée (connexion d’avant cette version)',
          d.first ? `première connexion ${dateTime(d.first)}` : '', `dernière ${ago(d.seen)}`].filter(Boolean).join(' · '))),
      forget, zone);
  });
  const others = list.filter(d => !d.current).length;
  const all = h('div.devzone');
  fill(card, head, intro,
    list.length ? h('div.devlist', rows) : h('p.muted', 'Aucun appareil reconnu pour l’instant.'),
    others > 1 ? h('div.row', { style: 'margin-top:12px' }, h('button.btn.sm', { onclick: () => ask(all, `Oublier les ${others} autres appareils`, async pw => {
      await api('POST', '/api/devices/forget-others', { current: pw });
      toast('Les autres appareils sont oubliés et déconnectés', 'ok'); paintDevices();
    }) }, 'Oublier tous les autres')) : null, all);
}

/* ---------- Alertes : Gotify et e-mail (comme CometSSH). Le jeton et le mot de passe ne sont jamais affichés : champ vide =
   on garde celui enregistré. Le mot de passe de Dockage est demandé pour enregistrer. ---------- */
async function settingsAlerts(body) {
  const box = h('div.card.glass', h('div.skel', { style: 'height:120px' }));
  body.append(box);
  let v; try { v = await api('GET', '/api/notify'); } catch (e) { fill(box, h('p.error', e.message)); return; }
  const err = h('p.error');
  // Champs : la valeur est posée directement (pas seulement comme valeur de départ).
  const inp = (name, value, o = {}) => { const el = h('input.input', { name, ...o }); el.value = value ?? ''; return el; };
  const chk = (name, on) => { const el = h('input', { type: 'checkbox', name }); el.checked = !!on; return el; };
  const sw = (el, label) => h('label.switch', el, h('span.t'), label);
  const g = { enabled: chk('gotify.enabled', v.gotify.enabled), url: inp('gotify.url', v.gotify.url, { placeholder: 'https://gotify.mondomaine.fr', inputmode: 'url' }),
    token: inp('gotify.token', '', { type: 'password', autocomplete: 'off', placeholder: v.gotify.hasToken ? 'jeton enregistré : laissez vide pour le garder' : 'jeton d’une « Application » Gotify' }) };
  const m = { enabled: chk('email.enabled', v.email.enabled), host: inp('email.host', v.email.host, { placeholder: 'smtp.gmail.com' }),
    port: inp('email.port', String(v.email.port || 587), { type: 'number', min: 1, max: 65535, style: 'width:110px' }),
    security: h('select.input', { name: 'email.security', style: 'width:auto' }, [['auto', 'Automatique'], ['tls', 'TLS (port 465)'], ['starttls', 'STARTTLS (port 587)'], ['none', 'Aucun (relais local, sans mot de passe)']].map(([k, t]) => h('option', { value: k }, t))),
    user: inp('email.user', v.email.user, { autocomplete: 'off', placeholder: 'souvent votre adresse e-mail' }),
    pass: inp('email.pass', '', { type: 'password', autocomplete: 'new-password', placeholder: v.email.hasPassword ? 'mot de passe enregistré : laissez vide pour le garder' : 'mot de passe d’application' }),
    from: inp('email.from', v.email.from, { placeholder: 'dockage@mondomaine.fr' }), to: inp('email.to', (v.email.to || []).join(', '), { placeholder: 'moi@mondomaine.fr' }) };
  m.security.value = v.email.security || 'auto';
  const nt = { enabled: chk('ntfy.enabled', v.ntfy?.enabled), url: inp('ntfy.url', v.ntfy?.url || '', { placeholder: 'https://ntfy.sh/mon-sujet', inputmode: 'url' }),
    token: inp('ntfy.token', '', { type: 'password', autocomplete: 'off', placeholder: v.ntfy?.hasToken ? 'jeton enregistré : laissez vide pour le garder' : 'jeton d’accès (optionnel)' }) };
  const dc = { enabled: chk('discord.enabled', v.discord?.enabled),
    url: inp('discord.url', '', { type: 'password', autocomplete: 'off', placeholder: v.discord?.hasUrl ? 'webhook enregistré : laissez vide pour le garder' : 'https://discord.com/api/webhooks/…' }) };
  const tg = { enabled: chk('telegram.enabled', v.telegram?.enabled), chatId: inp('telegram.chatId', v.telegram?.chatId || '', { placeholder: 'ex. 123456789' }),
    token: inp('telegram.token', '', { type: 'password', autocomplete: 'off', placeholder: v.telegram?.hasToken ? 'jeton enregistré : laissez vide pour le garder' : 'jeton BotFather' }) };
  const wh = { enabled: chk('webhook.enabled', v.webhook?.enabled), url: inp('webhook.url', v.webhook?.url || '', { placeholder: 'https://mon-serveur.fr/webhook', inputmode: 'url' }),
    token: inp('webhook.token', '', { type: 'password', autocomplete: 'off', placeholder: v.webhook?.hasToken ? 'jeton enregistré : laissez vide pour le garder' : 'jeton Bearer (optionnel)' }) };
  const EV = [['login', 'Nouvelle connexion', 'depuis un appareil inconnu'], ['blocked', 'Essais de connexion refusés', 'adresse bloquée, appareil oublié'],
    ['available', 'Mises à jour disponibles', 'dès qu’une nouvelle image est détectée'],
    ['updates', 'Mises à jour automatiques', 'résumé de la nuit : réussies et ratées'], ['interrupted', 'Mise à jour interrompue', 'trouvée au démarrage de Dockage'], ['disks', 'Disque presque plein', 'au-delà du seuil DISK_ALERT (90 % par défaut)'], ['cve', 'Failles de sécurité (CVE)', 'nouvelle CVE critique ou haute détectée (Trivy)']];
  const ev = Object.fromEntries(EV.map(([k]) => [k, chk('events.' + k, v.events[k])]));
  const current = inp('current', '', { type: 'password', autocomplete: 'current-password' });
  const go = h('button.btn.primary', { type: 'submit' }, 'Enregistrer');
  const tryBtn = (channel, label) => h('button.btn.sm', { type: 'button', onclick: async e => {
    const map = {
      gotify: { gotify: { url: g.url.value.trim(), ...(g.token.value && { token: g.token.value }) } },
      email: { email: { host: m.host.value.trim(), port: +m.port.value, security: m.security.value, user: m.user.value.trim(),
        ...(m.pass.value && { pass: m.pass.value }), from: m.from.value.trim(), to: m.to.value.split(/[\s,;]+/).filter(Boolean) } },
      ntfy: { ntfy: { url: nt.url.value.trim(), ...(nt.token.value && { token: nt.token.value }) } },
      discord: { discord: { ...(dc.url.value.trim() && { url: dc.url.value.trim() }) } },
      telegram: { telegram: { chatId: tg.chatId.value.trim(), ...(tg.token.value && { token: tg.token.value }) } },
      webhook: { webhook: { url: wh.url.value.trim(), ...(wh.token.value && { token: wh.token.value }) } },
    };
    const payload = { channel, ...(map[channel] || {}) };
    await busy(e.currentTarget, async () => {
      try { await api('POST', '/api/notify/test', payload); toast(`${label} : essai envoyé, vérifiez sa réception`, 'ok'); }
      catch (x) { toast(`${label} : ${x.message}`, 'err', 10000); }
    });
  } }, `Essayer ${label}`);
  const unreadable = (!v.gotify.readable || !v.email.readable)
    ? h('p.error', 'Un secret enregistré est illisible (la clé SECRET_KEY a changé ?) : saisissez-le à nouveau.') : null;
  const keyHelp = v.secretKey ? null : h('div.ibanner.glass', h('div.ihead', h('div.iglow', icon('lock')), h('div',
    h('h3', 'Une clé de chiffrement est nécessaire'),
    h('p', 'Le jeton Gotify et le mot de passe d’e-mail sont chiffrés avec une clé SECRET_KEY, gardée dans le fichier .env de Dockage (à part de ses données). Dans le dossier de Dockage sur le NAS :'))),
    h('pre', 'echo "SECRET_KEY=$(openssl rand -hex 32)" >> .env\ndocker compose up -d'),
    h('p.faint', { style: 'position:relative;font-size:12.5px;margin-top:8px' }, 'Gardez cette clé : si elle change, le jeton et le mot de passe seront à saisir à nouveau.'));
  const form = h('form', { onsubmit: async e => {
    e.preventDefault(); err.textContent = '';
    const toList = m.to.value.split(/[\s,;]+/).filter(Boolean);
    const payload = { current: current.value,
      gotify: { enabled: g.enabled.checked, url: g.url.value.trim(), ...(g.token.value && { token: g.token.value }) },
      email: { enabled: m.enabled.checked, host: m.host.value.trim(), port: +m.port.value, security: m.security.value, user: m.user.value.trim(),
        ...(m.pass.value && { pass: m.pass.value }), from: m.from.value.trim(), to: toList },
      ntfy: { enabled: nt.enabled.checked, url: nt.url.value.trim(), ...(nt.token.value && { token: nt.token.value }) },
      discord: { enabled: dc.enabled.checked, ...(dc.url.value.trim() && { url: dc.url.value.trim() }) },
      telegram: { enabled: tg.enabled.checked, chatId: tg.chatId.value.trim(), ...(tg.token.value && { token: tg.token.value }) },
      webhook: { enabled: wh.enabled.checked, url: wh.url.value.trim(), ...(wh.token.value && { token: wh.token.value }) },
      events: Object.fromEntries(Object.entries(ev).map(([k, el]) => [k, el.checked])) };
    await busy(go, async () => {
      try { await api('PUT', '/api/notify', payload); toast('Alertes enregistrées', 'ok'); fill(body, h('div.sethead', h('h2', 'Alertes'), h('p.muted', 'Gotify, e-mail'))); settingsAlerts(body); }
      catch (x) { err.textContent = x.message; }
    });
  } },
    h('h3', icon('alert'), 'Gotify'),
    h('p.muted', { style: 'font-size:13px;margin-bottom:10px' }, 'Notifications sur votre téléphone (application Gotify). Dans Gotify : Apps › créer une application, puis copiez son jeton ici. Adresse en https:// obligatoire.'),
    h('div.field', sw(g.enabled, 'Envoyer les alertes à Gotify')),
    h('div.field', h('label', 'Adresse de Gotify'), g.url),
    h('div.field', h('label', 'Jeton de l’application'), g.token),
    h('div.row', { style: 'margin-bottom:22px' }, tryBtn('gotify', 'Gotify'), h('span.faint', { style: 'font-size:12px' }, 'teste les réglages ci-dessus')),
    h('h3', icon('alert'), 'E-mail'),
    h('p.muted', { style: 'font-size:13px;margin-bottom:10px' }, 'Gmail, iCloud, Outlook : utilisez un « mot de passe d’application », jamais votre mot de passe habituel.'),
    h('div.field', sw(m.enabled, 'Envoyer les alertes par e-mail')),
    h('div.field', h('label', 'Serveur d’envoi (SMTP)'), m.host),
    h('div.row', { style: 'gap:12px;flex-wrap:wrap' }, h('div.field', h('label', 'Port'), m.port), h('div.field', h('label', 'Chiffrement'), m.security)),
    h('div.field', h('label', 'Identifiant'), m.user),
    h('div.field', h('label', 'Mot de passe'), m.pass),
    h('div.field', h('label', 'Expéditeur'), m.from),
    h('div.field', h('label', 'Destinataires (séparés par des virgules)'), m.to),
    h('div.row', { style: 'margin-bottom:22px' }, tryBtn('email', 'l’e-mail'), h('span.faint', { style: 'font-size:12px' }, 'teste les réglages ci-dessus')),
    h('h3', icon('alert'), 'ntfy'),
    h('div.field', sw(nt.enabled, 'Envoyer les alertes à ntfy')),
    h('div.field', h('label', 'URL du sujet ntfy (HTTPS)'), nt.url),
    h('div.field', h('label', 'Jeton d’accès (optionnel)'), nt.token),
    h('div.row', { style: 'margin-bottom:22px' }, tryBtn('ntfy', 'ntfy')),
    h('h3', icon('alert'), 'Discord'),
    h('div.field', sw(dc.enabled, 'Envoyer les alertes sur Discord')),
    h('div.field', h('label', 'URL du Webhook Discord'), dc.url),
    h('div.row', { style: 'margin-bottom:22px' }, tryBtn('discord', 'Discord')),
    h('h3', icon('alert'), 'Telegram'),
    h('div.field', sw(tg.enabled, 'Envoyer les alertes sur Telegram')),
    h('div.row', { style: 'gap:10px;flex-wrap:wrap' },
      h('div.field', { style: 'flex:1;min-width:150px' }, h('label', 'Chat ID'), tg.chatId),
      h('div.field', { style: 'flex:1.4;min-width:180px' }, h('label', 'Jeton BotFather'), tg.token)),
    h('div.row', { style: 'margin-bottom:22px' }, tryBtn('telegram', 'Telegram')),
    h('h3', icon('alert'), 'Webhook générique (JSON)'),
    h('div.field', sw(wh.enabled, 'Envoyer les alertes vers un Webhook HTTPS')),
    h('div.field', h('label', 'URL du Webhook (HTTPS)'), wh.url),
    h('div.field', h('label', 'Jeton Bearer (optionnel)'), wh.token),
    h('div.row', { style: 'margin-bottom:22px' }, tryBtn('webhook', 'le Webhook')),
    h('h3', icon('check'), 'Quelles alertes ?'),
    EV.map(([k, t, hint]) => h('div.field', h('label.switch', ev[k], h('span.t'), h('span', h('b', t), h('span.faint', { style: 'font-size:12px' }, ' · ' + hint))))),
    h('div.field', { style: 'margin-top:18px' }, h('label', 'Mot de passe de Dockage, pour enregistrer'), current),
    err, go);
  fill(box, keyHelp, unreadable, form);
}

function settingsUpdates(body) {
  body.append(h('div.card.glass#cardschedule'), h('div.card.glass#cardregistries'), h('div.card.glass#cardcve'));
  paintSchedule(S.overview?.schedule || {});
  paintRegistriesSettings();
  paintCveSettings();
}

async function paintRegistriesSettings() {
  const card = $('#cardregistries'); if (!card) return;
  let data = { available: false, list: [] };
  try { data = await api('GET', '/api/registries'); } catch {}
  if (!card.isConnected) return;
  const hostIn = h('input.input.mono', { placeholder: 'ex. docker.io, ghcr.io, registry.exemple.fr:5000', required: true });
  const userIn = h('input.input', { placeholder: 'Nom d’utilisateur', required: true });
  const passIn = h('input.input', { type: 'password', placeholder: 'Jeton d’accès (PAT) ou mot de passe' });
  const err = h('p.error');
  const saveBtn = h('button.btn.primary.sm', { type: 'submit', disabled: !data.available }, icon('plus'), 'Enregistrer');
  const presets = h('div.row', { style: 'gap:6px;flex-wrap:wrap;margin-bottom:10px' },
    ['docker.io', 'ghcr.io', 'lscr.io', 'registry.gitlab.com'].map(p => h('button.btn.sm.ghost', {
      type: 'button',
      onclick: () => { hostIn.value = p; userIn.focus(); },
    }, p)));
  const form = h('form', { onsubmit: async e => {
    e.preventDefault(); err.textContent = '';
    await busy(saveBtn, async () => {
      try {
        await api('POST', '/api/registries', { host: hostIn.value.trim(), username: userIn.value.trim(), password: passIn.value });
        toast('Registre enregistré (chiffré)', 'ok');
        paintRegistriesSettings();
      } catch (x) { err.textContent = x.message; }
    });
  } },
    presets,
    h('div.field', h('label', 'Registre'), hostIn),
    h('div.row', { style: 'gap:10px;flex-wrap:wrap' },
      h('div.field', { style: 'flex:1;min-width:160px' }, h('label', 'Identifiant'), userIn),
      h('div.field', { style: 'flex:1;min-width:160px' }, h('label', 'Mot de passe / Token'), passIn)),
    err,
    saveBtn);

  const rows = data.list.length
    ? h('div.devlist', data.list.map(r => h('div.devrow',
        h('div', h('b.mono', r.host), h('div.devmeta', `Identifiant : ${r.username}`)),
        h('button.btn.sm.danger', {
          type: 'button',
          onclick: async () => {
            if (!await confirmBox({ title: `Supprimer ${r.host} ?`, text: 'Dockage n’utilisera plus cet identifiant pour ce registre.', ok: 'Supprimer', danger: true })) return;
            try { await api('DELETE', `/api/registries/${encodeURIComponent(r.id)}`); toast(`Registre ${r.host} supprimé`, 'ok'); paintRegistriesSettings(); }
            catch (e) { toast(e.message, 'err'); }
          },
        }, icon('trash'), 'Supprimer'))))
    : h('p.faint', { style: 'font-size:12.5px;margin-bottom:12px' }, 'Aucun registre privé configuré (accès anonyme utilisé).');

  fill(card,
    h('h3', icon('key'), 'Registres Docker privés'),
    h('p.muted', { style: 'font-size:13px;margin-bottom:12px' }, 'Identifiants chiffrés utilisés pour vérifier les mises à jour (éviter les limites Docker Hub) et télécharger des images privées.'),
    !data.available ? h('p.bkwarn', icon('alert'), ' Définissez SECRET_KEY dans .env pour pouvoir enregistrer des identifiants chiffrés.') : null,
    rows,
    h('div', { style: 'margin-top:14px' }, form));
}

function askAdminCredentialsModal(title, okLabel = 'Confirmer') {
  return new Promise(resolve => {
    const pw = h('input.input', { type: 'password', autocomplete: 'current-password', required: true, placeholder: 'Mot de passe de Dockage' });
    const code = h('input.input.code', { autocomplete: 'one-time-code', inputmode: 'numeric', placeholder: 'Code 2FA ou code de secours', maxlength: 24 });
    const codeField = h('div.field', h('label', 'Code de double authentification'), code);
    codeField.hidden = true;
    const done = val => { m.remove(); document.removeEventListener('keydown', onKey); resolve(val); };
    const onKey = e => { if (e.key === 'Escape') done(null); };
    const form = h('form.box.glass', {
      onsubmit: e => {
        e.preventDefault();
        done({ password: pw.value, ...(!codeField.hidden && code.value.trim() ? { code: code.value.trim() } : {}) });
      },
    },
      h('h3', icon('lock'), ' ', title),
      h('p.faint', 'Confirmez votre identité administrateur pour effectuer cette opération.'),
      h('div.field', h('label', 'Mot de passe'), pw),
      codeField,
      h('div.acts',
        h('button.btn.ghost', { type: 'button', onclick: () => done(null) }, 'Annuler'),
        h('button.btn.primary', { type: 'submit' }, okLabel)));
    const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) done(null); } }, form);
    document.addEventListener('keydown', onKey);
    document.body.append(m);
    pw.focus();
    api('GET', '/api/2fa').then(st => { if (st?.enabled && codeField.isConnected) codeField.hidden = false; }).catch(() => {});
  });
}

async function paintStacksDirsSettings() {
  const card = $('#cardstacksdirs');
  if (!card) return;
  let dirs = [];
  try { dirs = (await api('GET', '/api/stacks/dirs')).dirs || []; } catch {}
  const inp = h('input.input.mono', { placeholder: '/opt/stacks, /srv/docker' });
  inp.value = dirs.join(', ');
  const err = h('p.error');
  const saveBtn = h('button.btn.primary.sm', { type: 'submit' }, 'Enregistrer');
  const resetBtn = h('button.btn.sm.ghost', { type: 'button', onclick: async () => {
    const creds = await askAdminCredentialsModal('Réinitialiser STACKS_DIRS');
    if (!creds) return;
    try { const r = await api('POST', '/api/stacks/dirs/reset', creds); inp.value = (r.dirs || []).join(', '); toast('Répertoires : retour au .env', 'ok'); }
    catch (e) { err.textContent = e.message; }
  } }, 'Revenir au .env');
  const form = h('form', { onsubmit: async e => {
    e.preventDefault(); err.textContent = '';
    const creds = await askAdminCredentialsModal('Modifier STACKS_DIRS');
    if (!creds) return;
    const list = inp.value.split(/[,:\n]+/).map(x => x.trim()).filter(Boolean);
    await busy(saveBtn, async () => {
      try { const r = await api('PUT', '/api/stacks/dirs', { dirs: list, ...creds }); inp.value = (r.dirs || []).join(', '); toast('Dossiers de stacks enregistrés', 'ok'); }
      catch (x) { err.textContent = x.message; }
    });
  } },
    h('div.field', h('label', 'Dossiers racines (séparés par des virgules, montés 1:1 en :rw)'), inp),
    err,
    h('div.row', { style: 'gap:8px;margin-top:8px' }, saveBtn, resetBtn));
  fill(card,
    h('h3', icon('layers'), 'Dossiers de stacks Compose (STACKS_DIRS)'),
    h('p.muted', { style: 'font-size:13px;margin-bottom:10px' }, 'Chemins absolus scannés récursivement pour découvrir et éditer vos fichiers compose.yaml et .env. Ils doivent être montés au même chemin dans le conteneur (ex. /opt/stacks:/opt/stacks:rw).'),
    form);
}

function settingsDockage(body) {
  body.append(
    h('div.card.glass', h('h3', icon('update'), 'Version de Dockage'), h('div#selfinfo', h('div.skel', { style: 'height:40px' }))),
    h('div.card.glass#cardtokens', h('h3', icon('key'), 'Jetons API (PAT)'), h('div.skel', { style: 'height:40px' })),
    h('div.card.glass#cardwebhooks', h('h3', icon('bolt'), 'Webhooks GitOps'), h('div.skel', { style: 'height:40px' })),
    h('div.card.glass#cardstacksdirs'),
    h('div.card.glass#cardportable'),
    h('div.card.glass#cardbackups', h('h3', icon('layers'), 'Sauvegardes des réglages'), h('div.skel', { style: 'height:60px' })),
  );
  paintSelf();
  paintTokensSettings();
  paintWebhooksSettings();
  paintStacksDirsSettings();
  paintPortableBackup();
  paintBackups();
}

async function paintTokensSettings() {
  const card = $('#cardtokens'); if (!card) return;
  let data;
  try { data = await api('GET', '/api/tokens'); } catch (e) { fill(card, h('h3', icon('key'), 'Jetons API (PAT)'), h('p.error', e.message)); return; }
  const list = data.tokens || [];
  const nameIn = h('input.input', { placeholder: 'ex. Home Assistant, CI/CD…' });
  const scopeSel = h('select.input', { style: 'width:auto' },
    h('option', { value: 'operate' }, 'Exploitation (operate)'),
    h('option', { value: 'read' }, 'Lecture seule (read)'));
  const outBox = h('div');
  const createBtn = h('button.btn.primary', {
    type: 'button',
    onclick: async () => {
      if (!nameIn.value.trim()) { toast('Indiquez un nom de jeton.', 'err'); return; }
      const creds = await askAdminCredentialsModal('Créer un jeton API', 'Créer');
      if (!creds) return;
      await busy(createBtn, async () => {
        try {
          const r = await api('POST', '/api/tokens', { name: nameIn.value.trim(), scope: scopeSel.value, ...creds });
          nameIn.value = '';
          fill(outBox, h('div.callout', h('b', 'Copiez ce jeton maintenant (affiché une seule fois) : '), h('code.mono', r.token)));
          paintTokensSettings();
        } catch (e) { toast(e.message, 'err'); }
      });
    },
  }, icon('plus'), 'Créer');
  fill(card,
    h('h3', icon('key'), 'Jetons API (PAT)'),
    h('p.faint', 'Permet de piloter Dockage via Authorization: Bearer dk_… (sans accès aux réglages de sécurité du compte).'),
    outBox,
    list.length ? h('div', { style: 'margin:10px 0' }, list.map(t =>
      h('div.devrow',
        h('div.devmain', h('b', t.name), h('span.mono.faint', ` · ${t.prefix} (${t.scope || 'operate'})`)),
        h('button.btn.sm.danger', {
          type: 'button',
          onclick: async () => {
            const creds = await askAdminCredentialsModal(`Révoquer le jeton « ${t.name} »`, 'Révoquer');
            if (!creds) return;
            await api('DELETE', `/api/tokens/${t.id}`, creds).catch(e => toast(e.message, 'err'));
            paintTokensSettings();
          },
        }, 'Révoquer')))) : h('p.faint', 'Aucun jeton actif.'),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' }, nameIn, scopeSel, createBtn));
}

async function paintWebhooksSettings() {
  const card = $('#cardwebhooks'); if (!card) return;
  let data;
  try { data = await api('GET', '/api/webhooks'); } catch (e) { fill(card, h('h3', icon('bolt'), 'Webhooks GitOps'), h('p.error', e.message)); return; }
  const list = data.webhooks || [];
  const nameIn = h('input.input', { placeholder: 'Nom (ex. Deploy site)' });
  const projIn = h('input.input.mono', { placeholder: 'Nom de la stack' });
  const outBox = h('div');
  const createBtn = h('button.btn.primary', {
    type: 'button',
    onclick: async () => {
      if (!nameIn.value.trim() || !projIn.value.trim()) { toast('Indiquez un nom et une stack.', 'err'); return; }
      const creds = await askAdminCredentialsModal('Créer un webhook GitOps', 'Créer');
      if (!creds) return;
      await busy(createBtn, async () => {
        try {
          const r = await api('POST', '/api/webhooks', { name: nameIn.value.trim(), project: projIn.value.trim(), action: 'update', ...creds });
          nameIn.value = ''; projIn.value = '';
          const cmd = `curl -fsS -X POST -H "X-Dockage-Token: ${r.secret}" "${location.origin}/api/hooks/${r.hook.id}"`;
          fill(outBox, h('div.callout', h('b', 'Commande webhook (secret affiché une seule fois, transmis par en-tête) : '), h('code.mono', cmd)));
          toast('Webhook créé', 'ok');
          paintWebhooksSettings();
        } catch (e) { toast(e.message, 'err'); }
      });
    },
  }, icon('plus'), 'Créer');
  fill(card,
    h('h3', icon('bolt'), 'Webhooks GitOps'),
    h('p.faint', 'Déclenchent un pull + redéploiement d’une stack via l’en-tête X-Dockage-Token (jamais dans l’URL).'),
    outBox,
    list.length ? h('div', { style: 'margin:10px 0' }, list.map(w =>
      h('div.devrow',
        h('div.devmain', h('b', w.name), h('span.mono.faint', ` · ${w.project} (${w.action}) · ${w.triggerCount || 0} appel(s)`)),
        h('button.btn.sm.danger', {
          type: 'button',
          onclick: async () => {
            const creds = await askAdminCredentialsModal(`Supprimer le webhook « ${w.name} »`, 'Supprimer');
            if (!creds) return;
            await api('DELETE', `/api/webhooks/${w.id}`, creds).catch(e => toast(e.message, 'err'));
            paintWebhooksSettings();
          },
        }, 'Supprimer')))) : h('p.faint', 'Aucun webhook configuré.'),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' }, nameIn, projIn, createBtn));
}

async function paintPasskeys() {
  const card = $('#cardpasskeys'); if (!card) return;
  let data;
  try { data = await api('GET', '/api/passkeys'); } catch (e) { fill(card, h('h3', icon('key'), 'Passkeys (WebAuthn)'), h('p.error', e.message)); return; }
  const list = data.passkeys || [];
  const supported = !!(window.PublicKeyCredential && navigator.credentials?.create);
  const nameIn = h('input.input', { placeholder: 'Nom (ex. YubiKey, MacBook…)' });
  const toB64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const addBtn = h('button.btn.primary', {
    type: 'button',
    disabled: !supported,
    onclick: async () => {
      const creds = await askAdminCredentialsModal('Ajouter une Passkey', 'Continuer');
      if (!creds) return;
      await busy(addBtn, async () => {
        try {
          const start = await api('POST', '/api/passkeys/register/start', creds);
          const pk = start.publicKey;
          const cred = await navigator.credentials.create({
            publicKey: {
              ...pk,
              challenge: fromB64u(pk.challenge),
              user: { ...pk.user, id: fromB64u(pk.user.id) },
            },
          });
          const spki = cred.response.getPublicKey?.();
          const authData = cred.response.getAuthenticatorData?.();
          if (!spki) throw new Error('Ce navigateur ne fournit pas la clé publique SPKI.');
          await api('POST', '/api/passkeys/register/finish', {
            challengeId: start.challengeId,
            name: nameIn.value.trim() || 'Passkey',
            credId: toB64u(cred.rawId),
            publicKeySpki: toB64u(spki),
            ...(authData ? { authenticatorData: toB64u(authData) } : {}),
            clientDataJSON: toB64u(cred.response.clientDataJSON),
          });
          nameIn.value = '';
          toast('Passkey enregistrée', 'ok');
          paintPasskeys();
        } catch (e) { toast(e.message || 'Échec passkey', 'err'); }
      });
    },
  }, icon('plus'), 'Ajouter une passkey');
  fill(card,
    h('h3', icon('key'), 'Passkeys (WebAuthn)'),
    h('p.faint', supported ? 'Clé de sécurité ou biométrie en complément de la 2FA.' : 'Non disponible dans ce navigateur (HTTPS requis).'),
    list.length ? h('div', { style: 'margin:10px 0' }, list.map(p =>
      h('div.devrow',
        h('div.devmain', h('b', p.name), h('span.mono.faint', ' · ' + p.credId)),
        h('button.btn.sm.danger', {
          type: 'button',
          onclick: async () => {
            const creds = await askAdminCredentialsModal(`Supprimer la passkey « ${p.name} »`, 'Supprimer');
            if (!creds) return;
            await api('DELETE', `/api/passkeys/${p.id}`, creds).catch(e => toast(e.message, 'err'));
            paintPasskeys();
          },
        }, 'Supprimer')))) : h('p.faint', 'Aucune passkey enregistrée.'),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' }, nameIn, addBtn));
}

/* ---------- Horaires, réglables ici (ils passent avant le .env ; voir src/settings.js) ---------- */
function paintSchedule(sch) {
  const card = $('#cardschedule'); if (!card) return;
  const err = h('p.error');
  const num = (name, value, min, max) => h('input.input.num', { name, type: 'number', min, max, step: 1, inputmode: 'numeric', value: String(value ?? ''), style: 'width:84px;display:inline-block;margin:0 8px' });
  const hours = num('checkHours', sch.checkHours, 1, 168);
  const time = h('input.input', { name: 'autoTime', type: 'time', value: sch.autoTime || '04:00', style: 'width:120px;display:inline-block;margin:0 8px' });
  const delay = num('autoDelay', sch.autoDelay, 0, 30);
  // Valeurs posées aussi directement sur les champs (pas seulement comme valeur de départ).
  hours.value = String(sch.checkHours ?? ''); time.value = sch.autoTime || '04:00'; delay.value = String(sch.autoDelay ?? '');
  const go = h('button.btn.primary', { type: 'submit' }, 'Enregistrer');
  const toInt = v => /^\d+$/.test(String(v).trim()) ? +v : v;
  const after = async (s, msg) => { toast(msg, 'ok'); if (S.overview) S.overview.schedule = s; paintSchedule(s); await refreshOverview?.(); };
  const reset = sch.custom ? h('button.btn.ghost', { type: 'button', onclick: async e => {
    await busy(e.currentTarget, async () => {
      try { await after(await api('POST', '/api/schedule/reset', {}), 'Horaires : valeurs du .env remises'); } catch (x) { err.textContent = x.message; }
    });
  } }, 'Revenir aux valeurs du .env') : null;
  fill(card, h('h3', icon('moon'), 'Horaires'),
    h('form', { onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      await busy(go, async () => {
        try { await after(await api('PUT', '/api/schedule', { checkHours: toInt(hours.value), autoTime: time.value, autoDelay: toInt(delay.value) }), 'Horaires enregistrés'); }
        catch (x) { err.textContent = x.message; }
      });
    } },
      h('div.field', h('label', 'Recherche des mises à jour'), h('div', 'toutes les', hours, 'heures')),
      h('div.field', h('label', 'Mises à jour automatiques'), h('div', 'chaque nuit à', time)),
      h('div.field', h('label', 'Délai de prudence'), h('div', 'attendre', delay, 'jours (0 = aucun)'),
        h('p.hint', { style: 'margin:4px 0 0' }, 'Une nouvelle version n’est installée automatiquement qu’après ce délai : une image piégée est en général repérée et retirée avant. Les mises à jour lancées à la main restent immédiates.')),
      err, h('div.row', { style: 'flex-wrap:wrap' }, go, reset)),
    h('p.faint', { style: 'font-size:12.5px;margin-top:14px' }, sch.custom
      ? 'Choisis ici : ils passent avant le fichier .env.'
      : 'Valeurs de départ du fichier .env (CHECK_HOURS, AUTO_UPDATE_TIME, AUTO_UPDATE_DELAY). Seuls les conteneurs marqués « Auto » sur la page Mises à jour sont concernés.'));
}

/* ---------- Analyse des failles CVE (Trivy éphémère, serveur local) ---------- */
async function paintCveSettings(st) {
  const card = $('#cardcve'); if (!card) return;
  if (!st) {
    try { st = await api('GET', '/api/cve'); }
    catch (e) { fill(card, h('h3', icon('shield'), 'Failles de sécurité (CVE)'), h('p.error', e.message)); return; }
  }
  const err = h('p.error');
  const enBox = h('input', { type: 'checkbox', checked: !!st.enabled });
  const bypassBox = h('input', { type: 'checkbox', checked: !!st.bypassDelay });
  const hours = h('input.input.num', { type: 'number', min: 6, max: 168, step: 1, inputmode: 'numeric', value: String(st.intervalHours || 24), style: 'width:84px;display:inline-block;margin:0 8px' });
  hours.value = String(st.intervalHours || 24);
  const sevSel = h('select.input', { style: 'width:auto;display:inline-block;margin-left:8px' },
    h('option', { value: 'HIGH', selected: st.minSeverity !== 'CRITICAL' }, 'Critique ou Haute'),
    h('option', { value: 'CRITICAL', selected: st.minSeverity === 'CRITICAL' }, 'Critique uniquement'));
  sevSel.value = st.minSeverity === 'CRITICAL' ? 'CRITICAL' : 'HIGH';
  const saveBtn = h('button.btn.primary', { type: 'submit' }, 'Enregistrer');
  const scanBtn = st.enabled ? h('button.btn', { type: 'button', disabled: !!st.running, onclick: async e => {
    await busy(e.currentTarget, async () => {
      try {
        const target = S.agents?.length ? 'all' : 'local';
        const next = await api('POST', '/api/cve/scan', {}, { node: target });
        toast(target === 'all' ? 'Analyse CVE lancée sur tous les serveurs en ligne…' : 'Analyse CVE lancée en arrière-plan…', 'info');
        paintCveSettings(next);
      } catch (x) { toast(x.message, 'err'); }
    });
  } }, icon('shield'), st.running ? 'Analyse en cours…' : 'Analyser toutes les images maintenant') : null;

  const optsWrap = h('div', { style: st.enabled ? '' : 'opacity:.55' },
    h('div.field', h('label', 'Fréquence d’analyse automatique'), h('div', 'toutes les', hours, 'heures')),
    h('div.field',
      h('label.switch', bypassBox, h('span.t'), 'Ignorer le délai de prudence en cas de CVE'),
      h('div', { style: 'margin-top:8px;font-size:13px' }, 'Seuil :', sevSel),
      h('p.hint', { style: 'margin:6px 0 0' }, 'Si un conteneur en mode « Auto » possède une faille au-dessus de ce seuil et qu’une nouvelle image est disponible, la mise à jour nocturne est appliquée dès cette nuit sans attendre le délai de prudence.')));
  enBox.addEventListener('change', () => { optsWrap.style.opacity = enBox.checked ? '' : '.55'; });

  const statusBox = h('div#cvestatus');
  const paintStatus = cur => {
    const sum = cur.summary || {};
    if (cur.running) {
      const { done, tot, pctVal } = cvePctMonotonic(cur);
      fill(statusBox, h('div.job-prog', { style: 'margin-top:12px' },
        h('div.upprog-head',
          h('span.faint', `Analyse en cours (${done}/${tot}) : ${cur.current?.imageRef || 'image'}…`),
          h('span.upprog-pct', `${pctVal} %`)),
        progressBar(pctVal)));
      if (scanBtn) { scanBtn.disabled = true; fill(scanBtn, icon('shield'), 'Analyse en cours…'); }
      setTimeout(async () => {
        if (!statusBox.isConnected || S.page !== 'reglages') return;
        try { paintStatus(await api('GET', '/api/cve')); } catch {}
      }, 2500);
    } else {
      cvePctMonotonic(null);
      if (scanBtn) { scanBtn.disabled = false; fill(scanBtn, icon('shield'), 'Analyser toutes les images maintenant'); }
      if (cur.lastRun) {
        fill(statusBox, h('p.faint', { style: 'font-size:12.5px;margin-top:10px' },
          `Dernière analyse ${ago(cur.lastRun)} · ${sum.scanned || 0} image(s) : ${sum.critical || 0} critique(s), ${sum.high || 0} haute(s), ${sum.medium || 0} moyenne(s), ${sum.low || 0} basse(s) (${sum.fixable || 0} avec correctif amont).`));
      } else clear(statusBox);
    }
  };
  paintStatus(st);

  fill(card,
    h('h3', icon('shield'), 'Failles de sécurité (CVE · Trivy)'),
    h('p.muted', { style: 'font-size:13px;margin-bottom:14px' }, 'Analyse vos images Docker une par une (serveur local et agents distants en ligne) via un conteneur éphémère Trivy durci (socket en lecture seule, cache dans le volume dockage-trivy-cache). Les nouvelles CVE critiques ou hautes peuvent aussi déclencher une alerte dans Paramètres › Alertes.'),
    h('form', { onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      await busy(saveBtn, async () => {
        try {
          const val = /^\d+$/.test(String(hours.value).trim()) ? +hours.value : hours.value;
          const next = await api('PUT', '/api/cve/config', {
            enabled: enBox.checked,
            intervalHours: val,
            bypassDelay: bypassBox.checked,
            minSeverity: sevSel.value,
          });
          if (S.overview) S.overview.cve = next;
          toast(next.enabled ? 'Analyse CVE enregistrée' : 'Analyse CVE désactivée', 'ok');
          paintCveSettings(next);
        } catch (x) { err.textContent = x.message; }
      });
    } },
      h('div.field', h('label.switch', enBox, h('span.t'), 'Activer l’analyse des failles CVE')),
      optsWrap,
      err,
      h('div.row', { style: 'flex-wrap:wrap' }, saveBtn, scanBtn)),
    statusBox);
}

function getEligibleOutdatedAgents() {
  const localImg = S.serversSummary?.localAgentImage || S.localAgentImage || null;
  return (S.agents || []).filter(a => {
    const su = a.selfUpdateJob || null;
    const suActive = !!(su && (su.state === 'running' || su.state === 'reconnecting'));
    const outdated = !!(localImg && a.imageId && a.imageId !== localImg.id) || !!a.selfUpdateAvailable;
    return outdated && a.online && !a.readOnly && a.allowSelfUpdate && !suActive;
  });
}

/* Âge de l'image de Dockage et auto-mise à jour en 1 clic via un conteneur helper éphémère. */
function openSelfUpdateModal(rawOpts) {
  const opts = rawOpts && typeof rawOpts === 'object' && !('target' in rawOpts) ? rawOpts : {};
  const chainable = getEligibleOutdatedAgents();
  const defaultChain = chainable.length > 0 && opts.includeAgents !== false;
  let updating = false;
  const close = () => { if (updating) return; box.remove(); document.removeEventListener('keydown', key); };
  const key = e => { if (e.key === 'Escape') close(); };
  const errEl = h('p.error', { hidden: true });
  const pwIn = h('input.input', { type: 'password', autocomplete: 'current-password', required: true, placeholder: 'Mot de passe de Dockage' });
  const codeIn = h('input.input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: 'Code 2FA (ou code de secours)' });
  const codeField = h('div.srvfield', h('label', 'Code de double authentification'), codeIn);
  codeField.hidden = true;
  const chainChk = chainable.length ? h('input', { type: 'checkbox' }) : null;
  if (chainChk) chainChk.checked = defaultChain;
  const titleText = () => (chainChk?.checked
    ? `Mettre à jour Dockage + ${plural(chainable.length, 'agent', 'agents')} ?`
    : 'Mettre à jour Dockage maintenant ?');
  const descText = () => (chainChk?.checked
    ? 'Dockage télécharge la dernière image puis redémarre (retour en arrière automatique en cas d’échec). Dès son retour, les agents sélectionnés seront mis à jour automatiquement.'
    : 'Dockage télécharge la dernière image depuis le registre, puis lance un conteneur éphémère qui le remplace en toute sécurité (retour en arrière automatique en cas d’échec).');
  const titleEl = h('h3', icon('sparkles'), titleText());
  const descEl = h('p.muted', { style: 'font-size:13px;margin:6px 0 14px' }, descText());
  if (chainChk) {
    chainChk.addEventListener('change', () => {
      fill(titleEl, icon('sparkles'), titleText());
      descEl.textContent = descText();
    });
  }
  const chainField = chainChk ? h('div.srvfield', { style: 'margin-top:4px' },
    h('label', { style: 'display:flex;align-items:flex-start;gap:8px;cursor:pointer;font-weight:500' },
      chainChk,
      h('span',
        `Enchaîner avec la mise à jour ${chainable.length > 1 ? `des ${chainable.length} agents éligibles` : 'de l’agent éligible'} après le redémarrage`,
        h('span.faint', { style: 'display:block;font-size:12px;font-weight:400;margin-top:2px' }, chainable.map(a => a.name).join(', '))))) : null;
  const progWrap = h('div.job-prog', { hidden: true });
  const statusEl = h('p.muted', { hidden: true, style: 'font-size:13px;margin:0' });
  const cancelBtn = h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler');
  const submitBtn = h('button.btn.primary', { type: 'submit' }, icon('update'), 'Télécharger et mettre à jour');

  const setStep = (pctVal, msg) => {
    statusEl.textContent = msg;
    statusEl.hidden = false;
    progWrap.hidden = false;
    const existingBar = progWrap.querySelector?.('.pbar');
    if (existingBar) {
      const lbl = progWrap.querySelector?.('.upprog-head .faint');
      const pctEl = progWrap.querySelector?.('.upprog-pct');
      if (lbl) lbl.textContent = msg;
      if (pctEl) pctEl.textContent = `${pctVal} %`;
      updateProgressBar(existingBar, pctVal, pctVal >= 100 ? 'ok' : '');
      return;
    }
    fill(progWrap, h('div.upprog-head', h('span.faint', msg), h('span.upprog-pct', `${pctVal} %`)), progressBar(pctVal, pctVal >= 100 ? 'ok' : ''));
  };

  const waitReload = ({ helperId, bootId, agentCount = 0 } = {}) => {
    let tries = 0;
    const failModal = msg => {
      updating = false;
      cancelBtn.disabled = false;
      pwIn.disabled = false;
      codeIn.disabled = false;
      if (chainChk) chainChk.disabled = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Télécharger et mettre à jour';
      progWrap.hidden = true;
      statusEl.hidden = true;
      errEl.textContent = msg;
      errEl.hidden = false;
    };
    const fetchWithTimeout = (url, opts = {}, ms = 4000) => {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), ms);
      return fetch(url, { ...opts, signal: ac.signal }).finally(() => clearTimeout(timer));
    };
    const finishReload = () => {
      setStep(100, agentCount > 0 ? 'Dockage est à jour ! Rechargement et lancement des agents…' : 'Dockage est à jour ! Rechargement…');
      setTimeout(() => location.reload(), 400);
    };
    const tick = async () => {
      tries++;
      const pctVal = Math.min(96, 80 + tries * 2);
      setStep(pctVal, 'Redémarrage de Dockage… attente du contrôle de santé (/healthz)');
      try {
        const r = await fetchWithTimeout('/healthz', { cache: 'no-store' });
        if (r.ok) {
          const newBoot = r.headers.get('X-Dockage-Boot') || '';
          if (newBoot && (!bootId || newBoot !== bootId)) {
            finishReload();
            return;
          }
          // Même processus encore actif (ou en-tête X-Dockage-Boot filtré par un proxy) :
          // vérifie le statut du helper pour afficher la cause réelle d'un échec ou détecter le redémarrage.
          if (helperId && tries >= 2) {
            try {
              const stRes = await fetchWithTimeout(
                `/api/self-update/status?helper=${encodeURIComponent(helperId)}&passive=1`,
                { credentials: 'same-origin', cache: 'no-store' },
              );
              if (stRes.status === 401 && !newBoot) {
                // Les sessions étant en mémoire, un 401 juste après /healthz 200 indique un nouveau processus Dockage.
                finishReload();
                return;
              }
              if (stRes.ok) {
                const st = await stRes.json().catch(() => ({}));
                if (st.bootId && bootId && st.bootId !== bootId) {
                  finishReload();
                  return;
                }
                if (st.state === 'failed') {
                  return failModal(`Échec de l’auto-mise à jour : ${st.error || 'erreur inconnue'}`);
                }
              }
            } catch {}
          }
        }
      } catch {}
      if (tries < 60) setTimeout(tick, 2000);
      else failModal('Dockage n’a pas basculé vers la nouvelle version dans le délai imparti. Vérifiez le journal Docker du conteneur dockage-self-updater-* (ou rechargez la page si un reverse proxy met en cache l’ancienne IP).');
    };
    setTimeout(tick, 2500);
  };

  const submit = async ev => {
    ev.preventDefault();
    if (updating) return;
    errEl.hidden = true;
    updating = true;
    cancelBtn.disabled = true;
    setStep(8, 'Téléchargement de la nouvelle image depuis le registre…');
    let pullPoll = null;
    await busy(submitBtn, async () => {
      pullPoll = setInterval(async () => {
        try {
          const st = await api('GET', '/api/self-update/status?pull=1&passive=1');
          if (st?.state === 'pulling' && Number.isFinite(st.pct)) {
            setStep(st.pct, st.phase || 'Téléchargement de la nouvelle image…');
          }
        } catch {}
      }, 800);
      try {
        const chainedIds = chainChk?.checked ? chainable.map(a => a.id) : [];
        const body = {
          password: pwIn.value,
          ...(codeField.hidden ? {} : { code: String(codeIn.value || '').trim() }),
          ...(chainedIds.length ? { agentIds: chainedIds } : {}),
        };
        const r = await api('POST', '/api/self-update', body);
        clearInterval(pullPoll); pullPoll = null;
        if (r.upToDate) {
          updating = false;
          cancelBtn.disabled = false;
          close();
          const errs = Array.isArray(r.agentErrors) ? r.agentErrors : [];
          if (r.agentsStarted > 0 && errs.length) {
            toast(`Dockage à jour ; ${plural(r.agentsStarted, 'agent lancé', 'agents lancés')}, ${plural(errs.length, 'échec', 'échecs')} (${errs.map(x => `${x.name} : ${x.error}`).join(' ; ')}).`, 'warn');
            if (typeof refreshAgents === 'function') refreshAgents();
          } else if (r.agentsStarted > 0) {
            toast(`Dockage est déjà à jour ; mise à jour de ${plural(r.agentsStarted, 'agent', 'agents')} lancée.`, 'ok');
            if (typeof refreshAgents === 'function') refreshAgents();
          } else if (errs.length) {
            toast(`Dockage est déjà à jour, mais la mise à jour des agents a échoué : ${errs.map(x => `${x.name} : ${x.error}`).join(' ; ')}`, 'err');
          } else {
            toast('Dockage est déjà sur la dernière version disponible.', 'ok');
          }
          refreshOverview(true);
          paintSelf();
          return;
        }
        pwIn.disabled = true;
        codeIn.disabled = true;
        if (chainChk) chainChk.disabled = true;
        // Coupe le polling en arrière-plan pendant le redémarrage pour éviter les 401 parasites avant location.reload().
        pollActive = false;
        for (const s of S.timers) { if (typeof s === 'function') s(); else clearInterval(s); }
        S.timers = [];
        setStep(78, 'Image prête : remplacement du conteneur par le helper éphémère…');
        waitReload({ helperId: r.helperId, bootId: r.bootId, agentCount: r.agentCount || 0 });
      } catch (er) {
        updating = false;
        cancelBtn.disabled = false;
        if (chainChk) chainChk.disabled = false;
        progWrap.hidden = true;
        statusEl.hidden = true;
        errEl.textContent = er.message;
        errEl.hidden = false;
      } finally {
        if (pullPoll) { clearInterval(pullPoll); pullPoll = null; }
      }
    });
    // busy() réactive le bouton dans son finally : on le verrouille tant que le redémarrage est en cours.
    if (updating) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Mise à jour en cours…';
    }
  };

  const form = h('form', { onsubmit: submit },
    titleEl,
    descEl,
    h('div.srvfield', h('label', 'Mot de passe de Dockage'), pwIn),
    codeField,
    chainField,
    progWrap,
    errEl,
    h('div.acts', cancelBtn, submitBtn));

  const box = h('div.modal', { role: 'dialog', 'aria-modal': 'true' }, h('div.box.glass', form));
  box.addEventListener('click', e => { if (e.target === box) close(); });
  document.addEventListener('keydown', key);
  document.body.append(box);
  pwIn.focus();
  api('GET', '/api/2fa').then(st => { if (st?.enabled && codeField.isConnected) codeField.hidden = false; }).catch(() => {});
}

async function paintSelf() {
  const box = $('#selfinfo'); if (!box) return;
  let s; try { s = await api('GET', '/api/self'); } catch (e) { fill(box, h('p.error', e.message)); return; }
  const built = s.imageAge === null ? '' : s.imageAge === 0 ? 'image construite aujourd’hui' : `image construite il y a ${plural(s.imageAge, 'jour', 'jours')}`;
  const checked = s.checkedAt ? `vérifié ${ago(s.checkedAt)}` : '';
  // Même contrôle que le serveur : un chemin simple, sinon pas de « cd » (rien d'autre ne doit pouvoir être collé).
  const dir = typeof s.dir === 'string' && /^\/[A-Za-z0-9._\/-]{1,300}$/.test(s.dir) ? s.dir : null;
  const selfBtn = h('button.btn.sm.primary', { type: 'button', onclick: openSelfUpdateModal }, icon('update'), 'Mettre à jour Dockage');
  const forceBtn = h('button.btn.sm', { type: 'button', onclick: openSelfUpdateModal }, icon('update'), 'Forcer la mise à jour en 1 clic');
  const checkBtn = h('button.btn.sm.ghost', {
    type: 'button',
    onclick: async e => {
      await busy(e.currentTarget, async () => {
        try {
          await api('POST', '/api/updates/check', {});
          await refreshOverview(true);
          await paintSelf();
        } catch (er) {
          toast(er.message, 'err');
        }
      });
    },
  }, icon('update'), 'Vérifier maintenant');
  const howTo = [
    h('p', dir ? 'À la main sur le NAS :' : 'À la main sur le NAS, dans le dossier de Dockage :'),
    h('pre', `${dir ? `cd ${dir}\n` : ''}docker compose pull\ndocker compose up -d`),
  ];
  fill(box,
    h('p', s.updateAvailable
      ? h('span.chip.update', icon('up'), 'Nouvelle version disponible')
      : h('span.chip' + (s.old ? '.warn' : '.ok'), s.old ? 'À mettre à jour' : [icon('check'), 'À jour']), ' ',
      h('span.muted', { style: 'font-size:13px' }, [built, checked, `Node.js ${s.node}`].filter(Boolean).join(' · '))),
    s.updateAvailable
      ? [h('p', 'Une nouvelle image de Dockage a été publiée sur le registre. Lancez la mise à jour en 1 clic (avec retour en arrière automatique en cas d’échec).'),
          h('div.row', { style: 'margin:10px 0' }, selfBtn),
          h('details.howto', h('summary', 'Mettre à jour à la main (ligne de commande)'), howTo)]
      : s.old
      ? [h('p.error', 'Image de plus de 30 jours : mettez à jour Dockage pour recevoir les derniers correctifs de sécurité.'),
          h('div.row', { style: 'margin:10px 0' }, selfBtn), howTo]
      : [h('p.muted', s.imageAge === null ? 'Rien à faire pour l’instant.'
          : 'Rien à faire. Au-delà de 30 jours, Dockage vous rappellera ici de le mettre à jour (correctifs de sécurité).'),
        h('div.row', { style: 'margin:8px 0' }, checkBtn),
        h('details.howto', h('summary', 'Mettre à jour manuellement ou forcer une mise à jour'),
          h('div.row', { style: 'margin:8px 0 10px' }, forceBtn),
          howTo)]);
}

/* ---------- Double authentification (point 8 de l'audit) ---------- */
async function paint2fa(state) {
  const card = $('#card2fa'); if (!card) return;
  const head = h('h3', icon('lock'), 'Double authentification');
  const show = (...kids) => fill(card, head, ...kids.filter(Boolean));   // append(null) écrirait « null »
  let st = state;
  if (!st) { try { st = await api('GET', '/api/2fa'); } catch (e) { show(h('p.error', e.message)); return; } }

  // Petit formulaire : mot de passe (et code si besoin), puis action.
  const askForm = ({ needCode, label, run, danger }) => {
    const err = h('p.error');
    const pw = h('input.input', { type: 'password', autocomplete: 'current-password' });
    const code = h('input.input.code', { autocomplete: 'one-time-code', inputmode: 'numeric', placeholder: 'code ou code de secours', maxlength: 24 });
    const go = h('button.btn' + (danger ? '.danger' : '.primary'), { type: 'submit' }, label);
    return h('form', { onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      await busy(go, async () => { try { await run(pw.value, code.value); } catch (x) { err.textContent = x.message; } });
    } }, h('div.field', h('label', 'Mot de passe'), pw), needCode ? h('div.field', h('label', 'Code de l’application'), code) : null, err,
      h('div.row', go, h('button.btn.ghost', { type: 'button', onclick: () => paint2fa(st) }, 'Annuler')));
  };

  const showCodes = (codes, title) => {
    const copy = h('button.btn.sm', { type: 'button', onclick: async () => {
      try { await navigator.clipboard.writeText(codes.join('\n')); toast('Codes copiés', 'ok'); } catch { toast('Copie impossible : notez-les à la main', 'err'); }
    } }, 'Copier');
    show(h('p', h('b', title)), h('p.muted', { style: 'font-size:13px' }, 'Chacun permet d’entrer une fois sans le téléphone. Notez-les dans votre gestionnaire de mots de passe : ils ne seront plus affichés.'),
      h('div.rcodes', codes.map(c => h('code.rcode', c))),
      h('div.row', { style: 'margin-top:14px' }, copy, h('button.btn.primary.sm', { type: 'button', onclick: () => paint2fa() }, 'C’est noté')));
  };

  if (!st.enabled) {
    show(h('p', 'En plus du mot de passe, un code à 6 chiffres donné par une application (Google Authenticator, Aegis, 2FAS, Bitwarden…). Une session Dockage donnant la main sur tout le NAS, c’est vivement conseillé.'),
      h('button.btn.primary', { onclick: () => show(h('p', 'Confirmez votre mot de passe pour commencer.'), askForm({ label: 'Continuer', run: async pw => {
        const r = await api('POST', '/api/2fa/start', { password: pw });
        const err = h('p.error');
        const code = h('input.input.code', { autocomplete: 'one-time-code', inputmode: 'numeric', placeholder: '123 456', maxlength: 7 });
        const go = h('button.btn.primary', { type: 'submit' }, 'Activer');
        show(h('p', '1. Scannez ce QR code avec votre application d’authentification :'), qrBox(r.uri),
          h('p.faint', { style: 'font-size:12.5px' }, 'Ou saisissez cette clé à la main : ', h('code.secret', r.secret.match(/.{1,4}/g).join(' '))),
          h('form', { style: 'margin-top:14px', onsubmit: async e => {
            e.preventDefault(); err.textContent = '';
            await busy(go, async () => {
              try { const x = await api('POST', '/api/2fa/enable', { code: code.value }); toast('Double authentification activée. Les autres appareils sont déconnectés.', 'ok'); showCodes(x.recovery, '2. Vos 10 codes de secours'); }
              catch (x) { err.textContent = x.message; }
            });
          } }, h('div.field', h('label', 'Puis entrez le code affiché par l’application'), code), err, h('div.row', go, h('button.btn.ghost', { type: 'button', onclick: () => paint2fa(st) }, 'Annuler'))));
        code.focus?.();
      } })) }, icon('lock'), 'Activer'));
    return;
  }
  show(h('p', h('span.chip.ok', icon('check'), 'Active'), ' ', h('span.muted', { style: 'font-size:13px' }, `${plural(st.recoveryLeft, 'code de secours restant', 'codes de secours restants')}`)),
    st.recoveryLeft < 3 ? h('p.error', { style: 'margin-top:8px' }, 'Il vous reste peu de codes de secours : générez-en de nouveaux.') : null,
    h('div.row', { style: 'margin-top:14px;flex-wrap:wrap' },
      h('button.btn.sm', { onclick: () => show(h('p', 'Les anciens codes de secours ne marcheront plus.'), askForm({ needCode: true, label: 'Générer de nouveaux codes', run: async (pw, code) => {
        const x = await api('POST', '/api/2fa/recovery', { password: pw, code }); showCodes(x.recovery, 'Vos 10 nouveaux codes de secours');
      } })) }, 'Nouveaux codes de secours'),
      h('button.btn.sm.danger', { onclick: () => show(h('p', 'Seul le mot de passe sera alors demandé pour entrer.'), askForm({ needCode: true, danger: true, label: 'Désactiver', run: async (pw, code) => {
        await api('POST', '/api/2fa/disable', { password: pw, code }); toast('Double authentification désactivée', 'info'); paint2fa();
      } })) }, 'Désactiver')),
    h('p.faint', { style: 'font-size:12px;margin-top:14px' }, 'Téléphone perdu et plus de codes de secours : sur le NAS, ', h('code', 'docker exec dockage touch data/sans-2fa'), ', puis connectez-vous avec votre mot de passe.'));
}

// QR code dessiné en SVG (sans HTML interprété) à partir de la bibliothèque qrcode-generator.
function qrBox(text) {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', `-2 -2 ${n + 4} ${n + 4}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  const bg = document.createElementNS(SVGNS, 'rect');
  for (const [k, v] of [['x', -2], ['y', -2], ['width', n + 4], ['height', n + 4], ['fill', '#fff']]) bg.setAttribute(k, v);
  const path = document.createElementNS(SVGNS, 'path');
  path.setAttribute('d', d); path.setAttribute('fill', '#0a0a12');
  svg.append(bg, path);
  return h('div.qr', svg);
}

/* ---------- Sauvegarde chiffrée portable & migration (.dockage-backup) ---------- */
function paintPortableBackup() {
  const card = $('#cardportable'); if (!card) return;
  fill(card,
    h('h3', icon('shield'), 'Sauvegarde chiffrée & migration'),
    h('p.muted', { style: 'font-size:13px' }, 'Exportez vos serveurs distants (clés Ed25519 comprises), conteneurs « Auto », horaires, apparence et alertes dans un fichier .dockage-backup chiffré (AES-256-GCM). Vous pourrez tout réinjecter ici ou dès l’écran de première installation sur un nouveau NAS, sans ré-enrôler vos agents.'),
    h('div.row', { style: 'margin-top:12px;flex-wrap:wrap' },
      h('button.btn.primary.sm', { type: 'button', onclick: () => openBackupExportModal() }, icon('arrow-down'), 'Exporter une sauvegarde chiffrée'),
      h('button.btn.sm', { type: 'button', onclick: () => openBackupImportModal() }, icon('up'), 'Restaurer une archive')),
    h('p.faint', { style: 'font-size:12.5px;margin-top:12px' }, 'Votre mot de passe Dockage, vos sessions et votre 2FA ne sont jamais exportés. Une sauvegarde locale automatique est créée avant toute restauration.'));
}

function openBackupExportModal() {
  const errEl = h('p.error'); errEl.hidden = true;
  const passIn = h('input.input', { type: 'password', autocomplete: 'new-password', placeholder: '10 caractères minimum (choisissez-en une)' });
  const pass2In = h('input.input', { type: 'password', autocomplete: 'new-password', placeholder: 'Retapez la même phrase de passe' });
  const pwIn = h('input.input', { type: 'password', autocomplete: 'current-password', placeholder: 'Votre mot de passe actuel de connexion à Dockage' });
  const codeIn = h('input.input.code', { autocomplete: 'one-time-code', inputmode: 'numeric', placeholder: '123 456', maxlength: 24 });
  const codeField = h('div.field', h('label', 'Code 2FA (ou code de secours)'), codeIn);
  codeField.hidden = true;
  const submitBtn = h('button.btn.primary', { type: 'submit' }, icon('arrow-down'), 'Télécharger la sauvegarde');

  const close = () => { m.remove(); document.removeEventListener('keydown', key); };
  const key = e => { if (e.key === 'Escape') close(); };
  const form = h('form', { onsubmit: async e => {
    e.preventDefault(); errEl.hidden = true;
    const p1 = String(passIn.value || '');
    const p2 = String(pass2In.value || '');
    const pw = String(pwIn.value || '');
    if (p1.length < 10) { errEl.textContent = 'La phrase de passe doit contenir au moins 10 caractères'; errEl.hidden = false; return; }
    if (p1 !== p2) { errEl.textContent = 'Les deux saisies de la phrase de passe sont différentes'; errEl.hidden = false; return; }
    if (!pw) { errEl.textContent = 'Saisissez votre mot de passe Dockage'; errEl.hidden = false; return; }
    await busy(submitBtn, async () => {
      try {
        const payload = { password: pw, passphrase: p1 };
        if (!codeField.hidden) payload.code = String(codeIn.value || '').trim();
        const res = await api('POST', '/api/backups/export', payload);
        downloadTextFile(res.filename, res.bundle);
        close();
        toast(`Sauvegarde téléchargée (${res.filename})`, 'ok', 6500);
      } catch (x) {
        errEl.textContent = x.message; errEl.hidden = false;
      }
    });
  } },
    h('div.bksec',
      h('div.bksec-title', '1. Phrase de passe de protection du fichier'),
      h('p.hint', { style: 'margin:0 0 10px' }, 'Choisissez une phrase de passe dédiée pour chiffrer ce fichier .dockage-backup (saisie deux fois pour éviter toute faute de frappe). Notez-la dans votre gestionnaire de mots de passe : elle sera indispensable pour restaurer l’archive.'),
      h('div.field', h('label', 'Phrase de passe'), passIn),
      h('div.field', h('label', 'Répéter la phrase de passe'), pass2In)),
    h('div.bksec',
      h('div.bksec-title', '2. Confirmation de votre compte Dockage'),
      h('p.hint', { style: 'margin:0 0 10px' }, 'Votre mot de passe habituel pour autoriser l’export de vos réglages et jetons d’alertes.'),
      h('div.field', h('label', 'Mot de passe de connexion à Dockage'), pwIn),
      codeField),
    errEl,
    h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler'), submitBtn));

  const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) close(); } },
    h('div.box.glass.wide',
      h('h3', icon('shield'), ' Exporter une sauvegarde chiffrée'),
      h('p.muted', { style: 'font-size:13px' }, 'Le fichier .dockage-backup contient vos serveurs distants (clés Ed25519), conteneurs Auto, horaires, apparence et alertes, chiffrés en AES-256-GCM.'),
      form));
  document.body.append(m);
  document.addEventListener('keydown', key);
  passIn.focus?.();
  api('GET', '/api/2fa').then(st => { if (st?.enabled && m.isConnected) codeField.hidden = false; }).catch(() => {});
}

function openBackupImportModal() {
  let rawBundle = '';
  let verifiedPass = '';
  let preview = null;
  let has2fa = false;

  const errEl = h('p.error'); errEl.hidden = true;
  const fileIn = h('input.input.bkfile', { type: 'file', accept: '.dockage-backup,.json,application/json' });
  const passIn = h('input.input', { type: 'password', autocomplete: 'off', placeholder: 'Phrase de passe choisie lors de l’export du fichier' });
  const analyzeBtn = h('button.btn.primary.sm', { type: 'button' }, icon('search'), 'Analyser l’archive');
  const step2 = h('div.bkstep2');
  step2.hidden = true;

  const close = () => { m.remove(); document.removeEventListener('keydown', key); };
  const key = e => { if (e.key === 'Escape') close(); };

  const resetStep2 = () => { preview = null; verifiedPass = ''; step2.hidden = true; clear(step2); };
  fileIn.addEventListener('change', async () => {
    errEl.hidden = true; resetStep2();
    const f = fileIn.files?.[0];
    if (!f) { rawBundle = ''; return; }
    try { rawBundle = await readFileAsText(f); }
    catch (x) { rawBundle = ''; errEl.textContent = x.message; errEl.hidden = false; }
  });
  passIn.addEventListener('input', () => { if (preview) resetStep2(); });

  const renderStep2 = summary => {
    preview = backupPreviewBox(summary);
    const err2 = h('p.error'); err2.hidden = true;
    const pwIn = h('input.input', { type: 'password', autocomplete: 'current-password', placeholder: 'Votre mot de passe Dockage' });
    const codeIn = h('input.input.code', { autocomplete: 'one-time-code', inputmode: 'numeric', placeholder: '123 456', maxlength: 24 });
    const codeField = h('div.field', h('label', 'Code 2FA (ou code de secours)'), codeIn);
    codeField.hidden = !has2fa;
    const applyBtn = h('button.btn.primary', { type: 'submit' }, icon('up'), 'Restaurer les éléments cochés');
    const form2 = h('form', { onsubmit: async e => {
      e.preventDefault(); err2.hidden = true;
      const pw = String(pwIn.value || '');
      if (!pw) { err2.textContent = 'Saisissez votre mot de passe Dockage'; err2.hidden = false; return; }
      const sel = preview.getSelection();
      if (!Object.values(sel).some(Boolean)) { err2.textContent = 'Cochez au moins une section à restaurer'; err2.hidden = false; return; }
      await busy(applyBtn, async () => {
        try {
          const payload = { bundle: rawBundle, passphrase: verifiedPass, select: sel, password: pw };
          if (!codeField.hidden) payload.code = String(codeIn.value || '').trim();
          const res = await api('POST', '/api/backups/import', payload);
          close();
          toast(`Restauration terminée : ${(res.restored || []).join(', ') || 'ok'}`, 'ok', 6500);
          for (const w of (res.warnings || [])) toast(w, 'err', 9500);
          loadUi();
          refreshAgents?.(false);
          refreshOverview?.(false);
          paintBackups();
        } catch (x) {
          err2.textContent = x.message; err2.hidden = false;
        }
      });
    } },
      preview.el,
      h('p.hint', { style: 'margin-top:10px' }, 'Les serveurs distants restaurés se reconnecteront automatiquement avec leur clé Ed25519. Une copie de sécurité locale est créée avant d’appliquer l’archive.'),
      h('div.field', h('label', 'Votre mot de passe de connexion à Dockage'), pwIn),
      codeField,
      err2,
      h('div.acts', h('button.btn.ghost', { type: 'button', onclick: close }, 'Annuler'), applyBtn));
    fill(step2, form2);
    step2.hidden = false;
    pwIn.focus?.();
  };

  analyzeBtn.addEventListener('click', async () => {
    errEl.hidden = true;
    const p = String(passIn.value || '');
    if (!rawBundle && fileIn.files?.[0]) {
      try { rawBundle = await readFileAsText(fileIn.files[0]); } catch {}
    }
    if (!rawBundle) { errEl.textContent = 'Sélectionnez un fichier .dockage-backup'; errEl.hidden = false; return; }
    if (!p) { errEl.textContent = 'Saisissez la phrase de passe de la sauvegarde'; errEl.hidden = false; return; }
    await busy(analyzeBtn, async () => {
      try {
        const res = await api('POST', '/api/backups/preview', { bundle: rawBundle, passphrase: p });
        verifiedPass = p;
        renderStep2(res.summary);
      } catch (x) {
        resetStep2();
        errEl.textContent = x.message; errEl.hidden = false;
      }
    });
  });

  const m = h('div.modal', { role: 'dialog', 'aria-modal': 'true', onclick: e => { if (e.target === m) close(); } },
    h('div.box.glass.wide',
      h('h3', icon('up'), ' Restaurer une archive chiffrée'),
      h('p.muted', { style: 'font-size:13px' }, 'Choisissez votre fichier .dockage-backup puis saisissez sa phrase de passe pour voir son contenu avant de restaurer.'),
      h('div.field', h('label', 'Fichier de sauvegarde (.dockage-backup)'), fileIn),
      h('div.field', h('label', 'Phrase de passe'), passIn),
      h('div.row', { style: 'margin-top:8px;flex-wrap:wrap' }, analyzeBtn, h('button.btn.ghost.sm', { type: 'button', onclick: close }, 'Fermer')),
      errEl,
      step2));
  document.body.append(m);
  document.addEventListener('keydown', key);
  api('GET', '/api/2fa').then(st => { has2fa = !!st?.enabled; }).catch(() => {});
}

/* ---------- Sauvegardes des réglages de Dockage (voir src/backup.js) ---------- */
const BACKUP_NAME = /^\d{4}-\d\d-\d\d_\d\dh\d\d(?:-\d+)?-(nouvelle-version|quotidienne|manuelle)$/;
const BACKUP_KIND = { 'nouvelle-version': 'avant une nouvelle version', quotidienne: 'quotidienne', manuelle: 'faite à la main' };
async function paintBackups() {
  const card = $('#cardbackups'); if (!card) return;
  const head = h('h3', icon('layers'), 'Sauvegardes des réglages');
  let r, self;
  try { [r, self] = await Promise.all([api('GET', '/api/backups'), api('GET', '/api/self').catch(() => ({}))]); }
  catch (e) { fill(card, head, h('p.error', e.message)); return; }
  // Seulement des noms reconnus (ils finissent dans une commande à copier-coller) ; dossier : même contrôle que Version.
  const list = (r.list || []).filter(b => BACKUP_NAME.test(b.name));
  const dir = typeof self.dir === 'string' && /^\/[A-Za-z0-9._\/-]{1,300}$/.test(self.dir) ? self.dir : null;
  const how = h('div.bkhow');
  const restore = b => fill(how,
    h('p', h('b', `Remettre la sauvegarde du ${dateTime(b.at)}`), ' : ', dir ? 'sur le NAS, copiez-collez ces lignes :' : 'sur le NAS, dans le dossier de Dockage (celui qui contient son docker-compose.yml), lancez :'),
    h('pre', `${dir ? `cd ${dir}\n` : ''}docker compose stop\ncp -a data/db.json data/db.json.avant-restauration\ncp -a data/sauvegardes/${b.name}/db.json data/db.json\ndocker compose start`),
    h('p.faint', { style: 'font-size:12.5px' }, 'Compte, mot de passe, double authentification, appareils, alertes, horaires et conteneurs « Auto » redeviennent ceux de cette date (le journal d’activité, lui, est gardé). Les réglages actuels sont d’abord mis de côté dans data/db.json.avant-restauration.'));
  const go = h('button.btn.sm', { onclick: async e => {
    await busy(e.currentTarget, async () => {
      try { const x = await api('POST', '/api/backups', {}); toast(x.made ? 'Réglages sauvegardés' : 'Rien de changé depuis la dernière sauvegarde', 'ok'); paintBackups(); }
      catch (x) { toast(x.message, 'err'); }
    });
  } }, 'Sauvegarder maintenant');
  fill(card, head,
    h('p.muted', { style: 'font-size:13px' }, 'Dockage copie ses réglages tout seul : avant chaque nouvelle version, et une fois par jour s’ils ont changé. Les 7 dernières copies sont gardées, dans data/sauvegardes/ (lisibles par Dockage seul, jamais téléchargeables d’ici).'),
    list.length ? h('div.bklist', list.map(b => h('div.bkrow',
      h('div', h('b', dateTime(b.at)), h('span.faint', ` · ${BACKUP_KIND[b.kind]}`)),
      h('button.btn.ghost.sm', { onclick: () => restore(b) }, 'Remettre')))) : h('p.faint', 'Pas encore de sauvegarde.'),
    how,
    h('div.row', { style: 'margin-top:12px' }, go),
    h('p.faint', { style: 'font-size:12.5px;margin-top:12px' }, 'Le fichier .env n’est pas sauvegardé ici (Dockage ne le voit pas) : gardez une copie de votre SECRET_KEY, par exemple dans votre gestionnaire de mots de passe. Sans elle, le jeton Gotify et le mot de passe e-mail sauvegardés sont illisibles.'));
}

/* ---------- Apparence : personnalisation complète (socle unifié Dockage / CometSSH / Cloud) ---------- */
const WP_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const WP_MAX = 10 * 1024 * 1024;

function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const rd = new FileReader();
    rd.onload = () => resolve(String(rd.result || '').replace(/^data:[^,]*,/, ''));
    rd.onerror = () => reject(new Error('Image illisible'));
    rd.readAsDataURL(file);
  });
}

let LOOK_SUBTAB = 'interface';

function settingsLook(body) {
  const seg = h('div.seg', { style: 'margin-bottom:14px' },
    h('button' + (LOOK_SUBTAB === 'interface' ? '.on' : ''), {
      type: 'button',
      onclick: () => { LOOK_SUBTAB = 'interface'; renderLookSubtab(); },
    }, 'Interface'),
    h('button' + (LOOK_SUBTAB === 'login' ? '.on' : ''), {
      type: 'button',
      onclick: () => { LOOK_SUBTAB = 'login'; renderLookSubtab(); },
    }, 'Page de connexion'));
  const wrap = h('div#lookwrap');
  body.append(seg, wrap);

  function renderLookSubtab() {
    for (const [i, b] of Array.from(seg.children).entries()) {
      b.classList.toggle('on', (i === 0 && LOOK_SUBTAB === 'interface') || (i === 1 && LOOK_SUBTAB === 'login'));
    }
    if (LOOK_SUBTAB === 'interface') {
      fill(wrap,
        h('div.card.glass#cardlook'),
        h('div.card.glass#cardbg'),
        h('div.card.glass#cardprogress'));
    } else {
      fill(wrap, h('div.card.glass#cardlogin'));
    }
    paintLook();
  }
  renderLookSubtab();
}

function paintLook() {
  const card = $('#cardlook');
  // Appliqué aussitôt ; en cas de refus du serveur, retour à l'apparence d'avant.
  const save = async change => {
    const before = { ...UI.now };
    applyUi({ ...UI.now, ...change }); paintLook();
    try { applyUi(await api('PUT', '/api/ui', change)); }
    catch (e) { applyUi(before); toast(e.message, 'err'); }
    paintLook();
  };
  if (!card) {
    paintLogin(save);
    return;
  }
  const MODES = [['dark', 'Sombre'], ['light', 'Clair'], ['auto', 'Automatique']];
  const resetBtn = h('button.btn.ghost.sm', {
    type: 'button',
    onclick: () => save({
      theme: 'auto', mode: 'dark', bg: 'graphite', surface: 'default', bgPreset: 'none',
      itemColor: 'accent', density: 'comfortable', defaultView: 'tableau',
      glass: null, anim: 'aucune', uiGlow: true, wpDim: 35, wpBlur: 4, progress: 'aucun', antiCoilWhine: false,
      loginAnim: 'meme', loginTheme: 'meme', loginBgPreset: 'meme', loginGlow: true, loginGlass: null,
      loginWpDim: 35, loginWpBlur: 4,
    }),
  }, icon('restart'), 'Réinitialiser');
  const curStart = startPage();
  const startSel = h('select.input', {
    'aria-label': 'Page ouverte à la connexion',
    onchange: async e => {
      const key = e.target.value;
      if (S.overview) S.overview.startPage = key;
      try { localStorage.setItem('dockage.startPage', key); } catch {}
      try {
        const r = await api('PUT', '/api/prefs', { startPage: key });
        if (S.overview) S.overview.startPage = r.startPage;
        toast('Page d’accueil enregistrée', 'ok');
      } catch (err) { toast(err.message, 'err'); }
    },
  }, START_PAGE_OPTS.map(([k, name]) => h('option', { value: k }, name)));
  startSel.value = curStart;
  const viewSel = h('select.input', {
    'aria-label': 'Vue par défaut des conteneurs',
    onchange: e => {
      const v = e.target.value;
      if (typeof setView === 'function') setView(v);
      save({ defaultView: v });
    },
  }, UI_VIEWS.map(([k, name]) => h('option', { value: k }, name)));
  viewSel.value = UI.now.defaultView || 'tableau';

  const acw = !!UI.now.antiCoilWhine;
  const acwIn = h('input', {
    type: 'checkbox',
    'aria-label': 'Mode anti coil whine',
    onchange: e => {
      if (e.target.checked) {
        save({
          antiCoilWhine: true,
          anim: UI_SILENT_ANIMS.includes(UI.now.anim) ? UI.now.anim : 'aucune',
          loginAnim: (UI.now.loginAnim === 'meme' || UI_SILENT_ANIMS.includes(UI.now.loginAnim)) ? UI.now.loginAnim : 'meme',
          progress: 'aucun',
        });
      } else {
        save({ antiCoilWhine: false });
      }
    },
  });
  acwIn.checked = acw;

  const effLight = document.documentElement.dataset.mode === 'light';
  const curBg = UI_BGS.find(b => b[0] === UI.now.bg) || UI_BGS[0];
  const autoAcc = effLight ? curBg[8] : curBg[5];
  const isAutoAcc = !UI.now.theme || UI.now.theme === 'auto';

  fill(card,
    h('div.row', { style: 'justify-content:space-between;flex-wrap:wrap;margin-bottom:6px' },
      h('h3', { style: 'margin:0' }, icon('layers'), 'Thème visuel'),
      resetBtn),
    h('div.acw-box' + (acw ? '.on' : ''),
      h('div',
        h('b', 'Mode anti coil whine (silencieux GPU)'),
        h('span.faint', 'Coupe les animations, scènes canvas, flous et transitions GPU, et masque les options bruyantes pour éviter tout grésillement dans les enceintes.')),
      h('label.switch', acwIn, h('span.t'))),
    h('p.muted', { style: 'font-size:13px' }, '11 thèmes complets adaptés aux modes Sombre et Clair, chacun avec sa palette et sa couleur d’accent signature.'),
    h('div.animopts', UI_BGS.map(([key, name, text, dBg, dCard, dAcc, lBg, lCard, lAcc]) => {
      const pBg = effLight ? lBg : dBg, pCard = effLight ? lCard : dCard, pAcc = effLight ? lAcc : dAcc;
      return h('button.bgopt' + (UI.now.bg === key ? '.on' : ''), { type: 'button', 'aria-pressed': String(UI.now.bg === key), onclick: () => save({ bg: key, theme: 'auto' }) },
        h('div.bgopt-bar', { style: `background:${pBg}` },
          h('span.bgopt-card', { style: `background:${pCard}` }),
          h('span.bgopt-dot', { style: `background:${pAcc}` })),
        h('b', name), h('span', text));
    })),
    h('h3', { style: 'margin-top:22px' }, icon('sparkles'), 'Couleur d’accent'),
    h('p.muted', { style: 'font-size:13px' }, 'Les couleurs de l’interface : boutons, jauges, courbes. Le vert, l’orange et le rouge des alertes gardent leur sens.'),
    h('div.swatches',
      h('button.swatch' + (isAutoAcc ? '.on' : ''), { type: 'button', 'aria-pressed': String(isAutoAcc), onclick: () => save({ theme: 'auto' }) },
        h('span.swatch-dot', { style: `background:${autoAcc}` }), 'Du thème (auto)'),
      ...UI_THEMES.filter(([key]) => key !== 'auto').map(([key, name, v, c]) => h('button.swatch' + (UI.now.theme === key ? '.on' : ''), { type: 'button', 'aria-pressed': String(UI.now.theme === key), onclick: () => save({ theme: key }) },
        h('span.swatch-dot', { style: `background:linear-gradient(135deg,${v},${c})` }), name))),
    h('p.faint', { style: 'font-size:12px;margin-top:6px' },
      isAutoAcc
        ? `Utilise automatiquement la couleur signature du thème ${curBg[1]}.`
        : `Surcharge personnalisée active — l’ambiance lumineuse de fond du thème ${curBg[1]} reste préservée.`),
    h('h3', { style: 'margin-top:22px' }, icon('box'), 'Couleur des icônes & badges'),
    h('p.muted', { style: 'font-size:13px' }, 'Couleur appliquée aux icônes, pastilles de conteneurs et en-têtes de groupes.'),
    h('div.swatches', UI_ITEM_COLORS.map(([key, name, col]) => h('button.swatch' + (UI.now.itemColor === key ? '.on' : ''), { type: 'button', 'aria-pressed': String(UI.now.itemColor === key), onclick: () => save({ itemColor: key }) },
      h('span.swatch-dot', { style: `background:${col}` }), name))),
    h('div',
      h('h3', { style: 'margin-top:22px' }, icon('moon'), 'Clair ou sombre'),
      h('div.seg.modes', { role: 'radiogroup', 'aria-label': 'Mode' }, MODES.map(([key, name]) => h('button' + (UI.now.mode === key ? '.on' : ''), { type: 'button', role: 'radio', 'aria-checked': String(UI.now.mode === key), onclick: () => save({ mode: key }) }, name)))),
    h('div',
      h('h3', { style: 'margin-top:22px' }, icon('rows'), 'Densité'),
      h('div.seg.modes', { role: 'radiogroup', 'aria-label': 'Densité' }, UI_DENSITIES.map(([key, name]) => h('button' + (UI.now.density === key ? '.on' : ''), { type: 'button', role: 'radio', 'aria-checked': String(UI.now.density === key), onclick: () => save({ density: key }) }, name)))),
    h('div.look-split', { style: 'margin-top:16px' },
      h('div.field', h('label', 'Vue par défaut'), viewSel),
      h('div.field', h('label', 'Page à l’ouverture'), startSel)),
    h('p.faint', { style: 'font-size:12.5px;margin-top:10px' }, 'Automatique suit votre appareil. Tous ces réglages sont synchronisés sur l’ensemble de vos appareils.'));
  paintBackground(save);
  paintProgress(save);
  paintLogin(save);
}

// Effet de la barre de progression des mises à jour + aperçu interactif en direct.
let progDemoTimers = [];
function stopProgDemo() { for (const t of progDemoTimers) clearTimeout(t); progDemoTimers = []; }
function paintProgress(save) {
  const card = $('#cardprogress'); if (!card) return;
  stopProgDemo();
  if (UI.now.antiCoilWhine) {
    fill(card,
      h('h3', icon('update'), 'Barre de progression'),
      h('p.muted', { style: 'font-size:13px' }, 'Mode anti coil whine actif : les effets animés sont désactivés et masqués. La barre reste sobre et statique.'),
      h('div.progprev', progressBar(68, 'lg', 'aucun')));
    return;
  }
  const phaseEl = h('span.faint', 'Aperçu en direct · Téléchargement de l’image…');
  const pctEl = h('span.upprog-pct', '64 %');
  const barWrap = h('div', progressBar(64, 'lg', UI.now.progress));
  const simBtn = h('button.btn.sm', {
    type: 'button',
    onclick: () => {
      stopProgDemo();
      const steps = [
        [0, 12, 'Inspection du conteneur…', 'lg'],
        [450, 38, 'Téléchargement de l’image…', 'lg'],
        [1100, 66, 'Extraction de l’image…', 'lg'],
        [1800, 86, 'Démarrage du nouveau conteneur…', 'lg'],
        [2500, 96, 'Vérification de santé…', 'lg'],
        [3200, 100, 'Mise à jour terminée !', 'lg ok'],
        [4700, 64, 'Aperçu en direct · Téléchargement de l’image…', 'lg'],
      ];
      for (const [delay, v, txt, cls] of steps) {
        progDemoTimers.push(setTimeout(() => {
          if (!card.isConnected) return;
          phaseEl.textContent = txt;
          pctEl.textContent = `${v} %`;
          fill(barWrap, progressBar(v, cls, v < 100 ? UI.now.progress : null));
        }, delay));
      }
    },
  }, icon('play'), 'Simuler');

  fill(card,
    h('h3', icon('update'), 'Barre de progression'),
    h('p.muted', { style: 'font-size:13px' }, 'Animation affichée dans la fenêtre de suivi pendant vos mises à jour. Chaque carte ci-dessous montre un aperçu en direct.'),
    h('div.progprev',
      h('div.upprog-head', phaseEl, h('div.row', { style: 'gap:10px' }, pctEl, simBtn)),
      barWrap),
    h('div.animopts', UI_PROGRESS.map(([key, name, text]) =>
      h('button.progopt' + (UI.now.progress === key ? '.on' : ''), {
        type: 'button',
        'aria-pressed': String(UI.now.progress === key),
        onclick: () => save({ progress: key }),
      },
        h('b', name),
        h('span', text),
        progressBar(68, '', key)))));
}

// Bloc réutilisable d'import / suppression / assombrissement / flou pour un fond d'écran (app ou connexion).
function buildWallpaperControls({ slot, has, version, dim, blur, dimKey, blurKey, save, onPreviewChange }) {
  const endpoint = slot === 'login' ? '/api/ui/login-wallpaper' : '/api/ui/wallpaper';
  const msg = h('p.error', { style: 'margin:4px 0 0;font-size:12.5px' });
  const picker = h('input', { type: 'file', accept: WP_TYPES.join(','), hidden: true });
  const uploadBtn = h('button.btn.sm', { type: 'button', onclick: () => picker.click() }, icon('up'), has ? 'Changer l’image…' : 'Importer une image…');
  const removeBtn = has ? h('button.btn.ghost.sm', {
    type: 'button',
    onclick: async e => {
      await busy(e.currentTarget, async () => {
        try {
          applyUi(await api('DELETE', endpoint));
          toast('Fond d’écran supprimé', 'ok');
          paintLook();
        } catch (x) { msg.textContent = x.message; }
      });
    },
  }, icon('x'), 'Supprimer') : null;

  picker.addEventListener('change', async () => {
    const f = picker.files?.[0];
    picker.value = '';
    if (!f) return;
    msg.textContent = '';
    if (f.type && !WP_TYPES.includes(f.type)) { msg.textContent = 'Format non pris en charge : choisissez une image JPEG, PNG ou WebP.'; return; }
    if (f.size > WP_MAX) { msg.textContent = 'Image trop lourde : 10 Mo au plus.'; return; }
    await busy(uploadBtn, async () => {
      try {
        const data = await readFileBase64(f);
        applyUi(await api('PUT', endpoint, { data }));
        toast('Fond d’écran enregistré', 'ok');
        paintLook();
      } catch (x) { msg.textContent = x.message; }
    });
  });

  const dimVal = h('span.glassval', `${dim} %`);
  const dimRange = h('input', {
    type: 'range', min: 0, max: 80, step: 5, 'aria-label': 'Assombrissement du fond d’écran',
    oninput: e => {
      const v = +e.target.value;
      dimVal.textContent = `${v} %`;
      applyUi({ ...UI.now, [dimKey]: v });
      onPreviewChange?.();
    },
    onchange: e => save({ [dimKey]: +e.target.value }),
  });
  dimRange.value = String(dim);

  const blurVal = h('span.glassval', blur ? `${blur} px` : 'Net');
  const blurRange = h('input', {
    type: 'range', min: 0, max: 24, step: 1, 'aria-label': 'Flou du fond d’écran',
    oninput: e => {
      const v = +e.target.value;
      blurVal.textContent = v ? `${v} px` : 'Net';
      applyUi({ ...UI.now, [blurKey]: v });
      onPreviewChange?.();
    },
    onchange: e => save({ [blurKey]: +e.target.value }),
  });
  blurRange.value = String(blur);

  const acw = !!UI.now.antiCoilWhine;
  const effBlur = acw ? 0 : blur;
  const prev = h('div.wp-prev',
    has ? h('div.wp-prev-img', { style: `background-image:url("${wpUrl(slot, version)}");filter:${effBlur ? `blur(${Math.min(effBlur, 8) / 2}px)` : 'none'}` }) : null,
    has ? h('div.wp-prev-dim', { style: `opacity:${dim / 100}` }) : null,
    !has ? h('span.faint', 'Aucune image') : null);

  return h('div.wp-set',
    prev,
    h('div.wp-side',
      h('div.row', { style: 'flex-wrap:wrap' }, uploadBtn, removeBtn),
      h('span.faint', { style: 'font-size:12px' }, 'JPEG, PNG ou WebP · 10 Mo max · synchronisé sur tous vos appareils.'),
      msg,
      has ? h('div.wp-ranges',
        h('div.glassrow', h('span.faint', 'Assombrir'), dimRange, dimVal),
        !acw ? h('div.glassrow', h('span.faint', 'Flou'), blurRange, blurVal) : null) : null,
      picker));
}

// Identité (nom + sous-titre) et page de connexion avec aperçu miniature en direct.
function paintLogin(save) {
  const card = $('#cardlogin'); if (!card) return;
  const light = document.documentElement?.dataset?.mode === 'light';
  const effectiveGlass = UI.now.loginGlass ?? UI.now.glass ?? (light ? 82 : 88);

  // Aperçu miniature en direct de l'écran de connexion
  const previewWrap = h('div.login-prev');
  const paintPreview = (draftName = UI.now.appName, draftSub = UI.now.subtitle, draftGlass = effectiveGlass) => {
    const tKey = UI.now.loginTheme === 'meme' ? UI.now.theme : UI.now.loginTheme;
    const tInfo = UI_THEMES.find(x => x[0] === tKey) || UI_THEMES[0];
    const hasWp = UI.now.hasLoginWallpaper;
    const blur = UI.now.antiCoilWhine ? 0 : UI.now.loginWpBlur;
    const dim = UI.now.loginWpDim;
    const showGlow = UI.now.loginGlow;
    const effPreset = UI.now.loginBgPreset === 'meme' ? UI.now.bgPreset : UI.now.loginBgPreset;
    const presetInfo = UI_BG_PRESETS.find(x => x[0] === effPreset);
    fill(previewWrap,
      hasWp ? h('div.lp-wp', { style: `background-image:url("${wpUrl('login', UI.now.loginWallpaperV)}");filter:${blur ? `blur(${Math.min(blur, 12) / 2}px)` : 'none'}` }) : null,
      hasWp ? h('div.lp-dim', { style: `opacity:${dim / 100}` }) : null,
      !hasWp && presetInfo && presetInfo[0] !== 'none'
        ? h('div.lp-aura', { style: `background-image:${presetInfo[2]};${presetInfo[3] ? `background-size:${presetInfo[3]};` : ''}` })
        : (!hasWp ? h('div.lp-aura', { style: `background:radial-gradient(60% 70% at 25% 15%,${tInfo[2]}44,transparent 70%),radial-gradient(50% 60% at 85% 80%,${tInfo[3]}33,transparent 70%)` }) : null),
      h('div.lp-card' + (showGlow ? '.glow' : ''), {
        style: `--lp-a:${draftGlass / 100};--lp-v:${tInfo[2]};--lp-c:${tInfo[3]}`,
      },
        h('div.lp-logo', { style: `background:linear-gradient(135deg,${tInfo[2]},${tInfo[3]})` }),
        h('b.lp-title', draftName || 'Dockage'),
        h('span.lp-sub', draftSub || 'Vos conteneurs, à jour, sans effort.'),
        h('div.lp-field'),
        h('div.lp-field'),
        h('div.lp-btn', { style: `background:${tInfo[2]}33;border-color:${tInfo[2]}88` }, 'Se connecter')),
      h('span.lp-badge', 'Aperçu connexion'));
  };
  paintPreview();

  const nameIn = h('input.input', { maxlength: 48, placeholder: 'Dockage' });
  nameIn.value = UI.now.appName || '';
  const subIn = h('input.input', { maxlength: 64, placeholder: 'Vos conteneurs, à jour, sans effort.' });
  subIn.value = UI.now.subtitle || '';
  nameIn.oninput = () => paintPreview(nameIn.value.trim(), subIn.value.trim());
  subIn.oninput = () => paintPreview(nameIn.value.trim(), subIn.value.trim());

  const brandBtn = h('button.btn.sm.primary', { type: 'submit' }, 'Enregistrer l’identité');
  const brandForm = h('form.brand-form', {
    onsubmit: async e => {
      e.preventDefault();
      await busy(brandBtn, () => save({ appName: nameIn.value.trim(), subtitle: subIn.value.trim() }));
      toast('Identité enregistrée', 'ok');
    },
  },
    h('div.look-split',
      h('div.field', h('label', 'Nom de l’application'), nameIn),
      h('div.field', h('label', 'Sous-titre'), subIn)),
    h('div.row', brandBtn));

  const shown = h('span.glassval', `${effectiveGlass} %`);
  const range = h('input', {
    type: 'range', min: 0, max: 100, step: 5, 'aria-label': 'Opacité de la fenêtre de connexion',
    oninput: e => {
      const v = +e.target.value;
      shown.textContent = `${v} %`;
      applyUi({ ...UI.now, loginGlass: v });
      paintPreview(nameIn.value.trim(), subIn.value.trim(), v);
    },
    onchange: e => save({ loginGlass: +e.target.value }),
  });
  range.value = String(effectiveGlass);

  const glow = h('input', { type: 'checkbox', 'aria-label': 'Halos de lumière sur la page de connexion', onchange: e => save({ loginGlow: e.target.checked }) });
  glow.checked = UI.now.loginGlow;

  const acw = !!UI.now.antiCoilWhine;
  const themeOpts = [['meme', 'Comme l’application', '#8b7bff', '#2fd4f0'], ...UI_THEMES];
  const animOpts = [['meme', 'Comme l’application', 'La même animation que dans l’application.'], ...(acw ? UI_ANIMS.filter(([k]) => UI_SILENT_ANIMS.includes(k)) : UI_ANIMS)];
  const loginPresetOpts = [['meme', 'Comme l’application', 'radial-gradient(circle at 25% 25%,rgba(var(--v-rgb),.32),transparent 65%)', ''], ...UI_BG_PRESETS];

  fill(card,
    h('h3', icon('lock'), 'Identité & page de connexion'),
    h('p.muted', { style: 'font-size:13px' }, 'Nom affiché dans la barre latérale et écran de connexion : aperçu en direct, fond, animation, accent et halos.'),
    previewWrap,
    brandForm,
    h('h3', { style: 'margin-top:20px' }, icon('sparkles'), 'Accent de la page de connexion'),
    h('div.swatches', themeOpts.map(([key, name, v, c]) => h('button.swatch' + (UI.now.loginTheme === key ? '.on' : ''), {
      type: 'button',
      'aria-pressed': String(UI.now.loginTheme === key),
      onclick: () => save({ loginTheme: key }),
    },
      key === 'meme' ? icon('sparkles') : h('span.swatch-dot', { style: `background:linear-gradient(135deg,${v},${c})` }),
      name))),
    h('h3', { style: 'margin-top:20px' }, icon('layers'), 'Fond prédéfini de la page de connexion'),
    h('div.bgpreset-grid', loginPresetOpts.map(([key, name, prev, size]) => h('button.bgpreset-opt' + (UI.now.loginBgPreset === key ? '.on' : ''), {
      type: 'button',
      'aria-pressed': String(UI.now.loginBgPreset === key),
      onclick: () => save({ loginBgPreset: key }),
    },
      h('span.bgpreset-thumb', { style: `background-image:${prev};${size ? `background-size:${size};` : ''}` }),
      h('span', name)))),
    h('h3', { style: 'margin-top:20px' }, icon('layers'), 'Image de fond de la page de connexion'),
    buildWallpaperControls({
      slot: 'login',
      has: UI.now.hasLoginWallpaper,
      version: UI.now.loginWallpaperV,
      dim: UI.now.loginWpDim,
      blur: UI.now.loginWpBlur,
      dimKey: 'loginWpDim',
      blurKey: 'loginWpBlur',
      save,
      onPreviewChange: () => paintPreview(nameIn.value.trim(), subIn.value.trim()),
    }),
    h('h3', { style: 'margin-top:20px' }, icon('sparkles'), 'Animation de la page de connexion'),
    acw ? h('p.muted', { style: 'font-size:13px' }, 'Mode anti coil whine actif : seuls les fonds statiques sont proposés.') : null,
    h('div.animopts', animOpts.map(([key, name, text]) => h('button.loginopt' + (UI.now.loginAnim === key ? '.on' : ''), { type: 'button', 'aria-pressed': String(UI.now.loginAnim === key), onclick: () => save({ loginAnim: key }) },
      h('b', name), h('span', text)))),
    h('h3', { style: 'margin-top:22px' }, icon('layers'), 'Fenêtre de connexion'),
    h('p.muted', { style: 'font-size:13px' }, 'Opacité de la carte de connexion : 0 % transparente (on voit le fond derrière), 100 % pleine.'),
    h('div.glassrow', h('span.faint', 'Transparente'), range, h('span.faint', 'Pleine'), shown,
      UI.now.loginGlass !== null ? h('button.btn.ghost.sm', { type: 'button', onclick: () => save({ loginGlass: null }) }, 'Comme l’application') : null),
    h('div.glowrow', h('div', h('b', 'Halos de lumière'), h('span.faint', 'La lueur derrière le logo et le contour lumineux de la carte de connexion. Coupés, la page est simplement plus sobre.')),
      h('label.switch', glow, h('span.t'))));
}

// Fond d'écran personnel, fenêtres (opacité), animations de fond et préférence d'animations réduites.
function paintBackground(save) {
  const card = $('#cardbg'); if (!card) return;
  const light = document.documentElement?.dataset?.mode === 'light';
  const value = UI.now.glass ?? (light ? 82 : 88);
  const shown = h('span.glassval', `${value} %`);
  const range = h('input', {
    type: 'range', min: 0, max: 100, step: 5, 'aria-label': 'Opacité des fenêtres',
    oninput: e => { const v = +e.target.value; shown.textContent = `${v} %`; applyUi({ ...UI.now, glass: v }); },
    onchange: e => save({ glass: +e.target.value }),
  });
  range.value = String(value);
  const acw = !!UI.now.antiCoilWhine;
  const visibleAnims = acw ? UI_ANIMS.filter(([k]) => UI_SILENT_ANIMS.includes(k)) : UI_ANIMS;
  const motionNow = uiMotionAlways() ? 'always' : 'auto';
  const motionOpts = [['auto', 'Suivre l’appareil'], ['always', 'Toujours animer']];
  const uiGlowIn = h('input', { type: 'checkbox', 'aria-label': 'Halos de lumière sur les cartes et icônes', onchange: e => save({ uiGlow: e.target.checked }) });
  uiGlowIn.checked = UI.now.uiGlow !== false;
  fill(card,
    h('h3', icon('layers'), 'Fonds prédéfinis & Fond d’écran personnel'),
    h('p.muted', { style: 'font-size:13px' }, 'Choisissez une ambiance statique (9 choix) ou importez votre propre image (JPEG, PNG, WebP · 10 Mo max).'),
    h('div.bgpreset-grid', UI_BG_PRESETS.map(([key, name, prev, size]) => h('button.bgpreset-opt' + (UI.now.bgPreset === key ? '.on' : ''), {
      type: 'button',
      'aria-pressed': String(UI.now.bgPreset === key),
      onclick: () => save({ bgPreset: key }),
    },
      h('span.bgpreset-thumb', { style: `background-image:${prev};${size ? `background-size:${size};` : ''}` }),
      h('span', name)))),
    buildWallpaperControls({
      slot: 'app',
      has: UI.now.hasWallpaper,
      version: UI.now.wallpaperV,
      dim: UI.now.wpDim,
      blur: UI.now.wpBlur,
      dimKey: 'wpDim',
      blurKey: 'wpBlur',
      save,
    }),
    h('h3', { style: 'margin-top:22px' }, icon('layers'), 'Teinte de fond des panneaux'),
    h('p.muted', { style: 'font-size:13px' }, 'Teinte appliquée aux cartes, tuiles et panneaux vitrés (avec adaptation pastel en mode clair).'),
    h('div.swatches', UI_SURFACES.map(([key, name, col]) => h('button.swatch' + (UI.now.surface === key ? '.on' : ''), {
      type: 'button',
      'aria-pressed': String(UI.now.surface === key),
      onclick: () => save({ surface: key }),
    },
      h('span.swatch-dot', { style: `background:${col}` }), name))),
    h('h3', { style: 'margin-top:22px' }, icon('layers'), 'Fenêtres'),
    h('p.muted', { style: 'font-size:13px' }, 'Opacité du fond des cartes et des panneaux : 0 % transparentes (on voit le fond derrière), 100 % pleines.'),
    h('div.glassrow', h('span.faint', 'Transparentes'), range, h('span.faint', 'Pleines'), shown,
      UI.now.glass !== null ? h('button.btn.ghost.sm', { type: 'button', onclick: () => save({ glass: null }) }, 'Par défaut') : null),
    h('div.glowrow', h('div', h('b', 'Halos de lumière (interface & icônes)'), h('span.faint', 'Reflets subtils autour des cartes, tuiles actives et icônes. Indépendant des halos de connexion.')),
      h('label.switch', uiGlowIn, h('span.t'))),
    h('h3', { style: 'margin-top:22px' }, icon('sparkles'), 'Animation de fond'),
    acw ? h('p.muted', { style: 'font-size:13px' }, 'Mode anti coil whine actif : les animations continues et scènes canvas sont masquées.') : null,
    h('div.animopts', visibleAnims.map(([key, name, text]) => h('button.animopt' + (UI.now.anim === key ? '.on' : ''), { type: 'button', 'aria-pressed': String(UI.now.anim === key), onclick: () => save({ anim: key }) }, h('b', name), h('span', text)))),
    !acw ? h('div.glowrow',
      h('div', h('b', 'Animations sur cet appareil'), h('span.faint', '« Toujours animer » garde les animations actives même si cet appareil demande de réduire les mouvements.')),
      h('div.seg', { role: 'radiogroup', 'aria-label': 'Animations sur cet appareil' }, motionOpts.map(([k, lbl]) =>
        h('button' + (motionNow === k ? '.on' : ''), { type: 'button', role: 'radio', 'aria-checked': String(motionNow === k), onclick: () => { setUiMotion(k); paintLook(); } }, lbl)))) : null);
}
