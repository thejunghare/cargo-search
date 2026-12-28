'use strict';

const block = (source, name) => {
  const hit = new RegExp('```' + name + '\\s*\\n([\\s\\S]*?)\\n?```', 'i').exec(String(source || ''));
  if (!hit) return null;
  try {
    const body = String(JSON.parse(hit[1]).body || '')
      .trim()
      .slice(0, 12000);
    return body ? { body } : null;
  } catch {
    return null;
  }
};
const draft = source => block(source, 'cargo-gmail-draft');
const message = source => block(source, 'cargo-message-draft');

module.exports = { draft, message };
