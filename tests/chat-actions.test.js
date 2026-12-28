'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { chatGPT } = require('../src/utils/chat-actions');

test('opens ChatGPT only for a direct new-tab request with a question', () => {
  assert.deepEqual(chatGPT('can you open chatgpt on new tab and ask it what is AUC'), {
    kind: 'open',
    question: 'what is AUC',
    url: 'https://chatgpt.com/?q=what%20is%20AUC'
  });
  assert.deepEqual(chatGPT('Please launch Chat GPT in a new tab and ask: what is AUC?'), {
    kind: 'open',
    question: 'what is AUC',
    url: 'https://chatgpt.com/?q=what%20is%20AUC'
  });
  assert.deepEqual(chatGPT('close the ChatGPT tab'), { kind: 'close' });
  assert.equal(chatGPT('what is AUC?'), null);
  assert.equal(chatGPT('open chatgpt on new tab'), null);
});
