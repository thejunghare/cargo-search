import { contextBridge, ipcRenderer } from 'electron';

const api = {
  tabs: {
    getState: () => ipcRenderer.invoke('tabs:getState'),
    create: () => ipcRenderer.invoke('tabs:create'),
    close: (id: number) => ipcRenderer.invoke('tabs:close', id),
    activate: (id: number) => ipcRenderer.invoke('tabs:activate', id),
    navigate: (id: number, url: string) => ipcRenderer.invoke('tabs:navigate', id, url),
    reload: (id: number) => ipcRenderer.invoke('tabs:reload', id),
    back: (id: number) => ipcRenderer.invoke('tabs:back', id),
    forward: (id: number) => ipcRenderer.invoke('tabs:forward', id),
    devTools: (id: number) => ipcRenderer.invoke('tabs:devTools', id),
  },
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close'),
  },
  onStateUpdate: (callback: (state: any) => void) => {
    ipcRenderer.on('state:update', (_event, state) => callback(state));
    return () => ipcRenderer.removeAllListeners('state:update');
  }
};

contextBridge.exposeInMainWorld('api', api);

export type AppAPI = typeof api;
