const html = require('xou');
const alert = require('./alert.js');
const dotify = require('./utils/dotify');

const storage = {
  get: (key) => {
    try {
      const val = localStorage.getItem(key);
      return Promise.resolve(val ? JSON.parse(val) : []);
    } catch (e) {
      return Promise.resolve([]);
    }
  },
  set: (key, value) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return Promise.resolve();
    } catch (e) {
      return Promise.resolve();
    }
  }
};

let db = {
  visit: {
    add: async (data) => {
      const visits = await storage.get('history');
      visits.unshift({ ...data, id: Date.now() });
      await storage.set('history', visits);
    },
    orderBy: () => ({
      reverse: () => ({
        toArray: async () => {
          return await storage.get('history');
        }
      })
    })
  }
};

let toggle = false;
let a = () => { };

const getGroupTitle = (timestamp) => {
  const date = new Date(timestamp);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);

  if (date.toDateString() === now.toDateString()) {
    return 'Today';
  } else if (date.toDateString() === yesterday.toDateString()) {
    return 'Yesterday';
  } else {
    return date.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  }
};

module.exports = emitter => {
  const titleBarOverlay = html`<div id="history-overlay" class="w-full h-[60px] fixed top-0 z-[100] bg-white/90 dark:bg-gray-900/90 backdrop-blur-xl border-b border-black/5 dark:border-white/5 flex items-center justify-center font-sans text-base font-semibold text-gray-700 dark:text-gray-200">History</div>`;

  const element = html`<div id="history" class="h-[calc(100vh-60px)] overflow-y-auto bg-white/85 dark:bg-gray-900/85 backdrop-blur-xl backdrop-saturate-[1.8] p-0 font-sans [&::-webkit-scrollbar]:w-[6px] [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-black/10 dark:[&::-webkit-scrollbar-thumb]:bg-white/10 [&::-webkit-scrollbar-thumb]:rounded-full">
    <div class="history-container max-w-[680px] mx-auto px-5 py-10"></div>
  </div>`;

  emitter.on('history-toggle', () => {
    if (toggle) {
      a();
      toggle = !toggle;
      if (document.body.contains(titleBarOverlay)) {
        document.body.removeChild(titleBarOverlay);
      }
    } else {
      try {
        a = alert({
          text: element,
          position: 'bottom'
        });

        document.body.appendChild(titleBarOverlay);
        const container = element.querySelector('.history-container');
        if (!container) {
          console.error('History container not found');
          return;
        }
        container.innerHTML = '';

        db.visit.orderBy().reverse().toArray()
          .then(visits => {
            const groups = {};

            visits.forEach(visit => {
              const group = getGroupTitle(visit.timestamp);
              if (!groups[group]) groups[group] = [];
              groups[group].push(visit);
            });

            for (const [groupTitle, items] of Object.entries(groups)) {
              const groupHeader = html`<h2 class="text-xs text-gray-400 dark:text-gray-500 uppercase tracking-wider font-semibold mt-8 mb-3 ml-3 border-0 p-0">${groupTitle}</h2>`;
              const list = html`<ul class="list-none m-0 p-0 bg-transparent shadow-none rounded-none"></ul>`;

              items.forEach(data => {
                const date = new Date(data.timestamp);
                const timeStr = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

                const li = html`<li class="flex flex-col px-3.5 py-2.5 mb-0.5 rounded-lg transition-all duration-150 cursor-default hover:bg-black/5 dark:hover:bg-white/5 hover:scale-[1.005]">
                  <span class="title text-sm text-gray-800 dark:text-gray-200 font-medium mb-0.5 truncate">${dotify(data.title || 'No Title', 60)}</span>
                  <div class="meta flex justify-between items-center text-xs text-gray-400 dark:text-gray-500">
                    <span class="url text-gray-500 dark:text-gray-400 hover:text-black dark:hover:text-white no-underline truncate max-w-[75%] cursor-pointer transition-colors" onclick=${() => {
                    emitter.emit('tabs-create', data.url);
                    a();
                    toggle = !toggle;
                    if (document.body.contains(titleBarOverlay)) {
                      document.body.removeChild(titleBarOverlay);
                    }
                  }}>${dotify(data.url, 50)}</span>
                    <span class="time text-gray-400 dark:text-gray-600 tabular-nums text-xs">${timeStr}</span>
                  </div>
                </li>`;
                list.appendChild(li);
              });

              container.appendChild(groupHeader);
              container.appendChild(list);
            }
          })
          .catch(err => {
            console.error('Error loading history from database:', err);
            const errorMsg = html`<p class="text-red-600 text-center p-5">Unable to load history. Please try again.</p>`;
            container.appendChild(errorMsg);
          });

        toggle = !toggle;
      } catch (err) {
        console.error('Error toggling history view:', err);
      }
    }
  });

  emitter.on('history-navigated', data => {
    try {
      if (!data || !data.url) {
        console.warn('Invalid history data:', data);
        return;
      }

      const time = new Date().getTime();
      db.visit.add({
        url: data.url,
        title: data.title || 'No Title',
        timestamp: time
      }).catch(err => {
        console.error('Error saving history entry:', err);
      });
    } catch (err) {
      console.error('Error in history-navigated handler:', err);
    }
  });
};
