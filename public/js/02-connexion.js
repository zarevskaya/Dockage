/* Écrans de première installation et de connexion. */

function logoSvg(cls = '') {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('viewBox', '0 0 64 64');
  if (cls) s.setAttribute('class', cls);
  const u = document.createElementNS(SVGNS, 'use'); u.setAttribute('href', '#i-logo'); s.append(u);
  return s;
}

/* HTTP sans chiffrement, depuis une autre machine (sur le NAS lui-même, rien ne passe sur le réseau) : avant la connexion
   ou l'installation, un écran explique les risques ; la personne choisit de continuer, choix retenu 30 jours sur ce
   navigateur. Déconseillé, mais pas bloqué (même choix que pour CometSSH). Point 3 de l'audit. */
const HTTP_RISK_KEY = 'dockage.http-risques', HTTP_RISK_DAYS = 30;
const unsafeHttp = () => location.protocol === 'http:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
function httpRiskAccepted() {
  try { const t = +localStorage.getItem(HTTP_RISK_KEY); return t > 0 && Date.now() - t < HTTP_RISK_DAYS * 864e5; } catch { return false; }
}
function httpRisks() {
  return [
    h('p', 'Vous ouvrez Dockage en ', h('b', 'HTTP'), ' : ce qui passe entre ce navigateur et le NAS n’est pas chiffré. Quelqu’un qui écoute le réseau (Wi-Fi partagé, appareil piraté chez vous…) peut lire :'),
    h('ul.risks',
      h('li', 'votre ', h('b', 'mot de passe'), ' au moment de la connexion ;'),
      h('li', 'votre ', h('b', 'session'), ', et s’en servir pour piloter Docker, donc tout le NAS ;'),
      h('li', 'les ', h('b', 'journaux'), ' de vos conteneurs, qui contiennent parfois des mots de passe.')),
    h('p', h('b', 'La solution : '), 'passer par votre nom de domaine en HTTPS (ligne DOMAIN du fichier .env, derrière votre reverse proxy), ou par un VPN.'),
  ];
}
function riskModal() {
  const close = () => m.remove();
  const m = h('div.modal', { onclick: e => { if (e.target === m) close(); } },
    h('div.box.glass.wide', h('h3', icon('alert'), ' Connexion non chiffrée'), httpRisks(), h('div.acts', h('button.btn.primary', { onclick: close }, 'Fermer'))));
  document.body.append(m);
}

