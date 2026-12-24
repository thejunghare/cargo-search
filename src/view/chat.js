const html = require('xou');
const icon = require('./icons');
const skills = require('./skills');
const store = require('./utils/store');
const tree = require('./chat/tree');
const markdown = require('./chat/markdown');
const { host } = require('../utils/address');
const { providers } = require('../utils/providers');

const api = window.electronAPI;
const LIMIT = 100000; // characters of a page that are sent
const id = prefix => prefix + crypto.randomUUID().slice(0, 13);

module.exports = (emitter, state) => {
  let chat = tree.create(id('c'));
  let target = null; // where the next message goes: null is the main line
  let attached = []; // { kind: 'tab' | 'file' | 'quote', title, url, view, file, text }
  let dismissed = null; // address of a page you removed from the message
  let listing = false;
  const live = new Map(); // answers being written: node id -> element

  const messages = html`<div class="messages" role="log"></div>`;
  const chips = html`<div class="attachments"></div>`;
  const where = html`<div class="where"></div>`;
  const picker = html`<div class="picker" hidden="hidden"></div>`;
  const input = html`<textarea rows="1" placeholder="Ask" aria-label="Message"></textarea>`;
  const sendButton = html`<button class="send" onclick=${() => submit()}></button>`;
  const title = html`<button class="chat-title" title="All chats" onclick=${() => toggleList()}><span></span>${icon('chevron')}</button>`;
  const element = html`<aside id="chat" aria-label="Chat">
    <div class="grip"></div>
    <header>${title}
      <button class="tool" title="New chat" onclick=${() => emitter.emit('chat-new')}>${icon('plus')}</button>
      <button class="tool" title="Close chat" onclick=${() => toggle(false)}>${icon('close')}</button>
    </header>
    ${messages}
    <div class="composer">${picker}${where}${chips}${input}
      <div class="composer-tools">
        <button class="tool" title="Attach tabs (@)" onclick=${() => { input.focus(); insert('@'); }}><b>@</b></button>
        <button class="tool" title="Attach files" onclick=${() => pickFiles()}>${icon('clip')}</button>
        <button class="tool" title="Skills (/)" onclick=${() => { input.focus(); if (!input.value) insert('/'); }}>${icon('slash')}</button>
        <span class="space"></span>${sendButton}
      </div>
    </div>
  </aside>`;
  state.frame.appendChild(element);

  /*
    Opening and closing
  */
  const isOpen = () => state.frame.classList.contains('chatting');
  const toggle = (open = !isOpen()) => {
    state.frame.classList.toggle('chatting', open);
    if (open) { draw(); drawComposer(); input.focus(); } else emitter.emit('webview-set-focus');
  };
  emitter.on('chat-toggle', () => toggle());
  emitter.on('chat-open', () => toggle(true));
  emitter.on('chat-focus', () => {
    if (!isOpen()) toggle(true);
    else if (document.activeElement == input) emitter.emit('webview-set-focus');
    else input.focus();
  });
  element.addEventListener('keydown', ev => { if (ev.key == 'Escape' && !ev.defaultPrevented) toggle(false); });

  const width = store.get('chat-width', 400);
  state.frame.style.setProperty('--chat', `${width}px`);
  element.querySelector('.grip').addEventListener('mousedown', ev => {
    ev.preventDefault();
    state.frame.classList.add('dragging');
    const move = e => {
      const size = Math.round(Math.max(320, Math.min(innerWidth * 0.6, innerWidth - e.clientX - 8)));
      state.frame.style.setProperty('--chat', `${size}px`);
      store.set('chat-width', size);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', () => {
      state.frame.classList.remove('dragging');
      window.removeEventListener('mousemove', move);
    }, { once: true });
  });

  /*
    Messages, drawn as threads
  */
  const save = () => {
    if (!store.incognito && chat.order.length) api.invoke('chat-save', chat).catch(err => console.error('Could not save chat:', err.message));
  };

  const who = node => providers[node.by || 'claude'].name;

  const near = () => messages.scrollHeight - messages.scrollTop - messages.clientHeight < 80;
  const openLink = (url, ev) => emitter.emit('tabs-open', { url, background: Boolean(ev && (ev.metaKey || ev.ctrlKey)), split: Boolean(ev && ev.altKey) });
  const copy = text => api.send('copy', text);

  const sources = node => {
    const found = new Map();
    for (const block of node.content || []) {
      for (const c of (block.type == 'text' && block.citations) || []) if (c.url && !found.has(c.url)) found.set(c.url, c.title || host(c.url));
    }
    return [...found];
  };

  const body = node => {
    const box = html`<div class="body"></div>`;
    if (node.role == 'user') {
      if (node.attachments && node.attachments.length) {
        box.appendChild(html`<div class="attachments">${node.attachments.map(a => html`<span class="chip" title="${a.url || a.title}">${icon(a.kind == 'tab' ? 'globe' : a.kind == 'quote' ? 'reply' : 'clip')}<span>${a.title}${a.cut ? ' (start only)' : ''}</span></span>`)}</div>`);
      }
      const p = html`<p class="said"></p>`;
      if (node.skill) p.appendChild(html`<span class="skill">/${node.skill}</span>`);
      p.append(node.text);
      if (node.text || node.skill) box.appendChild(p);
      return box;
    }
    if (node.thinking) {
      const details = html`<details class="thinking"><summary>Thought process</summary></details>`;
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
    const links = sources(node);
    if (links.length) box.appendChild(html`<div class="sources">${links.map(([url, name], i) => html`<button title="${url}" onclick=${ev => openLink(url, ev)}><b>${i + 1}</b>${name}</button>`)}</div>`);
    if (node.status == 'writing' || node.status == 'queued') box.appendChild(html`<div class="working">${node.status == 'queued' ? 'Waiting for the answer above' : node.note || 'Thinking'}</div>`);
    if (node.status == 'stopped') box.appendChild(html`<div class="notice">Stopped</div>`);
    if (node.stop == 'refusal') box.appendChild(html`<div class="notice">${who(node)} declined to answer this.</div>`);
    if (node.stop == 'max_tokens') box.appendChild(html`<div class="notice">The answer reached its maximum length.</div>`);
    if (node.error) box.appendChild(problem(node));
    return box;
  };

  const problem = node => {
    const box = html`<div class="problem"><p>${node.error.message}</p></div>`;
    const provider = node.by || 'claude';
    const { keys, custom } = providers[provider];
    if (node.error.code == 'auth') {
      const key = html`<input type="password" class="field" placeholder="${who(node)} API key" aria-label="${who(node)} API key" autocomplete="off">`;
      const add = async ev => {
        ev.preventDefault();
        if (!key.value.trim()) return;
        try {
          await api.invoke('chat-key', provider, key.value);
          run(node);
        } catch (err) {
          emitter.emit('toast', { text: err.message.replace(/^.*Error: /, '') });
        }
      };
      key.addEventListener('keydown', ev => { if (ev.key == 'Enter') add(ev); });
      box.append(html`<div class="key">${key}<button class="btn primary" onclick=${add}>Save</button></div>`,
        custom ? '' : html`<p class="hint">Create one at <a href="#" onclick=${ev => { ev.preventDefault(); openLink(keys); }}>${host(keys)}</a>. It is encrypted on this computer and only ever sent to ${provider == 'claude' ? 'Anthropic' : who(node)}.</p>`);
    }
    if (node.error.code == 'auth' || node.error.code == 'setup') box.appendChild(html`<button class="btn" onclick=${() => emitter.emit('settings-toggle', 'chat')}>Open Settings</button>`);
    box.appendChild(html`<button class="btn" onclick=${() => run(node)}>Try again</button>`);
    return box;
  };

  const message = node => {
    const busy = node.status == 'writing' || node.status == 'queued';
    const actions = html`<div class="message-actions">
      <button onclick=${() => reply(node)} title="Start a thread from here">${icon('reply')}Reply</button>
      ${node.role == 'user' ? html`<button onclick=${() => reask(node)} title="Ask this differently, in a new thread">${icon('edit')}Edit</button>` : ''}
      ${node.text ? html`<button onclick=${() => { copy(node.text); emitter.emit('toast', { text: 'Copied' }); }}>${icon('copy')}Copy</button>` : ''}
    </div>`;
    const content = html`<div class="content">${body(node)}</div>`;
    if (!busy) content.appendChild(actions);
    const root = html`<article class="message ${node.role} ${busy ? 'busy' : ''}"><span class="stop" role="img" aria-label="${node.role == 'user' ? 'You' : who(node)}" title="${node.role == 'user' ? 'You' : who(node)}"></span>${content}</article>`;
    if (node.status == 'writing') live.set(node.id, content);
    return root;
  };

  const preview = thread => {
    const first = chat.nodes[tree.inThread(chat, thread.id)[0]];
    return first ? (first.skill ? `/${first.skill} ` : '') + first.text : '';
  };

  // One line of messages. Every message can carry side threads, which hang off
  // its connecting line and can carry threads of their own.
  const line = thread => {
    const ids = tree.inThread(chat, thread);
    return ids.map((nodeId, i) => {
      const node = chat.nodes[nodeId];
      const threads = tree.threadsAt(chat, nodeId).filter(t => tree.inThread(chat, t.id).length);
      const root = html`<div class="node ${threads.length || i < ids.length - 1 ? 'linked' : ''} ${i < ids.length - 1 ? 'more' : ''}">${message(node)}</div>`;
      if (threads.length) root.appendChild(html`<div class="threads">${threads.map(side)}</div>`);
      return root;
    });
  };

  const side = thread => {
    const total = tree.count(chat, thread.id);
    const depth = tree.depth(chat, thread.id);
    const here = target && target.thread == thread.id;
    const root = html`<section class="thread d${(depth - 1) % 5} ${depth > 2 ? 'deep' : ''} ${here ? 'here' : ''} ${thread.collapsed ? 'collapsed' : ''}">
      <button class="fold" aria-expanded="${thread.collapsed ? 'false' : 'true'}" onclick=${() => { thread.collapsed = !thread.collapsed; save(); draw(); }}>
        ${icon('chevron')}<b>${thread.label || 'Thread'}</b><span>${thread.collapsed ? preview(thread) : ''}</span><i>${total}</i>
      </button>
    </section>`;
    if (!thread.collapsed) {
      root.append(...line(thread.id));
      root.appendChild(html`<button class="continue" onclick=${() => aim({ thread: thread.id })}>${icon('reply')}Reply in thread</button>`);
    }
    return root;
  };

  const draw = () => {
    if (!isOpen()) return;
    const stick = near();
    const top = messages.scrollTop;
    live.clear();
    title.firstChild.textContent = listing ? 'All chats' : chat.title || 'New chat';
    if (listing) return;
    if (!chat.order.length) {
      messages.replaceChildren(html`<div class="chat-empty"><h2>Ask about this page</h2>
        <p>Type @ to add other tabs. Reply to any message to branch off onto a line of its own.</p></div>`);
      return;
    }
    messages.replaceChildren(...line(null));
    messages.scrollTop = stick ? messages.scrollHeight : top;
  };

  // While an answer is written only that answer is redrawn, once per frame.
  const stale = new Set();
  const refresh = node => {
    if (!stale.size) requestAnimationFrame(() => {
      const stick = near();
      for (const n of stale) {
        const content = live.get(n.id);
        if (content && content.isConnected) {
          const open = content.querySelector('.thinking');
          const next = body(n);
          if (open && open.open && next.querySelector('.thinking')) next.querySelector('.thinking').open = true;
          content.replaceChildren(next);
        }
      }
      stale.clear();
      if (stick) messages.scrollTop = messages.scrollHeight;
    });
    stale.add(node);
  };

  /*
    Sending
  */
  api.receive('chat-event', (nodeId, events) => {
    const found = running.get(nodeId);
    if (!found) return;
    const { node } = found;
    for (const event of events) {
      if (event.type == 'text') { node.text += event.text; node.note = 'Writing'; }
      if (event.type == 'thinking') node.thinking = (node.thinking || '') + event.text;
      if (event.type == 'status') {
        node.note = event.text;
        // Text after a search is a new paragraph.
        if (node.text && !node.text.endsWith('\n\n')) node.text += '\n\n';
      }
    }
    refresh(node);
  });

  const running = new Map();

  const run = async node => {
    const its = chat;
    const parent = its.nodes[node.parent];
    const { provider, chatModels, chatBase, chatSearch } = state.settings;
    Object.assign(node, { by: provider, status: 'writing', text: '', thinking: '', error: null, stop: null, note: 'Thinking', content: null });
    running.set(node.id, { node, chat: its });
    draw();
    drawComposer();

    let result;
    try {
      result = await api.invoke('chat-send', { id: node.id, messages: tree.messages(its, parent.id), search: chatSearch, provider, model: chatModels[provider], base: chatBase });
    } catch (err) {
      result = { error: { code: 'app', message: err.message } };
    }
    running.delete(node.id);
    delete node.note;
    node.text = node.text.trim();

    if (result.error) Object.assign(node, { status: 'failed', error: result.error });
    else if (result.stopped) {
      // Keep what was written, so the thread can go on from there.
      Object.assign(node, { status: 'stopped', content: node.text ? [{ type: 'text', text: node.text }] : null });
    } else {
      Object.assign(node, { status: 'done', content: result.content, stop: result.stop });
      if (result.stop == 'refusal') node.content = null;
    }

    if (its == chat) save();
    else if (!store.incognito) api.invoke('chat-save', its).catch(() => {});
    if (its == chat) { draw(); drawComposer(); }

    // Messages sent in the meantime were waiting for this answer.
    for (const other of Object.values(its.nodes)) {
      if (other.status == 'queued' && its.nodes[other.parent].parent == node.id && its == chat) run(other);
    }
  };

  const extract = async view => {
    state.wake(view);
    for (let i = 0; i < 100; i++) {
      try {
        if (!view.webview.isLoading() || i > 40) {
          const text = await view.webview.executeJavaScript('document.body ? document.body.innerText : ""');
          return text.trim();
        }
      } catch (err) { /* not ready yet */ }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return '';
  };

  const safe = text => String(text).replace(/[<>"&]/g, c => ({ '<': '&lt;', '>': '&gt;', '"': '&quot;', '&': '&amp;' }[c]));

  // Turns attachments into what Claude reads. The text of a page is taken once,
  // when you send, and stays part of that message.
  const blocks = async list => {
    const out = [];
    for (const a of list) {
      if (a.kind == 'tab') {
        const text = await extract(a.view);
        a.cut = text.length > LIMIT;
        out.push({ type: 'text', text: `<page title="${safe(a.title)}" url="${safe(a.url)}"${a.cut ? ' note="cut short, only the start is included"' : ''}>\n${text.slice(0, LIMIT) || '(this page has no readable text)'}\n</page>` });
      } else if (a.kind == 'quote') {
        out.push({ type: 'text', text: `<selection from="${safe(a.url)}">\n${a.text}\n</selection>` });
      } else if (a.file.type == 'text/plain') {
        out.push({ type: 'document', source: { type: 'text', media_type: 'text/plain', data: a.file.data }, title: a.title });
      } else {
        const source = { type: 'base64', media_type: a.file.type, data: a.file.data };
        out.push(a.file.type == 'application/pdf' ? { type: 'document', source, title: a.title } : { type: 'image', source });
      }
    }
    return out;
  };

  const page = () => {
    const view = state.current();
    if (!state.settings.chatPage || store.incognito || !view || !view.webview || view.page || view.url == dismissed) return null;
    if (attached.some(a => a.view == view)) return null;
    // Once per branch is enough.
    const from = target && target.parent !== undefined ? target.parent : (tree.last(chat, target ? target.thread : null) || {}).id;
    if (from && tree.path(chat, from).some(n => (n.attachments || []).some(a => a.url == view.url))) return null;
    return { kind: 'tab', title: view.title, url: view.url, view, auto: true };
  };

  let sending = false;
  const submit = async (value = input.value) => {
    const said = value.trim();
    const auto = page();
    const list = auto ? [auto, ...attached] : attached;
    if (sending || (!said && !attached.length)) {
      if (!said) stop();
      return;
    }
    sending = true;
    const its = chat;
    const skill = skills.parse(said);
    const text = skill ? skill.rest : said;
    const to = target;
    input.value = '';
    attached = [];
    drawComposer();

    try {
      const content = await blocks(list);
      const prompt = skill ? `${skill.skill.prompt}${text ? `\n\n${text}` : ''}` : text;
      content.push({ type: 'text', text: prompt || 'What is this?' });
      if (its != chat) return;

      let thread = null;
      let parent = null;
      if (to && to.anchor) {
        const made = tree.branch(chat, id('t'), to.anchor, { start: to.parent, label: to.edit ? 'Asked differently' : '' });
        thread = made.id;
        parent = to.parent;
      } else {
        thread = to ? to.thread : null;
        parent = (tree.last(chat, thread) || {}).id || null;
      }

      const question = tree.add(chat, {
        id: id('m'), parent, thread, role: 'user', text, content,
        skill: skill ? skill.skill.name : null,
        attachments: list.map(({ kind, title: name, url, cut }) => ({ kind, title: name, url, cut }))
      });
      if (!chat.title) chat.title = (text || (skill && `/${skill.skill.name}`) || (list[0] && list[0].title) || 'Chat').replace(/\s+/g, ' ').slice(0, 60);
      const waiting = parent && ['writing', 'queued'].includes(chat.nodes[parent].status);
      const answer = tree.add(chat, { id: id('m'), parent: question.id, thread, role: 'assistant', text: '', content: null, status: waiting ? 'queued' : 'writing' });
      target = thread ? { thread } : null;
      save();
      if (waiting) draw();
      else run(answer);
      drawComposer();
      const node = messages.querySelector('.busy');
      if (thread && node) node.scrollIntoView({ block: 'nearest' });
      else messages.scrollTop = messages.scrollHeight;
    } finally {
      sending = false;
    }
  };

  const mine = () => [...running.values()].filter(r => r.chat == chat && r.node.thread == (target ? target.thread || null : null));
  const stop = () => mine().forEach(r => api.send('chat-stop', r.node.id));

  /*
    Composer
  */
  const aim = to => { target = to; draw(); drawComposer(); input.focus(); };
  const reply = node => aim({ anchor: node.id, parent: node.id });
  const reask = node => {
    aim({ anchor: node.id, parent: node.parent, edit: true });
    input.value = (node.skill ? `/${node.skill} ` : '') + node.text;
    grow();
  };

  const chip = (a, remove) => html`<span class="chip ${a.auto ? 'auto' : ''}" title="${a.url || a.title}">${a.view ? state.favicon(a.view) : icon(a.kind == 'quote' ? 'reply' : 'clip')}<span>${a.title}</span><button title="Remove" onclick=${remove}>${icon('close')}</button></span>`;

  const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(180, input.scrollHeight)}px`; };

  const drawComposer = () => {
    if (!isOpen()) return;
    const auto = page();
    chips.replaceChildren(
      ...(auto ? [chip(auto, () => { dismissed = auto.url; drawComposer(); })] : []),
      ...attached.map(a => chip(a, () => { attached = attached.filter(x => x != a); drawComposer(); }))
    );
    where.replaceChildren();
    if (target) {
      const about = target.anchor ? chat.nodes[target.anchor].text : preview(chat.threads[target.thread]);
      where.appendChild(html`<div>${icon('reply')}<span>${target.edit ? 'Asking differently: ' : 'In thread: '}${about.slice(0, 80)}</span><button title="Back to the main conversation" onclick=${() => aim(null)}>${icon('close')}</button></div>`);
    }
    const busy = mine().length && !input.value.trim();
    sendButton.replaceChildren(icon(busy ? 'stop' : 'send'));
    sendButton.title = busy ? 'Stop' : 'Send';
    sendButton.classList.toggle('stop', Boolean(busy));
    sendButton.disabled = !busy && !input.value.trim() && !attached.length;
    grow();
  };

  const insert = text => {
    input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
    input.dispatchEvent(new Event('input'));
  };

  let options = [];
  let at = 0;
  const attachView = view => { if (!attached.some(a => a.view == view)) attached.push({ kind: 'tab', title: view.title, url: view.url, view }); };

  const pick = () => {
    const before = input.value.slice(0, input.selectionStart);
    const mention = /(?:^|\s)@([^\s@]*)$/.exec(before);
    const slash = /^\/([\w-]*)$/.exec(before);
    options = [];
    if (mention) {
      const q = mention[1].toLowerCase();
      const clear = () => {
        const start = input.selectionStart - mention[1].length - 1;
        input.setRangeText('', start, input.selectionStart, 'end');
      };
      const has = text => text.toLowerCase().includes(q);
      options = [
        ...state.groups.filter(g => has(g.name) && state.views.some(v => v.group == g.id && v.profile == state.profile)).map(g => ({ node: html`<i class="swatch ${g.color}"></i>`, title: g.name, note: 'Group', run: () => { clear(); state.views.filter(v => v.group == g.id && !v.page).forEach(attachView); } })),
        ...state.shown().filter(v => !v.page && (has(v.title) || has(v.url))).map(v => ({ node: state.favicon(v), title: v.title, note: host(v.url), run: () => { clear(); attachView(v); } }))
      ].slice(0, 7);
    } else if (slash) {
      options = skills.all().filter(s => s.name.startsWith(slash[1].toLowerCase())).slice(0, 7).map(s => ({ node: icon('slash'), title: `/${s.name}`, note: s.about || '', run: () => { input.value = `/${s.name} `; } }));
    }
    at = 0;
    drawPicker();
  };
  const drawPicker = () => {
    picker.hidden = !options.length;
    picker.replaceChildren(...options.map((o, i) => html`<button class="${i == at ? 'on' : ''}" onclick=${() => choose(i)}>${o.node}<span class="title">${o.title}</span><span class="note">${o.note}</span></button>`));
  };
  const choose = i => { options[i].run(); options = []; drawPicker(); drawComposer(); input.focus(); };

  input.addEventListener('input', () => { pick(); drawComposer(); });
  input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement != input) { options = []; drawPicker(); } }, 150));
  input.addEventListener('keydown', ev => {
    if (options.length) {
      if (ev.key == 'ArrowDown' || ev.key == 'ArrowUp') { ev.preventDefault(); at = (at + (ev.key == 'ArrowDown' ? 1 : -1) + options.length) % options.length; return drawPicker(); }
      if (ev.key == 'Enter' || ev.key == 'Tab') { ev.preventDefault(); return choose(at); }
      if (ev.key == 'Escape') { ev.preventDefault(); options = []; return drawPicker(); }
    }
    if (ev.key == 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); if (input.value.trim() || attached.length) submit(); }
    if (ev.key == 'Escape' && target) { ev.preventDefault(); aim(null); }
  });

  const addFiles = files => {
    for (const file of files) {
      if (file.error) emitter.emit('toast', { text: file.error });
      else attached.push({ kind: 'file', title: file.name, file });
    }
    drawComposer();
    input.focus();
  };
  const pickFiles = async () => addFiles(await api.invoke('pick-files'));

  /*
    All chats
  */
  const toggleList = async () => {
    listing = !listing;
    element.classList.toggle('listing', listing);
    if (!listing) return draw();
    draw();
    const search = html`<input type="text" class="field" placeholder="Search chats" aria-label="Search chats">`;
    const list = html`<div class="chat-list"></div>`;
    const fill = async () => {
      const chats = await api.invoke('chat-list', search.value.trim());
      list.replaceChildren(...chats.map(c => html`<div class="row ${c.id == chat.id ? 'on' : ''}"><button class="main" onclick=${() => openChat(c.id)}>
        <span class="title">${c.title}</span><span class="url">${c.count} messages, ${new Date(c.updated).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span></button>
        <button class="tool" title="Delete chat" onclick=${async () => {
          const old = await api.invoke('chat-load', c.id);
          await api.invoke('chat-remove', c.id);
          if (chat.id == c.id) { stopAll(); reset(); }
          fill();
          emitter.emit('toast', { text: 'Chat deleted', action: 'Undo', run: async () => { await api.invoke('chat-save', old); if (listing) fill(); } });
        }}>${icon('trash')}</button></div>`));
      if (!chats.length) list.appendChild(html`<p class="empty">${search.value ? 'Nothing found' : 'Your chats appear here'}</p>`);
    };
    search.addEventListener('input', fill);
    messages.replaceChildren(search, list);
    search.focus();
    fill();
  };
  const stopAll = () => running.forEach((r, nodeId) => { if (r.chat == chat) api.send('chat-stop', nodeId); });
  const show = () => { listing = false; element.classList.remove('listing'); target = null; draw(); drawComposer(); };
  const reset = () => { chat = tree.create(id('c')); target = null; attached = []; dismissed = null; };
  const openChat = async chatId => {
    const busy = [...running.values()].find(r => r.chat.id == chatId);
    if (chat.id != chatId) {
      chat = busy ? busy.chat : await api.invoke('chat-load', chatId);
      if (!busy) for (const n of Object.values(chat.nodes)) if (n.status == 'writing' || n.status == 'queued') n.status = 'stopped';
    }
    show();
    messages.scrollTop = messages.scrollHeight;
  };

  emitter.on('chat-new', () => { reset(); if (!isOpen()) toggle(true); show(); input.focus(); });
  emitter.on('chat-ask', text => {
    const view = state.current();
    toggle(true);
    if (listing) show();
    dismissed = null;
    if (text) attached.push({ kind: 'quote', title: `“${text.slice(0, 40)}${text.length > 40 ? '…' : ''}”`, url: view ? view.url : '', text });
    drawComposer();
    input.focus();
  });
  emitter.on('chat-ask-text', text => { toggle(true); reset(); show(); submit(text); });
  emitter.on('chat-draft', text => { toggle(true); if (listing) show(); input.value = text; drawComposer(); input.focus(); });
  emitter.on('chat-attach-group', groupId => {
    toggle(true);
    if (listing) show();
    state.views.filter(v => v.group == groupId && !v.page).forEach(attachView);
    drawComposer();
    input.focus();
  });

  let shownUrl = null;
  emitter.on('render', () => {
    const view = state.current();
    const now = view && !view.page ? `${view.id} ${view.url} ${view.title}` : null;
    if (now != shownUrl) { shownUrl = now; drawComposer(); }
  });
};
