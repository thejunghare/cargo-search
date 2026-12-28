'use strict';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const host = view => {
  try {
    return new URL(view.url).hostname;
  } catch {
    return '';
  }
};
const active = (state, action, site) => {
  const view = action.tabId ? state.find(action.tabId) : state.current();
  if (!view?.webview) throw new Error('The page used for this request is no longer open.');
  const name = host(view);
  if (!site(name)) throw new Error('The page attached to this request does not support that action.');
  return view;
};
const pageScript = (view, code) => view.webview.executeJavaScript(code, true);
const key = (view, keyCode, modifiers = []) => {
  view.webview.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  view.webview.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
};

const humanCheck = async view => {
  const blocked = await pageScript(
    view,
    `(() => {
      const visible = el => !!(el.getClientRects().length && getComputedStyle(el).visibility != 'hidden');
      const challengeUrl = /captcha|challenge|checkpoint/i.test(location.pathname);
      const challengeFrame = [...document.querySelectorAll('iframe')].some(el => /captcha|recaptcha|hcaptcha|arkose/i.test((el.src || '') + ' ' + (el.title || '')) && visible(el));
      const challengeControl = [...document.querySelectorAll('label,button,[role="checkbox"]')].some(el => visible(el) && /i['’]?m not a robot|verify (that )?you.?re human|human verification|captcha/i.test([el.innerText, el.getAttribute('aria-label'), el.title].join(' ')));
      return challengeUrl || challengeFrame || challengeControl;
    })()`
  );
  if (blocked)
    throw new Error(
      'This page has a CAPTCHA or human verification check. Cargo left it untouched; please complete it yourself.'
    );
};

const gmail = async (view, body) => {
  const code = `async () => {
    const visible = el => !!(el.getClientRects().length && getComputedStyle(el).visibility != 'hidden');
    const editor = () => [...document.querySelectorAll('[contenteditable="true"], [role="textbox"]')].find(el => visible(el) && /message body/i.test([el.getAttribute('aria-label'), el.getAttribute('role'), el.getAttribute('data-placeholder')].join(' ')));
    let box = editor();
    if (!box) {
      const reply = [...document.querySelectorAll('[role="button"],button,[data-tooltip]')].find(el => visible(el) && /^(reply|reply all)$/i.test((el.getAttribute('aria-label') || el.getAttribute('data-tooltip') || el.getAttribute('title') || el.innerText || '').trim()));
      if (!reply) return { ok:false, message:'Gmail did not expose a Reply button in this thread.' };
      reply.click();
      const end = Date.now() + 5000;
      while (!box && Date.now() < end) { await new Promise(r => setTimeout(r, 100)); box = editor(); }
    }
    if (!box) return { ok:false, message:'Gmail opened no reply editor.' };
    if (box.innerText.trim()) return { ok:false, message:'The Gmail reply already contains text. Cargo left it untouched.' };
    box.focus();
    return { ok:true };
  }`;
  const prepared = await pageScript(view, `(${code})()`);
  if (!prepared?.ok) return prepared;
  await view.webview.insertText(body);
  await wait(250);
  const confirmed = await pageScript(
    view,
    `(() => {
      const visible = el => !!(el.getClientRects().length && getComputedStyle(el).visibility != 'hidden');
      const box = [...document.querySelectorAll('[contenteditable="true"], [role="textbox"]')].find(el => visible(el) && /message body/i.test([el.getAttribute('aria-label'), el.getAttribute('role'), el.getAttribute('data-placeholder')].join(' ')));
      return box ? box.innerText : '';
    })()`
  );
  const expected = body.slice(0, 100).replace(/\s+/g, ' ').trim();
  return String(confirmed || '')
    .replace(/\s+/g, ' ')
    .includes(expected)
    ? { ok: true, message: 'Reply drafted in the open Gmail thread. Review and send it yourself.' }
    : { ok: false, message: 'Gmail did not confirm the reply text. Check the open draft before retrying.' };
};

const messagingSites = name =>
  /(^|\.)whatsapp\.com$|(^|\.)linkedin\.com$|(^|\.)slack\.com$|(^|\.)messenger\.com$|(^|\.)teams\.microsoft\.com$|(^|\.)teams\.live\.com$/.test(
    name
  );

