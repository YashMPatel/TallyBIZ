const { app, BrowserWindow, shell, ipcMain, clipboard, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');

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
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  win.on('page-title-updated', (_event, title) => {
    const clean = (title || '').trim();
    if (clean && clean !== 'TallyBIZ ERP') {
      clipboard.writeText(clean.replace(/[<>:"/\\|?*]+/g, '_'));
    }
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

// Download installer .exe and open it automatically
ipcMain.handle('download-and-install-update', async (_event, downloadUrl) => {
  return new Promise((resolve) => {
    try {
      const fileName = path.basename(new URL(downloadUrl).pathname) || 'TallyBIZ-ERP-Setup.exe';
      const destPath = path.join(app.getPath('downloads'), fileName);
      const client = downloadUrl.startsWith('https') ? https : http;

      const file = fs.createWriteStream(destPath);
      client
        .get(downloadUrl, (response) => {
          if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
            file.close();
            shell.openExternal(response.headers.location);
            resolve({ ok: true, openedExternal: true });
            return;
          }
          if (response.statusCode !== 200) {
            file.close();
            shell.openExternal(downloadUrl);
            resolve({ ok: true, openedExternal: true });
            return;
          }
          response.pipe(file);
          file.on('finish', async () => {
            file.close();
            await shell.openPath(destPath);
            resolve({ ok: true, path: destPath });
          });
        })
        .on('error', () => {
          file.close();
          shell.openExternal(downloadUrl);
          resolve({ ok: true, openedExternal: true });
        });
    } catch {
      shell.openExternal(downloadUrl);
      resolve({ ok: true, openedExternal: true });
    }
  });
});

function getSavedCredsPath() {
  return path.join(app.getPath('userData'), 'saved-login.json');
}

ipcMain.handle('save-credentials', (_event, payload) => {
  try {
    const username = String(payload?.username || '').trim();
    const password = String(payload?.password || '');
    if (!username || !password || !safeStorage.isEncryptionAvailable()) {
      return { ok: false };
    }
    const encrypted = safeStorage.encryptString(JSON.stringify({ username, password })).toString('base64');
    fs.writeFileSync(getSavedCredsPath(), JSON.stringify({ encrypted }), 'utf8');
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

ipcMain.handle('load-credentials', () => {
  try {
    const filePath = getSavedCredsPath();
    if (!fs.existsSync(filePath) || !safeStorage.isEncryptionAvailable()) {
      return null;
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!raw?.encrypted) return null;
    const decrypted = safeStorage.decryptString(Buffer.from(raw.encrypted, 'base64'));
    const parsed = JSON.parse(decrypted);
    if (parsed?.username && parsed?.password) {
      return { username: String(parsed.username), password: String(parsed.password) };
    }
    return null;
  } catch {
    return null;
  }
});

ipcMain.handle('clear-credentials', () => {
  try {
    const filePath = getSavedCredsPath();
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

app.whenReady().then(() => {
  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
