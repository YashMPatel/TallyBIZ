const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tallyDesktop', {
  isDesktop: true,
  installUpdate: (downloadUrl) => ipcRenderer.invoke('download-and-install-update', downloadUrl),
  saveCredentials: (username, password) => ipcRenderer.invoke('save-credentials', { username, password }),
  loadSavedCredentials: () => ipcRenderer.invoke('load-credentials'),
  clearSavedCredentials: () => ipcRenderer.invoke('clear-credentials'),
});
