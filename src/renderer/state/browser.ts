import { signal } from '@preact/signals';
import type { AppAPI } from '../../preload/index';

declare global {
  interface Window {
    api: AppAPI;
  }
}

export interface Tab {
  id: number;
  url: string;
  title: string;
  active: boolean;
}

export const tabs = signal<Tab[]>([]);
export const currentUrl = signal<string>('');

// Sync state from main process
if (typeof window !== 'undefined' && window.api) {
  window.api.onStateUpdate((state) => {
    tabs.value = state.tabs;
    const activeTab = state.tabs.find((t: Tab) => t.active);
    if (activeTab) {
      currentUrl.value = activeTab.url;
    }
  });

  // Create an initial tab on startup if empty
  setTimeout(() => {
    if (tabs.value.length === 0) {
      window.api.tabs.create();
    }
  }, 100);
}
