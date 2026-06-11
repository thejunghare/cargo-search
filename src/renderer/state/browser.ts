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
  isLoading?: boolean;
  favicon?: string;
}

export const tabs = signal<Tab[]>([]);
export const currentUrl = signal<string>('');

// Sync state from main process
if (typeof window !== 'undefined' && window.api) {
  const updateState = (state: { tabs: Tab[] }) => {
    tabs.value = state.tabs;
    const activeTab = state.tabs.find((t: Tab) => t.active);
    if (activeTab) {
      currentUrl.value = activeTab.url;
    }
  };

  window.api.onStateUpdate(updateState);

  // Fetch initial state
  window.api.tabs.getState().then(tabs => {
    updateState({ tabs });
  });
}
