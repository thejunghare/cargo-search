'use strict';
// Structured, reviewable tab changes suggested by the selected chat model.
const text = (value, limit) =>
  String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
const id = value => (/^[\w-]{1,80}$/.test(String(value || '')) ? value : null);

const parse = source => {
  const match = /```cargo-tabs\s*\n([\s\S]*?)\n?```/i.exec(String(source || ''));
  if (!match) return null;
  try {
    const value = JSON.parse(match[1]);
    const seen = new Set();
    const groups = Array.isArray(value.groups)
      ? value.groups
          .slice(0, 12)
          .map(group => ({
            name: text(group && group.name, 60),
            tabs: Array.isArray(group && group.tabs)
              ? group.tabs
                  .map(id)
                  .filter(tab => tab && !seen.has(tab) && (seen.add(tab), true))
                  .slice(0, 30)
              : []
          }))
          .filter(group => group.name && group.tabs.length > 1)
      : [];
    const renamed = new Set();
    const renames = Array.isArray(value.renames)
      ? value.renames
          .slice(0, 100)
          .map(item => ({ id: id(item && item.id), name: text(item && item.name, 120) }))
          .filter(item => item.id && item.name && !renamed.has(item.id) && (renamed.add(item.id), true))
      : [];
    return groups.length || renames.length ? { groups, renames } : null;
  } catch (err) {
    return null;
  }
};

// A deliberately tiny, reviewable action format for opening a public site.
// The renderer still owns the click; model output never gets browser control.
const open = source => {
  const match = /```cargo-open\s*\n([\s\S]*?)\n?```/i.exec(String(source || ''));
  if (!match) return null;
  try {
    const value = JSON.parse(match[1]);
    const url = new URL(String(value.url || ''));
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    return { url: url.href, title: text(value.title || url.hostname, 80) };
  } catch (err) {
    return null;
  }
};

module.exports = { parse, open };
