// Sending a message and writing down the answer.
const skills = require('../skills');
const store = require('../utils/store');
const studio = require('../../utils/studio');
const actions = require('../../utils/chat-actions');
const browserAction = require('../../utils/browser-action');
const tree = require('./tree');
const { api, id } = require('./panel');

module.exports = (emitter, state, ui) => {
  /*
    Sending
  */
  const write = (node, events) => {
    for (const event of events) {
      if (event.type == 'text') {
        node.text += event.text;
        node.note = 'Writing';
      }
      if (event.type == 'rethink') {
        node.thinking = (node.thinking || '') + node.text;
        node.text = '';
      }
      if (event.type == 'thinking') node.thinking = (node.thinking || '') + event.text;
      if (event.type == 'status') {
        node.note = event.text;
        // Text after a search is a new paragraph.
        if (node.text && !node.text.endsWith('\n\n')) node.text += '\n\n';
      }
    }
  };
  api.receive('chat-event', (nodeId, events) => {
    const found = running.get(nodeId);
    if (!found) return;
    write(found.node, events);
    ui.refresh(found.node);
  });

  const running = new Map();

  const performAction = action =>
    new Promise(resolve => {
      let timer;
      const receive = (id, result) => {
        if (id != action.id) return;
        clearTimeout(timer);
        emitter.off('browser-action-result', receive);
        resolve(result);
      };
      emitter.on('browser-action-result', receive);
      timer = setTimeout(() => {
        emitter.off('browser-action-result', receive);
        resolve({ ok: false, message: 'The page action timed out.' });
      }, 20000);
      emitter.emit('browser-action', action);
    });

  const run = async node => {
    const its = ui.chat;
    const parent = its.nodes[node.parent];
    const { chatModels, chatBase, chatSearch, chatResearch, chatHistory } = state.settings;
    const provider = its.provider || state.settings.provider;
    const model = its.model || chatModels[provider];
    Object.assign(node, {
      by: provider,
      model,
      status: 'writing',
      text: '',
      thinking: '',
      error: null,
      warning: null,
      compatibility: null,
      stop: null,
      note: 'Thinking',
      content: null
    });
    running.set(node.id, { node, chat: its });
    ui.draw();
    ui.drawComposer();

    let result;
    try {
      result = await api.invoke('chat-send', {
        id: node.id,
        messages: tree.messages(its, parent.id),
        search: chatSearch,
        research: chatResearch,
        history: chatHistory ? state.history().slice(0, 500) : [],
        query: parent.text,
        provider,
        model,
        base: chatBase,
        studio: node.studio || null
      });
    } catch (err) {
      result = { error: { code: 'app', message: err.message } };
    }
    running.delete(node.id);
    if (result.all) {
      Object.assign(node, { text: '', thinking: '' });
      write(node, result.all);
    }
    if (result.text !== undefined) node.text = result.text;
    if (result.provider) node.by = result.provider;
    if (result.model !== undefined) node.model = result.model;
    node.warning = result.warning || null;
    node.research = result.sources || [];
    node.actions = (result.actions || []).map((action, index) => ({
      ...action,
      id: `${node.id}-${index}`,
      tabId: parent.sourceTabId
    }));
    if (!node.actions.length && parent.sourceTabId) {
      const fallback = browserAction.parse(node.text);
      if (fallback) {
        node.actions.push({ ...fallback, id: `${node.id}-browser`, tabId: parent.sourceTabId });
        node.text =
          fallback.type == 'gmail-draft'
            ? 'Preparing the reply in the open Gmail thread.'
            : fallback.type == 'message-draft'
              ? 'Preparing the message in the open conversation.'
              : fallback.type == 'sheets-clear'
                ? `Cargo is ready to clear ${fallback.range} after you confirm.`
                : 'Preparing the requested change in the open page.';
      }
    }
    node.compatibility = result.compatibility || null;
    delete node.note;
    node.text = node.text.trim();
    if (!result.error && node.studio == 'image' && !/!\[[^\]]*\]\(https:\/\/[^\s)]+\)/i.test(node.text))
      node.warning = [
        node.warning,
        'The selected model did not return a usable image. Cargo kept the response instead of inventing one; choose a provider with image generation enabled and retry.'
      ]
        .filter(Boolean)
        .join(' ');

    if (result.error) Object.assign(node, { status: 'failed', error: result.error });
    else if (result.stopped) {
      // Keep what was written, so the thread can go on from there.
      Object.assign(node, {
        status: 'stopped',
        content: node.text ? [{ type: 'text', text: node.text }] : null
      });
    } else {
      Object.assign(node, { status: 'done', content: result.content, stop: result.stop });
      if (result.stop == 'refusal') node.content = null;
    }

    if (its == ui.chat) ui.save();
    else if (!store.incognito) api.invoke('chat-save', its).catch(() => {});
    if (its == ui.chat) {
      ui.draw();
      ui.drawComposer();
    }

    if (node.actions?.some(action => action.needsConfirmation)) {
      node.actionResult = 'This action changes sheet data. Review it and confirm before Cargo continues.';
      if (its == ui.chat) {
        ui.save();
        ui.refresh(node);
      } else if (!store.incognito) api.invoke('chat-save', its).catch(() => {});
    } else if (node.actions?.length && !result.error && !result.stopped) {
      const outcomes = [];
      for (const action of node.actions) {
        const outcome = await performAction(action);
        action.status = outcome.ok ? 'done' : 'failed';
        action.outcome = outcome.message;
        outcomes.push(outcome);
      }
      const combined = {
        ok: outcomes.every(outcome => outcome.ok),
        message: outcomes.map(outcome => outcome.message).join('\n')
      };
      node.actionResult = combined.message;
      if (its == ui.chat) {
        ui.save();
        ui.refresh(node);
      } else if (!store.incognito) api.invoke('chat-save', its).catch(() => {});
      await actionFinal(node, combined, its);
    }

    // Messages sent in the meantime were waiting for this answer.
    for (const other of Object.values(its.nodes)) {
      if (other.status == 'queued' && its.nodes[other.parent].parent == node.id && its == ui.chat) run(other);
    }
  };

  let sending = false;
  const submit = async (value = ui.input.value) => {
    const said = value.trim();
    const refreshPage = /\b(reply|draft|email|thread|conversation|message|whatsapp|linkedin)\b/i.test(said);
    const auto = ui.page(refreshPage);
    const known = ui.context(ui.above());
    const attached = auto ? ui.attached.filter(item => item.view != auto.view) : ui.attached;
    const list = [...known, ...(auto ? [auto] : []), ...attached];
    if (sending || (!said && !ui.attached.length)) {
      if (!said) stop();
      return;
    }
    sending = true;
    const its = ui.chat;
    const selectedSkills = skills.parseAll(said);
    const text = selectedSkills ? selectedSkills.rest : said;
    const action = actions.chatGPT(text);
    const artifact = studio.intent(text);
    const to = ui.target;
    ui.input.value = '';
    ui.attached = [];
    ui.drawComposer();

    try {
      for (const item of known.filter(item => item.github)) {
        try {
          const profile = await api.invoke('github-profile', item.github);
          item.text = profile.text;
        } catch (err) {
          item.text = `<github_profile note="Cargo could not load this public profile">${item.github}</github_profile>`;
          emitter.emit('toast', { text: `GitHub context: ${err.message.replace(/^.*?Error: /, '')}` });
        }
      }
      const content = await ui.blocks(list);
      if (its != ui.chat) return;
      if (auto?.refresh) {
        const escapedUrl = auto.url.replace(
          /[<>&"]/g,
          character => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[character]
        );
        const snapshot = content.find(
          block =>
            block.type == 'text' &&
            block.text.startsWith('<page title=') &&
            block.text.includes(`url="${escapedUrl}"`)
        );
        const previous = tree
          .path(its, ui.above())
          .reverse()
          .find(node => node.role == 'user' && (node.attachments || []).some(item => item.url == auto.url));
        if (snapshot && previous && Array.isArray(previous.content)) {
          let updated = false;
          previous.content = previous.content.map(block => {
            if (
              !updated &&
              block.type == 'text' &&
              block.text.startsWith('<page title=') &&
              block.text.includes(`url="${escapedUrl}"`)
            ) {
              updated = true;
              return snapshot;
            }
            return block;
          });
          const attachment = previous.attachments.find(item => item.url == auto.url);
          if (attachment) attachment.cut = auto.cut;
          if (updated) content.splice(content.indexOf(snapshot), 1);
        }
      }
      const prompt = selectedSkills
        ? `${selectedSkills.skills.map(skill => skill.prompt).join('\n\n')}${text ? `\n\n${text}` : ''}`
        : text;
      content.push({ type: 'text', text: prompt || 'What is this?' });
      if (its != ui.chat) return;

      let thread = null;
      let parent = null;
      if (to && to.anchor) {
        const made = tree.branch(ui.chat, id('t'), to.anchor, {
          start: to.parent,
          label: to.edit ? 'Asked differently' : ''
        });
        thread = made.id;
        parent = to.parent;
      } else {
        thread = to ? to.thread : null;
        parent = (tree.last(ui.chat, thread) || {}).id || null;
      }

      const question = tree.add(ui.chat, {
        id: id('m'),
        parent,
        thread,
        role: 'user',
        text,
        content,
        ...(known.length ? { context: Object.fromEntries(known.map(k => [k.kind, k.is])) } : {}),
        skill: selectedSkills ? selectedSkills.skills.map(skill => skill.name).join(' /') : null,
        skills: selectedSkills ? selectedSkills.skills.map(skill => skill.name) : [],
        studio: artifact,
        sourceTabId: (auto || ui.attached.find(a => a.view))?.view?.id || ui.beside()?.id || null,
        attachments: list.map(({ kind, title: name, url, cut }) => ({ kind, title: name, url, cut }))
      });
      if (!ui.chat.title)
        ui.chat.title = (
          text ||
          (selectedSkills && selectedSkills.skills.map(skill => `/${skill.name}`).join(' ')) ||
          (list[known.length] && list[known.length].title) ||
          'Chat'
        )
          .replace(/\s+/g, ' ')
          .slice(0, 60);
      const waiting = parent && ['writing', 'queued'].includes(ui.chat.nodes[parent].status);
      const answer = tree.add(ui.chat, {
        id: id('m'),
        parent: question.id,
        thread,
        role: 'assistant',
        text: '',
        content: null,
        studio: artifact,
        status: waiting ? 'queued' : 'writing'
      });
      if (action) {
        answer.text =
          action.kind == 'close'
            ? 'Closed the active ChatGPT tab.'
            : `Opened ChatGPT in a new tab with your question: “${action.question}”`;
        answer.content = [{ type: 'text', text: answer.text }];
        answer.status = 'done';
        answer.stop = 'end_turn';
        if (action.kind == 'close') emitter.emit('tabs-close-site', { host: 'chatgpt.com' });
        else emitter.emit('tabs-open', { url: action.url });
      }
      ui.target = thread ? { thread } : null;
      ui.save();
      if (waiting || action) ui.draw();
      else if (!action) run(answer);
      ui.drawComposer();
      const node = ui.messages.querySelector('.busy');
      if (thread && node) node.scrollIntoView({ block: 'nearest' });
      else ui.messages.scrollTop = ui.messages.scrollHeight;
    } finally {
      sending = false;
    }
  };

  const mine = () =>
    [...running.values()].filter(
      r => r.chat == ui.chat && r.node.thread == (ui.target ? ui.target.thread || null : null)
    );
  const stop = () => mine().forEach(r => api.send('chat-stop', r.node.id));

  const actionFinal = async (node, result, chat = ui.chat) => {
    const question = chat.nodes[node.parent];
    if (!question || node.finalizing) return;
    node.finalizing = true;
    node.actionResult = result.message;
    if (chat == ui.chat) {
      ui.save();
      ui.refresh(node);
    } else if (!store.incognito) api.invoke('chat-save', chat).catch(() => {});
    const { chatBase } = state.settings;
    try {
      const final = await api.invoke('chat-send', {
        id: `${node.id}-final`,
        messages: [
          { role: 'user', content: question.text },
          { role: 'assistant', content: node.text || 'Cargo proposed an approved browser action.' },
          {
            role: 'user',
            content: `<cargo_action_result status="${result.ok ? 'verified' : 'failed'}">${result.message}</cargo_action_result> Give a concise final status based only on this result. Do not propose or execute another action.`
          }
        ],
        search: false,
        research: false,
        history: [],
        query: question.text,
        provider: node.by || chat.provider || state.settings.provider,
        model:
          node.model || chat.model || state.settings.chatModels[chat.provider || state.settings.provider],
        base: chatBase,
        studio: null,
        allowActions: false
      });
      if (final.text) {
        node.text = final.text;
        node.content = [{ type: 'text', text: final.text }];
      }
      if (chat == ui.chat) {
        ui.save();
        ui.refresh(node);
      } else if (!store.incognito) api.invoke('chat-save', chat).catch(() => {});
    } catch (err) {
      node.actionResult = `${result.message} Final response unavailable: ${err.message}`;
      if (chat == ui.chat) {
        ui.save();
        ui.refresh(node);
      } else if (!store.incognito) api.invoke('chat-save', chat).catch(() => {});
    }
    node.finalizing = false;
    if (chat == ui.chat) ui.save();
    else if (!store.incognito) api.invoke('chat-save', chat).catch(() => {});
  };

  Object.assign(ui, { running, run, submit, mine, actionFinal });
};
