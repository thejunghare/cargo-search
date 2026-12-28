'use strict';
// Talks to Claude. Runs in the main process, so neither the interface nor any
// website can read the API key.
const { Anthropic } = require('@anthropic-ai/sdk');
const chatPrompt = require('../utils/chat-prompt');
const { tidy } = require('../utils/tidy');

const MODEL = 'claude-opus-5-6';

const BROWSER_TOOLS = [
  {
    name: 'gmail_draft_reply',
    description: 'Prepare an unsent reply draft in the currently attached Gmail thread.',
    input_schema: {
      type: 'object',
      properties: { body: { type: 'string', description: 'Complete reply text' } },
      required: ['body']
    }
  },
  {
    name: 'messaging_draft_message',
    description:
      'Write an unsent message in the open WhatsApp, LinkedIn, Slack, Messenger, or Teams conversation composer.',
    input_schema: {
      type: 'object',
      properties: { body: { type: 'string', description: 'Complete message text' } },
      required: ['body']
    }
  },
  {
    name: 'docs_format_selection',
    description: 'Format the current selection in the attached Google Docs document.',
    input_schema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['bold', 'italic', 'underline', 'heading1', 'heading2', 'normal'] }
      },
      required: ['format']
    }
  },
  {
    name: 'sheets_set_formula',
    description: 'Set a formula in a specific cell in the attached Google Sheets document.',
    input_schema: {
      type: 'object',
      properties: {
        cell: { type: 'string', pattern: '^[A-Z]{1,3}[1-9][0-9]{0,6}$' },
        formula: { type: 'string', pattern: '^=' }
      },
      required: ['cell', 'formula']
    }
  },
  {
    name: 'sheets_freeze',
    description: 'Freeze rows or columns in the attached Google Sheets document.',
    input_schema: {
      type: 'object',
      properties: {
        rows: { type: 'integer', minimum: 0, maximum: 100 },
        columns: { type: 'integer', minimum: 0, maximum: 26 }
      },
      required: ['rows', 'columns']
    }
  },
  {
    name: 'sheets_clear_range',
    description:
      'Clear cell values and formulas from a range in the attached Google Sheet. This is destructive and requires user confirmation.',
    input_schema: {
      type: 'object',
      properties: {
        range: {
          type: 'string',
          pattern: '^[A-Z]{1,3}(?:[1-9][0-9]{0,6})?(?::[A-Z]{1,3}(?:[1-9][0-9]{0,6})?)?$'
        }
      },
      required: ['range']
    }
  }
];

const browserAction = block => {
  if (block.type != 'tool_use') return null;
  const { name, input = {} } = block;
  if (name == 'gmail_draft_reply' && typeof input.body == 'string' && input.body.trim())
    return { type: 'gmail-draft', body: input.body.trim().slice(0, 12000) };
  if (name == 'messaging_draft_message' && typeof input.body == 'string' && input.body.trim())
    return { type: 'message-draft', body: input.body.trim().slice(0, 12000) };
  if (
    name == 'docs_format_selection' &&
    ['bold', 'italic', 'underline', 'heading1', 'heading2', 'normal'].includes(input.format)
  )
    return { type: 'docs-format', format: input.format };
  if (
    name == 'sheets_set_formula' &&
    /^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(input.cell || '') &&
    typeof input.formula == 'string' &&
    input.formula.startsWith('=')
  )
    return { type: 'sheets-formula', cell: input.cell, formula: input.formula.slice(0, 2000) };
  if (
    name == 'sheets_freeze' &&
    Number.isInteger(input.rows) &&
    input.rows >= 0 &&
    input.rows <= 100 &&
    Number.isInteger(input.columns) &&
    input.columns >= 0 &&
    input.columns <= 26
  )
    return { type: 'sheets-freeze', rows: input.rows, columns: input.columns };
  if (
    name == 'sheets_clear_range' &&
    typeof input.range == 'string' &&
    /^[A-Z]{1,3}(?:[1-9][0-9]{0,6})?(?::[A-Z]{1,3}(?:[1-9][0-9]{0,6})?)?$/.test(input.range)
  )
    return { type: 'sheets-clear', range: input.range, needsConfirmation: true };
  return null;
};

