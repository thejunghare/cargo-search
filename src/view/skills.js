const store = require('./utils/store');

// Prompts you can reuse by typing / in a chat or the command bar.
const builtin = [
  {
    name: 'summarize',
    about: 'The main points, briefly',
    prompt:
      'Summarize the attached material. Start with the single most important point, then the key details as a short list.'
  },
  {
    name: 'explain',
    about: 'In plain words',
    prompt:
      'Explain this in plain words, for someone who is new to the topic. Define any term they would trip over.'
  },
  {
    name: 'compare',
    about: 'Attached pages, side by side',
    prompt:
      'Compare the attached pages in a table, using the criteria that matter most for choosing between them. End with which one fits which kind of person.'
  },
  {
    name: 'proofread',
    about: 'Fix mistakes, keep the voice',
    prompt:
      'Proofread the following text. Fix mistakes and unclear sentences, keep the voice, and list what you changed.'
  },
  {
    name: 'actions',
    about: 'What needs doing',
    prompt:
      'List every task, deadline and open question in the attached material, with who it is for if that is stated.'
  },
  {
    name: 'code',
    about: 'Write or review code',
    prompt:
      'Help with this code. Show the complete changed part and explain the reason for each change in one line.'
  }
];

module.exports = {
  all: () => [
    ...store.get('skills', []),
    ...builtin.filter(b => !store.get('skills', []).some(s => s.name == b.name))
  ],
  custom: () => store.get('skills', []),
  save: list => store.set('skills', list),
  // "/name rest" -> { skill, rest }
  parse(text) {
    const m = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
    const skill = m && this.all().find(s => s.name == m[1].toLowerCase());
    return skill ? { skill, rest: (m[2] || '').trim() } : null;
  }
};