const messagingDraft = async (view, body) => {
  const name = host(view);
  const selectors = /whatsapp\.com$/.test(name)
    ? [
        '[data-testid="conversation-compose-box-input"]',
        '[aria-label*="Type a message" i]',
        '[contenteditable="true"][data-tab="10"]'
      ]
    : /linkedin\.com$/.test(name)
      ? [
          '.msg-form__contenteditable',
          '[aria-label*="Write a message" i]',
          '[placeholder*="Write a message" i]'
        ]
      : /slack\.com$/.test(name)
        ? ['[data-qa="message_input"]', '[data-qa="message_input"] [contenteditable="true"]']
        : [
            '[aria-label="Message" i]',
            '[aria-label*="Write a message" i]',
            '[contenteditable="true"][role="textbox"]'
          ];
  const prepared = await pageScript(
    view,
    `(() => {
      const selectors = ${JSON.stringify(selectors)};
      const visible = el => !!(el.getClientRects().length && getComputedStyle(el).visibility != 'hidden');
      const read = el => (el.innerText || el.value || '').trim();
      let box = selectors.flatMap(selector => [...document.querySelectorAll(selector)]).find(el => visible(el) && (el.isContentEditable || /^(TEXTAREA|INPUT)$/i.test(el.tagName)));
      if (!box) box = [...document.querySelectorAll('[contenteditable="true"],[role="textbox"],textarea')].find(el => {
        if (!visible(el) || (!el.isContentEditable && !/^(TEXTAREA|INPUT)$/i.test(el.tagName))) return false;
        const label = [el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.getAttribute('data-placeholder'), el.getAttribute('data-qa'), el.getAttribute('data-testid')].join(' ');
        return /message|reply|write|type/i.test(label) && !/search|recipient|subject/i.test(label);
      });
      if (!box) return { ok:false, message:'Cargo could not find the message composer for the open conversation.' };
      if (read(box)) return { ok:false, message:'The conversation composer already contains text. Cargo left it unchanged.' };
      box.focus();
      return { ok:true };
    })()`
  );
  if (!prepared?.ok) return prepared;
  await view.webview.insertText(body);
  await wait(250);
  const confirmed = await pageScript(
    view,
    `(() => {
      const selectors = ${JSON.stringify(selectors)};
      const visible = el => !!(el.getClientRects().length && getComputedStyle(el).visibility != 'hidden');
      const boxes = selectors.flatMap(selector => [...document.querySelectorAll(selector)]);
      const box = boxes.find(el => visible(el));
      return box ? (box.innerText || box.value || '') : '';
    })()`
  );
  const expected = body.slice(0, 100).replace(/\s+/g, ' ').trim();
  return String(confirmed || '')
    .replace(/\s+/g, ' ')
    .includes(expected)
    ? { ok: true, message: 'Message drafted in the open conversation. Review and send it yourself.' }
    : {
        ok: false,
        message: 'The site did not confirm the message text. Check the open composer before retrying.'
      };
};

const docs = async (view, format) => {
  const mac = /mac/i.test(navigator.platform || '');
  const mod = mac ? 'meta' : 'control';
  const shortcut = {
    bold: ['B', [mod]],
    italic: ['I', [mod]],
    underline: ['U', [mod]],
    heading1: ['1', [mod, 'alt']],
    heading2: ['2', [mod, 'alt']],
    normal: ['0', [mod, 'alt']]
  }[format];
  if (!shortcut) throw new Error('That Docs format is not supported.');
  const before = await pageScript(
    view,
    `(() => { const key=${JSON.stringify(format)}; const el=[...document.querySelectorAll('[aria-label]')].find(x => (x.getAttribute('aria-label')||'').toLowerCase().includes(key)); return el ? [el.getAttribute('aria-pressed'),el.getAttribute('aria-label')].join('|') : ''; })()`
  );
  view.webview.focus();
  key(view, shortcut[0], shortcut[1]);
  await wait(450);
  const after = await pageScript(
    view,
    `(() => { const key=${JSON.stringify(format)}; const el=[...document.querySelectorAll('[aria-label]')].find(x => (x.getAttribute('aria-label')||'').toLowerCase().includes(key)); return el ? [el.getAttribute('aria-pressed'),el.getAttribute('aria-label')].join('|') : ''; })()`
  );
  return before && after && before != after
    ? { ok: true, message: `Applied and verified ${format} in the open Google Doc.` }
    : {
        ok: false,
        message: `Cargo sent the ${format} shortcut, but Google Docs did not expose a changed format state to verify.`
      };
};

