'use strict';
// Lets Claude use the browser, when you turned that on. Claude Code starts the
// small program in bridge/, which passes calls on to the socket below.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { app, ipcMain } = require('electron');
const window = require('../window');
const reader = require('./reader');
const { find } = require('./guests');

const WORLD = 7001;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Sockets have short names, and only you may open this one.
const socket = () => path.join(app.getPath('userData'), 'claude.sock');
const program = () => (app.isPackaged ? path.join(process.resourcesPath, 'cargo-mcp') : path.join(__dirname, '../../bridge/target/release/cargo-mcp'));

/*
  Asking the interface, which knows the tabs
*/
const asked = new Map();
let count = 0;
ipcMain.on('claude-reply', (ev, id, result, error) => {
  const promise = asked.get(id);
  if (!promise || !window.owns(ev.sender) || ev.sender != promise.sender) return;
  asked.delete(id);
  error ? promise.reject(new Error(error)) : promise.resolve(result);
});

// Never an incognito window.
const place = () => {
  const open = window.all().filter(w => !w.isDestroyed() && w.role != 'incognito');
  return open.find(w => w.isFocused()) || open.find(w => w.role == 'main') || open[0];
};
const tabs = (what, args = {}) => new Promise((resolve, reject) => {
  const win = place();
  if (!win) return reject(new Error('Cargo has no window open.'));
  const id = ++count;
  asked.set(id, { resolve, reject, sender: win.webContents });
  setTimeout(() => { if (asked.delete(id)) reject(new Error('Cargo did not answer.')); }, 15000).unref();
  win.webContents.send('claude', id, what, args);
});

/*
  Using a page
*/
const source = `(${reader})();`;
const run = async (contents, code) => {
  const result = await Promise.race([
    contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `${source}${code}` }]),
    sleep(10000).then(() => { throw new Error('The page does not respond.'); })
  ]);
  if (result && result.error) throw new Error(result.error);
  return result;
};

// Waits until the page is there and has stopped changing, and no longer.
// `patience` is how long to wait for a first change.
const settle = async (contents, patience = 40) => {
  await sleep(5);
  for (let i = 0; i < 6; i++) {
    const end = Date.now() + 15000;
    while (contents.isLoadingMainFrame() && Date.now() < end) {
      await new Promise(resolve => {
        const done = () => { clearTimeout(timer); contents.off('dom-ready', done); contents.off('did-stop-loading', done); contents.off('did-fail-load', done); resolve(); };
        const timer = setTimeout(done, end - Date.now());
        contents.once('dom-ready', done);
        contents.once('did-stop-loading', done);
        contents.once('did-fail-load', done);
      });
      if (await ready(contents)) break;
    }
    let left = false;
    const leaving = new Promise(resolve => {
      const go = (ev, url, inPage, main) => { if ((ev.isMainFrame ?? main) && !(ev.isSameDocument ?? inPage)) { left = true; resolve(); } };
      contents.on('did-start-navigation', go);
      setTimeout(() => { contents.off('did-start-navigation', go); }, 1600);
    });
    await Promise.race([run(contents, `cargo.calm(40, ${i ? 40 : patience}, 1200)`).catch(() => {}), leaving]);
    if (!left) return;
  }
};
const ready = contents => Promise.race([contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `document.readyState != 'loading' && location.href != 'about:blank'` }]).catch(() => false), sleep(300)]);

const last = new Map(); // what Claude saw of each tab, to answer with changes only

const look = async (contents, tab, { most = 24000, full = true } = {}) => {
  const page = await run(contents, `cargo.read(${most})`);
  const head = `${page.title || 'Untitled'}\n${page.url} (tab ${tab})`;
  const before = last.get(contents.id);
  if (!before) contents.once('destroyed', () => last.delete(contents.id));
  last.set(contents.id, page);
  const place = `${page.above ? `${page.above}px above, ` : ''}${page.below}px below the screen`;
  const tail = page.cut ? '\n(cut short: ask for more characters, or scroll)' : '';

  if (!full && before && before.url == page.url) {
    const old = new Map();
    for (const l of before.lines) old.set(l, (old.get(l) || 0) + 1);
    const fresh = page.lines.filter(l => { const n = old.get(l); if (n) old.set(l, n - 1); return !n; });
    const gone = [...old.values()].reduce((a, b) => a + b, 0);
    if (fresh.length + gone < page.lines.length * 0.6) {
      return `${head}\n${fresh.length || gone ? `Changed (${gone} lines gone, everything else is as before):\n${fresh.join('\n') || '(nothing new)'}` : 'Nothing changed on the page.'}\n${place}${tail}`;
    }
  }
  return `${head}\n\n${page.lines.join('\n')}\n\n${place}${tail}`;
};

