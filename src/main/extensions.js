'use strict';
// Installs Chrome and Firefox extensions and runs them in every profile, but
// never in incognito windows. Nothing here loads until there is an extension.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { app, dialog, session, webContents, BrowserWindow } = require('electron');
const window = require('../window');
const packages = require('./packages');
const privacy = require('./privacy');
const { stores, find } = require('../utils/stores');

const DAY = 86400000;
const root = () => path.join(app.getPath('userData'), 'Extensions');
const index = () => path.join(root(), 'installed.json');
const sessions = new Map(); // session -> its host, or null while nothing is installed
const shown = new Map(); // session -> the tab you are looking at
const waiting = []; // extensions waiting for the tab they asked for
let list = null;
let begun = Promise.resolve(); // done once everything installed is running

const all = () => {
  if (!list) {
    try { list = JSON.parse(fs.readFileSync(index(), 'utf8')); } catch (err) { list = []; }
  }
  return list;
};
const save = () => {
  fs.mkdirSync(root(), { recursive: true });
  fs.writeFileSync(`${index()}.new`, JSON.stringify(all(), null, 2));
  fs.renameSync(`${index()}.new`, index());
};
// One you are writing yourself runs from your own folder.
const folder = entry => (entry.path && !entry.dir ? entry.path : path.join(root(), entry.id, entry.dir));
const own = url => /^chrome-extension:\/\//.test(url || '');

// Some extensions, such as ad blockers, need the network for themselves.
const NETWORK = ['webRequest', 'webRequestBlocking', 'declarativeNetRequest', 'declarativeNetRequestWithHostAccess'];
const watches = permissions => (permissions || []).some(p => NETWORK.includes(p));
const settle = () => privacy.yieldTo(all().filter(e => e.on && e.network).map(e => e.name));

let queued = false;
const changed = () => {
  settle();
  if (queued) return;
  queued = true;
  setTimeout(() => {
    queued = false;
    for (const win of window.all()) if (!win.isDestroyed()) win.webContents.send('extensions');
  }, 30);
};

