'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { app, ipcMain, nativeImage, session, dialog, nativeTheme, safeStorage, clipboard, screen, BrowserWindow } = require('electron');
const window = require('../window');
const chats = require('./chats');
const downloads = require('./downloads');
const extensions = require('./extensions');
const claude = require('./claude');
const tray = require('./tray');
const { find, allowed, forget } = require('./guests');
const privacy = require('./privacy');
const engine = require('./engine');
const keys = require('./keys');
const menu = require('./menu');
const { customize } = require('../utils/shortcuts');
const importing = require('./import');
const develop = require('./develop');
const account = require('./account');
const overlays = require('./overlays');

const { providers } = require('../utils/providers');

// One encrypted file per provider. Claude's kept its old name.
const keyFile = id => {
  if (!Object.hasOwn(providers, id)) throw new Error('Unknown provider');
  return path.join(app.getPath('userData'), id == 'claude' ? 'chat-key' : `chat-key-${id}`);
};
const running = new Map();

// The system may ask you before it hands out the key, so this never blocks.
const readKey = async id => {
  try { return (await safeStorage.decryptStringAsync(await fs.promises.readFile(keyFile(id)))).result; } catch (err) { return null; }
};

const TYPES = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp'
};
const LIMIT = 15 * 1024 * 1024;

const read = file => {
  const name = path.basename(file);
  if (fs.statSync(file).size > LIMIT) return { name, error: `${name} is larger than 15 MB.` };
  const data = fs.readFileSync(file);
  const type = TYPES[path.extname(file).toLowerCase()];
  if (type) return { name, type, data: data.toString('base64') };
  if (data.subarray(0, 8000).includes(0)) return { name, error: `${name} is not a text, PDF or image file.` };
  return { name, type: 'text/plain', data: data.toString('utf8') };
};

