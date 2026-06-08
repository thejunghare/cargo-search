const STORAGE_KEY = 'cargo-theme-pref';

module.exports = (emitter, state) => {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');

  const applyTheme = (pref) => {
    let isDark;
    if (pref === 'system') {
      isDark = mq.matches;
    } else {
      isDark = (pref === 'dark');
    }
    document.documentElement.classList.toggle('dark', isDark);
    state.effectiveTheme = isDark ? 'dark' : 'light';
    emitter.emit('theme-changed', state.effectiveTheme);
  };

  state.themePref = localStorage.getItem(STORAGE_KEY) || 'system';
  applyTheme(state.themePref);

  mq.addEventListener('change', () => {
    if (state.themePref === 'system') applyTheme('system');
  });

  emitter.on('theme-cycle', () => {
    const cycle = { light: 'dark', dark: 'system', system: 'light' };
    state.themePref = cycle[state.themePref];
    localStorage.setItem(STORAGE_KEY, state.themePref);
    applyTheme(state.themePref);
  });
};
