// What chat knows about you: who you are, in your own words, and your to-dos.
// Both are kept on this computer and go along with a message once, then again
// after they change.
const store = require('../utils/store');
const tree = require('./tree');

const QUESTIONS = [
  ['who', 'Who you are', 'Your name, where you live, languages you speak'],
  ['work', 'What you do', 'Your work, studies or projects'],
  ['matters', 'What matters to you', 'Goals, values, how you like to be answered']
];

const about = () => store.get('about-you', {});
const todos = () => store.get('todos', []);

const safe = text => String(text).replace(/[<>]/g, c => ({ '<': '&lt;', '>': '&gt;' })[c]);
const texts = {
  about: () =>
    QUESTIONS.filter(([id]) => (about()[id] || '').trim())
      .map(([id, label]) => `${label}: ${safe(about()[id].trim())}`)
      .join('\n'),
  todos: () =>
    todos()
      .map(t => `- [${t.done ? 'x' : ' '}] ${safe(t.text)}`)
      .join('\n')
};
const kinds = {
  about: { on: 'chatAbout', tag: 'about_me', title: 'About you' },
  todos: { on: 'chatTodos', tag: 'todos', title: 'To-dos' }
};

module.exports = (emitter, state, ui) => {
  ui.without = new Set(); // what you removed from this chat

  // What the message about to be sent has to add. `from` is what it answers.
  const context = from => {
    if (store.incognito) return [];
    const before = from ? tree.path(ui.chat, from) : [];
    return Object.entries(kinds).flatMap(([kind, { on, tag, title }]) => {
      if (!state.settings[on] || ui.without.has(kind)) return [];
      const text = texts[kind]();
      const sent = before.findLast(n => n.context && kind in n.context);
      if (text == (sent ? sent.context[kind] : '')) return [];
      return [{ kind, title, is: text, text: `<${tag}>\n${text || '(empty now)'}\n</${tag}>` }];
    });
  };

  emitter.on('about-changed', () => {
    ui.drawComposer();
    if (!ui.chat.order.length) ui.draw();
  });

  Object.assign(ui, { context });
};
Object.assign(module.exports, { QUESTIONS, about, todos });
