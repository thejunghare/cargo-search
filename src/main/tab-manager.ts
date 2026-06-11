import { BrowserWindow, WebContentsView, ipcMain } from 'electron';
import { SessionManager } from './session-manager';
import path from 'path';

interface TabState {
  id: number;
  view: WebContentsView;
  url: string;
  title: string;
  state: 'active' | 'background' | 'suspended';
  isLoading: boolean;
  favicon?: string;
}

export class TabManager {
  private tabs: Map<number, TabState> = new Map();
  private activeTabId: number | null = null;
  private nextTabId = 1;
  private sessionManager: SessionManager;

  constructor(private mainWindow: BrowserWindow) {
    this.sessionManager = new SessionManager();
    this.setupIpc();
    this.setupResizeListener();
    this.restoreSession();
  }

  private restoreSession() {
    const session = this.sessionManager.restoreSession();
    if (session.tabs && session.tabs.length > 0) {
      session.tabs.forEach(url => this.createTab(url));
    } else {
      this.createTab('cargo://home');
    }
  }

  private setupIpc() {
    ipcMain.handle('tabs:getState', () => this.getState());
    ipcMain.handle('tabs:create', (e) => this.createTab());
    ipcMain.handle('tabs:close', (e, id) => this.closeTab(id));
    ipcMain.handle('tabs:activate', (e, id) => this.activateTab(id));
    ipcMain.handle('tabs:navigate', (e, id, url) => this.navigateTab(id, url));
    ipcMain.handle('tabs:reload', (e, id) => this.reloadTab(id));
    ipcMain.handle('tabs:back', (e, id) => this.backTab(id));
    ipcMain.handle('tabs:forward', (e, id) => this.forwardTab(id));
    ipcMain.handle('tabs:devTools', (e, id) => this.devToolsTab(id));
  }

  private getState() {
    return Array.from(this.tabs.values()).map(t => ({
      id: t.id,
      url: t.url,
      title: t.title,
      active: t.state === 'active',
      isLoading: t.isLoading,
      favicon: t.favicon
    }));
  }

  private setupResizeListener() {
    this.mainWindow.on('resize', () => {
      if (this.activeTabId) {
        this.updateViewBounds(this.activeTabId);
      }
    });
  }

  private updateViewBounds(id: number) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    
    const bounds = this.mainWindow.getBounds();
    const topChromeHeight = 88;
    
