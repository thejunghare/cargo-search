'use strict';
const electron = require('electron');
const isDev = require('electron-is-dev');
const window = require('./window');

const path = require('path');

if (isDev) {
  require('electron-reload')(__dirname, {
    electron: path.join(__dirname, '../node_modules', '.bin', 'electron'),
    hardResetMethod: 'exit'
  });
}

// ✅ SECURITY: Removed @electron/remote module
// All communication now happens through contextBridge/preload script

require('events').EventEmitter.prototype._maxListeners = 100;

const app = electron.app;

app.setName('Cargo');

if (isDev) {
  require('electron-debug')();
}

let mainWindow;

function onClosed() {
  mainWindow = null;
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (!mainWindow) {
    mainWindow = window(onClosed);
  }
});

// ✅ SECURITY: Removed remoteMain.enable calls
app.on('ready', () => {
  mainWindow = window(onClosed);
});