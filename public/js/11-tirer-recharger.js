/* ---------- Tirer vers le bas pour recharger (mobile / tactile / PWA) ---------- */
(function initPullToRefresh() {
  if (typeof window === 'undefined' || !('ontouchstart' in window || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0))) return;
  const THRESHOLD = 74;
  const MAX_PULL = 112;
  const IGNORE = '.modal,.drawer,.scrim,dialog[open],input,textarea,select,[contenteditable]';

  let indicator = null, iconEl = null, textEl = null;
  let startX = 0, startY = 0, pulling = false, ready = false, reloading = false, active = false;

  function ensureUI() {
    if (indicator && indicator.isConnected) return indicator;
    indicator = document.createElement('div');
    indicator.className = 'ptr-pill';
    indicator.setAttribute('aria-live', 'polite');
    indicator.innerHTML = '<span class="ptr-ico" aria-hidden="true">↓</span><span class="ptr-txt">Tirer pour rafraîchir</span>';
    iconEl = indicator.querySelector('.ptr-ico');
    textEl = indicator.querySelector('.ptr-txt');
    document.body.appendChild(indicator);
    return indicator;
  }

  function isAtTop(target) {
    if ((window.scrollY || document.documentElement.scrollTop || 0) > 2) return false;
    let node = target instanceof Element ? target : null;
    while (node && node !== document.body && node !== document.documentElement) {
      const style = getComputedStyle(node);
      const oy = style.overflowY;
      if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight + 2 && node.scrollTop > 2) {
        return false;
      }
      node = node.parentElement;
    }
    return true;
  }

  function reset() {
    pulling = false;
    ready = false;
    active = false;
    if (!indicator) return;
    indicator.classList.remove('is-show', 'is-ready', 'is-pulling');
    indicator.style.transform = '';
    if (iconEl) iconEl.style.transform = '';
  }

  document.addEventListener('touchstart', e => {
    if (reloading || e.touches.length !== 1) return;
    const target = e.target;
    if (target instanceof Element && target.closest(IGNORE)) return;
    if (!isAtTop(target)) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    active = true;
    pulling = false;
    ready = false;
  }, { passive: true });

  document.addEventListener('touchmove', e => {
    if (!active || reloading || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    if (!pulling) {
      if (dy < 10) return;
      if (dy <= Math.abs(dx) * 1.35 || !isAtTop(e.target)) { active = false; return; }
      pulling = true;
      ensureUI();
      indicator.classList.add('is-show', 'is-pulling');
    }
    if (dy <= 0) { reset(); return; }
    if (e.cancelable) e.preventDefault();
    const dist = Math.min(MAX_PULL, dy * 0.5);
    ready = dy >= THRESHOLD;
    indicator.style.transform = `translate3d(-50%, ${Math.round(dist)}px, 0)`;
    indicator.classList.toggle('is-ready', ready);
    if (iconEl) iconEl.style.transform = `rotate(${ready ? 180 : Math.round((dist / (THRESHOLD * 0.5)) * 160)}deg)`;
    if (textEl) textEl.textContent = ready ? 'Relâcher pour rafraîchir' : 'Tirer pour rafraîchir';
  }, { passive: false });

  function finish() {
    if (!pulling || reloading) { active = false; return; }
    if (ready) {
      reloading = true;
      indicator.classList.remove('is-pulling', 'is-ready');
      indicator.classList.add('is-show', 'is-loading');
      indicator.style.transform = 'translate3d(-50%, 56px, 0)';
      if (iconEl) iconEl.style.transform = '';
      if (textEl) textEl.textContent = 'Actualisation…';
      setTimeout(() => location.reload(), 140);
    } else {
      reset();
    }
  }

  document.addEventListener('touchend', finish, { passive: true });
  document.addEventListener('touchcancel', reset, { passive: true });
})();
