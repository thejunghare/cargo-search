const html = require('xou');
const alert = require('./alert.js');
const betterUrl = require('./utils/betterURL');
const dotify = require('./utils/dotify');

let toggle = false;
let a = () => { };

module.exports = (emitter, state) => {
  const render = () => {
    const el = html`<div id="tabs" class="fixed top-[34px] left-0 right-0 bg-transparent">
      <ul class="tabs-bar flex gap-1 items-center overflow-x-hidden whitespace-nowrap list-none m-0 p-0">
        ${state.views.map((view, id) => {
      const webview = document.querySelector(`#${view.id}`);
      const active = view.element.style.display == 'block' ? true : false;
      let title = '';

      try {
        title = dotify(webview.getTitle(), 20);

        if (title == '' || title == ' ' || title == undefined) {
          title = dotify(webview.getURL(), 20);
        }

        if (title == '' || title == ' ' || title == undefined) {
          title = dotify(betterUrl(webview.getAttribute('src')) || 'New Tab', 20);
        }
      } catch (err) { }

      let closeClicked = false;

      const liClass = active
        ? 'group inline-flex items-center px-3 py-1.5 min-w-0 flex-shrink h-7 text-xs font-normal cursor-pointer text-gray-600 dark:text-gray-300 bg-white dark:bg-gray-700 shadow-sm rounded-md transition-all duration-150 relative'
        : 'group inline-flex items-center px-3 py-1.5 min-w-0 flex-shrink h-7 text-xs font-normal cursor-pointer text-gray-500 dark:text-gray-400 bg-black/5 dark:bg-white/5 rounded-md transition-all duration-150 relative hover:bg-black/10 dark:hover:bg-white/10 hover:text-gray-700 dark:hover:text-gray-200';

      return html`<li class="${liClass}" onclick=${() => {
        if (!closeClicked) {
          emitter.emit('webview-change', id);
          emitter.emit('tabs-render');
        }
      }}><a class="nav flex-1 text-inherit no-underline whitespace-nowrap overflow-hidden text-ellipsis pointer-events-none">${title}</a><span class="close absolute right-1 top-1/2 -translate-y-1/2 w-4 h-4 rounded-full flex items-center justify-center text-xs leading-none text-gray-500 dark:text-gray-400 opacity-0 group-hover:opacity-50 hover:opacity-100 hover:bg-black/10 dark:hover:bg-white/10 transition-all duration-150 cursor-pointer" onclick=${e => {
        closeClicked = true;
        e.stopPropagation();
        emitter.emit('webview-remove', id);

        setTimeout(() => {
          closeClicked = false;
        }, 10);
      }}>×</span></li>`;
    })}
      </ul>
    </div>`;

    try {
      new SimpleBar(el.querySelector('.tabs-bar'));
    } catch (e) { }

    el.style.display = 'block';
    el.style.opacity = '1';

    return el;
  };

  const element = render();
  document.body.appendChild(element);

  emitter.on('tabs-render', () => {
    const newEl = render();
    html.update(element, newEl);
  });

  emitter.on('tabs-create', src => {
    emitter.emit('webview-create', src);
    emitter.emit('tabs-render');
  });

  emitter.on('tabs-remove-current', () => {
    state.views.forEach((view, id) => {
      const active = view.element.style.display == 'block' ? true : false;

      if (active) {
        emitter.emit('webview-remove', id);
        emitter.emit('tabs-render');
      }
    });
  });
};
