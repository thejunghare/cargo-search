'use strict';
// The sidebar's width, and websites that need Safari.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { start, mac } = require('./start');

describe('sidebar', { concurrency: 1, timeout: 300000 }, () => {
  test('the sidebar can be made wider and narrower', async () => {
    const t = await start();
    const { ui } = t;
    await t.app.inMain(
      `electron.BrowserWindow.getAllWindows()[0].webContents.send('shortcut', 'sidebar-toggle'); 1`
    );
    await ui.until(`document.querySelector('#frame.sidebar:not(.tabs-away)')`);
    // Its edge can be dragged, within limits, and stays where you leave it.
    const wide = `document.querySelector('#tabs').offsetWidth`;
    const drag = async to => {
      const from = await ui.eval(wide);
      await ui.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: from,
        y: 300,
        button: 'left',
        clickCount: 1
      });
      await ui.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: to,
        y: 300,
        button: 'left',
        buttons: 1
      });
      await ui.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: to,
        y: 300,
        button: 'left',
        clickCount: 1
      });
    };
    assert.equal(await ui.eval(wide), 248);
    await drag(330);
    await ui.until(`${wide} == 330`);
    await ui.until(`localStorage['sidebar-width'] == '330'`);
    await drag(20);
    await ui.until(`${wide} == 180`);
    await ui.eval(`document.querySelector('.side-grip').dispatchEvent(new MouseEvent('dblclick'))`);
    await ui.until(`${wide} == 248`);
    await t.stop();
  });

  test('protected video is offered in Safari', { skip: !mac }, async () => {
    const t = await start({ args: ['--host-resolver-rules=MAP www.netflix.com 127.0.0.1'] });
    await t.go(`http://www.netflix.com:${t.site.port}/one`, 'Station one');
    await t.ui.until(`/Safari/.test((document.querySelector('.toast') || {}).textContent)`);
    await t.click('#menu-button');
    assert.ok(await t.ui.eval(`document.querySelector('.menu').textContent.includes('Open in Safari')`));
    await t.stop();
  });
});
