// Dragging tabs to another place, or onto the page for a split.

module.exports = (emitter, state, strip) => {
  let link = null;
  const draggedURL = ev => {
    const data = ev.dataTransfer;
    if (!data) return null;
    const text = data.getData('text/uri-list').split(/\s+/)[0] || data.getData('text/plain').trim();
    return /^https?:/i.test(text) ? text : null;
  };
  const clearLink = () => {
    link = null;
    strip.element.classList.remove('link-drop');
  };
  const openLink = (url, title = '') => {
    if (!/^https?:/i.test(url)) return;
    emitter.emit('tabs-open', { url, title });
  };

  // The browser reports a link as it leaves the guest webview. A normal
  // DataTransfer fallback also accepts a link dragged in from another app.
  emitter.on('link-drag', data => {
    link = data && /^https?:/i.test(data.url) ? data : null;
    if (!link) clearLink();
  });
  strip.element.addEventListener(
    'dragover',
    ev => {
      const url = (link && link.url) || draggedURL(ev);
      if (!state.settings.sidebar || !url) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'link';
      strip.element.classList.add('link-drop');
    },
    { capture: true }
  );
  strip.element.addEventListener(
    'dragleave',
    ev => {
      if (!strip.element.contains(ev.relatedTarget)) clearLink();
    },
    { capture: true }
  );
  strip.element.addEventListener(
    'drop',
    ev => {
      const url = (link && link.url) || draggedURL(ev);
      const title = (link && link.title) || '';
      if (!state.settings.sidebar || !url) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      clearLink();
      openLink(url, title);
    },
    { capture: true }
  );

  const after = (ev, root) => {
    const box = root.getBoundingClientRect();
    return state.settings.sidebar
      ? ev.clientY > box.top + box.height / 2
      : ev.clientX > box.left + box.width / 2;
  };
  const stop = () => {
    strip.dragging = null;
    state.frame.classList.remove('dragging');
    strip.element
      .querySelectorAll('.drop-after, .drop-before')
      .forEach(n => n.classList.remove('drop-after', 'drop-before'));
  };

  // Dropping a tab on the page opens both side by side.
  state.panes.addEventListener('dragover', ev => {
    if (strip.dragging && strip.dragging != state.active) ev.preventDefault();
  });
  state.panes.addEventListener('drop', ev => {
    ev.preventDefault();
    if (strip.dragging) emitter.emit('split-tab', strip.dragging);
    stop();
  });

  // Only moves elements that are in the wrong place.
  const place = (parent, children) => {
    children.forEach((child, i) => {
      if (parent.children[i] != child) parent.insertBefore(child, parent.children[i] || null);
    });
    while (parent.children.length > children.length) parent.lastChild.remove();
  };

  Object.assign(strip, { after, stop, place });
};
