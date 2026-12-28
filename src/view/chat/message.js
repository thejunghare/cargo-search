// One message: what was said, its sources, and what went wrong.
const html = require('xou');
const icon = require('../icons');
const markdown = require('./markdown');
const { host } = require('../../utils/address');
const { providers } = require('../../utils/providers');
const { api } = require('./panel');
const studio = require('../../utils/studio');
const tabs = require('../../utils/tab-plan');
const gmail = require('../../utils/gmail-action');

module.exports = (emitter, state, ui) => {
  const who = node => `${providers[node.by || 'claude'].name}${node.model ? ` · ${node.model}` : ''}`;
  const openLink = (url, ev) =>
    emitter.emit('tabs-open', {
      url,
      background: Boolean(ev && (ev.metaKey || ev.ctrlKey)),
      split: Boolean(ev && ev.altKey)
    });
  const copy = text => api.send('copy', text);
  const runAction = async (action, button, label, node) => {
    const chat = ui.chat;
    if (action.needsConfirmation && !action.confirmed) {
      const range = action.range || 'the selected range';
      if (
        !window.confirm(
          `Clear values and formulas from ${range} in the active sheet? This cannot be undone by Cargo.`
        )
      ) {
        emitter.emit('toast', { text: 'No sheet data was changed.' });
        return;
      }
      action.confirmed = true;
    }
    button.disabled = true;
    button.textContent = 'Applying…';
    const result = await new Promise(resolve => {
      let timer;
      const receive = (id, value) => {
        if (id != action.id) return;
        clearTimeout(timer);
        emitter.off('browser-action-result', receive);
        resolve(value);
      };
      emitter.on('browser-action-result', receive);
      emitter.emit('browser-action', action);
      timer = setTimeout(() => {
        emitter.off('browser-action-result', receive);
        resolve({ ok: false, message: 'The page action timed out.' });
      }, 15000);
    });
    emitter.emit('toast', {
      text: result.ok ? result.message : `Could not complete action: ${result.message}`
    });
    if (node) {
      const saved = (node.actions || []).find(item => item.id == action.id);
      if (saved) Object.assign(saved, { status: result.ok ? 'done' : 'failed', outcome: result.message });
      else node.actionResult = result.message;
      if (!result.ok && action.needsConfirmation) action.confirmed = false;
      ui.save();
      ui.refresh(node);
      await ui.actionFinal(node, result, chat);
    }
    button.textContent = result.ok ? 'Done' : label;
    button.disabled = Boolean(result.ok);
  };

  const artifacts = node => {
    if (node.role != 'assistant' || !node.text) return null;
    const deck = studio.deck(node.text);
    const landing = studio.landing(node.text);
    if (!deck && !landing) return null;
    return html`<div class="artifacts">
      ${deck ? html`<button class="btn primary" onclick=${() => emitter.emit('studio-present', deck)}>Present deck</button>` : ''}
      ${landing ? html`<button class="btn primary" onclick=${() => emitter.emit('studio-landing', landing)}>Preview landing page</button>` : ''}
    </div>`;
  };

  const tabSuggestions = node => {
    const plan = node.role == 'assistant' && tabs.parse(node.text);
    if (!plan) return null;
    const count = plan.groups.length + plan.renames.length;
    return html`<div class="artifacts"><button class="btn primary" onclick=${() =>
      emitter.emit(
        'tabs-ai-apply',
        plan
      )}>Apply ${count} tab suggestion${count == 1 ? '' : 's'}</button></div>`;
  };

  const openSuggestion = node => {
    const action = node.role == 'assistant' && tabs.open(node.text);
    if (!action) return null;
    return html`<div class="artifacts"><button class="btn primary" onclick=${() =>
      emitter.emit('tabs-open', { url: action.url })}>Open ${action.title} in new tab</button></div>`;
  };
  const gmailSuggestion = node => {
    if (node.role != 'assistant' || !node.text) return null;
    if (node.actions?.some(action => action.type == 'gmail-draft')) return null;
    const question = ui.chat.nodes[node.parent];
    if (!/\b(reply|draft)\b/i.test(question?.text || '')) return null;
    const source = question?.sourceTabId ? state.find(question.sourceTabId) : state.current();
    if (!source?.webview || !/^https:\/\/mail\.google\.com\//.test(source.url || '')) return null;
    const structured = gmail.draft(node.text);
    const action = {
      id: `${node.id}-gmail`,
      type: 'gmail-draft',
      tabId: source.id,
      body: structured?.body || node.text.replace(/```cargo-gmail-draft[\s\S]*?```/i, '').trim()
    };
    if (!action.body) return null;
    return action.body
      ? html`<div class="artifacts"><button class="btn primary" onclick=${ev => runAction(action, ev.currentTarget, 'Draft reply in Gmail', node)}>Draft reply in Gmail</button></div>`
      : null;
  };

  const sources = node => {
    const found = new Map();
    for (const block of node.content || []) {
      for (const c of (block.type == 'text' && block.citations) || [])
        if (c.url && !found.has(c.url)) found.set(c.url, c.title || host(c.url));
    }
    for (const source of node.research || [])
      if (source.url && !found.has(source.url)) found.set(source.url, source.title || host(source.url));
    return [...found];
  };

  const body = node => {
    const box = html`<div class="body"></div>`;
    if (node.role == 'user') {
      const p = html`<p class="said"></p>`;
      if (node.skill) p.appendChild(html`<span class="skill">/${node.skill}</span>`);
      p.append(node.text);
      if (node.text || node.skill) box.appendChild(p);
      if (node.attachments && node.attachments.length) {
        box.appendChild(
          html`<div class="attachments">${node.attachments.map(a => html`<span class="chip" title="${a.url || a.title}">${icon(a.kind == 'tab' ? 'globe' : ui.icons[a.kind] || 'clip')}<span>${a.title}${a.cut ? ' (start only)' : ''}</span></span>`)}</div>`
        );
      }
      return box;
    }
    if (node.thinking) {
      const details = html`<details class="thinking"><summary>${icon('chevron')}Thought process</summary></details>`;
      const p = document.createElement('p');
      p.textContent = node.thinking;
      details.appendChild(p);
      box.appendChild(details);
    }
    if (node.text) {
      const answer = html`<div class="answer"></div>`;
      answer.appendChild(markdown(node.text, { open: openLink, copy }));
      box.appendChild(answer);
    }
    if (node.compatibility) {
      const check = node.compatibility;
      box.appendChild(
        html`<details class="compatibility ${check.status}" role="note" open>
          <summary><strong>${check.title}</strong><span class="status-action"></span></summary>
          <div class="compatibility-body"><span>${check.detail}</span>
            ${check.warnings.map(warning => html`<p class="diagnostic warning"><b>Warning</b>${warning}</p>`)}
            ${check.suggestions.map(suggestion => html`<p class="diagnostic suggestion"><b>Suggestion</b>${suggestion}</p>`)}</div>
        </details>`
      );
    }
    const links = sources(node);
    if (links.length)
      box.appendChild(
        html`<div class="sources">${links.map(([url, name], i) => html`<button title="${url}" onclick=${ev => openLink(url, ev)}><b>${i + 1}</b>${name}</button>`)}</div>`
      );
    if (node.status == 'writing' || node.status == 'queued')
      box.appendChild(
        html`<div class="working">${node.status == 'queued' ? 'Waiting for the answer above' : node.note || 'Thinking'}</div>`
      );
    if (node.status == 'done') box.append(ui.offer(node));
    if (node.status == 'stopped') box.appendChild(html`<div class="notice">Stopped</div>`);
    if (node.stop == 'refusal')
      box.appendChild(html`<div class="notice">${who(node)} declined to answer this.</div>`);
    if (node.stop == 'max_tokens')
      box.appendChild(html`<div class="notice">The answer reached its maximum length.</div>`);
    if (node.warning)
      box.appendChild(html`<details class="notice warning-notice">
        <summary><b>Warning</b><span class="status-summary">${node.warning}</span><span class="status-action"></span></summary>
        <p>${node.warning}</p>
      </details>`);
    if (node.actionResult) box.appendChild(html`<p class="notice">${node.actionResult}</p>`);
    const created = artifacts(node);
    if (created) box.appendChild(created);
    const planned = tabSuggestions(node);
    if (planned) box.appendChild(planned);
    const opening = openSuggestion(node);
    if (opening) box.appendChild(opening);
    const email = gmailSuggestion(node);
    if (email) box.appendChild(email);
    if (node.actions?.length)
      box.appendChild(
        html`<div class="artifacts browser-actions">${node.actions.map(action => {
          const label =
            action.type == 'gmail-draft'
              ? 'Draft reply in Gmail'
              : action.type == 'message-draft'
                ? 'Draft message in conversation'
                : action.type == 'docs-format'
                  ? `Apply ${action.format} in Docs`
                  : action.type == 'sheets-formula'
                    ? `Set ${action.cell} formula in Sheets`
                    : action.type == 'sheets-clear'
                      ? `Clear ${action.range} in Sheets`
                      : `Freeze ${action.rows} rows, ${action.columns} columns`;
          return html`<button class="btn primary" disabled=${action.status == 'done'} onclick=${async ev => {
            await runAction(action, ev.currentTarget, label, node);
          }}>${action.status == 'done' ? 'Done' : label}</button>`;
        })}</div>`
      );
    if (node.error) box.appendChild(problem(node));
    return box;
  };

  const problem = node => {
    // Keep the failure visible, but leave recovery controls out of the way until
    // they are needed. This keeps a transient provider error from overwhelming
    // the conversation while preserving a single, obvious place to fix it.
    const box = html`<details class="problem" open>
      <summary><b>Error</b><span class="status-summary">${node.error.message}</span><span class="status-action"></span></summary>
      <div class="problem-body"></div>
    </details>`;
    const body = box.querySelector('.problem-body');
    const provider = node.by || 'claude';
    const { keys, custom } = providers[provider];
    const { help, link, models = [] } = node.error;
    const retryWith = id => {
      ui.chat.provider = provider;
      ui.chat.model = id;
      state.set('chatModels', { ...state.settings.chatModels, [provider]: id });
      ui.save();
      ui.configure();
      ui.run(node);
    };
    if (help) body.appendChild(html`<p class="hint"><b>Suggestion</b>${help}</p>`);
    if (models.length)
      body.appendChild(
        html`<div class="others">${models.map(
          id =>
            html`<button class="btn" title="Use ${id} and try again" onclick=${() => retryWith(id)}>${id}</button>`
        )}</div>`
      );
    if (provider != 'claude') {
      const current = state.settings.chatModels[provider] || '';
      const choose = html`<select class="field" aria-label="Retry with model"><option value="">Choose another model…</option>${current ? html`<option value="${current}">${current}</option>` : ''}</select>`;
      choose.addEventListener('change', () => choose.value && retryWith(choose.value));
      body.appendChild(
        html`<div class="key"><span class="hint">Retry with a different model</span>${choose}</div>`
      );
      api
        .invoke('chat-models', provider, state.settings.chatBase)
        .then(all => {
          const selected = choose.value || current;
          choose.replaceChildren(
            html`<option value="">Choose another model…</option>`,
            ...all.map(model => html`<option value="${model.id}">${model.id}</option>`)
          );
          choose.value = selected;
        })
        .catch(() => {});
    }
    if (link)
      body.appendChild(html`<button class="btn" onclick=${() => openLink(link)}>Open ${host(link)}</button>`);
    if (node.error.code == 'auth') {
      const key = html`<input type="password" class="field" placeholder="${who(node)} API key" aria-label="${who(node)} API key" autocomplete="off">`;
      const add = async ev => {
        ev.preventDefault();
        if (!key.value.trim()) return;
        try {
          await api.invoke('chat-key', provider, key.value);
          ui.run(node);
        } catch (err) {
          emitter.emit('toast', { text: err.message.replace(/^.*Error: /, '') });
        }
      };
      key.addEventListener('keydown', ev => {
        if (ev.key == 'Enter') add(ev);
      });
      body.append(
        html`<div class="key">${key}<button class="btn primary" onclick=${add}>Save</button></div>`,
        custom
          ? ''
          : html`<p class="hint">Create one at <a href="#" onclick=${ev => {
              ev.preventDefault();
              openLink(keys);
            }}>${host(keys)}</a>. It is encrypted on this computer and only ever sent to ${provider == 'claude' ? 'Anthropic' : who(node)}.</p>`
      );
    }
    if (['auth', 'setup', 'model', 'ability', 'room'].includes(node.error.code))
      body.appendChild(
        html`<button class="btn" onclick=${() => emitter.emit('settings-toggle', 'chat')}>Open Settings</button>`
      );
    body.appendChild(html`<button class="btn" onclick=${() => ui.run(node)}>Try again</button>`);
    return box;
  };

  const message = node => {
    const busy = node.status == 'writing' || node.status == 'queued';
    const actions = html`<div class="message-actions">
      <button onclick=${() => ui.reply(node)} title="Start a thread from here">${icon('reply')}Reply</button>
      ${node.role == 'user' ? html`<button onclick=${() => ui.reask(node)} title="Ask this differently, in a new thread">${icon('edit')}Edit</button>` : ''}
      ${node.role == 'assistant' && node.text && ['done', 'stopped'].includes(node.status) ? html`<button onclick=${() => ui.run(node)} title="Retry this answer">${icon('reload')}Retry</button>` : ''}
      ${
        node.text
          ? html`<button onclick=${() => {
              copy(node.text);
              emitter.emit('toast', { text: 'Copied' });
            }}>${icon('copy')}Copy</button>`
          : ''
      }
    </div>`;
    const content = html`<div class="content">${body(node)}</div>`;
    if (!busy) content.appendChild(actions);
    const root = html`<article class="message ${node.role} ${busy ? 'busy' : ''}"><span class="station" role="img" aria-label="${node.role == 'user' ? 'You' : who(node)}" title="${node.role == 'user' ? 'You' : who(node)}"></span>${content}</article>`;
    if (node.status == 'writing') ui.live.set(node.id, content);
    return root;
  };

  Object.assign(ui, { body, message });
};
