const html = require('xou');
const store = require('./utils/store');
const pages = require('./pages');
const alert = require('./alert');
const { resolve, host } = require('../utils/address');
const { clean } = require('../utils/trackers');

const HOME = 'https://home.cargo/';
const web = url => /^https?:\/\//i.test(url || '');
const cargoPage = url => { const target = resolve(url); return target && target.type == 'cargo' ? target : null; };

// Failures that can mean "this site only speaks http". Certificate problems
// are deliberately not on this list.
const NO_HTTPS = [-100, -101, -102, -107, -118];

module.exports = (emitter, state) => {
  const closed = [];
  let mutedSites = store.get('muted', []);
  const partition = `incognito-${Math.random().toString(36).slice(2)}`;

  /*
    Saving
  */
  const save = () => {
    if (store.role != 'main') return;
    store.set('tabs', state.views.map(v => ({
      url: v.url, title: v.title, favicon: v.favicon, profile: v.profile, pinned: v.pinned, group: v.group, split: v.split, name: v.name, active: v.id == state.active
    })));
    store.set('groups', state.groups);
  };
  emitter.on('render', save);

  /*
    Showing tabs
  */
  const visible = () => {
    const view = state.current();
    if (!view) return [];
    return view.split ? state.views.filter(v => v.split == view.split) : [view];
  };
  state.visible = visible;

  const layout = () => {
    const now = visible();
    state.panes.classList.toggle('split', now.length > 1);
    for (const view of state.views) {
      const show = now.includes(view);
      view.element.classList.toggle('shown', show);
      view.element.classList.toggle('focused', view.id == state.active);
      view.element.style.order = now.indexOf(view);
      if (show) wake(view);
      view.element.classList.toggle('paged', Boolean(view.page));
    }
  };

  const activate = (id, { focus = true } = {}) => {
    const view = state.find(id);
    if (!view) return;
    const before = state.current();
    if (before) before.used = Date.now();
    if (view.profile != state.profile) {
      state.profile = view.profile;
      emitter.emit('profile-changed');
    }
    state.active = id;
    state.remembered[view.profile] = id;
    view.used = Date.now();
    const group = state.groups.find(g => g.id == view.group);
    if (group) group.collapsed = false;
    layout();
    emitter.emit('view-changed', view);
    if (focus) focusView(view);
    state.changed();
  };

  const focusView = view => {
    const own = view.element.querySelector('.page[tabindex]');
    if (view.page == 'home') emitter.emit('home-focus', view);
    else if (own) own.focus({ preventScroll: true });
    else if (view.webview) view.webview.focus();
  };

  const setPage = (view, page, data = {}) => {
    view.page = page;
    const old = view.element.querySelector('.page');
    if (old) old.remove();
    if (page) {
      view.element.appendChild(pages[page](emitter, state, view, data));
      view.color = null;
      if (pages.titles[page]) {
        view.title = pages.titles[page];
        view.url = `https://${page}.cargo/`;
        view.favicon = null;
      }
    }
    view.element.classList.toggle('paged', Boolean(page));
    if (view.id == state.active) emitter.emit('view-changed', view);
    state.changed();
  };

  /*
    The <webview> behind a tab. It only exists once a website is needed, so new
    tabs and restored tabs cost next to nothing.
  */
  const load = (view, url, { guessed = false } = {}) => {
    view.guessed = guessed ? url : null;
    view.outside = null;
    view.url = url;
    view.title = host(url) || url;
    view.favicon = null;
    view.used = Date.now();
    setPage(view, null);
    if (view.blank) drop(view);
    if (view.webview) view.webview.src = url;
    else attach(view);
  };

  const wake = view => {
    if (!view.webview && !view.page) attach(view);
  };
  state.wake = wake;

  // Extensions only work on a tab with something behind it. A new tab gets an
  // empty page there once you press one, and stays a new tab.
  state.behind = async view => {
    if (!view.webview) {
      if (!view.page) wake(view);
      else { attach(view, 'about:blank'); view.blank = true; }
    }
    const { webview } = view;
    for (let i = 0; i < 100 && view.webview == webview; i++) {
      try { return webview.getWebContentsId(); } catch (err) { await new Promise(resolve => setTimeout(resolve, 20)); }
    }
    return null;
  };

  const attach = (view, src = view.url) => {
    const webview = document.createElement('webview');
    webview.setAttribute('allowpopups', '');
    if (store.incognito) webview.setAttribute('partition', partition);
    else if (view.profile != 'default') webview.setAttribute('partition', `persist:${view.profile}`);
    webview.setAttribute('src', src);
    view.webview = webview;
    view.typed = false;

    const on = (name, fn) => webview.addEventListener(name, ev => { if (view.webview == webview) fn(ev); });

    on('did-attach', () => mute(view));
    on('did-start-loading', () => {
      view.loading = true;
      emitter.emit('progress-start', view);
      state.changed();
    });
    on('did-stop-loading', () => {
      view.loading = false;
      emitter.emit('progress-stop', view);
      state.changed();
    });
    on('page-title-updated', ev => {
      view.title = ev.title;
      emitter.emit('history-titled', view);
      state.changed();
    });
    on('page-favicon-updated', ev => {
      view.favicon = ev.favicons.find(f => web(f) || f.startsWith('data:image/')) || null;
      state.changed();
    });
    on('did-change-theme-color', ev => {
      view.color = ev.themeColor;
      state.changed();
    });
    const navigated = url => {
      if (!web(url)) return;
      const moved = view.url != url;
      if (host(view.url) != host(url)) view.favicon = null;
      view.url = url;
      if (view.id == state.active) emitter.emit('view-changed', view);
      emitter.emit('history-navigated', { view, moved });
      mute(view);
      state.changed();
    };
    on('did-navigate', ev => {
      view.typed = false;
      view.color = null;
      view.guessed = null;
      // An extension opened a website here. Nothing empty to go back to.
      if (view.blank && web(ev.url)) { view.blank = false; webview.clearHistory(); }
      if (view.page && web(ev.url)) setPage(view, null);
      navigated(ev.url);
    });
    on('did-navigate-in-page', ev => { if (ev.isMainFrame) navigated(ev.url); });
    on('did-fail-load', ev => {
      // -3 means the page was stopped on purpose, by a new click or a download.
      if (!ev.isMainFrame || ev.errorCode == -3) return;
      if (view.guessed && !state.settings.httpsOnly && NO_HTTPS.includes(ev.errorCode)) return load(view, view.guessed.replace(/^https:/, 'http:'));
      view.url = web(ev.validatedURL) ? ev.validatedURL : view.url;
      setPage(view, 'error', { code: ev.errorCode, reason: ev.errorDescription, plain: state.settings.httpsOnly && NO_HTTPS.includes(ev.errorCode) && view.url.startsWith('https:') });
    });
    on('render-process-gone', ev => {
      if (ev.reason && ev.reason == 'clean-exit') return;
      drop(view);
      setPage(view, 'crash');
    });
    const audio = () => {
      try { view.audible = webview.isCurrentlyAudible(); } catch (err) { view.audible = false; }
      state.changed();
    };
    on('media-started-playing', () => setTimeout(audio, 300));
    on('media-paused', () => setTimeout(audio, 300));
    on('enter-html-full-screen', () => state.frame.classList.add('fullscreen'));
    on('leave-html-full-screen', () => state.frame.classList.remove('fullscreen'));
    on('focus', () => {
      emitter.emit('page-focused');
      if (state.active != view.id && visible().includes(view)) activate(view.id, { focus: false });
    });
    on('found-in-page', ev => emitter.emit('find-result', ev.result));
    on('update-target-url', ev => emitter.emit('link-hover', { view, url: ev.url }));
    on('ipc-message', ev => {
      if (ev.channel == 'swipe') return emitter.emit('swipe', { ...ev.args[0], view });
      if (ev.channel == 'typed') view.typed = true;
      if (ev.channel == 'shortcut' && ['webview-back', 'webview-forward', 'tabs-prev', 'tabs-next'].includes(ev.args[0])) emitter.emit(ev.args[0]);
    });

    view.element.prepend(webview);
  };

  // Only after a clear yes, and only until Cargo quits.
  emitter.on('visit-plain', view => {
    const url = view.url.replace(/^https:/, 'http:');
    window.electronAPI.send('visit-plain', new URL(url).hostname);
    load(view, url);
  });

  const drop = view => {
    if (!view.webview) return;
    const old = view.webview;
    view.webview = null;
    view.loading = view.audible = view.blank = false;
    emitter.emit('progress-stop', view);
    emitter.emit('view-dropped', view);
    old.remove();
  };

  const mute = view => {
    const site = mutedSites.includes(host(view.url));
    try { view.webview.setAudioMuted(Boolean(view.muted || site)); } catch (err) { /* not attached yet */ }
  };

  /*
    Tab management methods
  */
  const create = (src, options = {}) => {
    const at = state.current();
    const page = src ? cargoPage(src) : { page: 'home' };
    const view = {
      id: `t${crypto.randomUUID()}`,
      url: page ? HOME : src,
      title: options.title || host(src) || 'New Tab',
      favicon: options.favicon || null,
      profile: options.profile || state.profile,
      group: options.group || null,
      pinned: Boolean(options.pinned),
      split: options.split || null,
      name: options.name || null,
      outside: options.outside ? src : null,
      used: Date.now(),
      page: null,
      webview: null,
      element: html`<section class="pane"></section>`
    };
    view.element.addEventListener('mousedown', () => {
      if (state.active != view.id) activate(view.id, { focus: false });
    });

    // Links open right behind the tab they came from, new tabs at the end.
    const near = options.after || (options.split && at);
    const index = near ? state.views.indexOf(near) + 1 : state.views.length;
    state.views.splice(index, 0, view);
    state.panes.appendChild(view.element);
    if (page) setPage(view, page.page, page);
    else if (options.load) attach(view);
    if (options.background) state.changed();
    else if (!options.restore) activate(view.id);
    return view;
  };

  const open = ({ url, search, background, split, from, outside }) => {
    const target = search ? resolve(search, state.settings) : { url };
    if (!target || !web(target.url)) return;
    const source = state.views.find(v => { try { return from && v.webview && v.webview.getWebContentsId() == from; } catch (err) { return false; } }) || state.current();
    if (split) return splitWith(target.url);
    create(target.url, {
      background,
      outside,
      load: background,
      after: source,
      profile: source && source.profile,
      group: source && !source.pinned && state.settings.grouped ? source.group : null
    });
  };

  const remove = (id, { quiet = false } = {}) => {
    const view = state.find(id);
    if (!view) return;
    const siblings = state.shown();
    const index = siblings.indexOf(view);
    const partner = view.split && state.views.find(v => v.split == view.split && v != view);

    if (web(view.url) && !cargoPage(view.url)) {
      closed.push({ url: view.url, title: view.title, favicon: view.favicon, profile: view.profile, group: view.group, pinned: view.pinned, name: view.name });
      if (closed.length > 50) closed.shift();
    }
    drop(view);
    view.element.remove();
    state.views.splice(state.views.indexOf(view), 1);
    tidySplits();
    state.groups = state.groups.filter(g => state.views.some(v => v.group == g.id));

    if (state.active == id) {
      state.active = null;
      const next = partner || state.find(view.from) || siblings[index + 1] || siblings[index - 1];
      if (next) activate(next.id);
      else if (quiet || state.views.length) create();
      else {
        // The last tab closes the window, like it always did.
        save();
        store.flush();
        return window.close();
      }
    }
    state.changed();
  };

  const tidySplits = () => {
    for (const view of state.views) {
      if (view.split && state.views.filter(v => v.split == view.split).length < 2) view.split = null;
    }
  };

  const splitWith = (src, existing) => {
    const view = state.current();
    if (!view || existing == view) return;
    if (view.split && visible().length >= 4) return emitter.emit('toast', { text: 'A split holds up to four pages.' });
    view.split = view.split || `s${Date.now()}`;
    if (existing) {
      existing.split = view.split;
      existing.group = view.group;
      existing.pinned = view.pinned;
      state.views.splice(state.views.indexOf(existing), 1);
      state.views.splice(state.views.indexOf(view) + 1, 0, existing);
      tidySplits();
      activate(existing.id);
    } else {
      create(src, { split: view.split, group: view.group, pinned: view.pinned });
    }
  };

  /*
    Events
  */
  emitter.on('tabs-create', src => create(typeof src == 'string' ? src : undefined));
  emitter.on('tabs-create-grouped', () => create(undefined, { after: state.current(), group: (state.current() || {}).group }));
  emitter.on('tabs-open', open);
  emitter.on('webview-change', id => activate(id));
  emitter.on('webview-remove', id => remove(id));

  emitter.on('tabs-remove-current', () => {
    const view = state.current();
    if (!view) return;
    // Closing a pinned tab frees its memory but keeps the pin.
    if (view.pinned && view.webview) {
      drop(view);
      const next = state.shown().filter(v => v != view).sort((a, b) => b.used - a.used)[0];
      if (next) activate(next.id);
      else create();
      return state.changed();
    }
    remove(view.id);
  });

  emitter.on('tabs-remove-all', () => {
    const list = state.shown().filter(v => !v.pinned);
    list.forEach(v => remove(v.id, { quiet: true }));
    if (list.length) emitter.emit('toast', { text: `Closed ${list.length} tab${list.length == 1 ? '' : 's'}`, action: 'Undo', run: () => { for (let i = 0; i < Math.min(list.length, 50); i++) reopen(); } });
  });

  const reopen = () => {
    const old = closed.pop();
    if (!old) return;
    if (!state.groups.some(g => g.id == old.group)) old.group = null;
    create(old.url, old);
  };
  emitter.on('tabs-reopen', reopen);

  emitter.on('tabs-go-to', n => { const v = state.shown()[n]; if (v) activate(v.id); });
  emitter.on('tabs-last', () => { const v = state.shown().pop(); if (v) activate(v.id); });
  const step = by => {
    const list = state.shown();
    const next = list[(list.indexOf(state.current()) + by + list.length) % list.length];
    if (next) activate(next.id);
  };
  emitter.on('tabs-next', () => step(1));
  emitter.on('tabs-prev', () => step(-1));

  emitter.on('split-add', () => splitWith());
  emitter.on('split-tab', id => splitWith(null, state.find(id)));
  emitter.on('split-remove', id => {
    const view = state.find(id || state.active);
    if (!view) return;
    view.split = null;
    tidySplits();
    layout();
    state.changed();
  });

  emitter.on('tabs-pin', id => {
    const view = state.find(id) || state.current();
    if (!view) return;
    view.pinned = !view.pinned;
    view.group = null;
    state.views.sort((a, b) => b.pinned - a.pinned);
    state.changed();
  });

  emitter.on('tabs-move', ({ id, target, after }) => {
    const view = state.find(id);
    const to = state.find(target);
    if (!view || !to || view == to) return;
    state.views.splice(state.views.indexOf(view), 1);
    state.views.splice(state.views.indexOf(to) + (after ? 1 : 0), 0, view);
    view.group = to.group;
    view.pinned = to.pinned;
    if (view.split != to.split) { view.split = null; tidySplits(); }
    layout();
    state.changed();
  });

  emitter.on('tabs-mute', id => {
    const view = state.find(id) || state.current();
    view.muted = !view.muted;
    mute(view);
    state.changed();
  });
  emitter.on('site-mute', id => {
    const name = host((state.find(id) || state.current()).url);
    mutedSites = mutedSites.includes(name) ? mutedSites.filter(s => s != name) : [...mutedSites, name];
    store.set('muted', mutedSites);
    state.views.forEach(v => v.webview && mute(v));
    emitter.emit('toast', { text: `${name} is ${mutedSites.includes(name) ? 'muted' : 'no longer muted'}` });
  });
  state.siteMuted = view => mutedSites.includes(host(view.url));

  emitter.on('webview-set-focus', () => { const v = state.current(); if (v) focusView(v); });

  const live = fn => () => {
    const view = state.current();
    if (!view || !view.webview) return;
    try { fn(view.webview, view); } catch (err) { console.warn(err.message); }
  };

  emitter.on('webview-back', () => {
    const view = state.current();
    if (!view || !view.webview || view.blank) return;
    // Cargo's own pages lie on top of the website, so going back uncovers it.
    if (view.page && view.page != 'error') {
      setPage(view, null);
      view.url = view.webview.getURL();
      view.title = view.webview.getTitle();
      emitter.emit('view-changed', view);
      return;
    }
    if (view.webview.canGoBack()) {
      if (view.page) setPage(view, null);
      view.webview.goBack();
    } else {
      setPage(view, 'home');
      emitter.emit('home-focus', view);
    }
  });
  emitter.on('webview-forward', live((w, view) => {
    if (view.page && view.page != 'error') emitter.emit('webview-back');
    else if (w.canGoForward()) w.goForward();
  }));
  const reload = hard => () => {
    const view = state.current();
    if (!view || (view.page && view.page != 'error' && view.page != 'crash')) return;
    if (view.page || !view.webview) return load(view, view.url);
    if (view.loading && !hard) return view.webview.stop();
    hard ? view.webview.reloadIgnoringCache() : view.webview.reload();
  };
  emitter.on('webview-reload', reload(false));
  emitter.on('webview-reload-hard', reload(true));
  emitter.on('webview-home', () => { const v = state.current(); if (v) { setPage(v, 'home'); emitter.emit('home-focus', v); } });
  // Cargo's own pages: the one that is open, an empty tab, or a new tab that
  // leads back to where you were.
  emitter.on('page-open', ({ page, section = '' }) => {
    const at = state.current();
    const open = state.shown().find(v => v.page == page);
    if (open) {
      if (section) setPage(open, page, { section });
      activate(open.id);
    } else if (at && at.page == 'home' && (!at.webview || at.blank)) {
      setPage(at, page, { section });
      focusView(at);
    } else {
      create(`https://${page}.cargo/${section}`, { after: at && !at.pinned ? at : null, group: at && !at.pinned ? at.group : null }).from = at && at.id;
    }
  });
  emitter.on('tabs-page', ({ page, title, url, data }) => {
    const at = state.current();
    const view = create(undefined, { after: at && !at.pinned ? at : null, group: at && !at.pinned ? at.group : null });
    view.from = at && at.id;
    setPage(view, page, data);
    Object.assign(view, { title, url });
    focusView(view);
    state.changed();
  });
  emitter.on('page-leave', () => {
    const view = state.current();
    if (view && state.find(view.from)) remove(view.id);
    else emitter.emit('webview-home');
  });
  document.addEventListener('keydown', ev => {
    const view = state.current();
    if (ev.key != 'Escape' || ev.defaultPrevented || alert.isOpen() || !view || !['settings', 'source'].includes(view.page)) return;
    if (document.activeElement != document.body && !view.element.contains(document.activeElement)) return;
    ev.preventDefault();
    emitter.emit('page-leave');
  });
  emitter.on('webview-about', () => emitter.emit('page-open', { page: 'about' }));

  const zoom = by => live(w => {
    const level = by ? Math.max(-5, Math.min(7, w.getZoomLevel() + by)) : 0;
    w.setZoomLevel(level);
    emitter.emit('toast', { text: `${Math.round(100 * 1.2 ** level)}%` });
  });
  emitter.on('zoom-in', zoom(0.5));
  emitter.on('zoom-out', zoom(-0.5));
  emitter.on('zoom-reset', zoom(0));

  emitter.on('page-print', live(w => w.print().catch(() => {})));
  emitter.on('page-pdf', live(async (w, view) => {
    if (await window.electronAPI.invoke('page-pdf', w.getWebContentsId(), view.title)) emitter.emit('toast', { text: 'Saved as PDF' });
  }));
  emitter.on('page-pip', live(async w => {
    const done = await w.executeJavaScript(`(async () => {
      if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return true; }
      const video = [...document.querySelectorAll('video')].sort((a, b) => b.clientWidth - a.clientWidth)[0];
      if (!video) return false;
      await video.requestPictureInPicture();
      return true;
    })()`, true).catch(() => false);
    if (!done) emitter.emit('toast', { text: 'There is no video to pop out here.' });
  }));

  const copyUrl = format => () => {
    const view = state.current();
    if (!view || !web(view.url)) return;
    window.electronAPI.send('copy', format({ ...view, url: (state.settings.cleanLinks && clean(view.url)) || view.url }));
    emitter.emit('url-copied');
    emitter.emit('toast', { text: 'Address copied' });
  };
  emitter.on('url-copy', copyUrl(v => v.url));
  emitter.on('url-copy-markdown', copyUrl(v => `[${v.title.replace(/([[\]\\])/g, '\\$1')}](${v.url})`));

  emitter.on('navigate', ({ slug, expand, tab }) => {
    const target = resolve(slug, { engine: state.settings.engine, expand });
    if (!target) return;
    let view = state.current();
    if (target.type == 'cargo') {
      if (!view || tab) return create(`https://${target.page}.cargo/`);
      setPage(view, target.page, target);
      return focusView(view);
    }
    if (!view || tab) view = create(undefined, { after: view });
    load(view, target.url, { guessed: target.guessed });
    layout();
    focusView(view);
  });
  state.load = load;

  /*
    Profiles
  */
  emitter.on('profile-switch', id => {
    if (id == state.profile || store.incognito) return;
    const view = state.find(state.remembered[id]) || state.views.find(v => v.profile == id);
    if (view) activate(view.id);
    else create(undefined, { profile: id });
  });
  const cycle = by => () => {
    const list = state.profiles();
    emitter.emit('profile-switch', list[(list.findIndex(p => p.id == state.profile) + by + list.length) % list.length].id);
  };
  emitter.on('profile-next', cycle(1));
  emitter.on('profile-prev', cycle(-1));
  emitter.on('profile-removed', id => {
    state.views.filter(v => v.profile == id).forEach(v => { drop(v); v.element.remove(); });
    state.views = state.views.filter(v => v.profile != id);
    if (state.profile == id) { state.active = null; emitter.emit('profile-switch', 'default'); }
    state.changed();
  });

  /*
    Tabs nobody uses give their memory back, or close, if you asked for that.
  */
  const sweep = () => {
    const { sleep, archive } = state.settings;
    const now = Date.now();
    const shown = visible();
    let archived = 0;
    for (const view of [...state.views]) {
      if (shown.includes(view) || view.audible || view.typed || view.loading || view.dev || view.device) continue;
      const idle = now - view.used;
      if (archive && !view.pinned && idle > archive * 3600000) { remove(view.id); archived++; }
      else if (sleep && view.webview && idle > sleep * 60000) drop(view);
    }
    if (archived) emitter.emit('toast', { text: `Closed ${archived} unused tab${archived == 1 ? '' : 's'}` });
    state.changed();
  };
  state.sweep = sweep;
  setInterval(sweep, 60000);

  /*
    Start: bring back the tabs, but only load the one you are looking at.
  */
  emitter.on('ready', () => {
    let active = null;
    const profiles = state.profiles().map(p => p.id);
    const saved = store.role == 'main' ? store.get('tabs', []) : [];
    for (const entry of saved) {
      // Older versions saved plain addresses, with file:// for Cargo's pages.
      const tab = typeof entry == 'string' ? { url: entry.startsWith('file:') ? HOME : entry } : entry;
      if (!tab || !web(tab.url)) continue;
      const view = create(tab.url, { ...tab, profile: profiles.includes(tab.profile) ? tab.profile : 'default', restore: true });
      if (tab.active) active = view;
    }
    state.groups = state.groups.filter(g => state.views.some(v => v.group == g.id));
    tidySplits();
    if (!state.views.length) return create();
    // Extensions should be there for the very first page.
    const first = active || state.views[state.views.length - 1];
    state.changed();
    window.electronAPI.invoke('extensions-ready').catch(() => {}).then(() => { if (!state.active) activate((state.views.includes(first) ? first : state.views[0]).id); });
  });
};

module.exports.web = web;
