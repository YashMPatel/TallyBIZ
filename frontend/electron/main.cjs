const { app, BrowserWindow, shell } = require('electron');
const path = require('path');

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1366,
    height: 840,
    minWidth: 1024,
    minHeight: 680,
    title: 'TallyBIZ ERP',
    icon: path.join(__dirname, '../public/pwa-512x512.png'),
    autoHideMenuBar: true,
    backgroundColor: '#0f172a',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Ensure Print / Save PDF & blob downloads always default to the active document title (with Party Name)
  win.webContents.session.on('will-download', (_event, item) => {
    const winTitle = (win.getTitle() || '').trim();
    const rawName = item.getFilename() || '';
    if (
      winTitle &&
      winTitle !== 'TallyBIZ ERP' &&
      (rawName.endsWith('.pdf') || item.getURL().startsWith('blob:'))
    ) {
      const safeName = winTitle.replace(/[<>:"/\\|?*]+/g, '_') + '.pdf';
      item.setSaveDialogOptions({
        defaultPath: path.join(app.getPath('downloads'), safeName),
      });
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    win.loadURL(devUrl);
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });
}

app.whenReady().then(() => {
  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