const sheetsFormula = async (view, cell, formula) => {
  const selectCell = async target => {
    const prepared = await pageScript(
      view,
      `(() => {
      const box = [...document.querySelectorAll('input,textarea,[role="combobox"]')].find(el => /name box/i.test(el.getAttribute('aria-label') || el.getAttribute('title') || ''));
      if (!box) return false;
      box.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter && box instanceof HTMLInputElement) setter.call(box, ${JSON.stringify(target)}); else box.textContent = ${JSON.stringify(target)};
      box.dispatchEvent(new Event('input', { bubbles:true }));
      box.dispatchEvent(new Event('change', { bubbles:true }));
      return true;
    })()`
    );
    if (!prepared) throw new Error('Could not find the Sheets name box to select that cell.');
    key(view, 'ENTER');
    await wait(120);
  };
  await selectCell(cell);
  view.webview.focus();
  await view.webview.insertText(formula);
  await wait(120);
  const staged = await pageScript(
    view,
    `(() => [...document.querySelectorAll('input,textarea')].some(el => /formula bar/i.test(el.getAttribute('aria-label') || '') && el.value == ${JSON.stringify(formula)}))()`
  );
  if (!staged)
    return { ok: false, message: `Sheets did not show the formula in ${cell}; it was not committed.` };
  key(view, 'ENTER');
  await wait(250);
  await selectCell(cell);
  await wait(150);
  const confirmed = await pageScript(
    view,
    `(() => [...document.querySelectorAll('input,textarea')].some(el => /formula bar/i.test(el.getAttribute('aria-label') || '') && el.value == ${JSON.stringify(formula)}))()`
  );
  return confirmed
    ? { ok: true, message: `Formula entered in ${cell}.` }
    : {
        ok: false,
        message: `Cargo entered the formula in ${cell}, but Sheets did not confirm it in the formula bar.`
      };
};

const sheetsFreeze = async (view, rows, columns) => {
  const columnName = count => {
    let name = '';
    while (count > 0) {
      count--;
      name = String.fromCharCode(65 + (count % 26)) + name;
      count = Math.floor(count / 26);
    }
    return name;
  };
  const selectCell = async target => {
    const ready = await pageScript(
      view,
      `(() => { const box=[...document.querySelectorAll('input,textarea,[role="combobox"]')].find(el => /name box/i.test(el.getAttribute('aria-label') || el.getAttribute('title') || '')); if(!box)return false; box.focus(); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set; if(setter && box instanceof HTMLInputElement)setter.call(box,${JSON.stringify(target)}); else box.textContent=${JSON.stringify(target)}; box.dispatchEvent(new Event('input',{bubbles:true})); box.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`
    );
    if (!ready) throw new Error('Could not find the Sheets name box to select the freeze boundary.');
    key(view, 'ENTER');
    await wait(100);
  };
  const choose = async (label, target) => {
    const found = await pageScript(
      view,
      `(() => { const all=[...document.querySelectorAll('[role="menuitem"],button,[role="button"]')]; const text=el => (el.getAttribute('aria-label')||el.innerText||'').replace(/\\s+/g,' ').trim(); const item=all.find(el => text(el) == ${JSON.stringify(label)}); if(!item)return false; item.click(); return true; })()`
    );
    if (!found) throw new Error(`Could not find the Sheets ${label} menu.`);
    await wait(120);
    if (target == null) return;
    const selected = await pageScript(
      view,
      `(() => { const all=[...document.querySelectorAll('[role="menuitem"],button,[role="button"]')]; const text=el => (el.getAttribute('aria-label')||el.innerText||'').replace(/\\s+/g,' ').trim(); const expected=${JSON.stringify([target].flat())}; const item=all.find(el => expected.includes(text(el))); if(!item)return false; item.click(); return true; })()`
    );
    if (!selected) throw new Error(`Could not find the Sheets ${target} option.`);
  };
  const menu = async () => {
    const opened = await pageScript(
      view,
      `(() => { const el=[...document.querySelectorAll('[role="menuitem"],button')].find(x => (x.getAttribute('aria-label')||x.innerText||'').trim() == 'View'); if(!el)return false; el.click(); return true; })()`
    );
    if (!opened) throw new Error('Could not open the Sheets View menu.');
    await wait(100);
  };
  if (rows) {
    if (rows > 2) await selectCell(`A${rows}`);
    await menu();
    await choose('Freeze', [
      `Up to row ${rows}`,
      `Up to current row (${rows})`,
      'Up to current row',
      `${rows} rows`
    ]).catch(async () => choose(`${rows} ${rows == 1 ? 'row' : 'rows'}`, null));
  } else {
    await menu();
    await choose('Freeze', 'No rows');
  }
  if (columns) {
    if (columns > 2) await selectCell(`${columnName(columns)}1`);
    await menu();
    const column = columnName(columns);
    await choose('Freeze', [
      `Up to column ${column}`,
      `Up to current column (${column})`,
      'Up to current column',
      `${columns} columns`
    ]).catch(async () => choose(`${columns} ${columns == 1 ? 'column' : 'columns'}`, null));
  } else {
    await menu();
    await choose('Freeze', 'No columns');
  }
  return { ok: true, message: `Freeze setting applied: ${rows} row(s), ${columns} column(s).` };
};