module.exports = () => {
  // ✅ SECURITY: only Cargo's own interface may call these.
  const trusted = ev => window.owns(ev.sender) && ev.senderFrame == ev.sender.mainFrame;
  const on = (channel, fn) => ipcMain.on(channel, (ev, ...args) => { if (trusted(ev)) fn(ev, ...args); });
  const handle = (channel, fn) => ipcMain.handle(channel, (ev, ...args) => {
    if (!trusted(ev)) throw new Error('Not allowed');
    return fn(ev, ...args);
  });

  on('dark-mode', (ev, theme) => {
    if (['light', 'dark', 'system'].includes(theme)) nativeTheme.themeSource = theme;
  });
  on('window-new', () => window());
  // See view/edge.js. The buttons only exist on macOS.
  on('window-buttons', (ev, { on, low }) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (process.platform != 'darwin' || !win) return;
    win.setWindowButtonPosition({ x: 20, y: low ? 26 : 18 });
    win.setWindowButtonVisibility(Boolean(on));
  });
  handle('pointer', ev => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    const at = screen.getCursorScreenPoint();
    const { x, y } = win.getContentBounds();
    return { x: at.x - x, y: at.y - y };
  });
  on('window-incognito', () => window({ incognito: true }));
  on('copy', (ev, text) => clipboard.writeText(String(text)));
  on('download-cancel', (ev, id) => downloads.cancel(id));
  on('download-show', (ev, id) => downloads.show(id));

  const save = async (ev, name, data) => {
    const { filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(ev.sender), {
      defaultPath: path.join(app.getPath('downloads'), name.replace(/[/\\:]/g, '-').slice(0, 100))
    });
    if (filePath) await fs.promises.writeFile(filePath, typeof data == 'function' ? await data() : data);
    return Boolean(filePath);
  };

  handle('page-pdf', (ev, id, title) => {
    const contents = find(id, ev.sender);
    return contents && save(ev, `${title || 'Page'}.pdf`, () => contents.printToPDF({ printBackground: true }));
  });
  handle('export', (ev, name, text) => save(ev, String(name), String(text)));

  handle('pick-files', async ev => {
    const { filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(ev.sender), { properties: ['openFile', 'multiSelections'] });
    return filePaths.slice(0, 10).map(read);
  });

  const tab = fn => (ev, id, ...args) => {
    const contents = find(id, ev.sender);
    if (!contents || develop.isFrame(contents)) throw new Error('This page is gone.');
    return fn(contents, ev, ...args);
  };
  on('privacy', (ev, prefs) => privacy.set(prefs));
  handle('engine', (ev, check) => engine.look(check === true));
  // Small and only kept in memory, see view/touches.js.
  handle('tab-picture', tab(async contents => {
    const picture = await contents.capturePage();
    if (picture.isEmpty()) return null;
    const { width, height } = picture.getSize();
    const wide = picture.crop({ x: 0, y: 0, width, height: Math.min(height, Math.round(width * 0.6)) });
    return `data:image/jpeg;base64,${wide.resize({ width: 480 }).toJPEG(70).toString('base64')}`;
  }));
  handle('network-others', () => privacy.others());
  handle('site', tab(contents => ({ ...privacy.about(contents), allowed: allowed(contents) })));
  handle('site-forget', tab((contents, ev, permission) => forget(contents, permission)));
  handle('site-clear', tab(contents => privacy.clearSite(contents)));
  on('visit-plain', (ev, host) => privacy.visit(host));

  on('shortcuts', (ev, own) => { customize(own); menu.refresh(); });
  on('keys-pause', (ev, yes) => {
    keys.pause(yes === true);
    if (yes) ev.sender.once('did-start-navigation', () => keys.pause(false));
  });

  const picture = () => path.join(app.getPath('userData'), 'home-picture.jpg');
  handle('home-picture', async (ev, change) => {
    if (change == 'remove') await fs.promises.rm(picture(), { force: true });
    if (change == 'choose') {
      const { filePaths: [file] } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(ev.sender), { properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png'] }] });
      if (!file) return undefined;
      const image = nativeImage.createFromPath(file);
      if (image.isEmpty()) throw new Error('This picture could not be read.');
      await fs.promises.writeFile(picture(), (image.getSize().width > 2560 ? image.resize({ width: 2560, quality: 'best' }) : image).toJPEG(85));
    }
    return fs.promises.readFile(picture()).then(data => `data:image/jpeg;base64,${data.toString('base64')}`, () => null);
  });

  handle('dev-open', tab((contents, ev, docked, options) => develop.open(contents, docked, options)));
  handle('dev-close', tab(contents => develop.close(contents)));
  handle('dev-place', tab((contents, ev, box) => develop.place(contents, box)));
  handle('dev-cover', tab(contents => develop.cover(contents)));
  handle('dev-simulate', tab((contents, ev, what) => develop.simulate(contents, what)));
  handle('dev-overlay', tab((contents, ev, name) => overlays.toggle(contents, name)));
  handle('dev-overlays', tab(contents => overlays.on(contents)));
  handle('dev-source', tab(contents => develop.source(contents)));
  handle('dev-picture', tab((contents, ev, title) => save(ev, `${title || 'Page'}.png`, () => develop.picture(contents))));
  // Chromium wants a click before it lets anyone pick a color. Coming from a
  // menu or a key, this counts as one.
  handle('dev-color', ev => ev.sender.executeJavaScript('new EyeDropper().open().then(r => r.sRGBHex, () => null)', true));
  handle('dev-cargo', ev => ev.sender.openDevTools({ mode: 'detach' }));
  on('dev-trust', (ev, yes) => develop.trust(yes === true));
  handle('extension-develop', ev => extensions.develop(BrowserWindow.fromWebContents(ev.sender)));
  handle('extension-reload', (ev, id) => extensions.reload(id));
  handle('extension-inspect', (ev, id) => extensions.inspect(id));

  handle('account', (ev, action, value) => account(action, value));

  handle('import-find', () => importing.find());
  handle('import-from', (ev, id) => importing.from(id));
  handle('import-file', async ev => {
    const { filePaths: [file] } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(ev.sender), { properties: ['openFile'], filters: [{ name: 'Bookmarks', extensions: ['html', 'htm'] }] });
    return file ? importing.file(await fs.promises.readFile(file, 'utf8')) : null;
  });

  // Apple lets Safari use the passkeys saved on a Mac, and not Cargo.
  handle('safari', (ev, address) => {
    const url = new URL(address);
    if (process.platform != 'darwin' || !/^https?:$/.test(url.protocol)) throw new Error('Only websites open in Safari');
    return new Promise((resolve, reject) => execFile('/usr/bin/open', ['-b', 'com.apple.Safari', url.href], err => err ? reject(err) : resolve()));
  });

  handle('default-browser', (ev, wanted) => {
    const can = app.isPackaged;
    if (can && wanted) ['http', 'https'].forEach(s => app.setAsDefaultProtocolClient(s));
    return { can, is: can && app.isDefaultProtocolClient('https') };
  });

  const CLEAR = { history: 'your history', cookies: 'all cookies and website data', cache: 'the cache' };
  handle('clear-data', async (ev, what, profiles) => {
    if (!Object.hasOwn(CLEAR, what)) throw new Error('Unknown data');
    const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(ev.sender), {
      type: 'question', message: `Clear ${CLEAR[what]}?`, detail: `${what == 'cookies' ? 'You will be signed out of every website. ' : ''}This cannot be undone.`, buttons: ['Cancel', 'Clear'], defaultId: 0, cancelId: 0
    });
    if (response != 1) return false;
    for (const id of profiles.filter(p => /^\w+$/.test(p))) {
      const ses = id == 'default' ? session.defaultSession : session.fromPartition(`persist:${id}`);
      if (what == 'cache') await ses.clearCache();
      if (what == 'cookies') await privacy.websites(ses);
    }
    return true;
  });

  on('claude-allow', (ev, yes) => claude.set(Boolean(yes)));
  handle('claude-command', () => claude.command());
  on('menu-bar', (ev, yes) => tray.set(Boolean(yes)));

  on('tab-active', (ev, id) => { const contents = find(id, ev.sender); if (contents) extensions.select(contents); });
  handle('extensions', (ev, id) => extensions.show(find(id, ev.sender)));
  handle('extensions-ready', () => extensions.ready());
  handle('extension-install', (ev, address) => extensions.install(BrowserWindow.fromWebContents(ev.sender), address));
  handle('extension-remove', (ev, id) => extensions.remove(id));
  handle('extension-toggle', (ev, id, yes) => extensions.toggle(id, yes));
  on('extension-press', (ev, tab, id, rect) => { const contents = find(tab, ev.sender); if (contents) extensions.press(contents, id, rect); });
  on('extension-options', (ev, tab, id) => extensions.options(find(tab, ev.sender), id));

  handle('chat-list', (ev, query) => chats.list(query));
  handle('chat-load', (ev, id) => chats.load(id));
  handle('chat-save', (ev, chat) => chats.save(chat));
  handle('chat-remove', (ev, id) => chats.remove(id));

  handle('chat-key', async (ev, id, key) => {
    if (key === undefined) return Boolean(await readKey(id));
    if (!key) {
      fs.rmSync(keyFile(id), { force: true });
      return false;
    }
    if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Your system keychain is not available, so the key was not saved.');
    await fs.promises.writeFile(keyFile(id), await safeStorage.encryptStringAsync(String(key).trim()), { mode: 0o600 });
    return true;
  });

  handle('chat-models', async (ev, provider, base) => require('./completions').models({ provider, base, key: await readKey(provider) }));

  handle('chat-send', async (ev, { id, messages, search, provider, model, base }) => {
    const abort = new AbortController();
    const name = `${ev.sender.id}:${id}`;
    running.set(name, abort);
    const gone = () => abort.abort();
    ev.sender.once('destroyed', gone);

    // Many small pieces arrive per second; pass them on at most once a frame.
    let queue = [];
    let timer = null;
    const flush = () => {
      timer = null;
      if (queue.length && !ev.sender.isDestroyed()) ev.sender.send('chat-event', id, queue);
      queue = [];
    };
    const emit = event => {
      const last = queue[queue.length - 1];
      if (last && last.type == event.type && event.type != 'status') last.text += event.text;
      else queue.push(event);
      if (!timer) timer = setTimeout(flush, 16);
    };

    try {
      // Loaded on first use, so it costs nothing at startup.
      const answer = provider == 'claude' ? require('../ai.bundle.js') : require('./completions');
      return await answer({ provider, model, base, key: await readKey(provider), messages, search, signal: abort.signal, emit });
    } finally {
      clearTimeout(timer);
      flush();
      running.delete(name);
      if (!ev.sender.isDestroyed()) ev.sender.removeListener('destroyed', gone);
    }
  });
  on('chat-stop', (ev, id) => {
    const abort = running.get(`${ev.sender.id}:${id}`);
    if (abort) abort.abort();
  });
};