const explain = err => {
  if (err instanceof Anthropic.AuthenticationError)
    return { code: 'auth', message: 'That sign-in or API key was not accepted.' };
  if (err instanceof Anthropic.PermissionDeniedError)
    return { code: 'auth', message: 'This account is not allowed to use the model.' };
  if (err instanceof Anthropic.RateLimitError)
    return { code: 'busy', message: 'Too many requests right now. Try again in a moment.' };
  if (err instanceof Anthropic.APIConnectionError)
    return { code: 'offline', message: 'Could not reach Claude. Check your connection.' };
  if (err instanceof Anthropic.APIError) return { code: 'api', message: err.message };
  return {
    code: 'auth',
    message: /auth|credential|api.?key/i.test(err.message) ? 'Chat needs a Claude API key.' : err.message
  };
};

const withoutThinking = messages =>
  messages.map(m =>
    Array.isArray(m.content)
      ? { ...m, content: m.content.filter(b => b.type != 'thinking' && b.type != 'redacted_thinking') }
      : m
  );

module.exports = async ({ key, messages, search, research, studio, signal, emit, allowActions = true }) => {
  // Without a saved key the SDK looks for ANTHROPIC_API_KEY or `ant auth login`.
  let client;
  try {
    client = key ? new Anthropic({ apiKey: key }) : new Anthropic();
  } catch (err) {
    return { error: explain(err) };
  }

  const content = [];
  let sent = messages;
  let retried = false;

  for (let turn = 0; turn < 6; turn++) {
    const stream = client.beta.messages.stream(
      {
        model: MODEL,
        max_tokens: 64000,
        system: chatPrompt({ search, research, studio, actions: allowActions }),
        cache_control: { type: 'ephemeral' },
        thinking: { type: 'adaptive', display: 'summarized' },
        output_config: { effort: 'medium' },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        ...(search || allowActions
          ? {
              tools: [
                ...(search ? [{ type: 'web_search_20260318', name: 'web_search', max_uses: 5 }] : []),
                ...(allowActions ? BROWSER_TOOLS : [])
              ]
            }
          : {}),
        messages: content.length ? [...sent, { role: 'assistant', content }] : sent
      },
      { signal }
    );

    try {
      for await (const event of stream) {
        if (event.type == 'content_block_start') {
          if (event.content_block.type == 'thinking') emit({ type: 'status', text: 'Thinking' });
          if (event.content_block.type == 'server_tool_use')
            emit({ type: 'status', text: 'Searching the web' });
        } else if (event.type == 'content_block_delta') {
          if (event.delta.type == 'text_delta') emit({ type: 'text', text: event.delta.text });
          if (event.delta.type == 'thinking_delta') emit({ type: 'thinking', text: event.delta.thinking });
        }
      }

      const message = await stream.finalMessage();
      content.push(...message.content);
      const actions = allowActions ? message.content.map(browserAction).filter(Boolean) : [];
      if (actions.length) {
        const text = tidy(
          content
            .filter(block => block.type == 'text')
            .map(block => block.text)
            .join('')
        );
        return {
          content,
          text: text || 'I prepared a browser action for your review.',
          actions,
          stop: 'tool_use'
        };
      }
      if (message.stop_reason == 'pause_turn') continue;
      return {
        content,
        text: tidy(
          content
            .filter(block => block.type == 'text')
            .map(block => block.text)
            .join('')
        ),
        stop: message.stop_reason
      };
    } catch (err) {
      if (signal.aborted) return { stopped: true };
      // Thinking belongs to the account that produced it. After switching
      // accounts it is refused, so send the same conversation without it.
      const has = messages.some(
        m =>
          Array.isArray(m.content) &&
          m.content.some(b => b.type == 'thinking' || b.type == 'redacted_thinking')
      );
      if (err instanceof Anthropic.BadRequestError && has && !retried && !content.length) {
        retried = true;
        sent = withoutThinking(messages);
        continue;
      }
      return { error: explain(err) };
    }
  }
  return {
    content,
    text: tidy(
      content
        .filter(block => block.type == 'text')
        .map(block => block.text)
        .join('')
    ),
    stop: 'max_turns'
  };
};
