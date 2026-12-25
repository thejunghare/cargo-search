// Settings is a page of its own, with a list of sections beside it.
const html = require('xou');
const icon = require('./icons');
const pages = require('./pages');
const skills = require('./skills');
const setup = require('./chat/setup');
const store = require('./utils/store');
const look = require('./look');
const importer = require('./import');
const account = require('./account');
const { controls } = require('./controls');
const { recorder } = require('./custom');
const engine = require('./engine');
const { colors } = require('./theme');
const { engines } = require('../utils/address');
const { shortcuts } = require('../utils/shortcuts');

const { mac } = pages;
const api = window.electronAPI;

module.exports = (emitter, state) => {
  const { row, select, toggle, browser } = controls(emitter, state);
  const looks = look(emitter, state);
  const card = (...rows) => html`<div class="card">${rows}</div>`;
  const button = (label, run, name = label) => html`<button class="btn" aria-label="${name}" onclick=${run}>${label}</button>`;

  const profiles = () => {
    const box = html`<div class="stack"></div>`;
    const save = list => { store.set('profiles', list); emitter.emit('profile-changed'); state.changed(); draw(); };
    const draw = () => {
      const list = state.profiles();
      box.replaceChildren(...list.map(p => {
        const name = html`<input type="text" class="field" value="${p.name}" aria-label="Profile name">`;
        name.addEventListener('change', () => save(list.map(x => (x == p ? { ...x, name: name.value.trim() || x.name } : x))));
        const tint = html`<input type="range" min="0" max="2" step="0.25" value="${String(p.tint)}" title="Color strength" aria-label="Color strength">`;
        tint.addEventListener('change', () => save(list.map(x => (x == p ? { ...x, tint: Number(tint.value) } : x))));
        const line = html`<div class="profile-row">${name}
          <div class="swatches">${Object.keys(colors).map(c => html`<button class="swatch ${c} ${p.color == c ? 'on' : ''}" title="${c}" onclick=${() => save(list.map(x => (x == p ? { ...x, color: c } : x)))}></button>`)}</div>${tint}</div>`;
        if (p.id != 'default') line.appendChild(html`<button class="tool" title="Remove profile and close its tabs" onclick=${() => { save(list.filter(x => x != p)); emitter.emit('profile-removed', p.id); }}>${icon('trash')}</button>`);
        return line;
      }), html`<button class="btn" onclick=${() => save([...state.profiles(), { id: `p${Date.now()}`, name: `Profile ${state.profiles().length + 1}`, color: Object.keys(colors)[state.profiles().length % 6], tint: 1 }])}>Add profile</button>`);
    };
    draw();
    return box;
  };

  const skillList = () => {
    const box = html`<div class="stack"></div>`;
    const draw = () => {
      const name = html`<input type="text" class="field" placeholder="name" aria-label="Skill name">`;
      const prompt = html`<textarea class="field" rows="3" placeholder="What should it do?" aria-label="Skill prompt"></textarea>`;
      const add = () => {
        const id = name.value.trim().toLowerCase().replace(/^\//, '').replace(/[^\w-]+/g, '-');
        if (!id || !prompt.value.trim()) return;
        skills.save([...skills.custom().filter(s => s.name != id), { name: id, prompt: prompt.value.trim(), about: prompt.value.trim().slice(0, 60) }]);
        draw();
      };
      box.replaceChildren(
        ...skills.custom().map(s => html`<div class="setting"><div><span>/${s.name}</span><small>${s.about}</small></div><button class="tool" title="Delete skill" onclick=${() => { skills.save(skills.custom().filter(x => x != s)); draw(); }}>${icon('trash')}</button></div>`),
        html`<div class="new-skill">${name}${prompt}<button class="btn" onclick=${add}>Add skill</button></div>`
      );
    };
    draw();
    return box;
  };

  const claude = () => {
    const box = html`<div></div>`;
    window.electronAPI.invoke('claude-command').then(command => {
      box.appendChild(command
        ? html`<div class="setting"><div><span>Connect Claude Code</span><small>Run this once in a terminal.</small><code class="to-copy">${command}</code></div><button class="btn" onclick=${() => { window.electronAPI.send('copy', command); emitter.emit('toast', { text: 'Copied' }); }}>Copy</button></div>`
        : html`<p class="hint">The program that connects Claude is not built yet. Run “npm run bridge” in Cargo’s folder.</p>`);
    });
    return box;
  };

  const clear = (what, name, hint) => row(name, hint, button('Clear', async () => {
    if (!await api.invoke('clear-data', what, state.profiles().map(p => p.id))) return;
    if (what == 'history') emitter.emit('history-clear');
    emitter.emit('toast', { text: `${name} cleared` });
  }, `Clear ${name.toLowerCase()}`));

  const keys = () => {
    const menus = new Map();
    for (const s of shortcuts.filter(x => x.id != 'menu-toggle')) menus.set(s.menu, [...(menus.get(s.menu) || []), s]);
    const reset = button('Reset all', () => { state.set('keys', {}); emitter.emit('settings-toggle', 'shortcuts'); }, 'Reset all shortcuts');
    return [html`<p class="hint">Click one and press the new keys. Backspace removes it, Escape keeps it.</p>`, card(toggle('hints', 'Show tips', 'Says which keys do what you just did with the pointer. Hold ' + (mac ? '⌘' : 'Ctrl') + ' to see the most useful ones.')),
      ...[...menus].flatMap(([name, list]) => [html`<h2>${name}</h2>`, card(...list.map(s => row(s.label, '', recorder(emitter, state, s, mac))))]), html`<div class="after">${reset}</div>`];
  };
  // Chromium lets either Cargo or an extension watch the network, see main/privacy.js.
  const aside = () => {
    const box = html`<div></div>`;
    window.electronAPI.invoke('network-others').then(names => {
      if (names.length) box.replaceChildren(html`<p class="notice" role="status">${names.join(' and ')} watches the network, and only one can. Until you turn it off in Extensions, Cargo does not block, clean links, ask websites not to sell your data, block cookies of other websites or insist on encryption. Incognito windows stay covered.</p>`);
    });
    return box;
  };
  const when = [['always', 'Always'], ['hover', 'When you point at the toolbar'], ['never', 'Never']];
  const css = () => {
    const field = html`<textarea class="field code" rows="6" spellcheck="false" placeholder="#titlebar { height: 32px; }" aria-label="Your own CSS"></textarea>`;
    field.value = state.settings.css;
    field.addEventListener('change', () => state.set('css', field.value));
    return field;
  };

  const sections = {
    general: ['General', 'gear', () => [
      card(browser(), select('engine', Object.entries(engines).map(([id, e]) => [id, e.name]), 'Search engine'), mac ? toggle('menuBar', 'Show in the menu bar', '') : ''),
      html`<h2>Import</h2>`, importer(emitter),
      html`<p class="hint">Bookmarks and history are copied. Passwords stay where they are.</p>`,
      html`<h2>Engine</h2>`, card(engine.card(), toggle('engineCheck', 'Look for engine updates', 'Once a week. Asks the npm registry which Electron is current.')),
      html`<h2>Cargo</h2>`,
      card(row('Setup', 'Go through the first steps again.', button('Open', () => emitter.emit('setup-open'), 'Open setup')), row('Extensions', 'From the Chrome Web Store and Firefox Add-ons.', button('Open', () => emitter.emit('extensions-toggle'), 'Open extensions')))
    ]],
    account: ['Account', 'user', () => [account(emitter, state)]],
    look: ['Look', 'eye', () => [
      html`<h2>Theme</h2>`, looks.theme(), html`<h2>Tabs</h2>`, looks.tabs(), html`<h2>Color of this profile</h2>`, looks.color(),
      html`<h2>Toolbar</h2>`, card(toggle('compact', 'Compact', 'Smaller tabs and toolbar.'), toggle('bookmarksBar', 'Bookmarks bar', ''), toggle('fullUrl', 'Always show the full address', ''),
        select('buttonMove', when, 'Back and forward buttons'), select('buttonCopy', when, 'Copy address button'), select('buttonStar', when, 'Bookmark button'), select('buttonSplit', when, 'Split view button'), select('buttonSite', when, 'Website button'), select('buttonChat', when, 'Chat button')),
      html`<h2>New tab</h2>`, card(toggle('homeTrain', 'Train', ''), toggle('homeTiles', 'Bookmarks', ''), toggle('homeSkills', 'Skills', ''),
        row('Picture', 'Shown behind the search field.', html`<span class="choices">${button('Remove', () => emitter.emit('home-picture', 'remove'), 'Remove picture')}${button('Choose', () => emitter.emit('home-picture', 'choose'), 'Choose picture')}</span>`)),
      html`<h2>Your own CSS</h2>`, css(), html`<p class="hint">Changes anything about Cargo’s interface, except this page.</p>`
    ]],
    tabs: ['Tabs', 'tab', () => [card(
      toggle('tabsAway', 'Hide tabs', 'Point at the edge of the window to see them.'),
      toggle('grouped', 'Keep links in their group', 'New tabs opened from a grouped tab join it.'),
      toggle('tabCards', 'Preview tabs', 'Shows a small picture while you point at a tab.'),
      toggle('autoPip', 'Pop out videos', 'A playing video stays on screen when you switch tabs.'),
      mac ? toggle('swipe', 'Swipe to go back and forward', 'With two fingers on the trackpad.') : '',
      select('sleep', [[30, 'After 30 minutes'], [120, 'After 2 hours'], [480, 'After 8 hours'], [0, 'Never']], 'Put unused tabs to sleep'),
      select('archive', [[0, 'Never'], [2, 'After 2 hours'], [12, 'After 12 hours'], [24, 'After a day'], [168, 'After a week']], 'Close unused tabs')
    )]],
    chat: ['Chat', 'chat', () => [card(
      setup(emitter, state),
      toggle('chatPage', 'Add the current page', 'Its text is sent with your message. You can remove it each time.'),
      toggle('chatSearch', 'Search the web', 'Claude can look things up while answering. Others cannot.')
    )]],
    skills: ['Skills', 'slash', () => [html`<p class="hint">Prompts you can reuse. Type / in a chat or in the command bar.</p>`, skillList()]],
    profiles: ['Profiles', 'window', () => [html`<p class="hint">Each profile has its own tabs, cookies and sign-ins.</p>`, profiles()]],
    privacy: ['Privacy', 'shield', () => [
      aside(),
      html`<h2>Tracking</h2>`,
      card(select('block', [['off', 'Nothing'], ['trackers', 'Trackers'], ['ads', 'Trackers and ads']], 'Block', 'Uses EasyPrivacy and EasyList, updated once a week. Turn it off for one website with the shield in the toolbar.'),
        toggle('cleanLinks', 'Clean links', 'Takes tags such as utm_source and fbclid out of addresses.'),
        toggle('foreignCookies', 'Block cookies of other websites', 'Can break sign-ins that run through another website.'),
        toggle('gpc', 'Ask websites not to sell your data', 'Sends the Global Privacy Control signal.')),
      html`<h2>Connection</h2>`,
      card(toggle('httpsOnly', 'Encrypted websites only', 'Asks before it opens a website without https.'),
        select('dns', [['system', 'Your system'], ['cloudflare', 'Cloudflare, encrypted'], ['quad9', 'Quad9, encrypted'], ['mullvad', 'Mullvad, encrypted']], 'Look up addresses with', 'Encrypted lookups hide the names of websites from your network.'),
        toggle('hideAddress', 'Hide local addresses in calls', 'Websites only see your public address through WebRTC.')),
      html`<h2>Websites may ask for</h2>`,
      card(toggle('askMedia', 'Camera and microphone', ''), toggle('askGeolocation', 'Location', ''), toggle('askNotifications', 'Notifications', '')),
      html`<h2>Clear when Cargo closes</h2>`,
      card(toggle('exitHistory', 'History', ''), toggle('exitCookies', 'Cookies and website data', 'Signs you out everywhere, each time.'), toggle('exitCache', 'Cache', '')),
      html`<h2>Clear now, in all profiles</h2>`,
      card(clear('history', 'History', 'The pages you visited.'), clear('cookies', 'Cookies and website data', 'Signs you out everywhere.'), clear('cache', 'Cache', 'Copies of files that make websites load faster.'))
    ]],
    claude: ['Claude', 'pointer', () => [card(
      toggle('claude', 'Let Claude use Cargo', 'Claude can read and use your tabs, with your sign-ins. Never incognito windows. You see when it does, and can stop it.'),
      claude()
    )]],
    developer: ['Developer', 'code', () => [
      card(toggle('developer', 'Show Develop in the toolbar', 'The tools always work with their keys, and from the Develop menu.'),
        select('devSide', [['right', 'Right'], ['bottom', 'Bottom'], ['window', 'Own window']], 'Open the inspector')),
      html`<h2>Local work</h2>`,
      card(toggle('localCertificates', 'Trust certificates on localhost', 'Opens https on this computer even if you signed the certificate yourself.'),
        row('Extension from a folder', 'Runs an extension you are writing. Reload it in Extensions.', button('Choose', () => emitter.emit('extension-develop'), 'Choose extension folder')))
    ]],
    shortcuts: ['Shortcuts', 'key', keys]
  };

  pages.settings = (e, s, view, { section } = {}) => {
    const place = html`<div class="settings-body"></div>`;
    const list = html`<nav aria-label="Sections">${Object.entries(sections).map(([id, [name, mark]]) => html`<button data-section="${id}" onclick=${() => show(id)}>${icon(mark)}<span>${name}</span></button>`)}</nav>`;
    const show = id => {
      const [name, , build] = sections[id];
      place.replaceChildren(html`<div><h1>${name}</h1>${build()}</div>`);
      place.scrollTop = 0;
      for (const b of list.children) b.toggleAttribute('aria-current', b.dataset.section == id);
      view.url = `https://settings.cargo/${id}`;
      state.changed();
    };
    const element = html`<div class="page settings-page" tabindex="-1">${list}${place}</div>`;
    element.addEventListener('keydown', ev => {
      const by = { ArrowDown: 1, ArrowUp: -1 }[ev.key];
      if (!by || !list.contains(document.activeElement)) return;
      ev.preventDefault();
      const next = list.children[([...list.children].indexOf(document.activeElement) + by + list.children.length) % list.children.length];
      next.focus();
      show(next.dataset.section);
    });
    // After setPage has written its own address.
    queueMicrotask(() => show(Object.hasOwn(sections, section || '') ? section : 'general'));
    return element;
  };

  emitter.on('settings-toggle', section => {
    const view = state.current();
    if (view && view.page == 'settings' && !section) emitter.emit('page-leave');
    else emitter.emit('page-open', { page: 'settings', section });
  });
};