/*
  Running them
*/
const page = (url, ses) => {
  const win = new BrowserWindow({ width: 960, height: 720, title: 'Cargo', autoHideMenuBar: true, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  win.loadURL(url);
  return win;
};

const cargoWindow = () => {
  const open = window.all().filter(w => !w.isDestroyed() && w.role != 'incognito');
  return open.find(w => w.isFocused()) || open[0] || window();
};

const openTab = (url, ses, active = true) => new Promise((resolve, reject) => {
  if (own(url)) {
    const win = page(url, ses);
    return resolve([win.webContents, win]);
  }
  if (!/^https?:/i.test(url || '')) return reject(new Error('Cargo cannot open this address for an extension.'));
  const win = cargoWindow();
  const entry = { win, resolve };
  waiting.push(entry);
  setTimeout(() => {
    const i = waiting.indexOf(entry);
    if (i >= 0) { waiting.splice(i, 1); reject(new Error('The tab did not open.')); }
  }, 8000);
  const send = () => win.webContents.send('open', { url, background: active === false });
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', () => setTimeout(send, 100));
  else send();
});

const tell = what => contents => {
  const host = contents.isDestroyed() ? null : contents.hostWebContents;
  if (host && !host.isDestroyed()) host.send('tab', { do: what, contents: contents.id });
  else if (what == 'close' && !contents.isDestroyed()) BrowserWindow.fromWebContents(contents).close();
};

const host = ses => {
  if (sessions.get(ses)) return sessions.get(ses);
  const { ElectronChromeExtensions } = require('../extensions.bundle.js');
  const made = new ElectronChromeExtensions({
    session: ses,
    createTab: details => openTab(details.url, ses, details.active),
    selectTab: tell('select'),
    removeTab: tell('close'),
    createWindow: async details => {
      const [url] = [].concat(details.url || []);
      return own(url) ? page(url, ses) : (await openTab(url || 'https://home.cargo/', ses))[1];
    },
    removeWindow: win => { if (!window.owns(win.webContents)) win.close(); },
    requestPermissions: async (extension, permissions) => {
      const extra = packages.powers({ permissions: permissions.permissions, host_permissions: permissions.origins });
      const { response } = await dialog.showMessageBox(cargoWindow(), {
        type: 'question', message: `${extension.name} wants to do more`, detail: extra.map(p => `• ${p}`).join('\n'), buttons: ['Don’t Allow', 'Allow'], defaultId: 0, cancelId: 0
      });
      if (response == 1 && watches(permissions.permissions)) {
        const entry = all().find(e => e.id == extension.id);
        if (entry) { entry.network = true; save(); settle(); }
      }
      return response == 1;
    }
  });
  sessions.set(ses, made);
  made.api.browserAction.observers.add({ isDestroyed: () => false, send: changed });
  // Tabs that were already open when the first extension arrived.
  for (const contents of webContents.getAllWebContents()) {
    if (contents.getType() == 'webview' && contents.session == ses && contents.hostWebContents) made.addTab(contents, BrowserWindow.fromWebContents(contents.hostWebContents));
  }
  const now = shown.get(ses);
  if (now && !now.isDestroyed()) made.selectTab(now);
  return made;
};

const load = async (ses, entry) => {
  host(ses);
  if (ses.extensions.getExtension(entry.id)) return;
  const { manifest, url } = await ses.extensions.loadExtension(folder(entry));
  // Those installed before Cargo kept track of this.
  if (!entry.network && watches(manifest.permissions)) { entry.network = true; settle(); }
  if (manifest.manifest_version != 2 || !manifest.background) return;
  // Pages may talk to the background page right away, so wait until it listens.
  for (let i = 0; i < 100; i++) {
    const page = webContents.getAllWebContents().find(c => c.getType() == 'backgroundPage' && c.session == ses && c.getURL().startsWith(url));
    if (page && !page.isLoading()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

// A profile was opened.
const attach = ses => {
  if (sessions.has(ses)) return;
  sessions.set(ses, null);
  settle();
  const loading = all().filter(e => e.on).map(entry => load(ses, entry).catch(err => console.warn(`${entry.name}: ${err.message}`)));
  begun = Promise.all([begun, ...loading]);
};

// A tab was opened.
const track = (contents, win) => {
  const made = sessions.get(contents.session);
  if (made) made.addTab(contents, win);
  const i = waiting.findIndex(w => w.win == win);
  if (i >= 0) waiting.splice(i, 1)[0].resolve([contents, win]);
};

const select = contents => {
  shown.set(contents.session, contents);
  const made = sessions.get(contents.session);
  if (made) { made.selectTab(contents); changed(); }
};

const everywhere = async fn => { for (const ses of sessions.keys()) await fn(ses); };
const unload = id => everywhere(async ses => { if (ses.extensions.getExtension(id)) ses.extensions.removeExtension(id); });

/*
  Installing
*/
const sources = {
  chrome: id => `https://clients2.google.com/service/update2/crx?response=redirect&acceptformat=crx3&prodversion=${process.versions.chrome}&x=${encodeURIComponent(`id=${id}&uc`)}`,
  firefox: slug => `https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(slug)}/?lang=en-US`
};

// Downloads use a connection of their own: no cookies, and no extension that
// could get in between.
const get = async url => {
  const answer = await session.fromPartition('cargo-stores').fetch(url, { credentials: 'omit' });
  if (answer.status == 404 || answer.status == 204) throw new Error('This extension was not found in the store.');
  if (!answer.ok) throw new Error(`The store answered with an error (${answer.status}).`);
  return answer;
};

const polyfill = async () => (await Promise.all(['webextension-polyfill', 'firefox'].map(n => fs.promises.readFile(path.join(__dirname, `../static/${n}.js`), 'utf8')))).join('\n;');

const download = {
  async chrome(id) {
    const { files, key } = packages.uncrx(Buffer.from(await (await get(sources.chrome(id))).arrayBuffer()), id);
    return { id, files: packages.fromChrome(files, key), original: files };
  },
  async firefox(slug, old) {
    const about = await (await get(sources.firefox(slug))).json();
    if (about.type != 'extension') throw new Error('Cargo can add Firefox extensions, but not themes, languages or dictionaries.');
    const { file, version } = about.current_version;
    if (old && old.version == version) return { version };
    const data = Buffer.from(await (await get(file.url)).arrayBuffer());
    // ✅ SECURITY: exactly the file Mozilla describes, or nothing.
    if (file.hash != `sha256:${crypto.createHash('sha256').update(data).digest('hex')}`) throw new Error('The download does not match what Mozilla published.');
    const files = packages.unzip(data);
    // The key decides the id, so it stays the same across updates.
    const key = old ? old.key : packages.newKey();
    return { id: packages.idOf(Buffer.from(key, 'base64')), key, files: packages.fromFirefox(files, await polyfill(), key), original: files };
  }
};

const ask = async (parent, message, detail, yes) => (await dialog.showMessageBox(parent, { type: 'question', message, detail, buttons: ['Cancel', yes], defaultId: 1, cancelId: 0 })).response == 1;

const describe = (got, store, slug) => {
  const data = packages.manifest(got.original);
  return {
    id: got.id, store, slug, key: got.key, version: String(data.version), dir: `${String(data.version).replace(/[^\w.-]/g, '_')}-${Date.now().toString(36)}`,
    name: String(packages.label(got.original, data, data.name)).slice(0, 80), powers: packages.powers(data), network: watches(data.permissions),
    options: Boolean(data.options_page || (data.options_ui && data.options_ui.page)), on: true
  };
};

const install = async (win, address) => {
  const wanted = find(address);
  if (!wanted) throw new Error('Paste the address of an extension in the Chrome Web Store or in Firefox Add-ons.');
  const had = all().find(e => e.store == wanted.store && e.slug == wanted.id);
  if (had) throw new Error(`${had.name} is already installed.`);
  const got = await download[wanted.store](wanted.id);
  const entry = describe(got, wanted.store, wanted.id);
  const can = entry.powers.length ? `It can:\n${entry.powers.map(p => `• ${p}`).join('\n')}` : 'It needs no special access.';
  if (!await ask(win, `Add “${entry.name}” to Cargo?`, can, 'Add')) return null;

  await packages.write(got.files, folder(entry));
  try {
    await everywhere(ses => load(ses, entry));
  } catch (err) {
    await unload(entry.id);
    fs.rmSync(path.join(root(), entry.id), { recursive: true, force: true });
    throw new Error(`Chromium could not start ${entry.name}. ${err.message.split('failed with: ').pop()}`);
  }
  all().push(entry);
  save();
  changed();
  return entry.name;
};

const remove = async id => {
  const entry = all().find(e => e.id == id);
  if (!entry) return;
  await unload(id);
  list = all().filter(e => e != entry);
  save();
  fs.rmSync(path.join(root(), entry.id), { recursive: true, force: true });
  changed();
};

const toggle = async (id, on) => {
  const entry = all().find(e => e.id == id);
  if (!entry) return;
  if (on) await everywhere(ses => load(ses, entry));
  else await unload(id);
  entry.on = Boolean(on);
  save();
  changed();
};

/*
  Writing your own
*/
const collect = async (dir, from = dir, files = new Map(), size = { left: 50e6 }) => {
  for (const item of await fs.promises.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    if (item.name.startsWith('.') || item.name == 'node_modules') continue;
    if (item.isDirectory()) await collect(file, from, files, size);
    else if (item.isFile()) {
      const data = await fs.promises.readFile(file);
      if ((size.left -= data.length) < 0) throw new Error('This folder is larger than 50 MB.');
      files.set(path.relative(from, file).split(path.sep).join('/'), data);
    }
  }
  return files;
};

// Chromium runs an extension for Chrome right from its folder. One for Firefox
// is translated into a copy first.
const prepare = async (from, old) => {
  if (!fs.existsSync(path.join(from, 'manifest.json'))) throw new Error('There is no manifest.json in this folder.');
  const files = await collect(from);
  const data = packages.manifest(files);
  const firefox = Boolean(data.browser_specific_settings || data.applications);
  const key = firefox ? (old && old.key) || packages.newKey() : undefined;
  const entry = { ...describe({ id: firefox ? packages.idOf(Buffer.from(key, 'base64')) : old && old.id, key, original: files }, 'folder', from), path: from, background: Boolean(data.manifest_version == 2 && data.background) };
  if (firefox) await packages.write(packages.fromFirefox(files, await polyfill(), key), folder(entry));
  else entry.dir = null;
  return entry;
};
const started = async entry => {
  try {
    for (const ses of sessions.keys()) {
      host(ses);
      if (!entry.id) entry.id = (await ses.extensions.loadExtension(folder(entry))).id;
      await load(ses, entry);
    }
  } catch (err) { throw new Error(`Chromium could not start ${entry.name}. ${err.message.split('failed with: ').pop()}`); }
};

const develop = async win => {
  const { filePaths: [from] } = await dialog.showOpenDialog(win, { properties: ['openDirectory'], message: 'Choose the folder with manifest.json' });
  if (!from) return null;
  const had = all().find(e => e.path == from);
  if (had) { await reload(had.id); return had.name; }
  const entry = await prepare(from);
  await started(entry);
  all().push(entry);
  save();
  changed();
  return entry.name;
};

const reload = async id => {
  const entry = all().find(e => e.id == id && e.path);
  if (!entry) throw new Error('Only extensions from a folder can be reloaded.');
  const next = await prepare(entry.path, entry);
  await unload(id);
  if (entry.dir) fs.rmSync(folder(entry), { recursive: true, force: true });
  Object.assign(entry, next, { on: true });
  try { await started(entry); } finally { save(); changed(); }
  return entry.name;
};

const inspect = id => {
  const page = webContents.getAllWebContents().find(c => c.getType() == 'backgroundPage' && c.getURL().startsWith(`chrome-extension://${id}/`));
  if (!page) throw new Error('This extension has no background page to inspect.');
  page.openDevTools({ mode: 'detach' });
};

const newer = (a, b) => {
  const [x, y] = [a, b].map(v => v.split('.').map(n => parseInt(n, 10) || 0));
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) != (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

// Once a day. A new version starts with the next start of Cargo, and one that
// wants to do more than before asks first.
const update = async () => {
  for (const entry of [...all()]) {
    if (entry.path) continue;
    if (Date.now() - (entry.checked || 0) < DAY) continue;
    try {
      const got = await download[entry.store](entry.slug, entry);
      entry.checked = Date.now();
      if (got.files) {
        const next = describe(got, entry.store, entry.slug);
        const more = next.powers.filter(p => !entry.powers.includes(p));
        if (newer(next.version, entry.version) && (!more.length || await ask(cargoWindow(), `Update “${entry.name}”?`, `The new version can also:\n${more.map(p => `• ${p}`).join('\n')}`, 'Update'))) {
          await packages.write(got.files, folder(next));
          Object.assign(entry, next, { on: entry.on, checked: Date.now() });
        }
      }
      save();
    } catch (err) {
      console.warn(`${entry.name} was not updated: ${err.message}`);
    }
  }
};

// Versions that were replaced while Cargo was running.
const tidy = () => {
  for (const entry of all()) {
    const dir = path.join(root(), entry.id);
    if (!entry.dir || !fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) if (name != entry.dir) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
};

const start = () => {
  if (!all().length) return;
  setTimeout(() => { tidy(); update(); }, 20000).unref();
};

/*
  What the interface shows
*/
const icon = async (made, id, tab) => {
  const answer = made.api.browserAction.handleCRXRequest({ url: `crx://extension-icon/${id}/32/2${tab ? `?tabId=${tab}` : ''}` });
  return answer.status == 200 ? `data:image/png;base64,${Buffer.from(await answer.arrayBuffer()).toString('base64')}` : null;
};

const show = async contents => {
  // A new tab has no website yet, but the buttons are the same.
  const made = contents ? sessions.get(contents.session) : [...sessions.values()].find(Boolean);
  const actions = made ? made.api.browserAction.getState().actions : [];
  return Promise.all(all().map(async ({ id, name, version, store, on, powers, options, path, background }) => {
    const action = actions.find(a => a.id == id);
    const here = action && { ...action, ...(contents && action.tabs[contents.id]) };
    return {
      id, name, version, store: path ? 'a folder' : stores[store].name, path, background, on, powers, options,
      button: on && here ? { title: here.title || name, badge: String(here.text || '').slice(0, 4), icon: await icon(made, id, contents && contents.id) } : null
    };
  }));
};

const press = (contents, id, rect) => {
  const made = sessions.get(contents.session);
  if (!made || !all().some(e => e.id == id)) return;
  const [x, y, width, height] = ['x', 'y', 'width', 'height'].map(k => Math.round(Number(rect[k]) || 0));
  made.selectTab(contents);
  made.api.browserAction.activateClick({ eventType: 'click', extensionId: id, tabId: contents.id, anchorRect: { x, y, width, height } });
};

const options = (contents, id) => {
  const ses = contents ? contents.session : [...sessions.keys()][0];
  const extension = ses.extensions.getExtension(id);
  if (!extension) return;
  const { options_page: old, options_ui: ui } = extension.manifest;
  page(new URL(old || ui.page, extension.url).href, ses);
};

const menuItems = (contents, params) => {
  const made = sessions.get(contents.session);
  return made ? made.getContextMenuItems(contents, params) : [];
};

const ready = () => Promise.race([begun, new Promise(resolve => setTimeout(resolve, 1500))]).then(() => true);

module.exports = { develop, reload, inspect, ready, start, attach, track, select, install, remove, toggle, show, press, options, menuItems, own, sources, update };
