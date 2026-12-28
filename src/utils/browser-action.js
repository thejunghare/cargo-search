'use strict';

const block = (source, name) => {
  const hit = new RegExp('```' + name + '\\s*\\n([\\s\\S]*?)\\n?```', 'i').exec(String(source || ''));
  if (!hit) return null;
  try {
    return JSON.parse(hit[1]);
  } catch {
    return null;
  }
};

const parse = source => {
  let args = block(source, 'cargo-gmail-draft');
  if (typeof args?.body == 'string' && args.body.trim())
    return { type: 'gmail-draft', body: args.body.trim().slice(0, 12000) };

  args = block(source, 'cargo-message-draft');
  if (typeof args?.body == 'string' && args.body.trim())
    return { type: 'message-draft', body: args.body.trim().slice(0, 12000) };

  args = block(source, 'cargo-docs-format');
  if (['bold', 'italic', 'underline', 'heading1', 'heading2', 'normal'].includes(args?.format))
    return { type: 'docs-format', format: args.format };

  args = block(source, 'cargo-sheets-formula');
  if (
    /^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(args?.cell || '') &&
    typeof args.formula == 'string' &&
    args.formula.startsWith('=')
  )
    return { type: 'sheets-formula', cell: args.cell, formula: args.formula.slice(0, 2000) };

  args = block(source, 'cargo-sheets-freeze');
  if (
    Number.isInteger(args?.rows) &&
    args.rows >= 0 &&
    args.rows <= 100 &&
    Number.isInteger(args.columns) &&
    args.columns >= 0 &&
    args.columns <= 26
  )
    return { type: 'sheets-freeze', rows: args.rows, columns: args.columns };

  args = block(source, 'cargo-sheets-clear');
  if (
    typeof args?.range == 'string' &&
    /^[A-Z]{1,3}(?:[1-9][0-9]{0,6})?(?::[A-Z]{1,3}(?:[1-9][0-9]{0,6})?)?$/.test(args.range)
  )
    return { type: 'sheets-clear', range: args.range, needsConfirmation: true };

  return null;
};

module.exports = { parse };
