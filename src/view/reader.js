'use strict';
// A quiet, local copy of an article. Keeping the extracted text here (rather
// than in a service) means a reader can annotate without sending a reading
// history anywhere.
const html = require('xou');
const icon = require('./icons');
const pages = require('./pages');
const store = require('./utils/store');

const key = 'reading-library';
const all = () => store.get(key, []);
const text = value =>
  String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
const words = article => article.blocks.join(' ').trim().split(/\s+/).filter(Boolean).length;
const minutes = article => Math.max(1, Math.ceil(words(article) / 220));
const uid = () => `r${crypto.randomUUID()}`;

const save = article => {
  const rest = all().filter(item => item.url != article.url);
  store.set(key, [
    { ...article, saved: Date.now(), highlights: article.highlights || [], recall: article.recall || '' },
    ...rest
  ]);
};

module.exports = (emitter, state) => {
  // This is deliberately a text extraction, not reader CSS injected into an
  // arbitrary site: it removes sidebars, autoplay, popups, and their trackers.
  const capture = async () => {
    const view = state.current();
    if (!view || view.page || !view.webview) return emitter.emit('toast', { text: 'Open an article first.' });
    let problem = '';
    const article = await view.webview
      .executeJavaScript(
        `(() => {
          const clean = value => (value || '').replace(/\\s+/g, ' ').trim();
          const source = document.querySelector('article') || document.querySelector('main') || document.querySelector('[role="main"]') || document.body;
          const copy = source.cloneNode(true);
          copy.querySelectorAll('script,style,noscript,nav,aside,footer,form,button,iframe,video,audio,svg,canvas,[aria-hidden="true"],.advertisement,.ad').forEach(n => n.remove());
          const blocks = [];
          for (const node of copy.querySelectorAll('h1,h2,h3,p,li,blockquote,pre,figcaption')) {
            // innerText is empty for a detached clone in Chromium. This
            // reader works on a clone so we can safely remove page clutter,
            // therefore use its textContent instead.
            const value = clean(node.textContent);
            if (value.length < 24 || blocks[blocks.length - 1] == value) continue;
            blocks.push(value.slice(0, 1800));
          }
          const selected = clean(getSelection().toString());
          return { title: clean(document.querySelector('h1')?.innerText || document.title), url: location.href, blocks: blocks.slice(0, 180), selected };
        })()`,
        true
      )
      .catch(err => {
        problem = err && err.message ? err.message : 'The page did not allow its text to be read.';
        return null;
      });
    // A concise article can legitimately be one substantial paragraph. The
    // old two-block check made Read & Learn appear to do nothing on those
    // pages, even though there was perfectly usable reading material.
    if (!article || !article.blocks.length || article.blocks.join(' ').length < 40)
      return emitter.emit('toast', {
        text: problem
          ? `Cargo could not read this page: ${problem}`
          : 'Cargo could not find enough article text here.'
      });
    const known = all().find(item => item.url == article.url);
    const next = { ...known, ...article, id: known?.id || uid(), highlights: known?.highlights || [] };
    if (article.selected)
      next.highlights = [
        ...next.highlights,
        { id: uid(), quote: article.selected, note: '', created: Date.now() }
      ];
    save(next);
    emitter.emit('tabs-page', { page: 'reader', title: next.title, url: next.url, data: { id: next.id } });
  };
  emitter.on('reader-open', capture);

  pages.reader = (_emitter, _state, view, data = {}) => {
    let selected = data.id || all()[0]?.id || null;
    let density = 'comfortable';
    const library = html`<nav class="reader-library" aria-label="Saved readings"></nav>`;
    const heading = html`<header class="reader-head"></header>`;
    const articleEl = html`<article class="reader-article" tabindex="0"></article>`;
    const insight = html`<aside class="reader-insight"></aside>`;
    const page = html`<div class="page reader-page" tabindex="-1"><aside class="reader-sidebar"><div class="reader-brand"><span>${icon('note')}</span><strong>Read & Learn</strong></div><button class="reader-new" onclick=${capture}>Capture current page</button>${library}</aside><main class="reader-main">${heading}<div class="reader-layout">${articleEl}${insight}</div></main></div>`;

    const current = () => all().find(item => item.id == selected) || null;
    const update = values => {
      const item = current();
      if (!item) return;
      save({ ...item, ...values });
    };
    const redrawLibrary = () => {
      library.replaceChildren(
        ...all().map(
          item => html`<button class="${item.id == selected ? 'on' : ''}" onclick=${() => {
            selected = item.id;
            draw();
          }}>
          <strong>${item.title || 'Untitled reading'}</strong><span>${minutes(item)} min · ${item.highlights?.length || 0} notes</span>
        </button>`
        )
      );
    };
    const addHighlight = () => {
      const quote = text(window.getSelection().toString());
      if (!quote) return emitter.emit('toast', { text: 'Select a passage first, then save it.' });
      const item = current();
      update({
        highlights: [...(item.highlights || []), { id: uid(), quote, note: '', created: Date.now() }]
      });
      window.getSelection().removeAllRanges();
      draw();
      emitter.emit('toast', { text: 'Passage saved to this reading.' });
    };
    const draw = () => {
      const item = current();
      redrawLibrary();
      heading.replaceChildren();
      articleEl.replaceChildren();
      insight.replaceChildren();
      if (!item) {
        heading.append(
          html`<div><p class="reader-kicker">YOUR READING SHELF</p><h1>Save an article to begin</h1><p>Open a web article, then choose Read & Learn to make a calm, local reading copy.</p></div>`
        );
        return;
      }
      const progress = Math.round((Number(item.progress) || 0) * 100);
      // Read & Learn is opened in its own tab, so returning means closing this
      // local copy and reactivating the article it came from.
      const back = () => emitter.emit('page-leave');
      const controls = html`<div class="reader-controls"><button class="tool" title="Back to source" aria-label="Back to source" onclick=${back}>${icon('back')}</button><button class="reader-control" onclick=${addHighlight}>Save passage</button><button class="reader-control" onclick=${() => {
        density = density == 'relaxed' ? 'comfortable' : 'relaxed';
        draw();
      }}>Aa ${density == 'relaxed' ? 'Compact' : 'Relaxed'}</button></div>`;
      heading.append(
        html`<div><p class="reader-kicker">${new URL(item.url).hostname} · ${minutes(item)} minute read</p><h1>${item.title}</h1><div class="reader-progress" aria-label="Reading progress"><i style="width:${progress}%"></i></div><p class="reader-status">${progress ? `${progress}% read` : 'Start when you are ready'} · saved privately on this device</p></div>`,
        controls
      );
      articleEl.className = `reader-article ${density}`;
      item.blocks.forEach((block, index) => {
        const el = html`<p>${block}</p>`;
        if (index && /^[A-Z][^.!?]{2,90}$/.test(block)) el.classList.add('reader-subhead');
        articleEl.append(el);
      });
      const recall = html`<textarea placeholder="Without looking back, what is the main idea?" aria-label="Recall the main idea">${item.recall || ''}</textarea>`;
      recall.addEventListener('input', () => update({ recall: recall.value }));
      const notes = html`<div class="reader-notes"></div>`;
      const drawNotes = () =>
        notes.replaceChildren(
          ...(current().highlights || []).map(mark => {
            const note = html`<textarea placeholder="Why does this matter?" aria-label="Note for saved passage">${mark.note || ''}</textarea>`;
            note.addEventListener('input', () =>
              update({
                highlights: current().highlights.map(entry =>
                  entry.id == mark.id ? { ...entry, note: note.value } : entry
                )
              })
            );
            return html`<section><blockquote>${mark.quote}</blockquote>${note}<button aria-label="Remove saved passage" onclick=${() => {
              update({ highlights: current().highlights.filter(entry => entry.id != mark.id) });
              draw();
            }}>Remove</button></section>`;
          })
        );
      insight.append(
        html`<section class="reader-recall"><p class="reader-kicker">PAUSE & RECALL</p><h2>Close the loop</h2><p>Recall strengthens learning more than rereading. Put the main idea in your own words.</p>${recall}</section>`,
        html`<section class="reader-saved"><div><p class="reader-kicker">SAVED PASSAGES</p><button onclick=${addHighlight}>+ Save selection</button></div>${notes}</section>`
      );
      drawNotes();
      let timer;
      articleEl.addEventListener('scroll', () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const max = articleEl.scrollHeight - articleEl.clientHeight;
          update({ progress: max > 0 ? Math.min(1, articleEl.scrollTop / max) : 1 });
          heading.querySelector('.reader-progress i').style.width =
            `${Math.round((current().progress || 0) * 100)}%`;
        }, 120);
      });
      requestAnimationFrame(() => {
        articleEl.scrollTop = (item.progress || 0) * (articleEl.scrollHeight - articleEl.clientHeight);
      });
    };
    draw();
    return page;
  };
};
