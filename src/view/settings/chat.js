// Chat, skills, profiles, shortcuts, and Claude using the browser.
const html = require('xou');
const setup = require('../chat/setup');
const { recorder } = require('../custom');
const { shortcuts } = require('../../utils/shortcuts');
const store = require('../utils/store');
const { QUESTIONS, about } = require('../chat/you');
const { mac } = require('./kit');

module.exports = (emitter, state, kit) => {
  const claude = () => {
    const box = html`<div></div>`;
    window.electronAPI.invoke('claude-command').then(command => {
      box.appendChild(
        command
          ? html`<div class="setting"><div><span>Connect Claude Code</span><small>Run this once in a terminal.</small><code class="to-copy">${command}</code></div><button class="btn" onclick=${() => {
              window.electronAPI.send('copy', command);
              emitter.emit('toast', { text: 'Copied' });
            }}>Copy</button></div>`
          : html`<p class="hint">The program that connects Claude is not built yet. Run “npm run bridge” in Cargo’s folder.</p>`
      );
    });
    return box;
  };

  const keys = () => {
    const menus = new Map();
    for (const s of shortcuts.filter(x => x.id != 'menu-toggle'))
      menus.set(s.menu, [...(menus.get(s.menu) || []), s]);
    const reset = kit.button(
      'Reset all',
      () => {
        state.set('keys', {});
        emitter.emit('settings-toggle', 'shortcuts');
      },
      'Reset all shortcuts'
    );
    return [
      html`<p class="hint">Click one and press the new keys. Backspace removes it, Escape keeps it.</p>`,
      kit.card(
        kit.toggle(
          'hints',
          'Show tips',
          'Says which keys do what you just did with the pointer. Hold ' +
            (mac ? '⌘' : 'Ctrl') +
            ' to see the most useful ones.'
        )
      ),
      ...[...menus].flatMap(([name, list]) => [
        html`<h2>${name}</h2>`,
        kit.card(...list.map(s => kit.row(s.label, '', recorder(emitter, state, s, mac))))
      ]),
      html`<div class="after">${reset}</div>`
    ];
  };

  const you = () =>
    QUESTIONS.map(([id, label, hint]) => {
      const field = html`<textarea class="field" rows="2" placeholder="${hint}" aria-label="${label}"></textarea>`;
      field.value = about()[id] || '';
      field.addEventListener('input', () => {
        store.set('about-you', { ...about(), [id]: field.value });
        emitter.emit('about-changed');
      });
      return html`<div class="setting wide"><span>${label}</span>${field}</div>`;
    });

  const chatSection = [
    'Chat',
    'chat',
    () => [
      kit.card(
        setup(emitter, state),
        kit.toggle(
          'chatPage',
          'Add the current page',
          'Its text is sent with your message. You can remove it each time.'
        ),
        kit.toggle(
          'chatSearch',
          'Search the web',
          'Only Claude can. With others, add the page you mean with @.'
        )
      ),
      html`<h2>About you</h2>`,
      kit.card(
        ...you(),
        kit.toggle(
          'chatAbout',
          'Add this to chats',
          'Sent to whoever answers, with the first message of a chat. Kept on this computer otherwise.'
        ),
        kit.toggle('chatTodos', 'Add your to-dos', 'So chat knows what is on your list.')
      )
    ]
  ];

  const skillsSection = [
    'Skills',
    'slash',
    () => [
      html`<p class="hint">Prompts you can reuse. Type / in a chat or in the command bar.</p>`,
      kit.skillList()
    ]
  ];

  const profilesSection = [
    'Profiles',
    'window',
    () => [html`<p class="hint">Each profile has its own tabs, cookies and sign-ins.</p>`, kit.profiles()]
  ];

  const claudeSection = [
    'Claude',
    'pointer',
    () => [
      kit.card(
        kit.toggle(
          'claude',
          'Let Claude use Cargo',
          'Claude can read and use your tabs, with your sign-ins. Never incognito windows. You see when it does, and can stop it.'
        ),
        claude()
      )
    ]
  ];

  const shortcutsSection = ['Shortcuts', 'key', keys];

  Object.assign(kit, { chatSection, skillsSection, profilesSection, claudeSection, shortcutsSection });
};
