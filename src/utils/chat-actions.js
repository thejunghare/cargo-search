'use strict';

// Intent Cargo can carry out locally without asking a model to pretend it has
// browser tools. Keep this deliberately narrow: it acts only on a direct,
// complete request to open ChatGPT in a new tab and pass it a question.
const chatGPT = text => {
  if (/^\s*(?:(?:please\s+)?(?:can you\s+)?)?close\s+(?:the\s+)?chat\s*gpt\s+tab\s*[?.!]*\s*$/i.test(String(text || '')))
    return { kind: 'close' };
  const match =
    /^\s*(?:(?:please\s+)?(?:can you\s+)?)?(?:open|launch)\s+chat\s*gpt\s+(?:in|on)\s+(?:a\s+)?new\s+tab\s*(?:and\s+)?ask(?:\s+|\s*[:,-]\s*)(?:it\s+|chat\s*gpt\s*)?(.+?)\s*[?.!]*\s*$/i.exec(
      String(text || '')
    );
  const question = match && match[1].trim();
  if (!question) return null;
  return {
    kind: 'open',
    question,
    url: `https://chatgpt.com/?q=${encodeURIComponent(question)}`
  };
};

module.exports = { chatGPT };