const KEYS = { enter: ['Return', '\r'], tab: ['Tab'], escape: ['Escape'], backspace: ['Backspace'], delete: ['Delete'], space: ['Space', ' '], up: ['Up'], down: ['Down'], left: ['Left'], right: ['Right'], pageup: ['PageUp'], pagedown: ['PageDown'], home: ['Home'], end: ['End'] };
const press = (contents, name) => {
  const key = KEYS[String(name).toLowerCase().replace(/^arrow/, '')];
  if (!key) throw new Error(`Unknown key "${name}". Known: ${Object.keys(KEYS).join(', ')}.`);
  contents.sendInputEvent({ type: 'keyDown', keyCode: key[0] });
  if (key[1]) contents.sendInputEvent({ type: 'char', keyCode: key[1] });
  contents.sendInputEvent({ type: 'keyUp', keyCode: key[0] });
};

const steps = {
  async click(contents, { ref, double }) {
    const at = await run(contents, `cargo.spot(${Number(ref)})`);
    const zoom = contents.getZoomFactor();
    const x = Math.round(at.x * zoom);
    const y = Math.round(at.y * zoom);
    contents.sendInputEvent({ type: 'mouseMove', x, y });
    for (let i = 1; i <= (double ? 2 : 1); i++) {
      contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: i });
      contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: i });
    }
  },
  async type(contents, { ref, text, keep, enter }) {
    const field = await run(contents, `cargo.focus(${Number(ref)}, ${!keep})`);
    if (field.direct) await run(contents, `cargo.set(${Number(ref)}, ${JSON.stringify(String(text))})`);
    else if (text) await contents.insertText(String(text));
    else if (!field.empty && !keep) press(contents, 'backspace');
    if (enter) press(contents, 'enter');
  },
  choose: (contents, { ref, text }) => run(contents, `cargo.choose(${Number(ref)}, ${JSON.stringify(String(text))})`),
  key: async (contents, { key }) => press(contents, key),
  scroll: (contents, { ref, by = 1 }) => run(contents, `cargo.scroll(${Number(ref) || 0}, ${Number(by)})`),
  async wait(contents, { text, ms = 5000 }) {
    const end = Date.now() + Math.min(Number(ms), 20000);
    if (!text) return sleep(Math.min(Number(ms), 20000));
    while (!await run(contents, `cargo.has(${JSON.stringify(String(text))})`).catch(() => false)) {
      if (Date.now() > end) throw new Error(`"${text}" did not appear.`);
      await sleep(40);
    }
  },
  back: async contents => { if (!contents.navigationHistory.canGoBack()) throw new Error('There is nothing to go back to.'); contents.navigationHistory.goBack(); }
};

