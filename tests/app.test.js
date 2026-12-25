'use strict';
// Uses the real app like a person would, against a local website and a stand-in
// for the Claude API. Parts that do not depend on each other run side by side.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch, sleep } = require('./driver');
const servers = require('./servers');
const { zip, crx } = require('./packages');
const crypto = require('crypto');
const { spawn } = require('child_process');

const mac = process.platform == 'darwin';
const MOD = mac ? 'meta' : 'control';

const start = async (options = {}) => {
  const site = await servers.site();
  const ai = await servers.claude();
  const env = { ANTHROPIC_BASE_URL: ai.base, HOME: os.homedir(), ...(options.noKey ? { ANTHROPIC_CONFIG_DIR: '/nonexistent' } : { ANTHROPIC_API_KEY: 'test-key' }) };
  // The windows cover each other, and the system stops drawing covered ones.
  const app = await launch({ ...options, env, args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', ...(options.args || [])] });
  const ui = await app.ui();
  await ui.until(`document.querySelector('.tab')`);
  await ui.eval(`(() => { const b = document.querySelector('#onboarding button'); if (b) b.click(); })()`);
  const t = {
    site, ai, app, ui,
    key: (key, mods = '') => ui.eval(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true ${mods} }))`),
    type: (selector, text) => ui.eval(`(() => { const i = [...document.querySelectorAll(${JSON.stringify(selector)})].pop(); i.focus(); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`),
    click: selector => ui.eval(`document.querySelector(${JSON.stringify(selector)}).click()`),
    go: async (text, title) => {
      await t.type('.pane.shown .command-input, .command-layer .command-input', text);
      await t.key('Enter');
      if (title) await t.ui.until(`document.querySelector('.tab.active .title').textContent == ${JSON.stringify(title)}`);
    },
    menu: async label => {
      await t.click('#menu-button');
      await ui.eval(`[...document.querySelectorAll('.menu button')].find(b => b.textContent.includes(${JSON.stringify(label)})).click()`);
    },
    settings: async section => {
      await t.menu('Settings');
      await ui.until(`document.querySelector('.pane.shown .settings-page nav')`);
      await t.click(`.pane.shown [data-section=${section}]`);
    },
    tabMenu: (index, label) => ui.eval(`(() => {
      document.querySelectorAll('.tab')[${index}].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 30 }));
      [...document.querySelectorAll('.menu button')].find(b => b.textContent.includes(${JSON.stringify(label)})).click();
    })()`),
    say: async text => {
      const seen = await ui.eval(`document.querySelectorAll('.message').length`);
      await t.type('.composer textarea', text);
      await t.key('Enter');
      await ui.until(`document.querySelector('.composer textarea').value == '' && document.querySelectorAll('.message').length > ${seen} && !document.querySelector('.message.busy')`);
    },
    tabs: () => ui.eval(`[...document.querySelectorAll('.tab .title')].map(n => n.textContent)`),
    page: name => app.target(x => x.type == 'webview' && x.url.endsWith(name)),
    stop: async () => { const { logs } = ui; ui.close(); await app.quit(); site.close(); ai.close(); assert.deepEqual(logs, [], 'the interface never throws'); }
  };
  return t;
};

describe('Cargo', { concurrency: 4, timeout: 300000 }, () => {
  describe('browsing', { concurrency: 1 }, () => {
    let t;
    before(async () => { t = await start(); });
    after(() => t.stop());

    test('a new tab needs no website behind it, and opens addresses', async () => {
      assert.equal(await t.ui.eval(`document.querySelectorAll('webview').length`), 0);
      await t.go(`${t.site.base}/one`, 'Station one');
      assert.equal(await t.ui.eval(`document.querySelectorAll('webview').length`), 1);
    });

    test('the page colors the toolbar', () => t.ui.until(`document.querySelector('#frame.tinted') && getComputedStyle(document.querySelector('#titlebar')).backgroundColor == 'rgb(255, 238, 221)'`));

    test('websites get no access to Cargo or Node.js', async () => {
      const page = await t.page('/one');
      assert.equal(await page.eval(`window.hasNode`), false);
      await page.eval(`location.href = 'file:///etc/passwd'`).catch(() => {});
      await sleep(200);
      assert.match(await page.eval('location.href'), /\/one$/);
      page.close();
    });

    test('a passkey asks for your phone, and only for its own website', { skip: !mac }, async () => {
      const old = await t.page('/one');
      await old.eval(`location.href = 'http://localhost:${t.site.port}/one'; 1`);
      old.close();
      await t.ui.until(`document.querySelector('.urlbar .domain').textContent.includes('localhost')`);
      const page = await t.page('/one');
      const shown = `document.querySelectorAll('.passkey').length`;
      const ask = (more = '', o = '') => page.eval(`window.out = null; navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32)${o} }${more} }).then(() => { out = 'ok'; }, e => { out = e.name; }); 1`);
      assert.match(await page.eval(`String(navigator.credentials.get)`), /native code/, 'websites see nothing unusual');
      assert.equal(await page.eval(`PublicKeyCredential.getClientCapabilities().then(c => c.hybridTransport)`), true);
      await page.eval(`window.stop = new AbortController(); 1`);
      await ask(`, mediation: 'conditional', signal: stop.signal`);
      await sleep(150);
      assert.equal(await t.ui.eval(shown), 0, 'quiet while a page only offers one');
      await page.eval(`stop.abort(); 1`);

      await ask();
      await t.ui.until(`document.querySelector('.passkey .qr path')`);
      assert.match(await t.ui.eval(`document.querySelector('.passkey h1').textContent`), /Sign in to localhost/);
      await t.ui.eval(`document.querySelector('.passkey [title=Close]').click()`);
      await page.until(`window.out == 'NotAllowedError'`);
      assert.equal(await t.ui.eval(shown), 0);

      await page.eval(`window.stop = new AbortController(); 1`);
      await ask(', signal: stop.signal');
      await t.ui.until(`document.querySelector('.passkey')`);
      await page.eval(`stop.abort(); 1`);
      await page.until(`window.out == 'AbortError'`);
      await t.ui.until(`!document.querySelector('.passkey')`);

      await ask('', `, rpId: 'station.invalid'`);
      await page.until(`window.out`, 'Chromium refuses it');
      assert.equal(await page.eval(`out`), 'SecurityError');
      assert.equal(await t.ui.eval(shown), 0, 'another website’s passkey is never asked for');
      const belongs = (name, host) => t.app.inMain(`process.getBuiltinModule('module').createRequire(electron.app.getAppPath() + '/x.js')('./src/main/passkey.js').belongs('${name}', '${host}')`);
      for (const [name, host, right] of [['google.com', 'accounts.google.com', true], ['com', 'google.com', false], ['co.uk', 'shop.co.uk', false], ['github.io', 'me.github.io', false], ['oogle.com', 'google.com', false], ['google.com', 'google.com.evil.com', false], ['0.0.1', '127.0.0.1', false]]) {
        assert.equal(await belongs(name, host), right, `${name} for ${host}`);
      }
      assert.equal(await t.ui.eval(`electronAPI.invoke('safari', 'file:///etc/hosts').then(() => 'opened', () => 'refused')`), 'refused');
      page.close();
    });

    test('shortcuts work while a website has focus', async () => {
      const count = (await t.tabs()).length;
      await t.app.press('webview', 'T', [MOD]);
      await t.ui.until(`document.querySelectorAll('.tab').length == ${count + 1}`);
      await t.app.press('window', 'W', [MOD]);
      await t.ui.until(`document.querySelectorAll('.tab').length == ${count}`);
      await t.app.press('webview', 'Alt');
      await t.ui.until(`document.querySelector('.menu')`);
      await t.key('Escape');
    });

    test('links that ask for a new tab get one', async () => {
      const page = await t.page('/one');
      await page.eval(`document.querySelector('#blank').click()`);
      await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Station blank'`);
      page.close();
    });

    test('back, forward and home', async () => {
      await t.ui.eval(`document.querySelectorAll('.tab')[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`);
      const page = await t.page('/one');
      await page.eval(`document.querySelector('#next').click()`);
      page.close();
      await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Station next'`);
      await t.click('#titlebar .back');
      await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Station one'`);
      await t.click('#titlebar .forward');
      await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Station next'`);
      await t.menu('Go to home.cargo');
      await t.ui.until(`document.querySelector('.pane.shown .home-page')`);
      await t.click('#titlebar .back');
      await t.ui.until(`!document.querySelector('.pane.shown .page')`);
    });

    test('a website cannot put HTML into the interface', async () => {
      await t.menu('New tab');
      await t.go(`${t.site.base}/evil`, '<img src=x onerror="window.pwned=1">');
      assert.equal(await t.ui.eval('window.pwned'), undefined);
    });

    test('an address that fails shows why, and can be left', async () => {
      await t.menu('New tab');
      await t.go('http://127.0.0.1:9/');
      await t.ui.until(`document.querySelector('.pane.shown .message-page')`);
      await t.ui.eval(`[...document.querySelectorAll('.pane.shown .actions button')][1].click()`);
      await t.ui.until(`document.querySelector('.pane.shown .home-page')`);
      await t.key('Escape');
    });

    test('closed tabs come back', async () => {
      await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'New Tab'`);
      const count = (await t.tabs()).length;
      await t.ui.eval(`document.querySelectorAll('.tab')[0].querySelector('.close').click()`);
      await t.ui.until(`document.querySelectorAll('.tab').length == ${count - 1}`);
      await t.menu('New tab');
      await t.type('.pane.shown .command-input', 'reopen closed');
      await t.ui.eval(`[...document.querySelectorAll('.pane.shown .suggestions button')].find(b => b.textContent.includes('Reopen closed tab')).click()`);
      await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Station next'`);
    });

    test('split view shows two pages, and closing one keeps the other', async () => {
      await t.click('#titlebar [title^="Add split view"]');
      await t.go(`${t.site.base}/right`, 'Station right');
      assert.equal(await t.ui.eval(`document.querySelectorAll('.pane.shown').length`), 2);
      await t.menu('New tab').catch(() => {});
      await t.ui.eval(`[...document.querySelectorAll('.tab')].find(n => n.textContent.includes('right')).querySelector('.close').click()`);
      await t.ui.until(`!document.querySelector('.tab.in-split')`);
    });

    test('find counts matches', async () => {
      await t.ui.eval(`[...document.querySelectorAll('.tab')].find(n => n.textContent.includes('next')).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`);
      await t.menu('Find on page');
      await t.type('#find input', 'next');
      await t.ui.until(`/of [1-9]/.test(document.querySelector('#find .count').textContent)`);
      await t.key('Escape');
      assert.equal(await t.ui.eval(`document.querySelector('#find').hidden`), true);
    });

    test('groups, pins and bookmarks', async () => {
      const i = (await t.tabs()).indexOf('Station next');
      await t.tabMenu(i, 'New group with this tab');
      await t.ui.until(`document.querySelector('.tab-group .tab')`);
      await t.tabMenu(i, 'Remove from group');
      await t.ui.until(`!document.querySelector('.tab-group')`);
      await t.tabMenu(i, 'Pin');
      await t.ui.until(`document.querySelector('.pinned .tab')`);
      await t.click('#titlebar .star');
      await t.ui.until(`document.querySelector('#bookmarks button')`);
    });

    test('history lists visits once and finds them', async () => {
      await t.menu('Open history');
      await t.ui.until(`document.querySelectorAll('.panel .row').length > 3`);
      await t.type('.panel .field', 'station blank');
      await t.ui.until(`document.querySelectorAll('.panel .row').length == 1`);
      await t.key('Escape');
      await t.ui.until(`!document.querySelector('.panel')`);
    });

    test('downloads stay in the downloads folder and never replace a file', async () => {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-test-'));
      await t.app.inMain(`electron.app.setPath('downloads', ${JSON.stringify(folder)}); 1`);
      const page = await t.page('/next');
      for (let i = 1; i < 3; i++) {
        await page.eval(`location.href = '/file'; 1`);
        for (let n = 0; n < 200 && fs.readdirSync(folder).length < i; n++) await sleep(20);
        await sleep(150);
      }
      page.close();
      const files = fs.readdirSync(folder).sort();
      assert.equal(files.length, 2);
      assert.ok(files.every(f => /cargo-test-file( \(1\))?\.txt$/.test(f)), files.join());
      assert.ok(files.every(f => fs.readFileSync(path.join(folder, f), 'utf8') == 'hello'));
      fs.rmSync(folder, { recursive: true });
    });

    test('websites have to ask, and no means no', async () => {
      await t.app.inMain(`globalThis.asked = []; electron.dialog.showMessageBox = async (w, o) => { asked.push(o.message); return { response: 0 }; }; 1`);
      const page = await t.page('/next');
      // Not the microphone: macOS would show its own question first.
      assert.equal(await page.eval(`new Promise(done => navigator.geolocation.getCurrentPosition(() => done('yes'), e => done(e.code)))`), 1);
      assert.equal(await page.eval(`Notification.requestPermission()`), 'denied');
      page.close();
      assert.equal((await t.app.inMain('asked')).length, 2);
    });

    test('panels take the keyboard from the website', async () => {
      await t.ui.eval(`document.querySelector('.pane.shown webview').focus()`);
      await t.menu('Extensions');
      await t.app.press('window', 'Escape');
      await t.ui.until(`!document.querySelector('.panel')`);
      await t.menu('Settings');
      await t.app.press('window', 'Escape');
      await t.ui.until(`!document.querySelector('.settings-page') && document.querySelector('.tab.active .title').textContent.startsWith('Station')`);
    });

    test('peek shows a link on top of the page', async () => {
      const page = await t.page('/next');
      await page.eval(`document.querySelector('#next').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))`);
      await t.ui.until(`document.querySelector('.peek webview')`);
      await t.key('Escape');
      await t.ui.until(`!document.querySelector('.peek')`);
      page.close();
    });
  });

  describe('chat', { concurrency: 1 }, () => {
    let t;
    before(async () => { t = await start(); await t.go(`${t.site.base}/lisbon`, 'Station lisbon'); });
    after(() => t.stop());
    const reply = n => t.ui.eval(`document.querySelectorAll('.message')[${n}].querySelector('.message-actions button').click()`);
    const sent = () => t.ai.requests[t.ai.requests.length - 1].body;
    const asked = () => sent().messages.filter(m => m.role == 'user').map(m => m.content[m.content.length - 1].text);

    test('asks about the current page', async () => {
      await t.click('.chat-button');
      await t.say('When?');
      const { body, headers } = t.ai.requests[0];
      assert.ok(headers['x-api-key'] == 'test-key' || headers.authorization == 'Bearer test-key');
      assert.equal(body.model, 'claude-opus-5-6');
      assert.match(body.messages[0].content[0].text, /leaves at 10:42 from platform 7/);
      assert.equal(await t.ui.eval(`document.querySelector('.answer strong').textContent`), 'When?');
      assert.equal(await t.ui.eval(`document.querySelector('.thinking p').textContent`), 'Checking the timetable.');
    });

    test('replies become threads with their own context, drawn below their message', async () => {
      await reply(1);
      await t.say('Side');
      await t.say('Side again');
      assert.deepEqual(asked(), ['When?', 'Side', 'Side again']);
      // Answers go back exactly as they came, thinking included.
      assert.deepEqual(sent().messages[1].content.map(b => b.type), ['thinking', 'text']);
      assert.equal(sent().messages[1].content[0].signature, 'sig1');
      await t.ui.eval(`document.querySelector('.thread .message.assistant .message-actions button').click()`);
      await t.say('Deeper');
      assert.deepEqual(asked(), ['When?', 'Side', 'Deeper']);
      assert.equal(await t.ui.eval(`document.querySelectorAll('.thread .thread').length`), 1);
      await t.click('.where button');
      await t.say('Main');
      assert.deepEqual(asked(), ['When?', 'Main']);
      const x = await t.ui.eval(`['.messages > .node > .message', '.thread .message', '.thread .thread .message'].map(s => document.querySelector(s).getBoundingClientRect().left)`);
      assert.ok(x[0] < x[1] && x[1] < x[2], 'threads are indented');
      assert.notEqual(await t.ui.eval(`getComputedStyle(document.querySelector('.thread'), '::before').borderBottomLeftRadius`), '0px');
    });

    test('threads fold', async () => {
      await t.click('.thread .fold');
      await t.ui.until(`document.querySelector('.thread.collapsed') && !document.querySelector('.thread .message')`);
      assert.match(await t.ui.eval(`document.querySelector('.fold').textContent`), /6/);
      await t.click('.thread .fold');
    });

    test('a page is only attached once per branch', () => assert.equal(sent().messages.flatMap(m => m.content).filter(b => /^<page/.test(b.text)).length, 1));

    test('answers cannot inject HTML or unsafe links', async () => {
      t.ai.state.reply = '<img src=x onerror="window.pwned=1"> [x](javascript:alert(1)) `<b>`\n\n| a | b |\n|---|---|\n| 1 | 2 |';
      await t.say('html');
      t.ai.state.reply = null;
      assert.equal(await t.ui.eval(`window.pwned || document.querySelectorAll('.answer img, .answer a[href^=javascript]').length`), 0);
      assert.equal(await t.ui.eval(`document.querySelectorAll('.answer td').length`), 2);
    });

    test('messages sent while Claude is writing wait their turn, and answers can be stopped', async () => {
      Object.assign(t.ai.state, { delay: 60, reply: 'slow '.repeat(200) });
      const count = t.ai.requests.length;
      await t.type('.composer textarea', 'first');
      await t.key('Enter');
      await t.ui.until(`/slow/.test(document.querySelector('.message.busy .answer') && document.querySelector('.message.busy .answer').textContent)`);
      await t.type('.composer textarea', 'second');
      await t.key('Enter');
      await t.ui.until(`/Waiting/.test(document.querySelector('.messages').textContent)`);
      assert.equal(t.ai.requests.length, count + 1);
      Object.assign(t.ai.state, { delay: 0, reply: null });
      await t.click('.send.stop');
      await t.ui.until(`!document.querySelector('.message.busy')`);
      assert.equal(t.ai.requests.length, count + 2);
      assert.deepEqual(asked().slice(-2), ['first', 'second']);
    });

    test('skills and mentions', async () => {
      await t.type('.composer textarea', '/summarize for a child');
      await t.key('Enter');
      await t.ui.until(`document.querySelector('.composer textarea').value == '' && !document.querySelector('.message.busy')`);
      assert.match(asked().pop(), /^Summarize the attached[\s\S]*for a child$/);
      await t.type('.composer textarea', 'see @lis');
      await t.ui.until(`!document.querySelector('.picker').hidden`);
      await t.key('Enter');
      await t.ui.until(`document.querySelector('.composer .chip')`);
      await t.say('this');
      assert.match(sent().messages.pop().content[0].text, /^<page title="Station lisbon"/);
    });

    test('chats are saved, listed, found and reopened', async () => {
      await t.click('#chat [title="New chat"]');
      await t.say('Another');
      await t.click('.chat-title');
      await t.ui.until(`document.querySelectorAll('.chat-list .row').length == 2`);
      await t.type('.messages .field', 'deeper');
      await t.ui.until(`document.querySelectorAll('.chat-list .row').length == 1`);
      await t.click('.chat-list .main');
      await t.ui.until(`document.querySelectorAll('.thread .thread').length == 1`);
    });

    test('errors explain themselves and can be retried', async () => {
      t.ai.state.fail = { status: 400, type: 'invalid_request_error' };
      await t.say('fails');
      assert.match(await t.ui.eval(`document.querySelector('.problem').textContent`), /mock failure/);
      t.ai.state.fail = null;
      await t.ui.eval(`[...document.querySelectorAll('.problem .btn')].pop().click()`);
      await t.ui.until(`!document.querySelector('.problem') && !document.querySelector('.message.busy')`);
    });
  });

  test('tabs, groups and settings survive a restart, and wake up only when needed', async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-test-'));
    let t = await start({ profile });
    const { site } = t;
    await t.go(`${site.base}/a`, 'Station a');
    await t.menu('New tab');
    await t.go(`${site.base}/b`, 'Station b');
    await t.tabMenu(0, 'New group with this tab');
    await t.menu('Tabs in sidebar');
    await t.ui.until(`document.querySelector('#frame.sidebar')`);
    await sleep(700);
    t.ui.close(); await t.app.quit(); t.ai.close();

    site.hits.length = 0;
    t = await start({ profile });
    await t.ui.until(`document.querySelectorAll('.tab').length == 2 && document.querySelector('#frame.sidebar') && document.querySelector('.tab-group')`);
    await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Station b'`);
    await sleep(500);
    assert.equal(site.hits.includes('/a'), false, 'the other tab stays asleep');
    await t.ui.eval(`document.querySelectorAll('.tab')[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`);
    await t.ui.until(`document.querySelector('webview[src$="/a"]')`);
    await t.stop();
    site.close();
    fs.rmSync(profile, { recursive: true, force: true });
  });

  test('tabs and history from the previous version are kept', async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-test-'));
    let t = await start({ profile });
    await t.ui.eval(`(() => {
      localStorage.setItem('tabs', JSON.stringify(['file:///x/src/pages/home.html#light', '${t.site.base}/old']));
      localStorage.setItem('history', JSON.stringify([{ url: '${t.site.base}/old', title: 'Old visit', timestamp: 1, id: 1 }]));
      Storage.prototype.setItem = () => {};
    })()`);
    t.ui.close(); await t.app.quit(); t.ai.close();
    const { site } = t;
    t = await start({ profile });
    await t.ui.until(`document.querySelectorAll('.tab').length == 2`);
    await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Station old'`);
    await t.menu('Open history');
    await t.ui.until(`document.querySelector('.panel').textContent.includes('Old visit')`);
    await t.stop();
    site.close();
    fs.rmSync(profile, { recursive: true, force: true });
  });

  test('incognito leaves nothing behind, and profiles do not share cookies', async () => {
    const t = await start();
    await t.go(`${t.site.base}/cookie`, 'Station cookie');
    const page = await t.page('/cookie');
    await page.eval(`document.cookie = 'who=me; max-age=9999'`);
    page.close();

    await t.settings('profiles');
    await t.ui.eval(`[...document.querySelectorAll('.settings-page .btn')].find(b => b.textContent == 'Add profile').click()`);
    await t.key('Escape');
    await t.click('#profile');
    await t.ui.eval(`[...document.querySelectorAll('.menu button')].find(b => b.textContent.includes('Profile 2')).click()`);
    await t.ui.until(`document.querySelectorAll('.tab').length == 1 && document.querySelector('.pane.shown .home-page')`);
    await t.go(`${t.site.base}/other`, 'Station other');
    const other = await t.page('/other');
    assert.equal(await other.eval('document.cookie'), '');
    other.close();

    await t.ui.until(`localStorage.history.includes('/other') && localStorage.tabs.includes('/other')`);
    await sleep(700);
    const before = await t.ui.eval(`JSON.stringify([localStorage.history, localStorage.tabs])`);
    await t.menu('New incognito window');
    const dark = await t.app.target(x => x.url.includes('window=incognito'));
    await dark.until(`document.querySelector('.pane.shown .command-input')`);
    await dark.eval(`(() => { const i = document.querySelector('.command-input'); i.value = '${t.site.base}/secret'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); })()`);
    await dark.until(`document.querySelector('.tab.active .title').textContent == 'Station secret'`);
    await sleep(600);
    assert.equal(await t.ui.eval(`JSON.stringify([localStorage.history, localStorage.tabs])`), before);
    dark.close();
    await t.stop();
  });

  test('Chrome and Firefox extensions install after a question, run, and can be removed', async () => {
    const mark = name => `document.documentElement.dataset.${name} = 'yes';`;
    const chrome = crx({
      'manifest.json': { manifest_version: 3, name: 'Three', version: '1.0', action: { default_title: 'Three here', default_popup: 'p.html' }, permissions: ['tabs'], background: { service_worker: 'bg.js' }, content_scripts: [{ matches: ['<all_urls>'], js: ['c.js'] }] },
      'bg.js': `chrome.runtime.onMessage.addListener((m, s, answer) => { chrome.tabs.query({ active: true }, tabs => { chrome.action.setBadgeText({ text: String(tabs.length) }); answer(tabs[0].title); }); return true; });`,
      'c.js': `${mark('three')} addEventListener('load', () => chrome.runtime.sendMessage('?', t => { document.documentElement.dataset.asked = t; }));`,
      'p.html': '<!doctype html><title>Popup</title><p>All aboard</p>'
    });
    const forged = Buffer.from(chrome.data); forged[forged.length - 40] ^= 1;
    const firefox = zip({
      'manifest.json': `{ // comments are allowed\n "manifest_version": 2, "name": "__MSG_name__", "default_locale": "en", "version": "2.0", "browser_specific_settings": { "gecko": { "id": "a@b" } }, "permissions": ["storage", "tabs", "https://*.example.com/*"], "background": { "scripts": ["bg.js"] }, "content_scripts": [{ "matches": ["<all_urls>"], "js": ["c.js"] }] }`,
      '_locales/en/messages.json': { name: { message: 'Fox' } },
      'bg.js': `browser.runtime.onMessage.addListener(async m => { await browser.storage.local.set({ m }); return (await browser.storage.local.get('m')).m + ' back'; });`,
      'c.js': `browser.runtime.sendMessage('there and').then(t => { document.documentElement.dataset.fox = t; });`
    });
    const store = await servers.stores({
      [`/chrome/${chrome.id}`]: chrome.data, [`/chrome/${'a'.repeat(32)}`]: chrome.data, '/chrome/forged': forged, '/fox.xpi': firefox,
      '/firefox/fox': base => JSON.stringify({ type: 'extension', current_version: { version: '2.0', file: { url: `${base}/fox.xpi`, hash: `sha256:${crypto.createHash('sha256').update(firefox).digest('hex')}` } } }),
      '/firefox/wrong': base => JSON.stringify({ type: 'extension', current_version: { version: '2.0', file: { url: `${base}/fox.xpi`, hash: 'sha256:00' } } })
    });
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-test-'));
    let t = await start({ profile });
    const setup = forgedId => t.app.inMain(`(() => {
      const { sources } = process.getBuiltinModule('module').createRequire(process.cwd() + '/x.js')('${path.join(__dirname, '../src/main/extensions.js')}');
      sources.chrome = id => '${store.base}/chrome/' + (id == '${forgedId}' ? 'forged' : id); sources.firefox = slug => '${store.base}/firefox/' + slug;
      globalThis.asked = []; globalThis.reply = 1; electron.dialog.showMessageBox = async (w, o) => { asked.push(o.message + o.detail); return { response: reply }; }; return 1; })()`);
    await setup('');
    const add = async address => { await t.type('.panel .setting .field', address); await t.key('Enter'); };
    const toast = text => t.ui.until(`[...document.querySelectorAll('.toast')].some(n => n.textContent.includes(${JSON.stringify(text)}))`);
    await t.go(`${t.site.base}/one`, 'Station one');
    await t.menu('Extensions');

    await add('https://example.com/detail/x');
    await toast('Paste the address');
    await add('a'.repeat(32));
    await toast('signature of this extension is not valid');
    await add('https://addons.mozilla.org/en-US/firefox/addon/wrong/');
    await toast('does not match');
    await setup(chrome.id);
    await add(`https://chromewebstore.google.com/detail/three/${chrome.id}`);
    await t.ui.until(`[...document.querySelectorAll('.toast')].filter(n => n.textContent.includes('signature')).length > 1`);
    await setup('');
    assert.deepEqual(await t.app.inMain('asked'), [], 'nothing unverified is ever offered');

    await t.app.inMain('reply = 0');
    await add(`https://chromewebstore.google.com/detail/three/${chrome.id}`);
    await t.ui.until('1');
    for (let i = 0; i < 100 && !(await t.app.inMain('asked.length')); i++) await sleep(20);
    assert.match((await t.app.inMain('asked'))[0], /Three[\s\S]*everything on every website[\s\S]*addresses and titles/);
    await sleep(100);
    assert.deepEqual(fs.existsSync(path.join(profile, 'Extensions')), false, 'no means no');

    await t.app.inMain('reply = 1');
    await add(`https://chromewebstore.google.com/detail/three/${chrome.id}?hl=en`);
    await toast('Three added');
    await add('https://addons.mozilla.org/en-US/firefox/addon/fox/');
    await toast('Fox added');
    assert.equal(await t.ui.eval(`document.querySelectorAll('.panel .switch').length`), 2);
    await t.key('Escape');
    await t.click('#titlebar .reload');
    const check = async () => {
      const page = await t.page('/one');
      await page.until(`document.documentElement.dataset.three && document.documentElement.dataset.fox && document.documentElement.dataset.asked`).catch(async err => { throw new Error(await page.eval(`JSON.stringify({ ...document.documentElement.dataset })`) + t.app.output()); });
      const seen = await page.eval(`JSON.stringify({ ...document.documentElement.dataset })`);
      page.close();
      return JSON.parse(seen);
    };
    assert.deepEqual(await check(), { three: 'yes', fox: 'there and back', asked: 'Station one' });
    await t.ui.until(`document.querySelector('.extension i') && document.querySelector('.extension i').textContent == '1'`);
    await t.click('.extension');
    const popup = await t.app.target(x => x.url.endsWith('/p.html'));
    await popup.until(`document.body && document.body.innerText.includes('All aboard')`);
    popup.close();

    // A new tab has no website, and the button works all the same
    await t.click('.new-tab');
    await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'New Tab' && document.querySelector('.extension')`);
    await t.app.inMain(`electron.webContents.getAllWebContents().filter(c => c.getURL().endsWith('/p.html')).forEach(c => c.close()); 1`);
    for (let i = 0; i < 100 && (await t.app.list()).some(x => x.url.endsWith('/p.html')); i++) await sleep(20);
    await t.click('.extension');
    const again = await t.app.target(x => x.url.endsWith('/p.html'));
    await again.until(`document.body && document.body.innerText.includes('All aboard')`);
    again.close();
    assert.ok(await t.ui.eval(`document.querySelector('.pane.shown .home-page') && document.querySelector('#titlebar .back').disabled && document.querySelector('#titlebar .forward').disabled`), 'and it stays a new tab');
    await t.go(`${t.site.base}/two`, 'Station two');
    await t.click('#titlebar .back');
    await t.ui.until(`document.querySelector('.pane.shown .home-page')`, 'nothing empty to go back to');
    await t.click('.tab.active .close');

    t.ui.close(); await t.app.quit(); t.ai.close();
    const { site } = t;
    t = await start({ profile });
    assert.equal((await check()).three, 'yes', 'they are there from the first page after a restart');
    await t.ui.until(`document.querySelector('.extension')`);
    await t.menu('Extensions');
    await t.ui.until(`document.querySelectorAll('.panel .switch').length == 2`);
    await t.ui.eval(`document.querySelector('.panel [title=Remove]').click()`);
    await t.ui.until(`document.querySelectorAll('.panel .switch').length == 1 && !document.querySelector('.extension')`);
    assert.equal(fs.existsSync(path.join(profile, 'Extensions', chrome.id)), false);
    await t.stop();
    site.close(); store.close();
    fs.rmSync(profile, { recursive: true, force: true });
  });

  test('chat works with another provider and its own key', async () => {
    const other = await servers.other();
    const t = await start();
    await t.go(`${t.site.base}/one`, 'Station one');
    const change = (selector, value) => t.ui.eval(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('change')); })()`);
    await t.settings('chat');
    await t.ui.until(`document.querySelector('.settings-page [aria-label="Chat with"]')`);
    await change('.settings-page [aria-label="Chat with"]', 'custom');
    await t.ui.until(`document.querySelector('.settings-page [aria-label="Address"]')`);
    await change('.settings-page [aria-label="Address"]', 'http://example.com/v1');
    await t.ui.until(`document.querySelector('.toast') && /https/.test(document.querySelector('.toast').textContent)`);
    await change('.settings-page [aria-label="Address"]', other.base);
    await t.ui.until(`JSON.parse(localStorage.settings).chatBase == '${other.base}'`);
    await sleep(150);
    await t.type('.settings-page [aria-label="Custom API key"]', 'other-key');
    await t.key('Enter');
    await t.ui.until(`document.querySelectorAll('#models option').length == 2`);
    await change('.settings-page [aria-label="Model"]', 'big-1');
    await t.key('Escape');
    await t.click('.chat-button');
    await t.say('Hello');
    await t.ui.until(`document.querySelector('.answer').textContent.trim() == 'Via other ü'`);
    assert.equal(await t.ui.eval(`document.querySelector('.thinking p').textContent`), 'Hm.');
    const { body, headers } = other.requests.pop();
    assert.equal(headers.authorization, 'Bearer other-key');
    assert.equal(body.model, 'big-1');
    assert.match(body.messages[1].content, /^<page[\s\S]*Hello$/);
    assert.equal(t.ai.requests.length, 0, 'nothing goes to Claude');
    const saved = fs.readFileSync(path.join(t.app.profile, 'chat-key-custom'));
    assert.equal(saved.includes('other-key'), false, 'the key is encrypted');

    // The same conversation can go on with Claude.
    await t.settings('chat');
    await t.ui.until(`document.querySelector('.settings-page [aria-label="Chat with"]')`);
    await change('.settings-page [aria-label="Chat with"]', 'claude');
    await t.key('Escape');
    await t.say('And you?');
    assert.deepEqual(t.ai.requests[0].body.messages[1].content, [{ type: 'text', text: 'Via **other** ü' }]);
    await t.stop();
    other.close();
  });

  const bridge = path.join(__dirname, '../bridge/target/release/cargo-mcp');
  test('Claude can use the browser, but only when allowed', { skip: fs.existsSync(bridge) ? false : 'run `npm run bridge` first' }, async () => {
    const t = await start();
    const child = spawn(bridge, { env: { CARGO_BROWSER_SOCKET: path.join(t.app.profile, 'claude.sock') } });
    let rest = '';
    const waiting = new Map();
    child.stdout.on('data', d => { const lines = (rest + d).split('\n'); rest = lines.pop(); for (const l of lines) { const m = JSON.parse(l); waiting.get(m.id)(m); } });
    let id = 0;
    const rpc = (method, params) => new Promise(resolve => { waiting.set(++id, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
    const call = async (name, args = {}) => { const { result } = await rpc('tools/call', { name, arguments: args }); return { bad: Boolean(result.isError), image: result.content[0].data, text: result.content[0].text }; };
    const ref = (text, what) => Number(new RegExp(`\\[(\\d+)\\] ${what}`).exec(text)[1]);

    assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).result.protocolVersion, '2025-06-18');
    assert.equal((await rpc('tools/list')).result.tools.length, 5);
    assert.match((await rpc('nonsense')).error.message, /Unknown/);
    const no = await call('tabs');
    assert.ok(no.bad && /turn on/.test(no.text), 'closed until you allow it');

    await t.settings('claude');
    await t.click('.settings-page [aria-label="Let Claude use Cargo"]');
    await t.key('Escape');
    const socket = path.join(t.app.profile, 'claude.sock');
    for (let i = 0; i < 100 && !fs.existsSync(socket); i++) await sleep(20);
    assert.equal(fs.statSync(socket).mode & 0o777, 0o600, 'only you can connect');

    const form = await call('open', { url: `${t.site.base}/form` });
    assert.match(form.text, /^Tickets\n[\s\S]*# Tickets\nWhere to\?/);
    assert.doesNotMatch(form.text, /hunter2|invisible words/);
    assert.equal(await t.ui.eval(`document.querySelector('.claude-here').hidden`), false, 'you see it');

    const more = await call('act', { steps: [{ do: 'click', ref: ref(form.text, 'button "Show platform"') }] });
    assert.match(more.text, /Changed[\s\S]*Platform 9 trusted/);
    assert.ok(more.text.length < 300, 'only the change comes back');
    const under = await call('act', { steps: [{ do: 'click', ref: ref(form.text, 'button "Under"') }] });
    assert.ok(under.bad && /covered by div "Cookie wall"/.test(under.text));

    const sent = await call('act', { steps: [
      { do: 'type', ref: ref(form.text, 'field "Name'), text: 'Ada Ü' }, { do: 'choose', ref: ref(form.text, 'choice'), text: 'second class' },
      { do: 'click', ref: ref(form.text, 'checkbox') }, { do: 'type', ref: ref(form.text, 'field "Secret'), text: '42', enter: true }
    ] });
    assert.match(sent.text, /^Sent\n[\s\S]*Got who=Ada Ü pin=42 class=2 window=on/, sent.text);
    assert.match((await call('act', { steps: [{ do: 'back' }] })).text, /^Tickets/);
    const gone = await call('act', { steps: [{ do: 'click', ref: 9999 }] });
    assert.ok(gone.bad && /Step 1/.test(gone.text));

    await call('open', { url: `${t.site.base}/two`, new_tab: true });
    const list = (await call('tabs')).text;
    assert.match(list, /  tab 1: Tickets[\s\S]*\* tab 2: Station two/);
    assert.match((await call('read', { tab: 1 })).text, /^Tickets/);
    assert.match((await call('tabs')).text, /\* tab 2/, 'reading does not switch tabs');
    assert.equal(Buffer.from((await call('screenshot')).image, 'base64').readUInt16BE(0), 0xffd8);
    assert.ok((await call('open', { url: 'file:///etc/passwd' })).bad);
    assert.doesNotMatch((await call('tabs', { close: 1 })).text, /Tickets/);

    await t.click('.claude-here');
    for (let i = 0; i < 100 && fs.existsSync(socket); i++) await sleep(20);
    assert.ok((await call('tabs')).bad, 'and you can stop it');
    child.kill();
    await t.stop();
  });

  test('the menu bar icon lists the tabs', { skip: !mac }, async () => {
    const t = await start();
    await t.go(`${t.site.base}/one`, 'Station one');
    const tray = `process.getBuiltinModule('module').createRequire(process.cwd() + '/x.js')('${path.join(__dirname, '../src/main/tray.js')}')`;
    for (let i = 0; i < 100 && !await t.app.inMain(`${tray}.shown()`); i++) await sleep(30);
    assert.equal(await t.app.inMain(`${tray}.shown()`), true);
    const items = await t.app.inMain(`${tray}.menu().then(m => m.items.map(i => i.label + (i.icon ? '' : ' (no icon)')))`);
    assert.ok(items.includes('Station one') && items.includes('Quit Cargo') && !items.some(i => i.trim() && i != ' (no icon)' && i.includes('(no icon)')), items.join());
    await t.app.inMain(`${tray}.menu().then(m => { m.items.find(i => i.label == 'New Tab').click(); return 1; })`);
    await t.ui.until(`document.querySelectorAll('.tab').length == 2`);
    await t.settings('general');
    await t.click('.settings-page [aria-label="Show in the menu bar"]');
    await sleep(100);
    assert.equal(await t.app.inMain(`${tray}.shown()`), false);
    await t.stop();
  });

  test('the setup imports from another browser and remembers every choice', async () => {
    const { DatabaseSync } = require('node:sqlite');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-test-'));
    const root = path.join(home, 'config');
    const chrome = path.join(root, mac ? 'Google/Chrome/Default' : 'google-chrome/Default');
    const firefox = path.join(root, mac ? 'Firefox/Profiles/abcdefgh.default' : '../.mozilla/firefox/abcdefgh.default');
    fs.mkdirSync(chrome, { recursive: true });
    fs.mkdirSync(firefox, { recursive: true });
    fs.writeFileSync(path.join(chrome, 'Bookmarks'), JSON.stringify({ roots: { bookmark_bar: { type: 'folder', children: [{ type: 'url', name: 'Kept', url: 'https://kept.example/' }, { type: 'url', name: 'Bad', url: 'javascript:alert(1)' }] }, sync: null } }));
    let db = new DatabaseSync(path.join(chrome, 'History'));
    db.exec(`CREATE TABLE urls (url, title, last_visit_time INTEGER, hidden); INSERT INTO urls VALUES ('https://was.example/', 'Was here', ${(Date.UTC(2026, 0, 2) + 11644473600000)}000, 0)`);
    db.close();
    db = new DatabaseSync(path.join(firefox, 'places.sqlite'));
    db.exec(`CREATE TABLE moz_places (id, url, title, last_visit_date INTEGER, hidden); CREATE TABLE moz_bookmarks (type, fk, title, parent, position);
      INSERT INTO moz_places VALUES (1, 'https://fox.example/', 'Fox', ${Date.UTC(2026, 0, 3)}000, 0), (2, 'https://kept.example/', 'Kept', NULL, 0); INSERT INTO moz_bookmarks VALUES (1, 1, 'Fox', 1, 0), (1, 2, 'Kept too', 1, 1)`);
    db.close();

    const t = await start();
    await t.app.inMain(`process.getBuiltinModule('module').createRequire(process.cwd() + '/x.js')('${path.join(__dirname, '../src/main/import.js')}').place.root = '${root}'; 1`);
    await t.settings('general');
    await t.ui.until(`document.querySelector('.settings-page [aria-label="Open setup"]')`);
    await t.click('.settings-page [aria-label="Open setup"]');
    const next = title => t.ui.eval(`document.querySelector('#onboarding footer .primary').click()`).then(() => title && t.ui.until(`document.querySelector('#onboarding h1').textContent == '${title}'`));
    await next('Bring your things');
    await t.ui.until(`document.querySelectorAll('#onboarding .setting').length == 3`);
    const note = n => `document.querySelectorAll('#onboarding .setting small')[${n}].textContent`;
    await t.click('#onboarding [aria-label="Import from Chrome"]');
    await t.ui.until(`${note(0)} == 'Added 1 bookmark and 1 history entry'`);
    await t.click('#onboarding [aria-label="Import from Firefox"]');
    await t.ui.until(`${note(1)} == 'Added 1 bookmark and 1 history entry'`);
    await t.ui.until(`JSON.parse(localStorage.history || '[]').length == 2 && JSON.parse(localStorage.bookmarks).length == 2`);
    const [first] = JSON.parse(await t.ui.eval('localStorage.history'));
    assert.deepEqual([first.title, first.timestamp], ['Fox', Date.UTC(2026, 0, 3)]);

    await next('Make it yours');
    await t.ui.eval(`[...document.querySelectorAll('#onboarding .look')].find(b => b.textContent == 'Dark').click()`);
    await t.ui.until(`document.documentElement.classList.contains('dark')`);
    await next('Someone to ask');
    await next('How do you travel?');
    await t.click('#onboarding [aria-label="I build websites"]');
    await next('Five keys run Cargo');
    await next();
    await t.ui.until(`!document.querySelector('#onboarding') && !document.querySelector('.develop-button').hidden`);

    // Clearing website data must not touch what Cargo itself remembers.
    await t.go(`${t.site.base}/crumbs`, 'Station crumbs').catch(async () => { await t.menu('New tab'); await t.go(`${t.site.base}/crumbs`, 'Station crumbs'); });
    const page = await t.page('/crumbs');
    await page.eval(`document.cookie = 'a=1; max-age=999'; localStorage.b = 2`);
    await t.app.inMain(`electron.dialog.showMessageBox = async () => ({ response: 1 }); 1`);
    await t.settings('privacy');
    await t.click('.settings-page [aria-label="Clear cookies and website data"]');
    await t.ui.until(`[...document.querySelectorAll('.toast')].some(n => n.textContent.includes('cleared'))`);
    await sleep(500);
    await page.eval(`location.reload()`).catch(() => {});
    await page.until(`document.cookie == '' && localStorage.b === undefined`);
    await t.ui.until(`JSON.parse(localStorage.bookmarks).length == 2 && JSON.parse(localStorage.settings).developer`);
    page.close();
    await t.stop();
    fs.rmSync(home, { recursive: true, force: true });
  });

  test('developer tools: inspector, device mode, simulation, overlays, source and JSON', async () => {
    const t = await start();
    const run = id => t.app.inMain(`electron.BrowserWindow.getAllWindows()[0].webContents.send('shortcut', '${id}'); 1`);
    await t.go(`${t.site.base}/one`, 'Station one');
    const page = await t.page('/one');

    await run('dev-console');
    const frame = await t.app.target(x => x.url.startsWith('devtools://'));
    const selected = `(() => { const out = []; const walk = n => n.querySelectorAll('*').forEach(e => { if (e.getAttribute('role') == 'tab' && e.getAttribute('aria-selected') == 'true') out.push(e.textContent.trim()); if (e.shadowRoot) walk(e.shadowRoot); }); walk(document); return out.join(); })()`;
    await frame.until(`${selected}.includes('Console')`);
    const seen = `(() => { const out = []; const walk = n => n.querySelectorAll('*').forEach(e => { if (e.matches('.elements-disclosure li')) out.push(e.textContent); if (e.shadowRoot) walk(e.shadowRoot); }); walk(document); return out.join(); })()`;
    await run('dev-pick');
    await frame.until(`${seen}.includes('<body')`, 'the inspector shows the elements of the page');
    assert.ok(await t.ui.eval(`document.querySelector('.inspector.right').offsetWidth > 300`));
    await run('dev-network');
    await frame.until(`${selected}.includes('Network')`);
    const narrow = await page.eval('innerWidth');
    frame.close();
    await run('webview-devtools');
    await page.until(`innerWidth > ${narrow} + 300`);
    assert.equal(await t.ui.eval(`document.querySelectorAll('.inspector').length`), 0);
    await run('webview-devtools');
    const again = await t.app.target(x => x.url.startsWith('devtools://'));
    await again.until(`${selected}.length > 0`);
    const views = `electron.BrowserWindow.getAllWindows()[0].contentView.children`;
    const place = async () => JSON.parse(await t.app.inMain(`JSON.stringify([${views}.at(-1).getVisible(), ${views}.at(-1).getBounds()])`));
    const until = async (check, what) => { for (let i = 0; i < 100; i++) { if (check(await place())) return; await sleep(20); } assert.fail(what); };
    const room = await t.ui.eval(`(() => { const b = document.querySelector('.dev-room').getBoundingClientRect(); return Math.round(b.x); })()`);
    await until(([shown, box]) => shown && Math.abs(box.x - room) < 2 && box.width > 300, 'it sits in the room made for it');
    await t.click('#menu-button');
    await until(([shown]) => !shown, 'menus are not hidden behind it');
    await t.key('Escape');
    await until(([shown]) => shown, 'and it comes back');
    await t.click('[aria-label="Move to the bottom"]');
    await t.ui.until(`document.querySelector('.inspector.bottom')`);
    await until(([shown, box]) => shown && box.width > 600, 'it moves');
    again.close();
    await t.click('[aria-label="Open in its own window"]');
    for (let i = 0; i < 100 && !(await t.app.inMain(`electron.webContents.getAllWebContents().some(c => c.getType() == 'webview' && c.isDevToolsOpened())`)); i++) await sleep(20);
    assert.equal(await t.ui.eval(`document.querySelectorAll('.inspector').length`), 0);
    await run('webview-devtools');

    await run('dev-device');
    await t.ui.until(`document.querySelector('.device-bar')`);
    const reloaded = t.site.hits.length;
    await t.ui.eval(`(() => { const s = document.querySelector('[aria-label=Device]'); s.value = 'iPhone 16'; s.dispatchEvent(new Event('change')); })()`);
    await page.until(`/iPhone/.test(navigator.userAgent) && screen.width == 393 && devicePixelRatio == 3 && navigator.maxTouchPoints == 5`);
    for (let i = 0; i < 100 && t.site.hits.length <= reloaded; i++) await sleep(20);
    assert.ok(t.site.hits.length > reloaded, 'websites that look at the browser get a new chance');
    await page.until(`document.readyState == 'complete' && /iPhone/.test(navigator.userAgent)`);
    await t.click('.device-bar [aria-label=Rotate]');
    await page.until('screen.width == 852');
    await t.click('[aria-label="Leave device mode"]');
    await page.until(`!/iPhone/.test(navigator.userAgent) && devicePixelRatio != 3 && navigator.maxTouchPoints == 0`);

    const simulate = async label => { await run('dev-simulate'); await t.ui.until(`document.querySelector('.menu')`); await t.ui.eval(`[...document.querySelectorAll('.menu button')].find(b => b.textContent.includes('${label}')).click()`); };
    await t.ui.until(`document.querySelector('.develop-button').hidden`);
    await simulate('Reduced motion');
    await page.until(`matchMedia('(prefers-reduced-motion: reduce)').matches`);
    await simulate('Offline');
    await page.until(`fetch('/x').then(() => false, () => true)`);
    await t.ui.until(`!document.querySelector('.develop-button').hidden`, 'you see that the page pretends');
    await simulate('Back to normal');
    await page.until(`!matchMedia('(prefers-reduced-motion: reduce)').matches && fetch('/x').then(() => true, () => false)`);

    await run('dev-rulers');
    await page.until(`document.documentElement.lastElementChild.shadowRoot === null && document.documentElement.children.length == 3`);
    await run('dev-rulers');
    await page.until(`document.documentElement.children.length == 2`);
    await run('dev-outline');
    await page.until(`getComputedStyle(document.querySelector('h1')).outlineStyle == 'solid'`);

    const file = path.join(t.app.profile, 'shot.png');
    await t.app.inMain(`electron.dialog.showSaveDialog = async () => ({ filePath: '${file}' }); 1`);
    await run('dev-picture');
    for (let i = 0; i < 100 && !(fs.existsSync(file) && fs.statSync(file).size > 8); i++) await sleep(30);
    assert.equal(fs.readFileSync(file).readUInt32BE(0), 0x89504e47);
    page.close();

    await run('dev-source');
    await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Source of Station one'`);
    assert.match(await t.ui.eval(`document.querySelector('.source-page code').textContent`), /^<!doctype html><title>Station one[\s\S]*window\.hasNode/);
    await t.key('Escape');
    await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Station one'`);

    await t.menu('New tab');
    await t.go(`${t.site.base}/data.json`);
    const json = await t.page('/data.json');
    await json.until(`document.querySelector('details')`);
    assert.match(await json.eval('document.body.innerText'), /big: 12345678901234567890/);
    assert.equal(await json.eval(`document.querySelector('.string').textContent`), '"<b>not bold</b>"');
    await json.eval(`document.querySelector('header button').click()`);
    assert.match(await json.eval(`document.querySelector('pre').textContent`), /^\{"name"/);
    json.close();
    await t.stop();
  });

  test('every tab in the sidebar can be closed with the pointer, pinned ones too', async () => {
    const t = await start();
    await t.app.inMain(`electron.BrowserWindow.getAllWindows()[0].webContents.send('shortcut', 'tabs-keep'); 1`);
    await t.go(`${t.site.base}/one`, 'Station one');
    await t.click('.new-tab');
    await t.go(`${t.site.base}/two`, 'Station two');
    await t.tabMenu(0, 'Pin');
    await t.menu('Tabs in sidebar');
    const close = async selector => {
      const at = part => t.ui.eval(`(() => { const b = document.querySelector('${selector}${part}').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      // A hand keeps moving, and the tab may still be on its way.
      const there = () => t.ui.eval(`document.querySelector('${selector}').matches(':hover') && getComputedStyle(document.querySelector('${selector} .close')).opacity == '1'`);
      let last = '';
      for (let i = 0; i < 100; i++) {
        const { x, y } = await at('');
        await t.ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + i % 2, y });
        await sleep(50);
        if (last == `${x},${y}` && await there()) break;
        last = `${x},${y}`;
      }
      assert.ok(await there(), 'pointing at it shows the close button');
      const spot = await at(' .close');
      for (const type of ['mousePressed', 'mouseReleased']) await t.ui.send('Input.dispatchMouseEvent', { type, ...spot, button: 'left', clickCount: 1 });
    };
    await t.ui.until(`document.querySelector('.sidebar .pinned .tab')`);
    await close('.pinned .tab');
    await t.ui.until(`document.querySelectorAll('.tab').length == 1`);
    assert.deepEqual(await t.tabs(), ['Station two']);
    await t.click('.new-tab');
    await close('.tabs-bar .tab');
    await t.ui.until(`document.querySelectorAll('.tab').length == 1`);
    assert.deepEqual(await t.tabs(), ['New Tab']);
    await t.stop();
  });

  test('tabs and toolbar wait behind the edge, warnings stay, and the keys are taught', async () => {
    const t = await start();
    const { ui } = t;
    // The pointer of the system has to be where the one of the test is.
    const move = async (x, y) => {
      await t.app.inMain(`{ const b = electron.BrowserWindow.getAllWindows()[0].getContentBounds(); electron.screen.getCursorScreenPoint = () => ({ x: b.x + ${x}, y: b.y + ${y} }); 1 }`);
      await ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    };
    const click = async (x, y) => { await move(x, y); for (const type of ['mousePressed', 'mouseReleased']) await ui.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); };
    const middle = selector => ui.eval(`(() => { const b = document.querySelector('${selector}').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
    const at = selector => `(() => { const n = document.querySelector('${selector}'); const b = n.getBoundingClientRect(); return getComputedStyle(n).visibility == 'visible' && b.left >= 0 && b.top >= 0 && document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2).closest('${selector}') == n; })()`;
    const away = selector => `getComputedStyle(document.querySelector('${selector}')).visibility == 'hidden'`;
    const tip = text => `(document.querySelector('.tip') || {}).textContent == ${JSON.stringify(text)}`;
    const key = (id, value) => t.app.inMain(`electron.BrowserWindow.getAllWindows()[0].webContents.send('shortcut', '${id}', ${JSON.stringify(value)}); 1`);

    await t.go(`${t.site.base}/one`, 'Station one');
    await t.click('.new-tab');
    await t.go(`${t.site.base}/two`, 'Station two');
    await move(600, 400);
    assert.ok(await ui.eval(away('#tabs')));
    assert.ok(await ui.eval(at('.address')), 'the address stays');
    assert.deepEqual(await ui.eval(`['.back', '.forward', '.copy-button', '.chat-button', '.split-button'].filter(s => { const n = document.querySelector('#titlebar ' + s); return n && n.offsetParent; })`), []);

    // From the top edge to another tab, with only the pointer.
    await move(500, 3);
    await ui.until(at('.tab:not(.active)'));
    await ui.until(tip(mac ? '⌃⇥ switches tabs, ⌘\\ keeps them here' : 'Ctrl+Tab switches tabs, Ctrl+\\ keeps them here'));
    await sleep(700);
    assert.ok(await ui.eval(at('.tab:not(.active)')), 'they stay while you are there');
    await click(...await middle('.tab:not(.active)'));
    await ui.until(`document.querySelector('.tab.active .title').textContent == 'Station one'`);
    await move(600, 400);
    await ui.until(away('#tabs'));

    // The same for the sidebar, from the left.
    await key('sidebar-toggle');
    await ui.until(`document.querySelector('#frame.sidebar')`);
    await move(3, 300);
    await ui.until(at('.tab:not(.active)'));
    await click(...await middle('.tab:not(.active)'));
    await ui.until(`document.querySelector('.tab.active .title').textContent == 'Station two'`);
    await move(600, 400);
    await ui.until(away('#tabs'));

    // Focus mode hides the toolbar too, but no warning.
    await key('focus-toggle');
    await ui.until(away('#titlebar'));
    await ui.eval(`document.querySelector('.signs').classList.add('insecure')`);
    assert.ok(await ui.eval(`document.querySelector('.signs .unsafe').offsetHeight > 0`));
    await move(500, 3);
    await ui.until(at('.address'));
    await move(600, 400);
    await ui.until(away('#titlebar'));
    await key('menu-toggle');
    await ui.until(`document.querySelector('.menu')`);
    assert.ok(await ui.eval(`(() => { const b = document.querySelector('.menu').getBoundingClientRect(); return b.top >= 0 && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight; })()`));
    await key('menu-toggle');
    await key('focus-toggle');
    await key('sidebar-toggle');

    // On screen again, for whoever wants them there.
    await key('tabs-keep');
    await ui.until(at('.tab.active'));
    await ui.until(`JSON.parse(localStorage.settings).tabsAway === false`);

    // Holding the command key lists the keys; using it for a shortcut does not.
    const hold = type => t.app.inMain(`electron.webContents.getAllWebContents().find(c => c.getType() == 'window').sendInputEvent({ type: '${type}', keyCode: '${mac ? 'Meta' : 'Control'}', modifiers: ${type == 'keyDown' ? `['${MOD}']` : '[]'} }); 1`);
    await hold('keyDown');
    await ui.until(`document.querySelector('.key-sheet')`);
    await hold('keyUp');
    await ui.until(`!document.querySelector('.key-sheet')`);

    // Someone who knew the tabs on screen is told once where they went.
    await ui.eval(`localStorage.settings = JSON.stringify({ focus: false, buttonChat: 'always', buttonStar: 'never' }); localStorage.onboarded = 'true'; localStorage.removeItem('moved')`);
    await t.app.inMain(`electron.BrowserWindow.getAllWindows()[0].webContents.reload(); 1`);
    await ui.until(`document.querySelector('.tip b')`);
    assert.deepEqual(await ui.eval(`['.chat-button', '.star'].map(s => Boolean(document.querySelector('#titlebar ' + s).offsetParent))`), [false, false]);
    await ui.eval(`[...document.querySelectorAll('.tip button')].find(b => b.textContent == 'Keep on screen').click()`);
    await ui.until(at('.tab.active'));
    assert.equal(await ui.eval(`document.querySelector('.tip')`), null);
    await t.stop();
  });

  test('extensions run from a folder and reload', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-test-'));
    const write = (name, value) => fs.writeFileSync(path.join(folder, name), typeof value == 'string' ? value : JSON.stringify(value));
    const t = await start();
    await t.go(`${t.site.base}/one`, 'Station one');
    await t.app.inMain(`electron.dialog.showOpenDialog = async () => ({ filePaths: ['${folder}'] }); 1`);
    const choose = async () => { await t.settings('developer'); await t.click('.settings-page [aria-label="Choose extension folder"]'); };
    const toast = text => t.ui.until(`[...document.querySelectorAll('.toast')].some(n => n.textContent.includes(${JSON.stringify(text)}))`);
    await choose();
    await toast('no manifest.json');
    const manifest = { manifest_version: 3, name: 'Mine', version: '1', content_scripts: [{ matches: ['<all_urls>'], js: ['c.js'] }] };
    write('manifest.json', manifest);
    write('c.js', `document.documentElement.dataset.mine = 'one'`);
    await t.click('.settings-page [aria-label="Choose extension folder"]');
    await toast('Mine is running');
    write('c.js', `document.documentElement.dataset.mine = 'two'`);
    await t.ui.until(`document.querySelector('.panel [title="Reload from its folder"]')`);
    await t.click('.panel [title="Reload from its folder"]');
    await toast('Mine reloaded');
    const page = await t.page('/one');
    await page.eval('location.reload()').catch(() => {});
    await page.until(`document.documentElement.dataset.mine == 'two'`);
    page.close();
    await t.click('.panel [title=Remove]');
    await toast('Mine removed');
    assert.ok(fs.existsSync(path.join(folder, 'c.js')), 'your own folder is never deleted');
    await t.stop();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  test('trackers, tracking links, foreign cookies and plain http are kept away', async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-test-'));
    const args = ['--host-resolver-rules=MAP * 127.0.0.1'];
    let t = await start({ profile, args });
    const at = (host, rest) => `http://${host}:${t.site.port}${rest}`;
    const get = (page, url) => page.eval(`fetch(${JSON.stringify(url)}, { mode: 'no-cors', credentials: 'include' }).then(() => 'came', () => 'stopped')`);
    const change = (label, value) => t.ui.eval(`(() => { const s = document.querySelector('.settings-page [aria-label="${label}"]'); s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`);

    await t.go(at('shop.example', '/one?utm_source=mail&x=1&fbclid=2'), 'Station one');
    assert.ok(t.site.hits.includes('/one?x=1') && !t.site.hits.some(h => /utm_|fbclid/.test(h)), 'links are cleaned before they are opened');
    assert.equal(t.site.asked.find(a => a.url == '/one?x=1').headers['sec-gpc'], '1');
    let page = await t.page('/one?x=1');
    assert.equal(await get(page, at('static.hotjar.com', '/collect')), 'stopped');
    assert.equal(await get(page, at('cdn.friend.example', '/fine')), 'came');
    assert.equal(await get(page, at('api.shop.example', '/own')), 'came');
    assert.equal(await get(page, at('friend.test', '/give')), 'came');

    await t.click('.site-button');
    await t.ui.until(`document.querySelector('.site') && /1 request stopped/.test(document.querySelector('.site').textContent) && /static\.hotjar\.com/.test(document.querySelector('.site').textContent)`);
    await t.click('.site [aria-label="Block trackers on this website"]');
    await t.key('Escape');
    await page.until(`document.readyState == 'complete' && fetch(${JSON.stringify(at('static.hotjar.com', '/collect'))}, { mode: 'no-cors' }).then(() => true, () => false)`, 'the exception works');
    page.close();

    await t.settings('privacy');
    for (const label of ['Block cookies of other websites', 'Encrypted websites only', 'History', 'Cookies and website data']) await t.click(`.settings-page [aria-label="${label}"]`);
    await t.key('Escape');
    page = await t.page('/one?x=1');
    await page.eval(`document.cookie = 'mine=1; max-age=9999'`);
    await get(page, at('friend.test', '/again'));
    assert.equal(t.site.asked.find(a => a.url == '/again').headers.cookie, undefined);
    page.close();

    await t.menu('New tab');
    await t.go(at('plain.example', '/two'));
    await t.ui.until(`/no encrypted connection/.test((document.querySelector('.pane.shown .message-page h1') || {}).textContent)`);
    assert.equal(t.site.hits.includes('/two'), false);
    await t.ui.eval(`[...document.querySelectorAll('.pane.shown .message-page .btn')].find(b => b.textContent == 'Open anyway').click()`);
    await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Station two'`);

    // Closing clears what you asked for, and nothing else.
    const { site } = t;
    await t.ui.until(`(localStorage.history || '').includes('/two')`);
    t.ui.close(); await t.app.quit(); t.ai.close();
    t = await start({ profile, args });
    assert.equal(await t.ui.eval(`JSON.parse(localStorage.history).filter(h => h.url.includes('/one')).length`), 0);
    assert.ok(await t.ui.eval(`JSON.parse(localStorage.settings).foreignCookies`));
    assert.equal(await t.app.inMain(`electron.session.defaultSession.cookies.get({}).then(c => c.length)`), 0);
    await t.stop();
    site.close();
    fs.rmSync(profile, { recursive: true, force: true });
  });

  test('small touches: hand cursor, link target, tab cards, steady tabs, renaming, copying, swiping', async () => {
    const t = await start();
    await t.go(`${t.site.base}/form`, 'Tickets');
    const first = await t.page('/form');
    await first.until(`document.readyState == 'complete'`);
    await first.eval(`setTimeout(() => { location.href = '/one'; }, 50); 1`);
    first.close();
    await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Station one'`);
    const cursor = selector => t.ui.eval(`getComputedStyle(document.querySelector('${selector}')).cursor`);
    for (const s of ['#menu-button', '.urlbar', '.tab', '.new-tab', '.tab .close']) assert.equal(await cursor(s), 'pointer', s);

    await t.click('.copy-button');
    await t.ui.until(`document.querySelector('.copy-button.done')`);

    // Hovering a link shows where it goes.
    const page = await t.page('/one');
    await page.eval(`document.body.insertAdjacentHTML('afterbegin', '<a href="/far-away" style="position:fixed;left:0;top:0;width:200px;height:80px;z-index:9">go</a>')`);
    // The same tab all along, also while it navigates.
    await t.app.inMain(`globalThis.guest = electron.webContents.getAllWebContents().find(c => c.getURL().endsWith('/one')); 1`);
    const send = event => t.app.inMain(`guest.sendInputEvent(${JSON.stringify(event)}); 1`);
    await send({ type: 'mouseMove', x: 40, y: 40 });
    await t.ui.until(`((document.querySelector('.link-status.shown') || {}).textContent || '').endsWith('/far-away')`);

    // Sideways is back, but only far enough.
    if (mac) {
      const wheel = async (list, y = 300) => { for (const deltaX of list) { await send({ type: 'mouseWheel', x: 300, y, deltaX, deltaY: 0, canScroll: true, hasPreciseScrollingDeltas: true }); await sleep(12); } };
      await wheel([30, 30, 30]);
      await sleep(400);
      assert.equal(await t.ui.eval(`document.querySelector('.tab.active .title').textContent`), 'Station one');
      await wheel([40, 60, 60, 60, 60, 20, 10]);
      await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Tickets'`, 'the swipe goes back');
    }
    page.close();

    const over = (selector, type) => t.ui.eval(`document.querySelector('${selector}').dispatchEvent(new MouseEvent('${type}'))`);
    await t.ui.until(`!document.querySelector('.tab.active .spinner')`);
    const card = `document.querySelector('.tab-card') && document.querySelector('.tab-card span').textContent.startsWith('127.0.0.1') && document.querySelector('.tab-card img').src.startsWith('data:image/jpeg')`;
    await over('#tabs', 'mouseenter');
    // The picture is ready once the main process answered a later question.
    await t.app.inMain(`guest.capturePage().then(() => 1)`);
    await sleep(300);
    for (let i = 0; i < 9; i++) await t.menu('New tab');
    // Other test windows take the focus now and then, which rightly hides it.
    for (let i = 0; i < 6 && !await t.ui.eval(`Boolean(${card})`); i++) { await over('.tabs-bar .tab', 'mouseenter'); await sleep(550); }
    assert.ok(await t.ui.eval(`Boolean(${card})`), 'the card shows the page');
    await over('.tabs-bar .tab', 'mouseleave');
    await t.ui.until(`!document.querySelector('.tab-card')`);

    const width = `document.querySelector('.tabs-bar .tab').offsetWidth`;
    const before = await t.ui.eval(width);
    await t.ui.eval(`[...document.querySelectorAll('.tabs-bar .tab .close')].slice(-3).forEach(b => b.click())`);
    await t.ui.until(`document.querySelectorAll('.tabs-bar .tab').length <= 7`);
    assert.equal(await t.ui.eval(width), before, 'the next close button stays under the pointer');
    await over('#tabs', 'mouseleave');

    await t.ui.eval(`document.querySelector('.tab.active').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await t.ui.until(`document.querySelector('.rename')`);
    await sleep(150);
    await t.type('.rename', 'Mine');
    await t.key('Enter');
    await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Mine'`);
    await t.stop();
  });

  test('Cargo steps aside for an extension that watches the network, and says so', async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-test-'));
    // As installed by an older Cargo, which did not keep track of this.
    const made = crx({
      'manifest.json': { manifest_version: 2, name: 'Blocker', version: '1', permissions: ['webRequest', 'webRequestBlocking', '<all_urls>'], background: { scripts: ['b.js'] } },
      'b.js': `chrome.webRequest.onBeforeRequest.addListener(d => ({ cancel: /unwanted/.test(d.url) }), { urls: ['<all_urls>'] }, ['blocking'])`
    });
    const packages = require('../src/main/packages');
    const { files, key } = packages.uncrx(made.data, made.id);
    await packages.write(packages.fromChrome(files, key), path.join(profile, 'Extensions', made.id, '1'));
    fs.writeFileSync(path.join(profile, 'Extensions/installed.json'), JSON.stringify([{ id: made.id, store: 'chrome', slug: made.id, version: '1', dir: '1', name: 'Blocker', powers: [], on: true, checked: Date.now() }]));
    const t = await start({ profile, args: ['--host-resolver-rules=MAP * 127.0.0.1'] });
    const at = (host, rest) => `http://${host}:${t.site.port}${rest}`;
    const get = (page, url) => page.eval(`fetch(${JSON.stringify(url)}, { mode: 'no-cors' }).then(() => 'came', () => 'stopped')`);

    await t.go(at('shop.example', '/one'), 'Station one');
    let page = await t.page('/one');
    assert.equal(await get(page, at('x.example', '/unwanted')), 'stopped', 'the extension blocks');
    assert.equal(await get(page, at('x.example', '/fine')), 'came');
    page.close();
    await t.settings('privacy');
    await t.ui.until(`/Blocker watches the network/.test((document.querySelector('.notice') || {}).textContent)`);
    await t.key('Escape');

    await t.ui.eval(`electronAPI.invoke('extension-toggle', '${made.id}', false).then(() => 1)`);
    await t.menu('New tab');
    await t.go(at('shop.example', '/two'), 'Station two');
    page = await t.page('/two');
    assert.equal(await get(page, at('static.hotjar.com', '/c')), 'stopped', 'Cargo is back');
    assert.equal(await get(page, at('x.example', '/unwanted')), 'came');
    page.close();
    await t.stop();
    fs.rmSync(profile, { recursive: true, force: true });
  });

  test('shortcuts, buttons, the home page and the look can be changed', async () => {
    const t = await start();
    await t.settings('shortcuts');
    const record = async (label, init) => {
      await t.click(`[aria-label="Change keys for ${label}"]`);
      await t.ui.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { ${mac ? 'metaKey' : 'ctrlKey'}: true, bubbles: true, cancelable: true, ${init} }))`);
    };
    await record('New tab', `key: 'w', code: 'KeyW'`);
    await t.ui.until(`[...document.querySelectorAll('.toast')].some(n => n.textContent.includes('already used for “Close tab”'))`);
    await t.ui.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', code: 'KeyU', shiftKey: true, ${mac ? 'metaKey' : 'ctrlKey'}: true }))`);
    await t.ui.until(`/U/.test(document.querySelector('[aria-label="Change keys for New tab"]').textContent)`);
    await sleep(100);
    const tabs = await t.ui.eval(`document.querySelectorAll('.tab').length`);
    await t.app.press('window', 'T', [MOD]);
    await t.app.press('window', 'U', [MOD, 'shift']);
    await t.ui.until(`document.querySelectorAll('.tab').length == ${tabs + 1}`);
    assert.equal(await t.app.inMain(`electron.Menu.getApplicationMenu().items.find(i => i.label == 'File').submenu.items.find(i => i.label == 'New tab').accelerator`), 'CommandOrControl+Shift+U');

    await t.app.inMain(`electron.dialog.showOpenDialog = async () => ({ filePaths: ['${path.join(__dirname, '../src/static/icon.png')}'] }); 1`);
    await t.settings('look');
    await t.ui.eval(`(() => { const s = document.querySelector('[aria-label="Chat button"]'); s.value = 'never'; s.dispatchEvent(new Event('change')); const c = document.querySelector('[aria-label="Your own CSS"]'); c.value = '#titlebar { opacity: 0.5; }'; c.dispatchEvent(new Event('change')); const h = document.querySelector('[aria-label="Any color"]'); h.value = 130; h.dispatchEvent(new Event('input')); })()`);
    await t.click('.settings-page [aria-label="Skills"]');
    await t.click('.settings-page [aria-label="Choose picture"]');
    await t.ui.until(`document.querySelector('#frame.pictured.no-skills') && document.querySelector('.chat-button').hidden && document.documentElement.style.getPropertyValue('--hue') == '130'`);
    assert.equal(await t.ui.eval(`getComputedStyle(document.querySelector('#titlebar')).opacity`), '1', 'Settings stays usable whatever the CSS says');
    await t.key('Escape');
    await t.ui.until(`getComputedStyle(document.querySelector('#titlebar')).opacity == '0.5'`);
    await t.stop();
  });

  test('without a key, chat asks for one', async () => {
    const t = await start({ noKey: true });
    await t.click('.chat-button');
    await t.say('hello');
    await t.ui.until(`document.querySelector('.problem input[type=password]')`);
    assert.equal(t.ai.requests.length, 0);
    await t.stop();
  });
});
