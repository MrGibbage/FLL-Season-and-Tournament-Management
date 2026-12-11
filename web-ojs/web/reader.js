/* Ceremony reading mode. The generated document remains a snapshot while reading. */
'use strict';
window.OjsReader = {
  open(html, key) {
    if (document.querySelector('.script-reader')) return;
    const source = new DOMParser().parseFromString(html, 'text/html');
    // Keep ceremony markup and emcee highlighting, never executable content or links.
    source.querySelectorAll('script,iframe,object,embed,link,meta,form,button,input').forEach(e => e.remove());
    source.querySelectorAll('*').forEach(e => {
      for (const a of [...e.attributes]) if (a.name.startsWith('on') || ['href', 'src', 'srcdoc'].includes(a.name)) e.removeAttribute(a.name);
    });
    const root = document.createElement('div');
    root.className = 'script-reader';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Ceremony script viewer');
    root.innerHTML = `<div class="reader-tools"><button data-smaller aria-label="Smaller text">A−</button><button data-larger aria-label="Larger text">A+</button><select aria-label="Jump to section"><option value="">Sections…</option></select><button data-full>Fullscreen</button><button data-dual aria-pressed="false">Two emcees</button><button data-lock>Lock controls</button><button data-exit>Exit reader</button><button class="reader-status secondary" aria-live="polite">Requesting screen keep-awake...</button></div><div class="reader-scroll" tabindex="0"><article class="reader-text"></article></div><button class="reader-unlock" hidden>Unlock controls</button><dialog class="reader-confirm"><p>Leave the ceremony reader?</p><button data-stay autofocus>Keep reading</button> <button data-leave>Leave reader</button></dialog>`;
    const article = root.querySelector('article'), scroll = root.querySelector('.reader-scroll');
    // Template styles only describe the two alternating emcee highlights.
    for (const cls of ['highlight0', 'highlight1']) {
      const css = [...source.querySelectorAll('style')].map(e => e.textContent).join('\n');
      const color = css.match(new RegExp('\\.' + cls + '\\s*\\{[^}]*background-color:\\s*([^;}]+)'))?.[1];
      if (color && CSS.supports('background-color', color)) article.style.setProperty('--' + cls, color);
    }
    article.innerHTML = source.body.innerHTML;
    article.querySelectorAll('style').forEach(e => e.remove());
    const previousFocus = document.activeElement;
    const siblings = [...document.body.children];
    siblings.forEach(e => { if (!e.inert) { e.inert = true; e.dataset.readerInert = '1'; } });
    document.body.append(root);
    document.body.classList.add('reading-script');
    const storageKey = 'ojs-reader:' + key;
    let settings = {};
    try { settings = JSON.parse(localStorage.getItem(storageKey)) || {}; } catch {}
    let dual = settings.dual ?? ['highlight0', 'highlight1'].some(cls => {
      const color = article.style.getPropertyValue('--' + cls).trim();
      return color && color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)';
    });
    let size = Math.max(18, Math.min(64, Number(settings.size) || 28)), wake = null, closed = false, requesting = false;
    const save = () => { try { localStorage.setItem(storageKey, JSON.stringify({ size, dual, position: scroll.scrollTop / Math.max(1, scroll.scrollHeight - scroll.clientHeight) })); } catch {} };
    // Assign turns to blocks, so wrapping and font changes never change speakers.
    const turns = [...article.querySelectorAll('p,li,tr')].filter(e =>
      e.textContent.trim() && !e.parentElement.closest('p,li,tr') && !e.querySelector('th'));
    turns.forEach((e, i) => e.classList.toggle('reader-turn-alt', i % 2 === 1));
    const dualButton = root.querySelector('[data-dual]');
    dualButton.title = 'Highlight alternate paragraphs and table rows for two emcees';
    const setDual = () => {
      root.classList.toggle('reader-dual', dual);
      dualButton.setAttribute('aria-pressed', String(dual));
      dualButton.textContent = 'Two emcees: ' + (dual ? 'on' : 'off');
    };
    setDual();
    dualButton.onclick = () => { dual = !dual; setDual(); save(); };
    function resize(value) {
      const ratio = scroll.scrollTop / Math.max(1, scroll.scrollHeight - scroll.clientHeight);
      size = Math.max(18, Math.min(64, value));
      article.style.fontSize = size + 'px';
      scroll.scrollTop = ratio * (scroll.scrollHeight - scroll.clientHeight);
      save();
    }
    article.style.fontSize = size + 'px';
    requestAnimationFrame(() => { scroll.scrollTop = (Number(settings.position) || 0) * (scroll.scrollHeight - scroll.clientHeight); });
    scroll.addEventListener('scroll', save, { passive: true });
    const select = root.querySelector('select');
    article.querySelectorAll('h1,h2').forEach((h, i) => { h.id = 'reader-section-' + i; select.add(new Option(h.textContent, h.id)); });
    select.onchange = () => { if (select.value) article.querySelector('#' + select.value).scrollIntoView({ block: 'start' }); };
    root.querySelector('[data-smaller]').onclick = () => resize(size - 2);
    root.querySelector('[data-larger]').onclick = () => resize(size + 2);
    // Intercept only two-finger gestures: one-finger scrolling stays native.
    let pinch = null;
    const distance = e => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    scroll.addEventListener('touchstart', e => { if (e.touches.length === 2) { e.preventDefault(); pinch = { distance: distance(e), size }; } }, { passive: false });
    scroll.addEventListener('touchmove', e => { if (pinch && e.touches.length === 2) { e.preventDefault(); resize(pinch.size * distance(e) / Math.max(1, pinch.distance)); } }, { passive: false });
    scroll.addEventListener('touchend', () => { pinch = null; });
    scroll.addEventListener('touchcancel', () => { pinch = null; });
    const status = root.querySelector('.reader-status');
    async function keepAwake() {
      if (closed || requesting || wake || document.visibilityState !== 'visible') return;
      if (!navigator.wakeLock) { status.textContent = 'Keep-awake unavailable — check tablet sleep settings.'; return; }
      requesting = true;
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (closed) { await lock.release(); return; }
        wake = lock;
        status.textContent = 'Screen stays awake';
        lock.addEventListener('release', () => { if (wake === lock) { wake = null; status.textContent = 'Screen may sleep — tap here to retry'; } });
      } catch { status.textContent = 'Screen may sleep — tap here to retry'; }
      finally { requesting = false; }
    }
    status.onclick = keepAwake;
    document.addEventListener('visibilitychange', keepAwake);
    keepAwake();
    const full = root.querySelector('[data-full]');
    full.onclick = async () => { try { await root.requestFullscreen(); } catch { status.textContent = 'Fullscreen unavailable — use browser fullscreen or Add to Home Screen.'; } };
    if (root.requestFullscreen) full.click();
    else full.hidden = true;
    const unlock = root.querySelector('.reader-unlock');
    root.querySelector('[data-lock]').onclick = () => { root.classList.add('reader-locked'); unlock.hidden = false; unlock.focus(); };
    let lastUnlock = 0;
    unlock.onclick = () => {
      if (Date.now() - lastUnlock < 2500) { root.classList.remove('reader-locked'); unlock.hidden = true; unlock.textContent = 'Unlock controls'; root.querySelector('[data-lock]').focus(); }
      else { lastUnlock = Date.now(); unlock.textContent = 'Tap again to unlock'; }
    };
    const confirmation = root.querySelector('dialog');
    const askExit = () => { if (!confirmation.open) confirmation.showModal(); };
    root.querySelector('[data-exit]').onclick = askExit;
    root.querySelector('[data-stay]').onclick = () => confirmation.close();
    const entryUrl = location.href;
    history.pushState({ ojsReader: true }, '', entryUrl);
    const back = e => { e.stopImmediatePropagation(); history.pushState({ ojsReader: true }, '', location.href); askExit(); };
    window.addEventListener('popstate', back, true);
    const unloading = e => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', unloading);
    const keyboard = e => {
      if (e.key === 'Escape' && !confirmation.open) { e.preventDefault(); askExit(); }
      if (e.key === 'Tab' && !confirmation.open) {
        const items = [...root.querySelectorAll('button,select,[tabindex]')].filter(el => el.getClientRects().length && !el.closest('dialog'));
        const first = items[0], last = items.at(-1);
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    root.addEventListener('keydown', keyboard);
    const close = () => {
      if (closed) return;
      save(); closed = true;
      document.removeEventListener('visibilitychange', keepAwake);
      window.removeEventListener('popstate', back, true);
      window.removeEventListener('beforeunload', unloading);
      wake?.release().catch(() => {});
      if (document.fullscreenElement === root) document.exitFullscreen().catch(() => {});
      root.remove();
      siblings.forEach(e => { if (e.dataset.readerInert) { e.inert = false; delete e.dataset.readerInert; } });
      document.body.classList.remove('reading-script');
      previousFocus?.focus();
      if (history.state?.ojsReader && location.href === entryUrl) history.back();
    };
    root.querySelector('[data-leave]').onclick = close;
    scroll.focus();
    return { close, isOpen: () => root.isConnected };
  }
};
