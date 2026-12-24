'use strict';
const { match } = require('../utils/shortcuts');

const mac = process.platform == 'darwin';

// Websites get the keyboard first in a <webview>, so the interface never sees
// those keys. Catching them here makes every shortcut work everywhere.
let paused = false; // while Settings records new keys

// `only` limits which shortcuts are taken from the page.
module.exports = (contents, send, only) => {
  let alt = false;
  let switching = false;

  contents.on('before-input-event', (ev, input) => {
    if (paused) { alt = false; return; }
    if (input.type == 'keyUp') {
      if (input.key == 'Alt' && alt && !only) send('shortcut', 'menu-toggle');
      if (input.key == 'Control' && switching) {
        switching = false;
        send('shortcut', 'tabs-switch-commit');
      }
      alt = false;
      return;
    }

    if (input.type != 'keyDown' && input.type != 'rawKeyDown') return;

    // Alt opens the menu, but only when it is tapped on its own.
    alt = input.key == 'Alt' && !input.control && !input.meta && !input.shift && !input.isAutoRepeat;

    const found = match(input, mac);
    if (!found || found.soft || (only && !only.test(found.id))) return;

    ev.preventDefault();
    if (found.id.startsWith('tabs-switch')) switching = true;
    send('shortcut', found.id, found.value);
  });

  contents.on('input-event', (ev, input) => {
    if (input.type == 'mouseDown') alt = false;
  });
};
module.exports.pause = yes => { paused = yes; };
