'use strict';
// Cargo's accounts, against Supabase on this computer. Start it first:
// npx supabase start
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { launch, sleep } = require('./driver');

const api = 'http://127.0.0.1:56321';
const base = `${api}/functions/v1/cargo`;
const up = async () => { try { return (await fetch(base, { method: 'POST', signal: AbortSignal.timeout(5000) })).status == 405; } catch (err) { return false; } };
const sql = text => new Promise((resolve, reject) => execFile('docker', ['exec', 'supabase_db_cargo', 'psql', '-U', 'postgres', '-Atqc', text], (err, out) => (err ? reject(err) : resolve(out.trim()))));

const person = () => ({ email: `cargo-${crypto.randomUUID()}@example.com`, password: crypto.randomUUID() });
const ask = async (what, values = {}, token, ip = crypto.randomUUID()) => {
  const r = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip, ...(token ? { 'x-cargo-session': token } : {}) }, body: JSON.stringify({ ...values, do: what }) });
  return { status: r.status, said: await r.json() };
};
const fails = async (answer, status, code) => { const { status: s, said } = await answer; assert.deepEqual([s, said.code], [status, code]); };

test('the function keeps people apart', { timeout: 60000 }, async t => {
  if (!await up()) return t.skip('start the local Supabase first');
  await sql('delete from cargo.tries');
  const [a, b] = [person(), person()];
  await fails(ask('create', { ...a, password: 'short' }), 400, 'short');
  await fails(ask('create', { ...a, email: 'nobody' }), 400, 'email');
  const [{ said: one }, { said: two }] = await Promise.all([ask('create', { ...a, name: 'Casey' }), ask('create', b)]);
  assert.equal(one.user.name, 'Casey');
  assert.match(one.code, /^([A-Z2-9]{5}-){3}[A-Z2-9]{5}$/);
  await fails(ask('create', { ...a, email: a.email.toUpperCase() }), 409, 'taken');

  // Nothing readable is stored
  const saved = await sql(`select row_to_json(u)::text || (select string_agg(row_to_json(s)::text, '') from cargo.sessions s) from cargo.users u where email = '${a.email}'`);
  for (const secret of [a.password, one.token, one.code, one.code.replace(/-/g, ''), Buffer.from(one.token).toString('hex')]) assert.ok(!saved.includes(secret));

  // Only your own, and only signed in
  const row = { kind: 'skill', key: 'k', value: { mine: true } };
  assert.equal((await ask('push', { items: [row] }, one.token)).status, 200);
  assert.equal((await ask('tabs', { device: 'computer-1', name: 'Mac', tabs: [{ url: 'https://example.com' }] }, one.token)).status, 200);
  assert.deepEqual((await ask('pull', { kind: 'skill' }, two.token)).said, []);
  assert.deepEqual((await ask('others', { device: 'x' }, two.token)).said, []);
  await ask('push', { items: [{ ...row, owner_id: one.user.id, value: { stolen: true } }] }, two.token);
  await ask('wipe', {}, two.token);
  const [kept] = (await ask('pull', { kind: 'skill' }, one.token)).said;
  assert.deepEqual(kept.value, { mine: true });
  assert.deepEqual((await ask('pull', { kind: 'skill', since: kept.changed_at, after: kept.key }, one.token)).said, [], 'only what is new');
  for (const what of ['pull', 'push', 'wipe', 'close', 'profile']) await fails(ask(what, {}, 'x'), 401, 'session');
  await fails(ask('toString'), 404, 'values');
  await fails(ask('push', { items: [{ kind: 'other', key: 'k', value: 1 }] }, one.token), 400, 'values');
  await fails(ask('push', { items: [{ kind: 'skill', key: 'big', value: 'x'.repeat(100001) }] }, one.token), 400, 'values');
  await fails(ask('pull', { kind: 'skill', since: "'; drop schema cargo; --" }, one.token), 400, 'values');

  // The database itself refuses too, and other ways in are closed
  const own = who => `begin; set local role cargo_app; ${who ? `set local cargo."user" = '${who}';` : ''}`;
  assert.equal(await sql(`${own('')} select count(*) from cargo.items; commit;`), '0');
  assert.equal(await sql(`${own(two.user.id)} select count(*) from cargo.items where owner_id = '${one.user.id}'; commit;`), '0');
  await assert.rejects(sql(`${own(two.user.id)} insert into cargo.items (owner_id, kind, key, value) values ('${one.user.id}', 'skill', 'z', '1'); commit;`), /row-level security/);
  for (const role of ['anon', 'authenticated']) await assert.rejects(sql(`set role ${role}; select * from cargo.users`), /permission denied for schema cargo/);
  await assert.rejects(sql('set role cargo_app; select * from auth.users'), /permission denied/);
  assert.notEqual((await fetch(`${api}/rest/v1/users`, { headers: { 'accept-profile': 'cargo' } })).status, 200, 'the Data API does not serve it');

  // Passwords and recovery
  await fails(ask('password', { current: 'wrong', next: crypto.randomUUID() }, one.token), 403, 'current');
  const { said: other } = await ask('enter', a);
  const next = crypto.randomUUID();
  assert.equal((await ask('password', { current: a.password, next }, one.token)).status, 200);
  await fails(ask('others', { device: 'x' }, other.token), 401, 'session');
  assert.equal((await ask('others', { device: 'x' }, one.token)).status, 200, 'you stay signed in here');
  await fails(ask('enter', a), 401, 'wrong');
  await fails(ask('recover', { email: a.email, code: two.code, next }), 401, 'code');
  const { said: back } = await ask('recover', { email: a.email, code: one.code.toLowerCase().replace(/-/g, ' '), next: a.password });
  assert.equal(back.user.id, one.user.id);
  await fails(ask('others', { device: 'x' }, one.token), 401, 'session');
  await fails(ask('recover', { email: a.email, code: one.code, next }), 401, 'code');

  // Guessing ends soon
  const guesses = [];
  for (let i = 0; i < 12; i++) guesses.push((await ask('enter', { email: b.email, password: `guess ${i}` }, undefined, 'one place')).status);
  assert.deepEqual([guesses.slice(0, 10).every(s => s == 401), guesses.slice(10)], [true, [429, 429]]);

  await fails(ask('close', { password: 'wrong' }, back.token), 403, 'current');
  assert.equal((await ask('close', { password: a.password }, back.token)).status, 200);
  assert.equal(await sql(`select (select count(*) from cargo.items where owner_id = '${one.user.id}') + (select count(*) from cargo.devices where owner_id = '${one.user.id}') + (select count(*) from cargo.sessions where user_id = '${one.user.id}')`), '0', 'everything is gone');
  await ask('close', { password: b.password }, two.token);
});

