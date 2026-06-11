const html = require('xou');
const vkey = require('vkey');
const betterUrl = require('./utils/betterURL');

const icons = {
  back: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>',
  forward: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg>',
  reload: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>',
  home: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>',
  newTab: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>',
  history: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>'
};

const btnClass = 'bg-transparent border-none cursor-pointer text-gray-500 dark:text-gray-400 p-2 rounded-lg flex items-center justify-center transition-all duration-200 hover:bg-black/5 dark:hover:bg-white/10 hover:text-black dark:hover:text-white hover:-translate-y-px active:translate-y-0';

module.exports = (emitter, state) => {
  const tooltips = {
    back: 'Go Back',
    forward: 'Go Forward',
    reload: 'Reload Page',
    home: 'Go Home',
    newTab: 'New Tab',
    history: 'View History'
  };

  const btn = (iconName, action) => {
    const div = document.createElement('div');
    div.innerHTML = icons[iconName];
    const svg = div.firstChild;

    return html`<button class="${btnClass}" onclick=${action} title="${tooltips[iconName] || iconName}">
      ${svg}
    </button>`;
  };

  const element = html`<div>
    <div id="titlebar" class="w-full z-[9999] relative select-none">
      <div class="bar flex items-center justify-between pl-20  bg-white/95 dark:bg-gray-900/95 backdrop-blur-xl border-b border-black/5 dark:border-white/5 shadow-sm border-red-500">
        <div class="controls flex items-center gap-3 select-none">
          ${btn('back', () => emitter.emit('webview-back'))}
          ${btn('forward', () => emitter.emit('webview-forward'))}
          ${btn('reload', () => emitter.emit('webview-reload'))}
          ${btn('home', () => emitter.emit('webview-home'))}
        </div>

        <div class="flex-1 text-center mx-6">
          <input type="text" class="urlbar text-center bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 px-5   w-full max-w-[600px] border border-transparent rounded-xl outline-none text-sm  transition-all duration-200 ease-[cubic-bezier(0.4,0,0.2,1)] select-auto shadow-inner hover:bg-gray-200 dark:hover:bg-gray-700 focus:bg-white dark:focus:bg-gray-900 focus:border-blue-600 dark:focus:border-blue-400 focus:shadow-[0_2px_8px_rgba(26,115,232,0.15)] dark:focus:shadow-[0_2px_8px_rgba(66,133,244,0.3)] focus:text-left" value="${state.url}">
        </div>

        <div class="controls flex items-center gap-3 select-none">
          ${btn('newTab', () => emitter.emit('tabs-create'))}
          ${btn('history', () => emitter.emit('history-toggle'))}
        </div>
      </div>
    </div>
  </div>`;

  document.body.appendChild(element);

  emitter.on('titlebar-title-updated', () => {
    if (!state.hovering) {
      const urlbar = document.querySelector('.urlbar');
      if (urlbar) {
        urlbar.value = state.title || '';
      }
    }
  });

  emitter.on('titlebar-url-updated', () => {
    if (state.hovering) {
      const urlbar = document.querySelector('.urlbar');
      if (urlbar) {
        urlbar.value = betterUrl(state.url);
      }
    }
  });

  const urlInput = document.querySelector('.urlbar');

  if (!urlInput) {
    console.error('URL input element not found');
    return;
  }

  urlInput.addEventListener('mouseover', () => {
    urlInput.value = betterUrl(state.url);
    urlInput.focus();
    urlInput.select();
    state.hovering = true;
  });

  urlInput.addEventListener('mouseleave', () => {
    urlInput.value = state.title || '';
    urlInput.blur();
    emitter.emit('webview-set-focus');
    state.hovering = false;
  });

  urlInput.addEventListener('keydown', ev => {
    if (vkey[ev.keyCode] == '<enter>') {
      ev.preventDefault();
      emitter.emit('navigate', {
        slug: urlInput.value,
        expand: ev.ctrlKey
      });
    }
  }, false);
};
