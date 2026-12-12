const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tallyDesktop', {
  isDesktop: true,
  installUpdate: (downloadUrl) => ipcRenderer.invoke('download-and-install-update', downloadUrl),
  syncLiveUpdate: (appUrl) => ipcRenderer.invoke('sync-live-update', appUrl),
  saveCredentials: (username, password) => ipcRenderer.invoke('save-credentials', { username, password }),
  loadSavedCredentials: () => ipcRenderer.invoke('load-credentials'),
  clearSavedCredentials: () => ipcRenderer.invoke('clear-credentials'),
});
