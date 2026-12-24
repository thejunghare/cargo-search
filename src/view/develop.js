// The Develop menu, the docked inspector and device mode. All of it belongs to
// one tab and goes away with it.
const html = require('xou');
const alert = require('./alert');
const icon = require('./icons');
const pages = require('./pages');
const { color } = require('../utils/source');
const { devices, networks, visions } = require('../utils/devices');
const { shortcuts, pretty } = require('../utils/shortcuts');

const api = window.electronAPI;
const BAR = 40;

pages.source = (emitter, state, view, { text = '' }) => {
  const code = html`<code></code>`;
  // Colored text, see utils/source.js for why this is safe.
  code.innerHTML = color(text);
  const lines = text.split('\n').length;
  return html`<div class="page source-page" tabindex="-1"><pre class="numbers" aria-hidden="true">${Array.from({ length: lines }, (x, i) => i + 1).join('\n')}</pre><pre>${code}</pre></div>`;
};

module.exports = (emitter, state) => {
  const toast = text => emitter.emit('toast', { text });
  const failed = err => toast(err.message.replace(/^.*?Error: /, ''));
  const idOf = view => { try { return view.webview.getWebContentsId(); } catch (err) { return null; } };
  const page = fn => async () => {
    const view = state.current();
    if (!view || view.page || !idOf(view)) return toast('Open a website first.');
    try { await fn(view, idOf(view)); } catch (err) { failed(err); }
  };

  /*
    Room for the tools around the page
  */
  const arrange = view => {
    const side = view.dev && view.dev.room ? view.dev.side : null;
    const style = view.element.style;
    style.setProperty('--right', side == 'right' ? `min(${state.settings.devSize.right}px, 70%)` : '0px');
    style.setProperty('--bottom', side == 'bottom' ? `min(${state.settings.devSize.bottom}px, 70%)` : '0px');
    style.setProperty('--top', view.device ? `${BAR}px` : '0px');
    view.element.classList.toggle('sized', Boolean(view.device));
    if (view.device) fit(view);
  };

  const drag = (ev, cursor, move, done = () => {}) => {
    ev.preventDefault();
    const from = { x: ev.clientX, y: ev.clientY };
    state.frame.classList.add('dragging');
    document.body.style.cursor = cursor;
    const go = e => move(e.clientX - from.x, e.clientY - from.y);
    const stop = () => {
      state.frame.classList.remove('dragging');
      document.body.style.cursor = '';
      window.removeEventListener('pointermove', go);
      window.removeEventListener('pointerup', stop);
      done();
    };
    window.addEventListener('pointermove', go);
    window.addEventListener('pointerup', stop);
  };

  /*
    The inspector
  */
  const close = view => {
    if (!view.dev) return;
    const { element, watch } = view.dev;
    if (watch) watch.disconnect();
    const id = idOf(view);
    view.dev = null;
    if (id) api.invoke('dev-close', id).catch(() => {});
    if (element) element.remove();
    arrange(view);
    state.changed();
  };

  // The inspector itself is drawn by the main process, on top of the window.
  // This keeps it on the room made for it here.
  let covered = false;
  const place = () => {
    const now = state.current();
    const root = document.documentElement.style;
    const box = now && now.dev && now.dev.room && !now.page ? now.dev.element.getBoundingClientRect() : null;
    root.setProperty('--lift-x', box && now.dev.side == 'right' ? `${box.width}px` : '0px');
    root.setProperty('--lift-y', box && now.dev.side == 'bottom' ? `${box.height}px` : '0px');
    const shown = state.visible();
    for (const view of state.views) {
      const { dev } = view;
      const id = dev && dev.room && dev.open && idOf(view);
      if (!id) continue;
      const { x, y, width, height } = dev.room.getBoundingClientRect();
      const at = !covered && !view.page && shown.includes(view) && !state.frame.classList.contains('fullscreen') && width > 0 ? { x, y, width, height } : null;
      const key = JSON.stringify(at);
      if (key == dev.at) continue;
      dev.at = key;
      api.invoke('dev-place', id, at).then(() => { if (at) dev.room.style.backgroundImage = ''; }, () => {});
    }
  };
  alert.watch(async on => {
    if (on) for (const view of state.visible()) {
      if (!view.dev || !view.dev.open || !view.dev.room) continue;
      const { room } = view.dev;
      const picture = await api.invoke('dev-cover', idOf(view)).catch(() => null);
      if (picture) room.style.backgroundImage = `url(${picture})`;
    }
    covered = alert.isOpen();
    place();
  });
  emitter.on('render', place);
  window.addEventListener('resize', () => requestAnimationFrame(place));

  const dock = (view, side) => {
    const move = (name, label, to) => html`<button class="tool" title="${label}" aria-label="${label}" onclick=${() => { state.set('devSide', to); close(view); inspect(view); }}>${icon(name)}</button>`;
    const grip = html`<div class="dev-grip"></div>`;
    const room = html`<div class="dev-room"></div>`;
    const element = html`<div class="inspector ${side}">${grip}<header><span>Inspector</span>${side == 'right' ? move('bottom', 'Move to the bottom', 'bottom') : move('right', 'Move to the right', 'right')}${move('window', 'Open in its own window', 'window')}<button class="tool" title="Close inspector" aria-label="Close inspector" onclick=${() => close(view)}>${icon('close')}</button></header>${room}</div>`;
    grip.addEventListener('pointerdown', ev => {
      const start = side == 'right' ? element.offsetWidth : element.offsetHeight;
      const most = (side == 'right' ? view.element.offsetWidth : view.element.offsetHeight) * 0.7;
      drag(ev, side == 'right' ? 'col-resize' : 'row-resize', (x, y) => {
        state.settings.devSize = { ...state.settings.devSize, [side]: Math.round(Math.min(most, Math.max(200, start - (side == 'right' ? x : y)))) };
        arrange(view);
      }, () => state.set('devSize', state.settings.devSize));
    });
    view.element.appendChild(element);
    const watch = new ResizeObserver(place);
    watch.observe(room);
    return { side, element, room, watch };
  };

  const inspect = async (view, options = {}) => {
    const id = idOf(view);
    if (!id || view.page) return toast('Open a website first.');
    const { devSide: side } = state.settings;
    if (!view.dev) {
      view.dev = side == 'window' ? { side } : dock(view, side);
      arrange(view);
      if (side == 'window') view.webview.addEventListener('devtools-closed', () => { if (view.dev && !view.dev.room) { view.dev = null; state.changed(); } }, { once: true });
    }
    const { dev } = view;
    dev.open = true;
    try {
      const opened = api.invoke('dev-open', id, Boolean(dev.room), options);
      place();
      await opened;
    } catch (err) { failed(err); }
    state.changed();
  };
  const panel = name => page(view => inspect(view, { panel: name }));

  emitter.on('webview-devtools', () => {
    const view = state.current();
    if (view && view.dev) close(view);
    else if (view) inspect(view);
  });
  emitter.on('dev-pick', panel('pick'));
  emitter.on('dev-console', panel('console'));
  emitter.on('dev-network', panel('network'));
  emitter.on('dev-debugger', panel('sources'));
  api.receive('inspect', (contents, point) => {
    const view = state.views.find(v => idOf(v) == contents);
    if (view) inspect(view, { point });
    else api.invoke('dev-open', contents, null, { point }).catch(failed);
  });

  /*
    Simulated conditions
  */
  const pretend = view => {
    const id = idOf(view);
    if (id) return api.invoke('dev-simulate', id, { device: view.device, sim: view.sim || {} }).catch(failed);
  };
  const condition = async (view, key, value, reload) => {
    view.sim = { ...view.sim, [key]: value };
    for (const k of Object.keys(view.sim)) if (!view.sim[k]) delete view.sim[k];
    await pretend(view);
    if (reload && view.webview) view.webview.reload();
    state.changed();
  };

  emitter.on('dev-simulate', page(view => {
    const sim = view.sim || {};
    const flip = (key, label, value = true, reload = false) => ({ label, checked: sim[key] === value, run: () => condition(view, key, sim[key] === value ? null : value, reload) });
    emitter.emit('popup', {
      anchor: document.querySelector('.develop-button:not([hidden])'), align: 'right', x: innerWidth / 2 - 130, y: 60,
      items: [
        flip('scheme', 'Dark theme', 'dark'), flip('scheme', 'Light theme', 'light'), flip('motion', 'Reduced motion'), flip('print', 'Print styles'), '-',
        ...Object.entries(networks).map(([id, n]) => flip('network', n.name, id)), flip('cache', 'Without cache'), flip('slow', 'Four times slower computer'), '-',
        flip('scripts', 'Without JavaScript', true, true), '-',
        ...Object.entries(visions).map(([id, name]) => flip('vision', name, id)), '-',
        Object.keys(sim).length && { label: 'Back to normal', run: async () => { const { scripts } = sim; view.sim = {}; await pretend(view); if (scripts) view.webview.reload(); state.changed(); } }
      ]
    });
  }));

  /*
    Device mode: the page in the size, and with the manners, of another screen
  */
  const fit = view => {
    const d = view.device;
    const area = view.dev && view.dev.room ? view.dev : null;
    const width = view.element.clientWidth - (area && area.side == 'right' ? area.element.offsetWidth : 0) - 48;
    const height = view.element.clientHeight - BAR - (area && area.side == 'bottom' ? area.element.offsetHeight : 0) - 48;
    if (width < 1 || height < 1) return;
    const scale = Math.max(0.1, Math.min(1, width / d.width, height / d.height));
    view.element.style.setProperty('--w', `${d.width * scale}px`);
    view.element.style.setProperty('--h', `${d.height * scale}px`);
    if (view.screen) view.screen.zoom.textContent = `${Math.round(scale * 100)}%`;
    if (d.scale != scale) { d.scale = scale; pretend(view); }
  };

  const measure = async (view, change, reload) => {
    Object.assign(view.device, change);
    view.screen.draw();
    fit(view);
    await pretend(view);
    if (reload && view.webview) view.webview.reload();
  };

  const leave = async view => {
    if (!view.device) return;
    const agent = view.device.agent;
    view.screen.bar.remove();
    view.screen.grip.remove();
    view.screen.watch.disconnect();
    view.device = view.screen = null;
    arrange(view);
    await pretend(view);
    if (agent && view.webview) view.webview.reload();
    state.changed();
  };

  const enter = async view => {
    const start = state.settings.device || { name: '', width: 390, height: 844, dpr: 2, mobile: true, touch: true, agent: '' };
    view.device = { ...start, scale: null };
    const choose = html`<select aria-label="Device"><option value="">Any size</option>${devices.map(d => html`<option value="${d.name}">${d.name}</option>`)}</select>`;
    choose.addEventListener('change', () => {
      const d = devices.find(x => x.name == choose.value);
      const before = view.device.agent;
      if (d) measure(view, { ...d, touch: d.mobile }, before != d.agent);
      else measure(view, { name: '', agent: '' }, Boolean(before));
    });
    const size = (key, label) => {
      const input = html`<input type="number" min="50" max="9999" aria-label="${label}">`;
      input.addEventListener('change', () => { const n = Math.round(Number(input.value)); if (n >= 50 && n <= 9999) measure(view, { [key]: n, name: '' }); else input.value = view.device[key]; });
      return input;
    };
    const width = size('width', 'Width');
    const height = size('height', 'Height');
    const ratio = html`<select aria-label="Pixel ratio" title="Pixel ratio">${[1, 1.5, 2, 2.625, 3, 4].map(n => html`<option value="${String(n)}">${n}x</option>`)}</select>`;
    ratio.addEventListener('change', () => measure(view, { dpr: Number(ratio.value) }));
    const speed = html`<select aria-label="Connection"><option value="">Full speed</option>${Object.entries(networks).map(([id, n]) => html`<option value="${id}">${n.name}</option>`)}</select>`;
    speed.addEventListener('change', () => condition(view, 'network', speed.value || null));
    const touch = html`<button class="tool" title="Touch instead of a mouse" aria-label="Touch" onclick=${() => measure(view, { touch: !view.device.touch, mobile: !view.device.touch })}>${icon('touch')}</button>`;
    const zoom = html`<span class="zoom"></span>`;
    const bar = html`<div class="device-bar" role="toolbar" aria-label="Device mode">${choose}${width}<span>×</span>${height}
      <button class="tool" title="Rotate" aria-label="Rotate" onclick=${() => measure(view, { width: view.device.height, height: view.device.width })}>${icon('rotate')}</button>
      ${ratio}${speed}${touch}${zoom}
      <button class="tool" title="Picture of the whole page" aria-label="Take a picture" onclick=${() => emitter.emit('dev-picture')}>${icon('camera')}</button>
      <button class="tool" title="Leave device mode" aria-label="Leave device mode" onclick=${() => leave(view)}>${icon('close')}</button></div>`;
    const grip = html`<div class="device-grip" title="Drag to resize"></div>`;
    grip.addEventListener('pointerdown', ev => {
      const { width: w, height: h, scale } = view.device;
      // The page stays in the middle, so its edge moves half as far.
      drag(ev, 'nwse-resize', (x, y) => measure(view, { name: '', width: Math.max(50, Math.round(w + 2 * x / scale)), height: Math.max(50, Math.round(h + y / scale)) }));
    });
    const watch = new ResizeObserver(() => view.device && fit(view));
    const draw = () => {
      const { screen: s, device: d } = view;
      if (!s) return;
      choose.value = d.name; width.value = d.width; height.value = d.height;
      ratio.value = String(d.dpr);
      touch.classList.toggle('on', Boolean(d.touch));
      speed.value = (view.sim || {}).network || '';
      const { scale, ...rest } = d;
      state.set('device', rest);
    };
    view.screen = { bar, grip, watch, zoom, draw };
    view.element.append(bar, grip);
    draw();
    arrange(view);
    watch.observe(view.element);
    await pretend(view);
    if (view.device && view.device.agent) view.webview.reload();
    state.changed();
  };
  emitter.on('dev-device', page(view => (view.device ? leave(view) : enter(view))));

  /*
    Tools on the page
  */
  const overlay = name => page(async (view, id) => {
    const on = await api.invoke('dev-overlay', id, name);
    if (name == 'measure' && on) { view.webview.focus(); toast('Drag to measure. Escape ends it.'); }
  });
  emitter.on('dev-rulers', overlay('rulers'));
  emitter.on('dev-measure', overlay('measure'));
  emitter.on('dev-outline', overlay('outline'));

  emitter.on('dev-color', async () => {
    const found = await api.invoke('dev-color').catch(failed);
    if (!found) return;
    api.send('copy', found);
    toast(`${found} copied`);
  });
  emitter.on('dev-picture', page(async (view, id) => { if (await api.invoke('dev-picture', id, view.title)) toast('Picture saved'); }));
  emitter.on('dev-source', page(async (view, id) => {
    const text = await api.invoke('dev-source', id);
    emitter.emit('tabs-page', { page: 'source', title: `Source of ${view.title}`, url: `view-source:${view.url}`, data: { text } });
  }));
  emitter.on('dev-cargo', () => api.invoke('dev-cargo').catch(failed));

  emitter.on('extension-develop', async () => {
    try {
      const name = await api.invoke('extension-develop');
      if (name) { toast(`${name} is running`); emitter.emit('extensions-toggle'); }
    } catch (err) { failed(err); }
  });

  /*
    The menu
  */
  const button = html`<button class="tool develop-button" title="Develop" aria-label="Develop" onclick=${() => menu()} hidden>${icon('code')}</button>`;
  state.frame.querySelector('.chat-button').before(button);
  const menu = async () => {
    const view = state.current();
    const id = view && !view.page && idOf(view);
    const on = id ? await api.invoke('dev-overlays', id).catch(() => []) : [];
    const entry = (name, checked) => {
      const s = shortcuts.find(x => x.id == name);
      return { label: s.label, key: pretty(s.keys[0], pages.mac), checked, disabled: !id && !['dev-color', 'dev-cargo'].includes(name), run: () => emitter.emit(name) };
    };
    emitter.emit('popup', { anchor: button.hidden ? null : button, align: 'right', x: innerWidth / 2 - 130, y: 60, items: [
      entry('webview-devtools', Boolean(view && view.dev)), entry('dev-pick'), entry('dev-console'), entry('dev-debugger'), entry('dev-network'), '-',
      entry('dev-device', Boolean(view && view.device)), { ...entry('dev-simulate', Boolean(view && view.sim && Object.keys(view.sim).length)), keep: true }, '-',
      entry('dev-color'), entry('dev-rulers', on.includes('rulers')), entry('dev-measure', on.includes('measure')), entry('dev-outline', on.includes('outline')), '-',
      entry('dev-picture'), entry('dev-source'), '-', { label: 'Extension from a folder', run: () => emitter.emit('extension-develop') }, entry('dev-cargo')
    ] });
  };

  emitter.on('render', () => {
    const view = state.current();
    // A page that pretends always shows it, so it is never a mystery later.
    const pretending = Boolean(view && !view.page && (view.device || (view.sim && Object.keys(view.sim).length)));
    button.hidden = !state.settings.developer && !pretending;
    button.classList.toggle('on', pretending);
  });

  // The website behind a tab is gone: asleep, crashed or closed.
  emitter.on('view-dropped', view => {
    if (view.dev && view.dev.element) { view.dev.watch.disconnect(); view.dev.element.remove(); }
    if (view.screen) { view.screen.bar.remove(); view.screen.grip.remove(); view.screen.watch.disconnect(); }
    view.dev = view.device = view.screen = view.sim = null;
    arrange(view);
  });

  const trust = () => api.send('dev-trust', state.settings.localCertificates);
  trust();
  emitter.on('settings-changed', key => { if (key == 'localCertificates') trust(); });
};
