import { useEffect } from 'preact/hooks';
import { TopBar } from './components/TopBar';
import { TabStrip } from './components/TabStrip';
import { ProgressBar } from './components/ProgressBar';
import { tabs } from './state/browser';

export function App() {
  useEffect(() => {
    const handleKeyDown = (ev: KeyboardEvent) => {
      const key = ev.key.toLowerCase();
      const isCmdOrCtrl = ev.metaKey || ev.ctrlKey;
      const isShift = ev.shiftKey;
      
      const activeTab = tabs.value.find(t => t.active);

      // Cmd/Ctrl + T: New Tab
      if (isCmdOrCtrl && key === 't' && !isShift) {
        ev.preventDefault();
        if (window.api) window.api.tabs.create();
        return;
      }

      if (!activeTab) return;

      // Cmd/Ctrl + W: Close Tab
      if (isCmdOrCtrl && key === 'w' && !isShift) {
        ev.preventDefault();
        if (window.api) window.api.tabs.close(activeTab.id);
        return;
      }

      // Cmd/Ctrl + R: Reload
      if (isCmdOrCtrl && key === 'r' && !isShift) {
        ev.preventDefault();
        if (window.api) window.api.tabs.reload(activeTab.id);
        return;
      }

      // Cmd/Ctrl + Left Arrow: Back
      if (isCmdOrCtrl && key === 'arrowleft' && !isShift) {
        ev.preventDefault();
        if (window.api) window.api.tabs.back(activeTab.id);
        return;
      }

      // Cmd/Ctrl + Right Arrow: Forward
      if (isCmdOrCtrl && key === 'arrowright' && !isShift) {
        ev.preventDefault();
        if (window.api) window.api.tabs.forward(activeTab.id);
        return;
      }

      // Cmd/Ctrl + Shift + D: Dev Tools
      if (isCmdOrCtrl && isShift && key === 'd') {
        ev.preventDefault();
        if (window.api) window.api.tabs.devTools(activeTab.id);
        return;
      }

      // Cmd/Ctrl + Shift + H: Home
      if (isCmdOrCtrl && isShift && key === 'h') {
        ev.preventDefault();
        if (window.api) window.api.tabs.navigate(activeTab.id, 'cargo://home');
        return;
      }

      // Cmd/Ctrl + 1-9: Switch to tab
      if (isCmdOrCtrl && !isShift && key >= '1' && key <= '9') {
        ev.preventDefault();
        const tabIndex = parseInt(key) - 1;
        if (tabs.value[tabIndex] && window.api) {
          window.api.tabs.activate(tabs.value[tabIndex].id);
        }
        return;
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <div className="w-full h-screen flex flex-col bg-neutral-100 dark:bg-neutral-900 overflow-hidden">
      {/* 
        The Chrome layer 
        We use a subtle gradient and shadow to give depth to the toolbar area
      */}
      <div className="flex flex-col bg-white/50 dark:bg-black/50 shadow-sm z-50">
        <TopBar />
        <div className="bg-neutral-100 dark:bg-neutral-900 pt-1 border-b border-border/50 shadow-sm">
          <TabStrip />
          <ProgressBar />
        </div>
      </div>

      {/* 
        The Content layer 
        This is where the WebContentsView will overlay in the main process, 
        or we render internal pages here.
      */}
      <div className="flex-1 relative bg-white dark:bg-neutral-950">
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          {/* Placeholder for when no tabs are open or WebContentsView hasn't attached yet */}
          <div className="text-center opacity-50">
            <svg className="w-16 h-16 mx-auto mb-4 text-neutral-300 dark:text-neutral-700" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 10a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1v-4z" />
            </svg>
            <p className="font-medium text-neutral-500">Cargo Browser</p>
          </div>
        </div>
      </div>
    </div>
  );
}
