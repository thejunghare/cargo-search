'use strict';
// Going places: addresses, search, tabs, bookmarks and history.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sleep } = require('../driver');
const { start, mac, MOD } = require('./start');

describe('browsing', { concurrency: 1, timeout: 300000 }, () => {
  describe('browsing', { concurrency: 1 }, () => {
    let t;
    before(async () => {
      t = await start();
    });
    after(() => t.stop());

    test('a new tab needs no website behind it, and opens addresses', async () => {
      assert.equal(await t.ui.eval(`document.querySelectorAll('webview').length`), 0);
      await t.go(`${t.site.base}/one`, 'Station one');
      assert.equal(await t.ui.eval(`document.querySelectorAll('webview').length`), 1);
    });

    test('a resting pointer does not choose a suggestion', async () => {
      await t.app.press('window', 'L', [MOD]);
      await t.ui.until(`document.querySelector('.command-layer .command-input')`);
      await t.type('.command-layer .command-input', 'station');
      const chosen = by =>
        t.ui.eval(
          `(() => { const all = [...document.querySelectorAll('.command-layer .suggestions button')]; all[1].dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementY: ${by} })); return all.findIndex(b => b.classList.contains('on')); })()`
        );
      assert.equal(await chosen(0), 0);
      assert.equal(await chosen(3), 1);
      await t.key('Escape');
      await t.ui.until(`!document.querySelector('.command-layer')`);
    });

    test('the page colors the toolbar', () =>
      t.ui.until(
        `document.querySelector('#frame.tinted') && getComputedStyle(document.querySelector('#titlebar')).backgroundColor == 'rgb(255, 238, 221)'`
      ));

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
      const ask = (more = '', o = '') =>
        page.eval(
          `window.out = null; navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32)${o} }${more} }).then(() => { out = 'ok'; }, e => { out = e.name; }); 1`
        );
      assert.match(
        await page.eval(`String(navigator.credentials.get)`),
        /native code/,
        'websites see nothing unusual'
      );
      assert.equal(
        await page.eval(`PublicKeyCredential.getClientCapabilities().then(c => c.hybridTransport)`),
        true
      );
      await page.eval(`window.stop = new AbortController(); 1`);
      await ask(`, mediation: 'conditional', signal: stop.signal`);
      await sleep(150);
      assert.equal(await t.ui.eval(shown), 0, 'quiet while a page only offers one');
      await page.eval(`stop.abort(); 1`);

      await ask();
      await t.ui.until(`document.querySelector('.passkey .qr path')`);
      assert.match(
        await t.ui.eval(`document.querySelector('.passkey h1').textContent`),
        /Sign in to localhost/
      );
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
      const belongs = (name, host) =>
        t.app.inMain(
          `process.getBuiltinModule('module').createRequire(electron.app.getAppPath() + '/x.js')('./src/main/passkey.js').belongs('${name}', '${host}')`
        );
      for (const [name, host, right] of [
        ['google.com', 'accounts.google.com', true],
        ['com', 'google.com', false],
        ['co.uk', 'shop.co.uk', false],
        ['github.io', 'me.github.io', false],
        ['oogle.com', 'google.com', false],
        ['google.com', 'google.com.evil.com', false],
        ['0.0.1', '127.0.0.1', false]
      ]) {
        assert.equal(await belongs(name, host), right, `${name} for ${host}`);
      }
      assert.equal(
        await t.ui.eval(
          `electronAPI.invoke('safari', 'file:///etc/hosts').then(() => 'opened', () => 'refused')`
        ),
        'refused'
      );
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
      await t.ui.eval(
        `document.querySelectorAll('.tab')[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`
      );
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
      await t.ui.eval(
        `[...document.querySelectorAll('.pane.shown .suggestions button')].find(b => b.textContent.includes('Reopen closed tab')).click()`
      );
      await t.ui.until(`document.querySelector('.tab.active .title').textContent == 'Station next'`);
    });

    test('split view shows two pages, and closing one keeps the other', async () => {
      await t.click('#titlebar [title^="Add split view"]');
      await t.go(`${t.site.base}/right`, 'Station right');
      assert.equal(await t.ui.eval(`document.querySelectorAll('.pane.shown').length`), 2);
      await t.menu('New tab').catch(() => {});
      await t.ui.eval(
        `[...document.querySelectorAll('.tab')].find(n => n.textContent.includes('right')).querySelector('.close').click()`
      );
      await t.ui.until(`!document.querySelector('.tab.in-split')`);
    });

    test('find counts matches', async () => {
      await t.ui.eval(
        `[...document.querySelectorAll('.tab')].find(n => n.textContent.includes('next')).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))`
      );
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
      assert.ok(
        files.every(f => /cargo-test-file( \(1\))?\.txt$/.test(f)),
        files.join()
      );
      assert.ok(files.every(f => fs.readFileSync(path.join(folder, f), 'utf8') == 'hello'));
      fs.rmSync(folder, { recursive: true });
    });

    test('websites have to ask, and no means no', async () => {
      await t.app.inMain(
        `globalThis.asked = []; electron.dialog.showMessageBox = async (w, o) => { asked.push(o.message); return { response: 0 }; }; 1`
      );
      const page = await t.page('/next');
      // Not the microphone: macOS would show its own question first.
      assert.equal(
        await page.eval(
          `new Promise(done => navigator.geolocation.getCurrentPosition(() => done('yes'), e => done(e.code)))`
        ),
        1
      );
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
      await t.ui.until(
        `!document.querySelector('.settings-page') && document.querySelector('.tab.active .title').textContent.startsWith('Station')`
      );
    });

    test('peek shows a link on top of the page', async () => {
      const page = await t.page('/next');
      await page.eval(
        `document.querySelector('#next').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }))`
      );
      await t.ui.until(`document.querySelector('.peek webview')`);
      await t.key('Escape');
      await t.ui.until(`!document.querySelector('.peek')`);
      page.close();
    });
  });
});
