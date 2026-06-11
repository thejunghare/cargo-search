const html = require('xou');

module.exports = (emitter, state) => {
  if (!state.store.has('onboarding-done')) {
    const element = html`<div>
      <div id="onboarding" class="fixed inset-0 z-20 text-center bg-white dark:bg-gray-900" style="top: 38px;">
        <h1>Hello world</h1>
      </div>
    </div>`;

    document.body.appendChild(element);
  }
};
