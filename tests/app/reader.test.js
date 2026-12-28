'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./start');

test(
  'Read & Learn captures an article, keeps a recall response and returns to its source',
  { timeout: 300000 },
  async () => {
    const t = await start();
    try {
      await t.go(`${t.site.base}/one`, 'Station one');
      assert.match(
        await t.ui.eval(
          `document.querySelector('.pane.shown webview').executeJavaScript('document.body.innerText')`
        ),
        /leaves at 10:42/
      );
      assert.deepEqual(
        await t.ui.eval(
          `document.querySelector('.pane.shown webview').executeJavaScript("[...document.body.cloneNode(true).querySelectorAll('h1,h2,h3,p,li,blockquote,pre,figcaption')].map(n => n.textContent)")`
        ),
        ['Station one', 'The train to one leaves at 10:42 from platform 7.']
      );
      await t.app.inMain(
        `electron.BrowserWindow.getAllWindows()[0].webContents.send('shortcut', 'reader-open'); 1`
      );
      await t.ui.until(`document.querySelector('.reader-page') || document.querySelector('.toast')`);
      assert.equal(await t.ui.eval(`document.querySelector('.toast')?.textContent || ''`), '');
      assert.match(await t.ui.eval(`document.querySelector('.reader-head h1').textContent`), /Station one/);
      assert.match(
        await t.ui.eval(`document.querySelector('.reader-article').textContent`),
        /leaves at 10:42/
      );
      await t.type('.reader-recall textarea', 'The train leaves from platform 7.');
      await t.ui.until(`JSON.parse(localStorage['reading-library'])[0].recall.includes('platform 7')`);
      await t.click('.reader-controls .tool');
      await t.ui.until(`!document.querySelector('.reader-page')`);
      assert.equal(
        await t.ui.eval(`document.querySelector('.tab.active .title').textContent`),
        'Station one'
      );
    } finally {
      await t.stop();
    }
  }
);
