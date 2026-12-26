// Dragging tabs to another place, or onto the page for a split.

module.exports = (emitter, state, strip) => {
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
