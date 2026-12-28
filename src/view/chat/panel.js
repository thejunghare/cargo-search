// Where chat is: beside the page, or in a tab of its own. There is one
// conversation on screen, and it moves between the two.
const html = require('xou');
const icon = require('../icons');
const store = require('../utils/store');
const tree = require('./tree');

const api = window.electronAPI;
const id = prefix => prefix + crypto.randomUUID().slice(0, 13);

module.exports = (emitter, state, ui) => {
  ui.chat = tree.create(id('c'));
  ui.target = null; // where the next message goes: null is the main line
  ui.attached = []; // { kind: 'tab' | 'file' | 'quote', title, url, view, file, text }
  ui.dismissed = null; // address of a page you removed from the message
  ui.listing = false; // or 'chats' or 'todos'
  const live = new Map(); // answers being written: node id -> element

  const messages = html`<div class="messages" role="log"></div>`;
  const chips = html`<div class="attachments"></div>`;
  const where = html`<div class="where"></div>`;
  const picker = html`<div class="picker" hidden="hidden"></div>`;
  const input = html`<textarea rows="1" placeholder="Ask" aria-label="Message"></textarea>`;
  const sendButton = html`<button class="send" onclick=${() => ui.submit()}></button>`;
  const title = html`<button class="chat-title" title="All chats" onclick=${() => ui.toggleList()}><span></span>${icon('chevron')}</button>`;
  const modelButton = html`<button class="chat-model" title="Choose provider and model"><span></span>${icon('chevron')}</button>`;
  const provider = html`<select class="field" aria-label="Chat provider">${Object.entries(require('../../utils/providers').providers).map(([id, about]) => html`<option value="${id}">${about.name}</option>`)}</select>`;
  const model = html`<select class="field" aria-label="Chat model"><option value="">Choose a model</option></select>`;
  const modelPicker = html`<div class="model-picker" hidden="hidden"><label>Provider${provider}</label><label>Model${model}</label></div>`;
  const expand = html`<button class="tool" onclick=${() => emitter.emit('chat-tab')}></button>`;
  const element = html`<aside id="chat" aria-label="Chat">
    <div class="grip"></div>
    <header>${title}${modelButton}
      <button class="tool" title="To-dos" onclick=${() => ui.toggleTodos()}>${icon('todo')}</button>
      <button class="tool" title="New chat" onclick=${() => emitter.emit('chat-new')}>${icon('plus')}</button>
      ${expand}
      <button class="tool" title="Close chat" onclick=${() => toggle(false)}>${icon('close')}</button>
    </header>
    ${modelPicker}
    ${messages}
    <div class="composer">${picker}${where}${chips}${input}
      <div class="composer-tools">
        <button class="tool" title="Attach tabs (@)" onclick=${() => {
          input.focus();
          ui.insert('@');
        }}><b>@</b></button>
        <button class="tool" title="Attach files" onclick=${() => ui.pickFiles()}>${icon('clip')}</button>
        <button class="tool" title="Skills (/)" onclick=${() => {
          input.focus();
          if (!input.value) ui.insert('/');
        }}>${icon('slash')}</button>
        <span class="space"></span>${sendButton}
      </div>
    </div>
  </aside>`;
  state.frame.appendChild(element);

  let loaded = '';
  const toggleModelPicker = (open = modelPicker.hidden) => {
    modelPicker.hidden = !open;
    if (open) provider.focus();
  };
  const configure = () => {
    const chat = ui.chat;
    const selectedProvider = chat.provider || state.settings.provider;
    const selectedModel = chat.model || state.settings.chatModels[selectedProvider] || '';
    provider.value = selectedProvider;
    modelButton.firstChild.textContent = `${require('../../utils/providers').providers[selectedProvider].name}${selectedModel ? ` · ${selectedModel}` : ''}`;
    const key = `${selectedProvider}\n${state.settings.chatBase}\n${selectedModel}`;
    if (key == loaded) return;
    loaded = key;
    model.replaceChildren(
      html`<option value="">Choose a model</option>`,
      selectedModel ? html`<option value="${selectedModel}">${selectedModel}</option>` : ''
    );
    model.value = selectedModel;
    api
      .invoke('chat-models', selectedProvider, state.settings.chatBase)
      .then(list => {
        if (loaded != key) return;
        model.replaceChildren(
          html`<option value="">Choose a model</option>`,
          ...list.map(item => html`<option value="${item.id}">${item.id}</option>`)
        );
        model.value = selectedModel;
      })
      .catch(() => {});
  };
  provider.addEventListener('change', () => {
    ui.chat.provider = provider.value;
    ui.chat.model = state.settings.chatModels[provider.value] || '';
    loaded = '';
    ui.save();
    configure();
  });
  model.addEventListener('change', () => {
    if (!model.value) return;
    ui.chat.model = model.value;
    ui.save();
    configure();
    toggleModelPicker(false);
  });
  modelButton.addEventListener('click', () => toggleModelPicker());
  element.addEventListener('focusout', () => {
    setTimeout(() => {
      if (!element.contains(document.activeElement)) toggleModelPicker(false);
    }, 0);
  });

  /*
    Opening and closing
  */
  const has = name => state.frame.classList.contains(name);
  const inTab = () => has('chat-tab');
  const isOpen = () => has('chatting') || inTab();
  const leave = () => {
    const view = state.visible().find(v => v.page == 'chat');
    if (view.id != state.active) emitter.emit('webview-change', view.id);
    emitter.emit('page-leave');
  };
  const toggle = (open = !isOpen()) => {
    if (inTab()) return open ? input.focus() : leave();
    state.frame.classList.toggle('chatting', open);
    if (open) {
      ui.draw();
      ui.drawComposer();
      input.focus();
    } else emitter.emit('webview-set-focus');
  };
  emitter.on('chat-toggle', () => toggle());
  emitter.on('chat-open', () => toggle(true));
  emitter.on('chat-focus', () => {
    if (!isOpen()) toggle(true);
    else if (document.activeElement == input) emitter.emit('webview-set-focus');
    else input.focus();
  });
  element.addEventListener('keydown', ev => {
    if (ev.key == 'Escape' && !ev.defaultPrevented && !inTab()) toggle(false);
  });

  // Moves the conversation to the tab on screen, or back beside the page.
  const place = () => {
    const view = state.visible().find(v => v.page == 'chat');
    const home = view ? view.element.querySelector('.chat-page') : state.frame;
    if (element.parentNode == home) return;
    const top = messages.scrollTop;
    home.appendChild(element);
    state.frame.classList.toggle('chat-tab', Boolean(view));
    expand.replaceChildren(icon(view ? 'right' : 'expand'));
    expand.title = view ? 'Chat beside the page' : 'Chat in a full tab';
    ui.draw();
    ui.drawComposer();
    messages.scrollTop = top;
  };
  expand.title = 'Chat in a full tab';
  expand.appendChild(icon('expand'));
  emitter.on('view-changed', place);
  emitter.on('render', place);
  emitter.on('chat-write', () => {
    place();
    input.focus();
  });
  emitter.on('chat-tab', () => {
    if (inTab()) {
      leave();
      return toggle(true);
    }
    state.frame.classList.remove('chatting');
    emitter.emit('page-open', { page: 'chat' });
  });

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
    window.addEventListener(
      'mouseup',
      () => {
        state.frame.classList.remove('dragging');
        window.removeEventListener('mousemove', move);
      },
      { once: true }
    );
  });

  Object.assign(ui, {
    live,
    messages,
    chips,
    where,
    picker,
    input,
    sendButton,
    title,
    provider,
    model,
    modelButton,
    modelPicker,
    configure,
    element,
    isOpen,
    toggle
  });
};
Object.assign(module.exports, { api, id });
