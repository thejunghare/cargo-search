'use strict';
// Passkeys on a Mac. Apple keeps the ones saved on it for browsers it approved,
// so Cargo uses the ones on your phone. See phone.js for how they talk.
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app, ipcMain, session } = require('electron');
const window = require('../window');
const phone = require('./phone');

const TIME = 5 * 60 * 1000;
const bytes = (text, most = 1024) => {
  const data = Buffer.from(String(text), 'base64url');
  if (data.length > most) throw new TypeError('Too long');
  return data;
};
const text = data => Buffer.from(data).toString('base64url');
const fail = (name, message) => ({ error: { name, message } });
const NO = fail('NotAllowedError', 'The operation either timed out or was not allowed.');

// ✅ SECURITY: a website may only ask for passkeys of its own domain. Whether a
// name like co.uk belongs to everybody is Chromium's to say: it refuses cookies
// for those. The session is only in memory and holds nothing else.
const belongs = async (name, host) => {
  if (name == host) return true;
  if (!name || !host.endsWith(`.${name}`) || /^[\d.]+$|:/.test(host)) return false;
  try {
    const { cookies } = session.fromPartition('cargo-domains');
    await cookies.set({ url: `https://${host}/`, domain: name, name: 'mine', value: '1', secure: true });
    return true;
  } catch (err) {
    return false;
  }
};

const listener = () => {
  const file = app.isPackaged
    ? path.join(process.resourcesPath, 'cargo-nearby')
    : process.env.CARGO_NEARBY || path.join(__dirname, '../../bridge/target/release/cargo-nearby');
  return spawn(file, [], { stdio: ['pipe', 'pipe', 'ignore'] });
};

const ids = list =>
  (Array.isArray(list) ? list : []).slice(0, 64).map(
    c =>
      new Map([
        ['id', bytes(c.id)],
        ['type', 'public-key']
      ])
  );

// The page's wish as the phone wants to hear it.
const command = (kind, wish, site, hash) => {
  const list = ids(wish.credentials);
  if (kind == 'get') {
    const map = new Map([
      [1, site],
      [2, hash]
    ]);
    if (list.length) map.set(3, list);
    if (wish.verify != 'discouraged') map.set(5, new Map([['uv', true]]));
    return Buffer.concat([Buffer.from([2]), phone.encode(map)]);
  }
  const user = {
    id: bytes(wish.user.id, 64),
    name: String(wish.user.name).slice(0, 256),
    label: String(wish.user.label).slice(0, 256)
  };
  if (!user.id.length) throw new TypeError('A user needs an id');
  const kinds = wish.kinds.map(Number).filter(Number.isInteger).slice(0, 32);
  const map = new Map([
    [1, hash],
    [
      2,
      new Map([
        ['id', site],
        ['name', String(wish.name).slice(0, 256)]
      ])
    ],
    [
      3,
      new Map([
        ['id', user.id],
        ['name', user.name],
        ['displayName', user.label]
      ])
    ],
    [
      4,
      (kinds.length ? kinds : [-7, -257]).map(
        alg =>
          new Map([
            ['alg', alg],
            ['type', 'public-key']
          ])
      )
    ],
    [
      7,
      new Map([
        ['rk', true],
        ['uv', true]
      ])
    ]
  ]);
  if (list.length) map.set(5, list);
  return Buffer.concat([Buffer.from([1]), phone.encode(map)]);
};

// The public key the way websites like it.
const publicKey = cose => {
  const part = n => text(cose.get(n));
  try {
    const key = {
      1: () => ({ kty: 'OKP', crv: 'Ed25519', x: part(-2) }),
      2: () => ({
        kty: 'EC',
        crv: { 1: 'P-256', 2: 'P-384', 3: 'P-521' }[cose.get(-1)],
        x: part(-2),
        y: part(-3)
      }),
      3: () => ({ kty: 'RSA', n: part(-1), e: part(-2) })
    }[cose.get(1)]();
    return text(crypto.createPublicKey({ format: 'jwk', key }).export({ type: 'spki', format: 'der' }));
  } catch (err) {
    return null;
  }
};

// ✅ SECURITY: a passkey for another website never reaches the page.
const checked = (data, site) => {
  if (
    !Buffer.isBuffer(data) ||
    data.length < 37 ||
    !data.subarray(0, 32).equals(crypto.createHash('sha256').update(site).digest())
  )
    throw new Error('This passkey is for another website');
  return data;
};

const answer = (kind, wish, site, client, map) => {
  if (kind == 'get') {
    const used = map.get(1);
    const id = used ? used.get('id') : wish.credentials.length == 1 && bytes(wish.credentials[0].id);
    if (!id || (wish.credentials.length && !wish.credentials.some(c => bytes(c.id).equals(id))))
      throw new Error('Unknown passkey');
    const user = map.get(4);
    return {
      id: text(id),
      client: text(client),
      data: text(checked(map.get(2), site)),
      signature: text(map.get(3)),
      user: user && user.get('id') ? text(user.get('id')) : null
    };
  }
  const data = checked(map.get(2), site);
  const size = data.readUInt16BE(53);
  const id = data.subarray(55, 55 + size);
  const cose = phone.decode(data.subarray(55 + size), { rest: true });
  // Which phone you have is nobody's business unless they ask.
  const plain = !['direct', 'enterprise', 'indirect'].includes(wish.proof);
  const proof = new Map([
    ['fmt', plain ? 'none' : map.get(1)],
    ['attStmt', plain ? new Map() : map.get(3)],
    ['authData', data]
  ]);
  return {
    id: text(id),
    client: text(client),
    data: text(data),
    object: text(phone.encode(proof)),
    key: publicKey(cose),
    kind: cose.get(3)
  };
};

