const xou = require('xou');

module.exports = opts => {
  opts.classes = opts.classes || [];
  opts.position = opts.position || 'top';

  opts.classes = typeof opts.classes == 'string' ? [opts.classes] : opts.classes;

  if (opts.position !== 'top' && opts.position !== 'bottom') {
    throw new Error('position must be `top` or `bottom`');
  }

  const heading = opts.noH1 == false ? xou`<h1 class="mx-0 mb-1.5 mt-2.5">${opts.heading}</h1>` : '';

  const positionClass = opts.position === 'top' ? 'top-0 border-b border-gray-200 dark:border-gray-700' : 'bottom-0 border-t border-gray-200 dark:border-gray-700';

  const element = xou`<div class="alert fixed left-0 right-0 font-sans px-4 py-2 m-0 p-0 bg-white dark:bg-gray-800 text-center opacity-0 transition-all duration-300 ${positionClass} ${opts.classes.join(' ')}">
    ${heading}
    <p class="m-0">${opts.text}</p>
  </div>`;

  document.body.appendChild(element);

  setTimeout(() => {
    element.style.opacity = 1;
  }, 5);

  const fn = () => {
    element.style.opacity = 0;

    setTimeout(() => {
      element.remove();
    }, 300);
  };

  return fn;
};
