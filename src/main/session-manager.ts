import Store from 'electron-store';

interface SessionData {
  tabs: string[];
  activeUrl: string | null;
}

export class SessionManager {
  private store: Store;

  constructor() {
    this.store = new Store({
      name: 'browser-session',
      defaults: {
        tabs: ['cargo://home'],
        activeUrl: null
      }
    });
  }

  public saveSession(tabs: string[], activeUrl: string | null) {
    this.store.set('tabs', tabs);
    if (activeUrl) {
      this.store.set('activeUrl', activeUrl);
    }
  }

  public restoreSession(): SessionData {
    return {
      tabs: this.store.get('tabs') as string[],
      activeUrl: this.store.get('activeUrl') as string | null
    };
  }
}
