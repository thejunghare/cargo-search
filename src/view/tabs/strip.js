// Drawing the tabs, and only what changed.
const html = require('xou');
const icon = require('../icons');
const store = require('../utils/store');

module.exports = (emitter, state, strip) => {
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
  const profile = html`<button id="profile" class="tool" onclick=${ev => strip.profileMenu(ev.currentTarget)}></button>`;
  emitter.on('ready', () => state.frame.querySelector('#menu-button').before(profile));
  const nodes = new Map();
  let settled = false; // tabs of the last session are just there, new ones arrive
  emitter.on('ready', () =>
    setTimeout(() => {
      settled = true;
    }, 500)
  );

  // While you close tabs with the pointer, the rest keep their width, so the
  // next close button ends up under it.
  const hold = () => {
    if (state.settings.sidebar) return;
    const all = [...bar.querySelectorAll('.tab')];
    const widths = all.map(n => n.offsetWidth);
    all.forEach((n, i) => {
      n.style.width = `${widths[i]}px`;
      n.style.flex = 'none';
    });
  };
  element.addEventListener('mouseleave', () => {
    for (const n of bar.querySelectorAll('.tab')) n.style.width = n.style.flex = '';
    emitter.emit('tab-hover');
  });
  element.addEventListener('mouseenter', () => emitter.emit('tabs-near'));
  strip.dragging = null;

  element.addEventListener(
    'wheel',
    ev => {
      if (!state.settings.sidebar && !ev.deltaX) bar.scrollLeft += ev.deltaY;
    },
    { passive: true }
  );
  element.addEventListener('dblclick', ev => {
    if (ev.target == element || ev.target.className == 'drag') emitter.emit('tabs-create');
  });

  const favicon = view => {
    const holder = html`<span class="favicon"></span>`;
    if (view.page || !view.favicon) holder.appendChild(view.page ? icon('train') : icon('globe'));
    else {
      const img = document.createElement('img');
      img.alt = '';
      img.onerror = () => {
        holder.replaceChildren(icon('globe'));
      };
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
        <button class="sound" title="Mute tab" onclick=${ev => {
          ev.stopPropagation();
          emitter.emit('tabs-mute', view.id);
        }}></button>
        <button class="close" title="Close tab" onclick=${ev => {
          ev.stopPropagation();
          hold();
          emitter.emit('webview-remove', view.id);
        }}>${icon('close')}</button>
      </div>`;
      root.addEventListener('mousedown', ev => {
        if (ev.button == 0 && !ev.target.closest('button')) emitter.emit('webview-change', view.id);
        if (ev.button == 1) {
          ev.preventDefault();
          emitter.emit('webview-remove', view.id);
        }
      });
      root.addEventListener('mouseenter', () => {
        if (!strip.dragging) emitter.emit('tab-hover', { view, node: root });
      });
      root.addEventListener('mouseleave', () => emitter.emit('tab-hover'));
      // After the page took the focus, which happens a moment after the click.
      root.addEventListener('dblclick', ev => {
        if (!ev.target.closest('button')) setTimeout(() => strip.renameTab(view), 60);
      });
      if (settled && !matchMedia('(prefers-reduced-motion: reduce)').matches)
        root.animate([{ opacity: 0, transform: 'scale(0.92)' }, {}], {
          duration: 180,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
        });
      root.addEventListener('contextmenu', ev => {
        ev.preventDefault();
        strip.tabMenu(view, ev.clientX, ev.clientY);
      });
      root.addEventListener('dragstart', ev => {
        strip.dragging = view.id;
        ev.dataTransfer.effectAllowed = 'move';
        ev.dataTransfer.setData('text/plain', view.url);
        setTimeout(() => state.frame.classList.add('dragging'), 0);
      });
      root.addEventListener('dragend', strip.stop);
      root.addEventListener('dragover', ev => {
        if (!strip.dragging || strip.dragging == view.id) return;
        ev.preventDefault();
        root.classList.toggle('drop-after', strip.after(ev, root));
        root.classList.toggle('drop-before', !strip.after(ev, root));
      });
      root.addEventListener('dragleave', () => root.classList.remove('drop-after', 'drop-before'));
      root.addEventListener('drop', ev => {
        ev.preventDefault();
        emitter.emit('tabs-move', { id: strip.dragging, target: view.id, after: strip.after(ev, root) });
        strip.stop();
      });
      node = {
        root,
        title: root.querySelector('.title'),
        icons: root.querySelector('.icons'),
        sound: root.querySelector('.sound'),
        seen: {}
      };
      nodes.set(view.id, node);
    }

    const title = view.name || view.title || 'New Tab';
    const active = view.id == state.active;
    const muted = view.muted || state.siteMuted(view);
    const now = {
      title,
      icon: view.page || view.favicon,
      loading: view.loading && !view.page,
      sound: muted ? 'mute' : view.audible ? 'sound' : ''
    };
    const { seen } = node;
    if (seen.title !== now.title) {
      node.title.textContent = title;
      node.root.setAttribute('aria-label', title);
    }
    if (seen.icon !== now.icon || seen.loading !== now.loading)
      node.icons.replaceChildren(now.loading ? html`<span class="spinner"></span>` : favicon(view));
    if (seen.sound !== now.sound) {
      node.sound.replaceChildren(...(now.sound ? [icon(now.sound)] : []));
      node.sound.hidden = !now.sound;
    }
    node.seen = now;
    node.root.className = `tab${active ? ' active' : ''}${view.webview || view.page ? '' : ' asleep'}${view.split ? ' in-split' : ''}`;
    node.root.setAttribute('aria-selected', active);
    return node.root;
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
    head.addEventListener('contextmenu', ev => {
      ev.preventDefault();
      strip.groupMenu(group, ev.clientX, ev.clientY);
    });
    return head;
  };

  let last = null;
  emitter.on('render', () => {
    const views = state.shown();
    for (const id of nodes.keys()) if (!state.find(id)) nodes.delete(id);
    strip.place(pinned, views.filter(v => v.pinned).map(draw));

    const children = [];
    const drawn = new Set();
    for (const view of views.filter(v => !v.pinned)) {
      const group = state.groups.find(g => g.id == view.group);
      if (!group) {
        children.push(draw(view));
        continue;
      }
      if (drawn.has(group.id)) continue;
      drawn.add(group.id);
      const box = html`<div class="tab-group ${group.color}">${groupHead(group)}</div>`;
      if (!group.collapsed) box.append(...views.filter(v => v.group == group.id && !v.pinned).map(draw));
      children.push(box);
    }
    strip.place(bar, children);

    if (last != state.active) {
      last = state.active;
      const node = nodes.get(state.active);
      if (node) node.root.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    const current = state.profiles().find(p => p.id == state.profile) || state.profiles()[0];
    profile.hidden = !store.incognito && state.profiles().length < 2;
    profile.title = store.incognito ? 'Incognito' : current.name;
    profile.replaceChildren(
      store.incognito ? icon('incognito') : html`<i class="swatch ${current.color}"></i>`,
      html`<span>${profile.title}</span>`
    );
  });

  Object.assign(strip, { element, nodes });
};
