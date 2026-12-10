const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tallyDesktop', {
  isDesktop: true,
  installUpdate: (downloadUrl) => ipcRenderer.invoke('download-and-install-update', downloadUrl),
});