const open = async () => {
  const app = await launch({ env: { CARGO_CLOUD: base }, args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'] });
  const ui = await app.ui();
  await ui.until(`document.querySelector('.tab')`);
  await ui.eval(`(() => { const b = document.querySelector('#onboarding button'); if (b) b.click(); })()`);
  const c = {
    app, ui,
    press: label => ui.eval(`[...document.querySelectorAll('.pane.shown .account button')].find(b => b.textContent == ${JSON.stringify(label)}).click()`),
    fill: (label, value) => ui.eval(`document.querySelector('.pane.shown .account [aria-label^=${JSON.stringify(label)}]').value = ${JSON.stringify(value)}`),
    says: text => ui.until(`document.querySelector('.pane.shown .account').textContent.includes(${JSON.stringify(text)})`),
    has: name => ui.until(`[...document.querySelectorAll('.pane.shown .account button')].some(b => b.textContent == ${JSON.stringify(name)})`),
    toggle: label => ui.eval(`document.querySelector('.pane.shown .settings-page [aria-label=${JSON.stringify(label)}]').click()`),
    section: async id => {
      await ui.eval(`document.querySelector('.pane.shown .settings-page') || (document.querySelector('#menu-button').click(), [...document.querySelectorAll('.menu button')].find(b => b.textContent.includes('Settings')).click())`);
      await ui.until(`document.querySelector('.pane.shown [data-section=${id}]')`);
      await ui.eval(`document.querySelector('.pane.shown [data-section=${id}]').click()`);
    },
    enter: async who => { await c.section('account'); await c.fill('Email', who.email); await c.fill('Password', who.password); await c.press('Sign in'); await c.has('Sync now'); await c.done(); },
    done: () => c.says('Up to date'),
    sync: async () => { await c.section('account'); await ui.until(`[...document.querySelectorAll('.pane.shown .account button')].some(b => b.textContent == 'Sync now' && !b.disabled)`); await c.press('Sync now'); await c.done(); },
    stop: async () => { const { logs } = ui; ui.close(); await app.quit(); assert.deepEqual(logs, [], 'the interface never throws'); }
  };
  return c;
};

test('accounts and sync', { timeout: 60000 }, async t => {
  if (!await up()) return t.skip('start the local Supabase first');
  await sql('delete from cargo.tries');
  const site = http.createServer((q, s) => s.end('<title>Station</title>')).listen(0);
  const page = `http://localhost:${site.address().port}/`;
  const who = person();
  const [one, two] = await Promise.all([open(), open()]);
  t.after(() => { site.close(); site.closeAllConnections(); });
  const code = c => c.ui.until(`document.querySelector('.pane.shown .account .code') && document.querySelector('.pane.shown .account .code').textContent`);

  // Sign up
  await one.section('account');
  await one.press('Create an account');
  await one.fill('Name', 'Casey');
  await one.fill('Email', who.email);
  await one.fill('Password', 'short');
  await one.press('Create account');
  await one.says('at least 10 characters');
  await one.fill('Password', who.password);
  await one.press('Create account');
  const recovery = await code(one);
  await one.press('I kept it');
  await one.done();
  assert.equal(await one.ui.eval(`document.querySelector('.pane.shown .account').textContent.includes(${JSON.stringify(recovery)})`), false, 'shown once');
  assert.equal(await one.ui.eval(`document.querySelector('[aria-label="Your name"]').value`), 'Casey');

  const saved = fs.readFileSync(path.join(one.app.profile, 'account'));
  assert.ok(!saved.includes('token') && !saved.includes(who.email), 'the session is encrypted on disk');
  assert.ok(!(await one.ui.eval(`JSON.stringify(localStorage) + document.documentElement.outerHTML`)).includes('token'), 'and unknown to the interface');

  // Something to keep, on both computers
  const visit = async (c, url) => {
    await c.ui.eval(`document.querySelector('#menu-button').click(); [...document.querySelectorAll('.menu button')].find(b => b.textContent.includes('New tab')).click()`);
    await c.ui.until(`document.querySelector('.pane.shown .command-input')`);
    await c.ui.eval(`(() => { const i = document.querySelector('.pane.shown .command-input'); i.focus(); i.value = ${JSON.stringify(url)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    await c.ui.until(`document.querySelector('.tab.active .title').textContent == 'Station'`);
  };
  await Promise.all([visit(one, `${page}one`), visit(two, `${page}two`)]);
  for (const c of [one, two]) await c.ui.eval(`document.querySelector('#titlebar .star').click()`);
  await one.section('look');
  await one.ui.eval(`[...document.querySelectorAll('.look')].find(b => b.textContent == 'Dark').click()`);
  await one.section('developer');
  await one.toggle('Trust certificates on localhost');
  await one.sync();

  await two.enter(who);
  const marks = c => c.ui.eval(`(() => { const s = [...document.querySelectorAll('#bookmarks button')].map(b => b.title.split('\\n').pop().split('/').pop()); return s.sort().join(); })()`);
  assert.equal(await marks(two), 'one,two', 'joining keeps both');
  assert.ok(await two.ui.eval(`document.documentElement.classList.contains('dark')`), 'settings arrive and apply');
  await two.section('developer');
  assert.equal(await two.ui.eval(`document.querySelector('[aria-label="Trust certificates on localhost"]').checked`), false, 'some stay on their computer');
  await one.sync();
  assert.equal(await marks(one), 'one,two');

  // Removing travels too
  await two.ui.eval(`[...document.querySelectorAll('.tab')].find(n => n.textContent.includes('Station')).dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); [...document.querySelectorAll('.tab')].find(n => n.textContent.includes('Station')).click()`);
  await two.ui.until(`document.querySelector('.tab.active .title').textContent == 'Station'`);
  await two.ui.eval(`document.querySelector('#titlebar .star').click()`);
  await two.sync();
  await one.sync();
  assert.equal(await marks(one), 'one');

  // History and tabs only once you say so
  const kinds = () => sql(`select coalesce(string_agg(distinct kind, ',' order by kind), '') from cargo.items i join cargo.users u on u.id = i.owner_id where email = '${who.email}'`);
  const devices = () => sql(`select count(*) from cargo.devices d join cargo.users u on u.id = d.owner_id where email = '${who.email}'`);
  assert.equal(await kinds(), 'bookmark,setting');
  assert.equal(await devices(), '0');
  await one.section('account');
  await one.toggle('History');
  await one.toggle('Open tabs');
  for (let i = 0; i < 100 && await devices() == '0'; i++) await sleep(50);
  assert.equal(await kinds(), 'bookmark,setting,visit');
  await two.section('look');
  await two.section('account');
  await two.ui.until(`document.querySelector('.other-tab') && document.querySelector('.other-tab').title.endsWith('/one')`);
  await one.toggle('Open tabs');
  for (let i = 0; i < 100 && await devices() != '0'; i++) await sleep(50);
  assert.equal(await devices(), '0', 'turning it off takes them out again');

  // A forgotten password
  await two.press('Sign out');
  await two.has('Forgot password');
  await two.press('Forgot password');
  who.password = crypto.randomUUID();
  await two.fill('Email', who.email);
  await two.fill('Recovery code', 'ABCDE-ABCDE-ABCDE-ABCDE');
  await two.fill('New password', who.password);
  await two.press('Save and sign in');
  await two.says('do not match');
  await two.fill('Recovery code', recovery);
  await two.press('Save and sign in');
  assert.notEqual(await code(two), recovery, 'a code works once');
  await two.press('I kept it');

  // The other computer notices, and is told. It may have found out by itself.
  if (await one.ui.until(`(() => { const b = [...document.querySelectorAll('.pane.shown .account button')]; return b.some(x => x.textContent == 'Forgot password') ? 'out' : b.some(x => x.textContent == 'Sync now' && !x.disabled) && 'in'; })()`) == 'in') await one.press('Sync now');
  await one.has('Forgot password');

  // Delete everything
  await one.enter(who);
  await one.press('Delete');
  await one.fill('Your password', 'wrong');
  const sure = `[...document.querySelectorAll('.pane.shown .account form')].find(f => f.textContent.includes('gone for good'))`;
  const erase = password => one.ui.eval(`(() => { const f = ${sure}; f.querySelector('input').value = ${JSON.stringify(password)}; f.querySelector('button').click(); })()`);
  await erase('wrong');
  await one.says('current password is not right');
  await erase(who.password);
  await one.has('Create an account');
  assert.equal(await sql(`select count(*) from cargo.users where email = '${who.email}'`), '0', 'the account is gone');
  await Promise.all([one.stop(), two.stop()]);
});