let authSeq = 0;
async function showAuth() {
  const seq = ++authSeq;
  stopApp();
  clear($('#app'));
  if (UI.screen !== 'login') { UI.screen = 'login'; applyUi(UI.now); loadUi(); }   // animation et halos de la connexion
  if (unsafeHttp() && !httpRiskAccepted()) {
    const go = h('button.btn.lg.block', { onclick: () => { try { localStorage.setItem(HTTP_RISK_KEY, String(Date.now())); } catch {} showAuth(); } },
      'Je comprends les risques, continuer en HTTP');
    fill($('#app'), h('div.auth', h('div.auth-card.glass.warn-card', logoSvg('auth-logo'), h('h1', 'Connexion ', h('span.warn-text', 'non chiffrée')),
      h('div.risk-body', httpRisks()), go, h('p.hint', { style: 'margin-top:12px;text-align:center' }, `Ce choix est retenu ${HTTP_RISK_DAYS} jours sur ce navigateur.`))));
    return;
  }
  let st = { setup: false };
  try { st = await (await fetch('/api/status')).json(); } catch {}
  if (seq !== authSeq) return;
  const app = clear($('#app'));
  const err = h('p.error');
  const field = (label, input) => h('div.field', h('label', { for: input.id }, label), input);

  if (st.setup) {
    const code = h('input.input.code#code', { autocomplete: 'off', placeholder: 'XXXX-XXXX-XXXX', maxlength: 20, spellcheck: false });
    const user = h('input.input#user', { autocomplete: 'username', value: 'admin' });
    const pw = h('input.input#pw', { type: 'password', autocomplete: 'new-password', placeholder: `${RULES.passwordMin} caractères minimum` });
    const pw2 = h('input.input#pw2', { type: 'password', autocomplete: 'new-password' });
    const go = h('button.btn.primary.lg.block', { type: 'submit' }, 'Créer mon compte');

    // Restauration optionnelle d'une sauvegarde chiffrée (.dockage-backup) dès l'installation
    let bkRaw = '';
    let bkReady = null;
    const bkFile = h('input.input.bkfile#setupbkfile', { type: 'file', accept: '.dockage-backup,.json,application/json' });
    const bkPass = h('input.input#setupbkpass', { type: 'password', autocomplete: 'off', placeholder: 'Phrase de passe choisie lors de l’export du fichier' });
    const bkErr = h('p.error'); bkErr.hidden = true;
    const bkPrevWrap = h('div.bksetup-prev');
    const bkClear = h('button.btn.ghost.sm', { type: 'button' }, 'Retirer');
    bkClear.hidden = true;
    const bkCheck = h('button.btn.sm', { type: 'button' }, icon('search'), 'Vérifier l’archive');

    const resetBk = () => {
      bkReady = null;
      clear(bkPrevWrap);
      bkClear.hidden = true;
      go.textContent = 'Créer mon compte';
    };
    bkFile.addEventListener('change', async () => {
      bkErr.hidden = true; resetBk();
      const f = bkFile.files?.[0];
      if (!f) { bkRaw = ''; return; }
      try { bkRaw = await readFileAsText(f); }
      catch (x) { bkRaw = ''; bkErr.textContent = x.message; bkErr.hidden = false; }
    });
    bkPass.addEventListener('input', () => { if (bkReady) resetBk(); });
    bkClear.addEventListener('click', () => { bkRaw = ''; bkPass.value = ''; bkErr.hidden = true; resetBk(); });
    bkCheck.addEventListener('click', async () => {
      bkErr.hidden = true;
      const c = String(code.value || '').trim();
      const p = String(bkPass.value || '');
      if (!c) { bkErr.textContent = 'Saisissez d’abord le code d’installation ci-dessus'; bkErr.hidden = false; return; }
      if (!bkRaw && bkFile.files?.[0]) {
        try { bkRaw = await readFileAsText(bkFile.files[0]); } catch {}
      }
      if (!bkRaw) { bkErr.textContent = 'Choisissez un fichier .dockage-backup'; bkErr.hidden = false; return; }
      if (!p) { bkErr.textContent = 'Saisissez la phrase de passe de la sauvegarde'; bkErr.hidden = false; return; }
      await busy(bkCheck, async () => {
        try {
          const res = await api('POST', '/api/setup/backup-preview', { code: c, bundle: bkRaw, passphrase: p });
          const preview = backupPreviewBox(res.summary);
          bkReady = { bundle: bkRaw, passphrase: p, preview };
          fill(bkPrevWrap, preview.el);
          bkClear.hidden = false;
          go.textContent = 'Créer mon compte et restaurer';
        } catch (x) {
          resetBk();
          bkErr.textContent = x.message; bkErr.hidden = false;
        }
      });
    });

    const bkDetails = h('details.bksetup',
      h('summary', icon('shield'), ' Restaurer une sauvegarde (.dockage-backup) — optionnel'),
      h('div.bksetup-body',
        h('p.hint', { style: 'margin:0 0 10px' }, 'Réinjectez automatiquement vos serveurs distants (clés Ed25519), conteneurs Auto, horaires, apparence et alertes.'),
        field('Fichier de sauvegarde', bkFile),
        field('Phrase de passe', bkPass),
        h('div.row', { style: 'margin-top:8px;flex-wrap:wrap' }, bkCheck, bkClear),
        bkErr,
        bkPrevWrap));

    const form = h('form', { onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      if (pw.value !== pw2.value) { err.textContent = 'Les deux mots de passe sont différents'; return; }
      const body = { code: code.value, username: user.value, password: pw.value };
      if (bkReady) {
        body.backup = { bundle: bkReady.bundle, passphrase: bkReady.passphrase, select: bkReady.preview.getSelection() };
      }
      await busy(go, async () => {
        try {
          const res = await api('POST', '/api/setup', body);
          await startApp({ afterLogin: true });
          if (res?.restored?.length) toast(`Sauvegarde restaurée : ${res.restored.join(', ')}`, 'ok', 7000);
          for (const w of (res?.warnings || [])) toast(w, 'err', 9500);
        } catch (x) { err.textContent = x.message; }
      });
    } },
      field('Code d’installation', code),
      h('p.hint', 'Il est affiché dans les journaux du conteneur : ', h('code', 'docker logs dockage')),
      field('Identifiant', user), field('Mot de passe', pw), field('Encore une fois', pw2), bkDetails, err, go);
    app.append(h('div.auth', h('div.auth-card.glass', logoSvg('auth-logo'), h('h1', 'Bienvenue sur ', h('span.grad-text#login-brand-name', brandName())),
      h('p.sub', 'Créez votre compte : Dockage a la main sur tous vos conteneurs, il doit être protégé.'), form)));
    code.focus();
    return;
  }

  const user = h('input.input#user', { autocomplete: 'username' });
  const pw = h('input.input#pw', { type: 'password', autocomplete: 'current-password' });
  // Double authentification : le champ du code apparaît quand le serveur le demande.
  const otp = h('input.input.code#otp', { autocomplete: 'one-time-code', inputmode: 'numeric', placeholder: '123 456', maxlength: 24, spellcheck: false });
  const otpField = field('Code de l’application d’authentification', otp);
  otpField.append(h('p.hint', { style: 'margin:2px 0 0' }, 'Téléphone indisponible ? Saisissez un de vos codes de secours.'));
  otpField.hidden = true;
  const go = h('button.btn.primary.lg.block', { type: 'submit' }, 'Se connecter');
  const pkSupported = !!(st.passkeys && window.PublicKeyCredential && navigator.credentials?.get);
  const pkBtn = pkSupported ? h('button.btn.lg.block', {
    type: 'button',
    style: 'margin-top:8px',
    onclick: () => busy(pkBtn, async () => {
      err.textContent = '';
      try {
        const toB64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
        const start = await api('POST', '/api/passkeys/auth/start', {});
        const pk = start.publicKey;
        const assertion = await navigator.credentials.get({
          publicKey: {
            ...pk,
            challenge: fromB64u(pk.challenge),
            allowCredentials: (pk.allowCredentials || []).map(c => ({ ...c, id: fromB64u(c.id) })),
          },
        });
        await api('POST', '/api/passkeys/auth/finish', {
          challengeId: start.challengeId,
          credId: toB64u(assertion.rawId),
          authenticatorData: toB64u(assertion.response.authenticatorData),
          clientDataJSON: toB64u(assertion.response.clientDataJSON),
          signature: toB64u(assertion.response.signature),
        });
        startApp({ afterLogin: true });
      } catch (x) {
        if (x?.name !== 'NotAllowedError') err.textContent = x.message || 'Échec de connexion Passkey';
      }
    }),
  }, icon('key'), 'Se connecter avec une Passkey') : null;
  const form = h('form', { onsubmit: async e => {
    e.preventDefault(); err.textContent = '';
    const asking = !otpField.hidden;
    await busy(go, async () => {
      try { await api('POST', '/api/login', { username: user.value, password: pw.value, ...(asking && { otp: otp.value }) }); startApp({ afterLogin: true }); }
      catch (x) {
        if (x.data?.otp) {
          if (asking) { err.textContent = x.message; otp.select?.(); }
          otpField.hidden = false; go.textContent = 'Valider le code'; otp.focus();
        } else { err.textContent = x.message; pw.select?.(); }
      }
    });
  } }, field('Identifiant', user), field('Mot de passe', pw), otpField, err, go, pkBtn);
  app.append(h('div.auth', h('div.auth-card.glass', logoSvg('auth-logo'), h('h1.grad-text#login-brand-name', brandName()),
    h('p.sub#login-brand-sub', brandSub('Vos conteneurs, à jour, sans effort.')), form)));
  user.focus();
}
