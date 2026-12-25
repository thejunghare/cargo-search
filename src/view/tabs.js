const html = require('xou');
const icon = require('./icons');
const store = require('./utils/store');
const { host } = require('../utils/address');

const COLORS = ['sky', 'mint', 'lemon', 'peach', 'rose', 'violet', 'graphite'];

module.exports = (emitter, state) => {
  const element = html`<nav id="tabs" aria-label="Tabs">
    <div class="pinned" role="tablist"></div>
    <div class="tabs-bar" role="tablist"></div>
    <button class="tool new-tab" title="New tab" onclick=${() => emitter.emit('tabs-create')}>${icon('plus')}<span>New tab</span></button>
    <div class="drag"></div>
  </nav>`;
  state.frame.prepend(element);
  const pinned = element.querySelector('.pinned');
  const bar = element.querySelector('.tabs-bar');
  // In the toolbar, because it says who you are and when you are incognito.
  const profile = html`<button id="profile" class="tool" onclick=${ev => profileMenu(ev.currentTarget)}></button>`;
  emitter.on('ready', () => state.frame.querySelector('#menu-button').before(profile));
  const nodes = new Map();
  let settled = false; // tabs of the last session are just there, new ones arrive
  emitter.on('ready', () => setTimeout(() => { settled = true; }, 500));

  // While you close tabs with the pointer, the rest keep their width, so the
  // next close button ends up under it.
  const hold = () => {
    if (state.settings.sidebar) return;
    const all = [...bar.querySelectorAll('.tab')];
    const widths = all.map(n => n.offsetWidth);
    all.forEach((n, i) => { n.style.width = `${widths[i]}px`; n.style.flex = 'none'; });
  };
  element.addEventListener('mouseleave', () => {
    for (const n of bar.querySelectorAll('.tab')) n.style.width = n.style.flex = '';
    emitter.emit('tab-hover');
  });
  element.addEventListener('mouseenter', () => emitter.emit('tabs-near'));
  let dragging = null;

  element.addEventListener('wheel', ev => {
    if (!state.settings.sidebar && !ev.deltaX) bar.scrollLeft += ev.deltaY;
  }, { passive: true });
  element.addEventListener('dblclick', ev => { if (ev.target == element || ev.target.className == 'drag') emitter.emit('tabs-create'); });

  const favicon = view => {
    const holder = html`<span class="favicon"></span>`;
    if (view.page || !view.favicon) holder.appendChild(view.page ? icon('train') : icon('globe'));
    else {
      const img = document.createElement('img');
      img.alt = '';
      img.onerror = () => { holder.replaceChildren(icon('globe')); };
      img.src = view.favicon;
      holder.appendChild(img);
    }
    return holder;
  };
  state.favicon = favicon;

  // A tab's element is kept and only touched where something changed, so a busy
  // page that keeps renaming itself does not redraw the whole strip.
  const draw = view => {
    let node = nodes.get(view.id);
    if (!node) {
      const root = html`<div class="tab" role="tab" draggable="true" tabindex="-1">
        <span class="icons"></span><span class="title"></span>
        <button class="sound" title="Mute tab" onclick=${ev => { ev.stopPropagation(); emitter.emit('tabs-mute', view.id); }}></button>
        <button class="close" title="Close tab" onclick=${ev => { ev.stopPropagation(); hold(); emitter.emit('webview-remove', view.id); }}>${icon('close')}</button>
      </div>`;
      root.addEventListener('mousedown', ev => {
        if (ev.button == 0 && !ev.target.closest('button')) emitter.emit('webview-change', view.id);
        if (ev.button == 1) { ev.preventDefault(); emitter.emit('webview-remove', view.id); }
      });
      root.addEventListener('mouseenter', () => { if (!dragging) emitter.emit('tab-hover', { view, node: root }); });
      root.addEventListener('mouseleave', () => emitter.emit('tab-hover'));
      // After the page took the focus, which happens a moment after the click.
      root.addEventListener('dblclick', ev => { if (!ev.target.closest('button')) setTimeout(() => renameTab(view), 60); });
      if (settled && !matchMedia('(prefers-reduced-motion: reduce)').matches) root.animate([{ opacity: 0, transform: 'scale(0.92)' }, {}], { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
      root.addEventListener('contextmenu', ev => { ev.preventDefault(); tabMenu(view, ev.clientX, ev.clientY); });
      root.addEventListener('dragstart', ev => {
        dragging = view.id;
        ev.dataTransfer.effectAllowed = 'move';
        ev.dataTransfer.setData('text/plain', view.url);
        setTimeout(() => state.frame.classList.add('dragging'), 0);
      });
      root.addEventListener('dragend', stop);
      root.addEventListener('dragover', ev => {
        if (!dragging || dragging == view.id) return;
        ev.preventDefault();
        root.classList.toggle('drop-after', after(ev, root));
        root.classList.toggle('drop-before', !after(ev, root));
      });
      root.addEventListener('dragleave', () => root.classList.remove('drop-after', 'drop-before'));
      root.addEventListener('drop', ev => {
        ev.preventDefault();
        emitter.emit('tabs-move', { id: dragging, target: view.id, after: after(ev, root) });
        stop();
      });
      node = { root, title: root.querySelector('.title'), icons: root.querySelector('.icons'), sound: root.querySelector('.sound'), seen: {} };
      nodes.set(view.id, node);
    }

    const title = view.name || view.title || 'New Tab';
    const active = view.id == state.active;
    const muted = view.muted || state.siteMuted(view);
    const now = { title, icon: view.page || view.favicon, loading: view.loading && !view.page, sound: muted ? 'mute' : view.audible ? 'sound' : '' };
    const { seen } = node;
    if (seen.title !== now.title) { node.title.textContent = title; node.root.setAttribute('aria-label', title); }
    if (seen.icon !== now.icon || seen.loading !== now.loading) node.icons.replaceChildren(now.loading ? html`<span class="spinner"></span>` : favicon(view));
    if (seen.sound !== now.sound) { node.sound.replaceChildren(...(now.sound ? [icon(now.sound)] : [])); node.sound.hidden = !now.sound; }
    node.seen = now;
    node.root.className = `tab${active ? ' active' : ''}${view.webview || view.page ? '' : ' asleep'}${view.split ? ' in-split' : ''}`;
    node.root.setAttribute('aria-selected', active);
    return node.root;
  };

  const after = (ev, root) => {
    const box = root.getBoundingClientRect();
    return state.settings.sidebar ? ev.clientY > box.top + box.height / 2 : ev.clientX > box.left + box.width / 2;
  };
  const stop = () => {
    dragging = null;
    state.frame.classList.remove('dragging');
    element.querySelectorAll('.drop-after, .drop-before').forEach(n => n.classList.remove('drop-after', 'drop-before'));
  };

  // Dropping a tab on the page opens both side by side.
  state.panes.addEventListener('dragover', ev => { if (dragging && dragging != state.active) ev.preventDefault(); });
  state.panes.addEventListener('drop', ev => { ev.preventDefault(); if (dragging) emitter.emit('split-tab', dragging); stop(); });

  // Only moves elements that are in the wrong place.
  const place = (parent, children) => {
    children.forEach((child, i) => { if (parent.children[i] != child) parent.insertBefore(child, parent.children[i] || null); });
    while (parent.children.length > children.length) parent.lastChild.remove();
  };

  const groupHead = group => {
    const size = state.views.filter(v => v.group == group.id).length;
    const head = html`<button class="group ${group.color} ${group.collapsed ? 'collapsed' : ''}" title="${group.name}" onclick=${() => {
      const inside = (state.current() || {}).group == group.id;
      if (inside && !group.collapsed) {
        const other = state.shown().find(v => v.group != group.id);
        if (!other) return;
        emitter.emit('webview-change', other.id);
      }
      group.collapsed = !group.collapsed;
      state.changed();
    }}><i></i><span>${group.name}</span>${group.collapsed ? html`<b>${size}</b>` : ''}</button>`;
    head.addEventListener('contextmenu', ev => { ev.preventDefault(); groupMenu(group, ev.clientX, ev.clientY); });
    return head;
  };

  let last = null;
  emitter.on('render', () => {
    const views = state.shown();
    for (const id of nodes.keys()) if (!state.find(id)) nodes.delete(id);
    place(pinned, views.filter(v => v.pinned).map(draw));

    const children = [];
    const drawn = new Set();
    for (const view of views.filter(v => !v.pinned)) {
      const group = state.groups.find(g => g.id == view.group);
      if (!group) { children.push(draw(view)); continue; }
      if (drawn.has(group.id)) continue;
      drawn.add(group.id);
      const box = html`<div class="tab-group ${group.color}">${groupHead(group)}</div>`;
      if (!group.collapsed) box.append(...views.filter(v => v.group == group.id && !v.pinned).map(draw));
      children.push(box);
    }
    place(bar, children);

    if (last != state.active) {
      last = state.active;
      const node = nodes.get(state.active);
      if (node) node.root.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    const current = state.profiles().find(p => p.id == state.profile) || state.profiles()[0];
    profile.hidden = !store.incognito && state.profiles().length < 2;
    profile.title = store.incognito ? 'Incognito' : current.name;
    profile.replaceChildren(store.incognito ? icon('incognito') : html`<i class="swatch ${current.color}"></i>`, html`<span>${profile.title}</span>`);
  });

  /*
    Menus
  */
  const profileMenu = anchor => {
    if (store.incognito) return;
    emitter.emit('popup', {
      anchor,
      items: [
        ...state.profiles().map(p => ({ label: p.name, color: p.color, checked: p.id == state.profile, keep: true, run: () => emitter.emit('profile-switch', p.id) })),
        '-', { label: 'Manage profiles', keep: true, run: () => emitter.emit('settings-toggle', 'profiles') }
      ]
    });
  };
  emitter.on('profile-menu', profileMenu);

  const rename = (anchor, value, done) => {
    const input = html`<input class="rename" type="text" value="${value}" aria-label="Name">`;
    const finish = save => {
      if (!input.isConnected) return;
      input.onblur = null;
      input.remove();
      if (save) done(input.value.trim());
      state.changed();
    };
    input.onkeydown = ev => { if (ev.key == 'Enter') finish(true); if (ev.key == 'Escape') finish(false); ev.stopPropagation(); };
    // A website takes the focus a moment after its tab was clicked. Take it back.
    const opened = Date.now();
    input.onblur = () => (Date.now() - opened < 400 ? setTimeout(() => input.focus()) : finish(true));
    const box = anchor.getBoundingClientRect();
    Object.assign(input.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${Math.max(140, box.width)}px`, height: `${box.height}px` });
    document.body.appendChild(input);
    input.focus();
    input.select();
  };

  const renameTab = view => rename(nodes.get(view.id).root, view.name || view.title, name => { view.name = name && name != view.title ? name : null; });

  const toGroup = (view, group) => {
    view.pinned = false;
    view.group = group.id;
    // Keep a group's tabs next to each other.
    const mates = state.views.filter(v => v.group == group.id && v != view);
    if (mates.length) {
      state.views.splice(state.views.indexOf(view), 1);
      state.views.splice(state.views.indexOf(mates[mates.length - 1]) + 1, 0, view);
    }
    state.changed();
  };
  const newGroup = view => {
    const used = state.groups.length;
    const group = { id: `g${Date.now()}`, name: host(view.url).split('.')[0] || 'Group', color: COLORS[used % 6], collapsed: false };
    state.groups.push(group);
    toGroup(view, group);
    return group;
  };
  emitter.on('tabs-group', () => {
    const view = state.current();
    if (!view) return;
    if (view.group) view.group = null;
    else newGroup(view);
    state.groups = state.groups.filter(g => state.views.some(v => v.group == g.id));
    state.changed();
  });

  const tabMenu = (view, x, y) => {
    const site = host(view.url);
    emitter.emit('popup', {
      x, y,
      items: [
        { label: view.pinned ? 'Unpin' : 'Pin', run: () => emitter.emit('tabs-pin', view.id) },
        { label: 'Rename', keep: true, run: () => renameTab(view) },
        { label: 'Duplicate', run: () => emitter.emit('tabs-create', view.url) },
        view.split
          ? { label: 'Separate from split', run: () => emitter.emit('split-remove', view.id) }
          : { label: 'Open in split view', disabled: view.id == state.active, run: () => emitter.emit('split-tab', view.id) },
        '-',
        { label: 'New group with this tab', run: () => newGroup(view) },
        ...state.groups.filter(g => g.id != view.group && state.views.some(v => v.group == g.id && v.profile == view.profile)).map(g => ({ label: `Move to ${g.name}`, color: g.color, run: () => toGroup(view, g) })),
        view.group ? { label: 'Remove from group', run: () => { view.group = null; state.changed(); } } : null,
        '-',
        { label: view.muted ? 'Unmute tab' : 'Mute tab', run: () => emitter.emit('tabs-mute', view.id) },
        site && !view.page ? { label: `${state.siteMuted(view) ? 'Unmute' : 'Mute'} ${site}`, run: () => emitter.emit('site-mute', view.id) } : null,
        '-',
        { label: 'Close', run: () => emitter.emit('webview-remove', view.id) },
        { label: 'Close other tabs', run: () => state.shown().filter(v => v != view && !v.pinned).forEach(v => emitter.emit('webview-remove', v.id)) }
      ]
    });
  };

  const groupMenu = (group, x, y) => emitter.emit('popup', {
    x, y,
    items: [
      { label: 'Rename group', keep: true, run: () => rename([...element.querySelectorAll('.group')].find(n => n.title == group.name), group.name, name => { group.name = name || group.name; }) },
      { label: 'Ask about this group', keep: true, run: () => emitter.emit('chat-attach-group', group.id) },
      '-',
      ...COLORS.map(color => ({ label: color[0].toUpperCase() + color.slice(1), color, checked: group.color == color, run: () => { group.color = color; state.changed(); } })),
      '-',
      { label: 'Ungroup', run: () => { state.views.forEach(v => { if (v.group == group.id) v.group = null; }); state.changed(); } },
      { label: 'Close group', run: () => state.views.filter(v => v.group == group.id).forEach(v => emitter.emit('webview-remove', v.id)) }
    ]
  });
};