let current = null;

const start = async (ev, kind, wish) => {
  const contents = ev.sender;
  const frame = ev.senderFrame;
  if (!frame || frame.parent || !['get', 'create'].includes(kind)) return NO;
  const { origin, hostname, protocol } = new URL(frame.url);
  if (protocol != 'https:' && hostname != 'localhost')
    return fail('SecurityError', 'Passkeys need a secure page.');
  const site = wish.site ? String(wish.site).toLowerCase() : hostname;
  // Some companies share passkeys between domains. Chromium knows how to check that.
  if (!(await belongs(site, hostname))) return { native: true };

  const client = Buffer.from(
    JSON.stringify({
      type: `webauthn.${kind}`,
      challenge: text(bytes(wish.challenge, 65536)),
      origin,
      crossOrigin: false
    })
  );
  const message = command(kind, wish, site, crypto.createHash('sha256').update(client).digest());

  const webview = contents.getType() == 'webview';
  const [first] = window.all();
  const host = webview ? contents.hostWebContents : first && first.webContents;
  if (!host || host.isDestroyed()) return NO;
  if (current) current.end(NO);

  return new Promise(resolve => {
    let ear = null;
    let abort = null;
    const tell = (step, more = {}) => {
      if (!host.isDestroyed())
        host.send('passkey', { step, site, kind, tab: webview ? contents.id : null, ...more });
    };
    const quiet = () => {
      if (ear) {
        ear.removeAllListeners();
        ear.on('error', () => {});
        ear.kill();
        ear = null;
      }
      if (abort) {
        abort.abort();
        abort = null;
      }
    };
    const me = {
      host,
      tab: contents,
      end(value) {
        if (current != me) return;
        current = null;
        clearTimeout(timer);
        quiet();
        if (!contents.isDestroyed()) {
          contents.off('destroyed', gone);
          contents.off('did-start-navigation', left);
        }
        tell('done');
        resolve(value);
      },
      again() {
        quiet();
        const invite = phone.invite(kind);
        const lines = listener();
        ear = lines;
        tell('scan', { code: invite.code });
        const lost = () => {
          if (ear == lines) {
            quiet();
            tell('failed');
          }
        };
        lines.on('error', lost);
        lines.on('exit', lost);
        let rest = '';
        lines.stdout.on('data', data => {
          const all = (rest + data).split('\n');
          rest = all.pop().slice(-100);
          for (const line of all) {
            if (ear != lines) return;
            if (['on', 'off', 'denied', 'none'].includes(line)) {
              tell('bluetooth', { state: line });
              continue;
            }
            const found = phone.beacon(invite.secret, Buffer.from(line, 'hex'));
            if (found) {
              quiet();
              me.talk(invite, found);
              return;
            }
          }
        });
      },
      async talk(invite, found) {
        const mine = (abort = new AbortController());
        tell('phone');
        try {
          const map = await phone.ask(invite, found, message, { signal: mine.signal });
          if (abort != mine) return;
          const done = answer(kind, wish, site, client, map);
          abort = null;
          me.end(done);
        } catch (err) {
          if (abort != mine) return;
          abort = null;
          if (err.code == 0x19)
            return me.end(fail('InvalidStateError', 'Your phone already has a passkey for this account.'));
          tell('failed', { why: err.code == 0x2e ? 'none' : err.code ? 'refused' : 'lost' });
        }
      }
    };
    const gone = () => me.end(NO);
    const left = details => {
      if (details.isMainFrame && !details.isSameDocument) me.end(NO);
    };
    const timer = setTimeout(() => me.end(NO), TIME);
    contents.once('destroyed', gone);
    contents.on('did-start-navigation', left);
    current = me;
    me.again();
  });
};

module.exports = () => {
  ipcMain.handle('passkey', async (ev, kind, wish) => {
    try {
      return await start(ev, kind, wish);
    } catch (err) {
      return fail(err instanceof TypeError ? 'TypeError' : 'NotAllowedError', err.message);
    }
  });
  ipcMain.on('passkey-stop', ev => {
    if (current && current.tab == ev.sender) current.end(NO);
  });
  // What you press in the window with the code.
  ipcMain.on('passkey-answer', (ev, what) => {
    if (!current || ev.sender != current.host || ev.senderFrame != ev.sender.mainFrame) return;
    if (what == 'again') current.again();
    else current.end(what == 'key' ? { native: true } : NO);
  });
};
module.exports.script = path.join(__dirname, '../passkey.js');
module.exports.belongs = belongs;