const sheetsClear = async (view, range) => {
  const ready = await pageScript(
    view,
    `(() => { const box=[...document.querySelectorAll('input,textarea,[role="combobox"]')].find(el => /name box/i.test(el.getAttribute('aria-label') || el.getAttribute('title') || '')); if(!box)return false; box.focus(); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set; if(setter && box instanceof HTMLInputElement)setter.call(box,${JSON.stringify(range)}); else box.textContent=${JSON.stringify(range)}; box.dispatchEvent(new Event('input',{bubbles:true})); box.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`
  );
  if (!ready) throw new Error('Could not find the Sheets name box to select the range.');
  key(view, 'ENTER');
  await wait(150);
  view.webview.focus();
  key(view, 'BACKSPACE');
  await wait(700);
  const blocked = await pageScript(
    view,
    `(() => [...document.querySelectorAll('[role="alert"],[role="dialog"]')].some(el => /protected|cannot edit|permission/i.test(el.innerText || '')))()`
  );
  return blocked
    ? { ok: false, message: `Sheets refused to clear ${range}; it may be protected or read-only.` }
    : { ok: true, message: `Cleared values and formulas in ${range}. Formatting was left in place.` };
};

module.exports = (emitter, state) => {
  emitter.on('browser-action', async action => {
    try {
      let result;
      if (action.type == 'gmail-draft') {
        const view = active(state, action, name => /(^|\.)mail\.google\.com$/.test(name));
        await humanCheck(view);
        result = await gmail(view, String(action.body || '').slice(0, 12000));
      } else if (action.type == 'message-draft') {
        const view = active(state, action, messagingSites);
        await humanCheck(view);
        result = await messagingDraft(view, String(action.body || '').slice(0, 12000));
      } else if (action.type == 'docs-format') {
        const view = active(state, action, name => name == 'docs.google.com');
        await humanCheck(view);
        result = await docs(view, action.format);
      } else if (action.type == 'sheets-formula') {
        if (!/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(action.cell) || !String(action.formula).startsWith('='))
          throw new Error('Invalid cell or formula.');
        const view = active(state, action, name => name == 'docs.google.com' || name == 'sheets.google.com');
        if (!/\/spreadsheets\//.test(view.url)) throw new Error('The active Google page is not Sheets.');
        await humanCheck(view);
        result = await sheetsFormula(view, action.cell, action.formula);
      } else if (action.type == 'sheets-freeze') {
        const view = active(state, action, name => name == 'docs.google.com' || name == 'sheets.google.com');
        if (!/\/spreadsheets\//.test(view.url)) throw new Error('The active Google page is not Sheets.');
        await humanCheck(view);
        result = await sheetsFreeze(view, action.rows, action.columns);
      } else if (action.type == 'sheets-clear') {
        if (!/^[A-Z]{1,3}(?:[1-9][0-9]{0,6})?(?::[A-Z]{1,3}(?:[1-9][0-9]{0,6})?)?$/.test(action.range))
          throw new Error('Invalid Sheets range.');
        if (!action.confirmed) throw new Error('Cargo needs confirmation before clearing sheet data.');
        const view = active(state, action, name => name == 'docs.google.com' || name == 'sheets.google.com');
        if (!/\/spreadsheets\//.test(view.url)) throw new Error('The active Google page is not Sheets.');
        await humanCheck(view);
        result = await sheetsClear(view, action.range);
      } else throw new Error('Unknown browser action.');
      emitter.emit('browser-action-result', action.id, result);
    } catch (err) {
      emitter.emit('browser-action-result', action.id, { ok: false, message: err.message });
    }
  });
};