const contentsOf = async (what, args) => {
  const { contents: id, tab } = await tabs(what, args);
  const contents = window.all().map(w => find(id, w.webContents)).find(Boolean);
  if (!contents) throw new Error('This tab has no website open.');
  return { contents, tab };
};
const web = url => {
  const full = /^[a-z][\w+.-]*:/i.test(url) && !/^localhost:/i.test(url) ? url : `${/^(localhost|127\.)/.test(url) ? 'http' : 'https'}://${url}`;
  if (!/^https?:\/\//i.test(full)) throw new Error('Only http and https addresses can be opened.');
  return new URL(full).href;
};
const text = value => [{ type: 'text', text: value }];
const list = async () => (await tabs('list')).map(t => `${t.active ? '*' : ' '} tab ${t.tab}: ${t.title} ${t.url}${t.asleep ? ' (asleep)' : ''}`).join('\n') || 'No tabs.';

const tools = {
  async tabs({ close, show }) {
    if (close) await tabs('close', { tab: close });
    if (show) await tabs('use', { tab: show });
    return text(await list());
  },
  async open({ url, tab, new_tab: fresh }) {
    const { contents, tab: n } = await contentsOf('open', { url: web(url), tab, fresh });
    await settle(contents);
    return text(await look(contents, n));
  },
  async read({ tab, max_chars: most }) {
    const { contents, tab: n } = await contentsOf('find', { tab });
    if (contents.isLoadingMainFrame()) await settle(contents);
    return text(await look(contents, n, { most: Math.min(Number(most) || 24000, 200000) }));
  },
  async act({ tab, steps: plan }) {
    if (!Array.isArray(plan) || !plan.length) throw new Error('Give at least one step.');
    const { contents, tab: n } = await contentsOf('use', { tab });
    if (contents.isLoadingMainFrame()) await settle(contents);
    let done = 0;
    let problem = '';
    for (const step of plan.slice(0, 50)) {
      try {
        if (!Object.hasOwn(steps, step.do)) throw new Error(`Unknown step "${step.do}".`);
        await run(contents, 'cargo.watch()');
        await steps[step.do](contents, step);
        // Typing shows at once. What a last click sets off may need the network.
        const acts = step.do == 'click' || step.do == 'key' || step.enter;
        await settle(contents, !acts ? 12 : step == plan[plan.length - 1] ? 400 : 60);
        done++;
      } catch (err) {
        problem = `Step ${done + 1} (${step.do}) failed: ${err.message}\nThe steps before it were done, the ones after it were not.\n\n`;
        break;
      }
      if (contents.isDestroyed()) return text(`The tab was closed.\n${await list()}`);
    }
    // A click may have opened another tab.
    const now = await tabs('current');
    const other = now.tab != n ? `Now showing tab ${now.tab}: ${now.title} ${now.url}\n\n` : '';
    return { content: text(problem + other + await look(contents, n, { full: false })), isError: Boolean(problem) };
  },
  async screenshot({ tab }) {
    const { contents } = await contentsOf('use', { tab });
    await settle(contents, 16);
    let image = await contents.capturePage();
    const { width } = image.getSize();
    if (width > 1280) image = image.resize({ width: 1280, quality: 'good' });
    return [{ type: 'image', data: image.toJPEG(70).toString('base64'), mimeType: 'image/jpeg' }];
  }
};

/*
  The socket
*/
let server = null;
const open = new Set();

const answer = async request => {
  if (!Object.hasOwn(tools, request.tool)) throw new Error(`Unknown tool "${request.tool}".`);
  const result = await tools[request.tool](request.args || {});
  return Array.isArray(result) ? { content: result } : result;
};

const connected = client => {
  open.add(client);
  client.setEncoding('utf8');
  client.setNoDelay();
  let rest = '';
  let turn = Promise.resolve();
  client.on('data', piece => {
    const lines = (rest + piece).split('\n');
    rest = lines.pop();
    if (rest.length > 4e6) return client.destroy();
    for (const line of lines) {
      if (!line) continue;
      // One after the other: two clicks at once would get in each other's way.
      turn = turn.then(async () => {
        let result;
        try { result = await answer(JSON.parse(line)); } catch (err) { result = { content: text(err.message), isError: true }; }
        if (!client.destroyed) client.write(`${JSON.stringify(result)}\n`);
      });
    }
  });
  client.on('error', () => {});
  client.on('close', () => open.delete(client));
};

const stop = () => {
  if (!server) return;
  server.close();
  for (const client of open) client.destroy();
  server = null;
};

const start = () => {
  if (server || process.platform == 'win32') return;
  fs.rmSync(socket(), { force: true });
  server = net.createServer(connected);
  server.on('error', err => { console.warn('Claude cannot connect:', err.message); server = null; });
  const mask = process.umask(0o177);
  try { server.listen(socket()); } finally { process.umask(mask); }
};

app.on('will-quit', () => { if (server) { stop(); fs.rmSync(socket(), { force: true }); } });

module.exports = {
  on: () => Boolean(server),
  set: on => (on ? start() : stop()),
  tabs,
  command: () => (fs.existsSync(program()) ? `claude mcp add cargo -- "${program()}"` : null)
};