    tab.view.setBounds({
      x: 0,
      y: topChromeHeight,
      width: bounds.width,
      height: bounds.height - topChromeHeight
    });
  }

  private resolveUrl(url: string): string {
    if (url === 'cargo://home') {
      if (process.env.VITE_DEV_SERVER_URL) {
        return process.env.VITE_DEV_SERVER_URL + 'home.html';
      } else {
        return 'file://' + path.join(__dirname, '../renderer/home.html');
      }
    }
    if (!/^https?:\/\//i.test(url) && !url.startsWith('file://')) {
      return 'https://' + url;
    }
    return url;
  }

  public createTab(url: string = 'cargo://home'): number {
    const id = this.nextTabId++;
    
    const view = new WebContentsView();
    view.webContents.loadURL(this.resolveUrl(url));

    this.tabs.set(id, {
      id,
      view,
      url,
      title: 'New Tab',
      state: 'background',
      isLoading: true
    });

    this.attachWebContentsListeners(id, view.webContents);

    this.activateTab(id);
    return id;
  }

  private attachWebContentsListeners(id: number, webContents: Electron.WebContents) {
    webContents.on('page-title-updated', (event, title) => {
      const tab = this.tabs.get(id);
      if (tab) {
        tab.title = title;
        this.broadcastState();
      }
    });

    webContents.on('page-favicon-updated', (event, favicons) => {
      const tab = this.tabs.get(id);
      if (tab && favicons.length > 0) {
        tab.favicon = favicons[0];
        this.broadcastState();
      }
    });

    webContents.on('did-navigate', (event, newUrl) => {
      const tab = this.tabs.get(id);
      if (tab) {
        if (newUrl.endsWith('home.html')) {
          tab.url = 'cargo://home';
        } else {
          tab.url = newUrl;
        }
        this.broadcastState();
      }
    });

    webContents.on('did-start-loading', () => {
      const tab = this.tabs.get(id);
      if (tab) {
        tab.isLoading = true;
        this.broadcastState();
      }
    });

    webContents.on('did-stop-loading', () => {
      const tab = this.tabs.get(id);
      if (tab) {
        tab.isLoading = false;
        this.broadcastState();
      }
    });
  }

  public closeTab(id: number) {
    const tab = this.tabs.get(id);
    if (!tab) return;

    if (this.activeTabId === id) {
      this.mainWindow.contentView.removeChildView(tab.view);
      const remainingIds = Array.from(this.tabs.keys()).filter(key => key !== id);
      if (remainingIds.length > 0) {
        this.activateTab(remainingIds[remainingIds.length - 1]);
      } else {
        this.activeTabId = null;
      }
    }

    tab.view.webContents.close();
    this.tabs.delete(id);
    this.broadcastState();
  }

  public activateTab(id: number) {
    if (this.activeTabId === id) return;

    const newTab = this.tabs.get(id);
    if (!newTab) return;

    if (this.activeTabId) {
      const oldTab = this.tabs.get(this.activeTabId);
      if (oldTab) {
        this.mainWindow.contentView.removeChildView(oldTab.view);
        oldTab.state = 'background';
      }
    }

    if (newTab.state === 'suspended') {
      newTab.view = new WebContentsView();
      newTab.view.webContents.loadURL(this.resolveUrl(newTab.url));
      this.attachWebContentsListeners(id, newTab.view.webContents);
    }

    this.mainWindow.contentView.addChildView(newTab.view);
    this.updateViewBounds(id);
    newTab.state = 'active';
    this.activeTabId = id;

    this.broadcastState();
    this.scheduleSuspensions();
  }

  private scheduleSuspensions() {
    setTimeout(() => {
      if (this.mainWindow.isDestroyed()) return;

      for (const [id, tab] of this.tabs.entries()) {
        if (tab.state === 'background' && this.activeTabId !== id) {
          console.log(`Suspending inactive tab: ${tab.title}`);
          if (!tab.view.webContents.isDestroyed()) {
            tab.view.webContents.close();
          }
          tab.state = 'suspended';
          this.broadcastState();
        }
      }
    }, 5 * 60 * 1000);
  }

  public navigateTab(id: number, url: string) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    
    if (!tab.view.webContents.isDestroyed()) {
      tab.view.webContents.loadURL(this.resolveUrl(url));
    }
  }

  public reloadTab(id: number) {
    const tab = this.tabs.get(id);
    if (tab && !tab.view.webContents.isDestroyed()) {
      tab.view.webContents.reload();
    }
  }

  public backTab(id: number) {
    const tab = this.tabs.get(id);
    if (tab && !tab.view.webContents.isDestroyed() && tab.view.webContents.canGoBack()) {
      tab.view.webContents.goBack();
    }
  }

  public forwardTab(id: number) {
    const tab = this.tabs.get(id);
    if (tab && !tab.view.webContents.isDestroyed() && tab.view.webContents.canGoForward()) {
      tab.view.webContents.goForward();
    }
  }

  public devToolsTab(id: number) {
    const tab = this.tabs.get(id);
    if (tab && !tab.view.webContents.isDestroyed()) {
      if (tab.view.webContents.isDevToolsOpened()) {
        tab.view.webContents.closeDevTools();
      } else {
        tab.view.webContents.openDevTools({ mode: 'detach' });
      }
    }
  }

  private broadcastState() {
    if (this.mainWindow.isDestroyed()) return;

    const state = Array.from(this.tabs.values()).map(t => ({
      id: t.id,
      url: t.url,
      title: t.title,
      active: t.state === 'active',
      isLoading: t.isLoading,
      favicon: t.favicon
    }));
    
    const urls = state.map(t => t.url);
    const active = state.find(t => t.active)?.url || null;
    this.sessionManager.saveSession(urls, active);

    if (!this.mainWindow.webContents.isDestroyed()) {
      this.mainWindow.webContents.send('state:update', { tabs: state });
    }
  }
}
