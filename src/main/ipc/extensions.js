'use strict';
// Extensions, and AI apps using the browser.
const { BrowserWindow } = require('electron');
const extensions = require('../extensions');
const claude = require('../claude');
const { find } = require('../guests');

module.exports = bus => {
  bus.on('claude-allow', (ev, yes) => claude.set(Boolean(yes)));
  bus.handle('claude-program', () => claude.program());

  bus.on('tab-active', (ev, id) => {
    const contents = find(id, ev.sender);
    if (contents) extensions.select(contents);
  });
  bus.handle('extensions', (ev, id) => extensions.show(find(id, ev.sender)));
  bus.handle('extensions-ready', () => extensions.ready());
  bus.handle('extension-install', (ev, address) =>
    extensions.install(BrowserWindow.fromWebContents(ev.sender), address)
  );
  bus.handle('extension-remove', (ev, id) => extensions.remove(id));
  bus.handle('extension-toggle', (ev, id, yes) => extensions.toggle(id, yes));
  bus.on('extension-press', (ev, tab, id, rect) => {
    const contents = find(tab, ev.sender);
    if (contents) extensions.press(contents, id, rect);
  });
  bus.on('extension-options', (ev, tab, id) => extensions.options(find(tab, ev.sender), id));
};
