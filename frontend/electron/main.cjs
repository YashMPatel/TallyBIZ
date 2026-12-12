const { app, BrowserWindow, shell, ipcMain, clipboard, safeStorage, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');

const DEFAULT_APP_URL = 'https://tallybiz.yantresh.com/';
const VERSION_CHECK_URL = 'https://tallybiz.yantresh.com/version.json';

function readLocalVersionInfo() {
  const candidates = [
    path.join(__dirname, '../dist/version.json'),
    path.join(__dirname, '../public/version.json'),
    path.join(__dirname, '../package.json'),
  ];
  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed?.version) {
          return {
            version: String(parsed.version),
            build: String(parsed.build || ''),
            appUrl: String(parsed.appUrl || DEFAULT_APP_URL),
          };
        }
      }
    } catch {}
  }
  return { version: app.getVersion() || '1.1.4', build: '', appUrl: DEFAULT_APP_URL };
}

function compareSemver(a, b) {
  const aParts = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const bParts = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < len; i++) {
    const av = aParts[i] || 0;
    const bv = bParts[i] || 0;
    if (av > bv) return 1;
    if (av < bv) return -1;
  }
  return 0;
}

function isRemoteNewer(remote, local) {
  if (!remote || !remote.version) return false;
  const cmp = compareSemver(remote.version, local?.version);
  if (cmp > 0) return true;
  if (cmp < 0) return false;
  const rBuild = String(remote.build || '').trim();
  const lBuild = String(local?.build || '').trim();
  return Boolean(rBuild && (!lBuild || rBuild > lBuild));
}

function fetchRemoteVersion(url, timeoutMs = 2500) {
  return new Promise((resolve) => {
    try {
      const target = `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`;
      const client = target.startsWith('https') ? https : http;
      const req = client.get(target, { timeout: timeoutMs }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve(null);
          return;
        }
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch {
            resolve(null);
          }
        });
      });
      req.on('timeout', () => { req.destroy(); resolve(null); });
      req.on('error', () => resolve(null));
    } catch {
      resolve(null);
    }
  });
}

function isTrustedSender(senderUrl) {
  if (!senderUrl) return false;
  return (
    senderUrl.startsWith('file://') ||
    senderUrl.startsWith('https://tallybiz.yantresh.com') ||
    senderUrl.startsWith('http://localhost:') ||
    senderUrl.startsWith('http://127.0.0.1:')
  );
}

async function createMainWindow() {
  const { width: workWidth, height: workHeight } = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: Math.min(1600, workWidth || 1366),
    height: Math.min(960, workHeight || 840),
    minWidth: 960,
    minHeight: 640,
    show: false,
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

  const showWindow = () => {
    if (win.isDestroyed()) return;
    if (!win.isMaximized()) win.maximize();
    if (!win.isVisible()) win.show();
  };
  win.once('ready-to-show', showWindow);
  setTimeout(showWindow, 3000);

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

  const localFile = path.join(__dirname, '../dist/index.html');
  let fellBackToLocal = false;
  win.webContents.on('did-fail-load', (_event, _errCode, _errDesc, validatedURL, isMainFrame) => {
    if (isMainFrame && !fellBackToLocal && validatedURL && !validatedURL.startsWith('file://')) {
      fellBackToLocal = true;
      win.loadFile(localFile);
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    win.loadURL(devUrl);
  } else {
    const localInfo = readLocalVersionInfo();
    const remoteInfo = await fetchRemoteVersion(VERSION_CHECK_URL);
    if (isRemoteNewer(remoteInfo, localInfo)) {
      try {
        await win.webContents.session.clearCache();
      } catch {}
      win.loadURL(remoteInfo?.appUrl || DEFAULT_APP_URL);
    } else {
      win.loadFile(localFile);
    }
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });
}

// Switch to live web build without waiting for a new installer
ipcMain.handle('sync-live-update', async (event, appUrl) => {
  if (!isTrustedSender(event.senderFrame?.url)) return { ok: false };
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return { ok: false };
  try {
    await win.webContents.session.clearCache();
    await win.loadURL(appUrl || DEFAULT_APP_URL);
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

// Download installer .exe and open it automatically
ipcMain.handle('download-and-install-update', async (event, downloadUrl) => {
  if (!isTrustedSender(event.senderFrame?.url)) return { ok: false };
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

ipcMain.handle('save-credentials', (event, payload) => {
  if (!isTrustedSender(event.senderFrame?.url)) return { ok: false };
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

ipcMain.handle('load-credentials', (event) => {
  if (!isTrustedSender(event.senderFrame?.url)) return null;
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

ipcMain.handle('clear-credentials', (event) => {
  if (!isTrustedSender(event.senderFrame?.url)) return { ok: false };
  try {
    const filePath = getSavedCredsPath();
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

app.whenReady().then(() => {
  void createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
