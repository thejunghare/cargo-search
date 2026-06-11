const html = require('xou');
const alert = require('./alert.js');

let toggle = false;
let a = () => {};

module.exports = (emitter, state) => {
  const el = (className, inner) =>
    `<a class="${className} block text-center no-underline px-4 py-3.5 text-black dark:text-white cursor-pointer text-sm hover:bg-gray-100 dark:hover:bg-gray-700">${inner}</a>`;

  const element = html`<div id="menu" class="bg-white dark:bg-gray-800">
    <ul class="list-none m-0 p-0 overflow-hidden flex">
      <li class="flex-1 m-0">${el('home', 'Home')}</li>
      <li class="flex-1 m-0">${el('about', 'About')}</li>
      <li class="flex-1 m-0">${el('back text-xs', '◀')}</li>
      <li class="flex-1 m-0">${el('forward text-xs', '▶')}</li>
    </ul>
  </div>`;

  emitter.on('menu-toggle', () => {
    if (toggle) {
      document.querySelector('.home').removeEventListener('click', home);
      document.querySelector('.about').removeEventListener('click', about);
      document.querySelector('.forward').removeEventListener('click', forward);
      document.querySelector('.back').removeEventListener('click', back);

      a();

      toggle = !toggle;
    } else {
      a = alert({
        text: element,
        position: 'bottom'
      });

      document.querySelector('.home').addEventListener('click', home);
      document.querySelector('.about').addEventListener('click', about);
      document.querySelector('.forward').addEventListener('click', forward);
      document.querySelector('.back').addEventListener('click', back);

      toggle = !toggle;
    }
  });

  const forward = () => {
    emitter.emit('webview-forward');
    emitter.emit('menu-toggle');
  };

  const back = () => {
    emitter.emit('webview-back');
    emitter.emit('menu-toggle');
  };

  const home = () => {
    emitter.emit('webview-home');
    emitter.emit('menu-toggle');
  };

  const about = () => {
    emitter.emit('webview-about');
    emitter.emit('menu-toggle');
  };
};
