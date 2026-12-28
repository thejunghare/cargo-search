// Turns pages, files and quotes into what is sent.
const store = require('../utils/store');
const tree = require('./tree');

const LIMIT = 100000; // characters of a regular page that are sent
const MAIL_LIMIT = 300000; // keep long email threads intact for larger-context models

module.exports = (emitter, state, ui) => {
  const extract = async view => {
    state.wake(view);
    for (let i = 0; i < 100; i++) {
      try {
        if (!view.webview.isLoading() || i > 40) {
          const text = await view.webview.executeJavaScript(`(async () => {
            const host = location.hostname;
            const main = document.querySelector('[role="main"]') || document.querySelector('main') || document.body;
            if (/(^|\\.)mail\\.google\\.com$/.test(host)) {
              const subject = main.querySelector('h2.hP,[role="heading"]')?.innerText || document.title;
              const messages = [...main.querySelectorAll('.adn.ads')];
              for (const message of messages) {
                if (message.querySelector('.a3s')) continue;
                const expand = message.querySelector('[aria-label="Expand" i],[aria-label*="Expand message" i],[title*="Expand message" i]');
                if (expand && expand.getClientRects().length) {
                  expand.click();
                  await new Promise(resolve => setTimeout(resolve, 100));
                }
              }
              if (messages.length) {
                const transcript = messages.map((message, index) => {
                  const senderNode = message.querySelector('.gD,[email]');
                  const sender = senderNode?.getAttribute('name') || senderNode?.getAttribute('email') || senderNode?.innerText || 'Unknown sender';
                  const dateNode = message.querySelector('.g3,[title]');
                  const date = dateNode?.getAttribute('title') || dateNode?.innerText || '';
                  const body = message.querySelector('.a3s')?.innerText?.trim();
                  const visible = message.innerText?.trim() || '';
                  return 'EMAIL ' + (index + 1) + ' OF ' + messages.length + '\\nFROM: ' + sender + '\\nDATE: ' + date + '\\n' + (body || '[Collapsed message; visible preview follows]') + '\\n' + (body ? '' : visible);
                }).join('\\n\\n');
                return 'GMAIL THREAD\\nSUBJECT: ' + subject + '\\n\\n' + transcript;
              }
            }
            if (host == 'web.whatsapp.com') {
              const panel = document.querySelector('[data-testid="conversation-panel-messages"]') || main;
              const title = document.querySelector('[data-testid="conversation-info-header-chat-title"]')?.innerText || '';
              return 'WHATSAPP CONVERSATION\\n' + title + '\\n\\n' + (panel.innerText || '');
            }
            if (/(^|\\.)linkedin\\.com$/.test(host)) {
              const panel = document.querySelector('.msg-s-message-list-content,[data-test-id="messaging-thread"]') || main;
              return 'LINKEDIN CONVERSATION\\n' + (panel.innerText || '');
            }
            if (host == 'app.slack.com') {
              const panel = document.querySelector('[data-qa="message_pane"]') || main;
              return 'SLACK CONVERSATION\\n' + (panel.innerText || '');
            }
            return document.body ? document.body.innerText : '';
          })()`);
          return text.trim();
        }
      } catch (err) {
        /* not ready yet */
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return '';
  };

  const safe = text =>
    String(text).replace(/[<>"&]/g, c => ({ '<': '&lt;', '>': '&gt;', '"': '&quot;', '&': '&amp;' })[c]);

  // Turns attachments into what Claude reads. The text of a page is taken once,
  // when you send, and stays part of that message.
  const blocks = async list => {
    const out = [];
    for (const a of list) {
      if (a.is !== undefined) out.push({ type: 'text', text: a.text });
      else if (a.kind == 'tab') {
        const text = await extract(a.view);
        const limit = /(^|\.)mail\.google\.com$/i.test(new URL(a.url).hostname) ? MAIL_LIMIT : LIMIT;
        a.cut = text.length > limit;
        out.push({
          type: 'text',
          text: `<page title="${safe(a.title)}" url="${safe(a.url)}"${a.cut ? ' note="thread or page context is too large; only the first section is included"' : ''}>\n${text.slice(0, limit) || '(this page has no readable text)'}\n</page>`
        });
      } else if (a.kind == 'quote') {
        out.push({ type: 'text', text: `<selection from="${safe(a.url)}">\n${a.text}\n</selection>` });
      } else if (a.file.type == 'text/plain') {
        out.push({
          type: 'document',
          source: { type: 'text', media_type: 'text/plain', data: a.file.data },
          title: a.title
        });
      } else {
        const source = { type: 'base64', media_type: a.file.type, data: a.file.data };
        out.push(
          a.file.type == 'application/pdf'
            ? { type: 'document', source, title: a.title }
            : { type: 'image', source }
        );
      }
    }
    return out;
  };

  // In a tab of its own, chat is about the page you came from.
  const beside = () => {
    const view = state.current();
    return view && view.page == 'chat' ? state.find(view.from) : view;
  };

  // The message the next one answers.
  const above = () =>
    ui.target && ui.target.parent !== undefined
      ? ui.target.parent
      : (tree.last(ui.chat, ui.target ? ui.target.thread : null) || {}).id;

  const page = (refresh = false) => {
    const view = beside();
    if (
      !state.settings.chatPage ||
      store.incognito ||
      !view ||
      !view.webview ||
      view.page ||
      view.url == ui.dismissed
    )
      return null;
    if (!refresh && ui.attached.some(a => a.view == view)) return null;
    // Once per branch is enough.
    const from = above();
    if (
      !refresh &&
      from &&
      tree.path(ui.chat, from).some(n => (n.attachments || []).some(a => a.url == view.url))
    )
      return null;
    return { kind: 'tab', title: view.title, url: view.url, view, auto: true, refresh };
  };

  Object.assign(ui, { blocks, beside, above, page });
};
