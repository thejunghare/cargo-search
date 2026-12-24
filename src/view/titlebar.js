const html = require('xou');
const icon = require('./icons');
const { host } = require('../utils/address');
const { shortcuts, pretty } = require('../utils/shortcuts');
const { mac } = require('./pages');

// Is a page's own color light or dark? Decides the text color on top of it.
const isDark = color => {
  const m = /^#(..)(..)(..)/.exec(color);
  return m && 0.299 * parseInt(m[1], 16) + 0.587 * parseInt(m[2], 16) + 0.114 * parseInt(m[3], 16) < 140;
};

module.exports = (emitter, state) => {
  const btn = (name, id, extra = '') => {
    const s = shortcuts.find(x => x.id == id);
    return html`<button class="tool ${extra}" title="${s.label} (${pretty(s.keys[0], mac)})" aria-label="${s.label}" onclick=${() => emitter.emit(id)}>${icon(name)}</button>`;
  };

  const element = html`<div id="titlebar">
    <div class="controls">
      ${btn('back', 'webview-back', 'back')}
      ${btn('forward', 'webview-forward', 'forward')}
      ${btn('reload', 'webview-reload', 'reload')}
    </div>
    <button class="urlbar" onclick=${() => emitter.emit('address-focus')}><span class="lock"></span><span class="domain"></span><span class="name"></span><span class="url"></span></button>
    <div class="controls">
      ${btn('copy', 'url-copy', 'copy-button on-hover')}
      ${btn('star', 'bookmark-toggle', 'star on-hover')}
      ${btn('split', 'split-add', 'split-button on-hover')}
      <span id="extensions"></span>
      ${btn('chat', 'chat-toggle', 'chat-button')}
      <button id="menu-button" class="tool" title="Menu (${pretty('alt', mac)})" aria-label="Menu" onclick=${() => emitter.emit('menu-toggle')}>${icon('menu')}</button>
    </div>
  </div>`;
  state.stage.prepend(element);

  const q = s => element.querySelector(s);
  const parts = { bar: q('.urlbar'), lock: q('.lock'), domain: q('.domain'), name: q('.name'), url: q('.url'), back: q('.back'), forward: q('.forward'), reload: q('.reload'), star: q('.star') };
  let loading = null;

  emitter.on('render', () => {
    const view = state.current();
    if (!view) return;

    // The page's color flows into the toolbar and its tab.
    const color = !view.page && !(state.visible().length > 1) && /^#[0-9a-f]{6}/i.test(view.color || '') ? view.color.slice(0, 7) : null;
    state.frame.classList.toggle('tinted', Boolean(color));
    state.frame.classList.toggle('tinted-dark', Boolean(color) && Boolean(isDark(color)));
    if (color) state.frame.style.setProperty('--page', color);
    state.frame.classList.toggle('at-home', view.page == 'home');

    // Title first; hovering shows the full address.
    const site = view.page && view.page != 'error' && view.page != 'crash';
    const insecure = !site && view.url.startsWith('http:') && !/^http:\/\/(localhost|127\.|\[::1\])/.test(view.url);
    parts.bar.classList.toggle('full', state.settings.fullUrl && !site);
    parts.lock.textContent = insecure ? 'Not secure' : '';
    parts.domain.textContent = site ? '' : host(view.url);
    parts.name.textContent = view.page == 'home' ? 'Search or enter address' : view.title;
    parts.url.textContent = site ? '' : view.url;
    parts.star.classList.toggle('on', state.isBookmarked(view.url));

    let back = false, forward = false;
    try { back = view.webview.canGoBack(); forward = view.webview.canGoForward(); } catch (err) { /* no website yet */ }
    parts.back.disabled = !view.webview || (!back && view.page == 'home');
    parts.forward.disabled = !forward && !(view.webview && view.page == 'home');
    const now = Boolean(view.loading && !view.page);
    if (now !== loading) { loading = now; parts.reload.replaceChildren(icon(now ? 'close' : 'reload')); }
  });
};
