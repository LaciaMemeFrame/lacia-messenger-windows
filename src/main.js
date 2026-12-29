'use strict';

const {
  app, BrowserWindow, Tray, Menu, nativeImage, nativeTheme, session,
  shell, ipcMain, desktopCapturer, dialog, Notification
} = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

const APP_ID = 'space.laciamemeframe.messenger';
const APP_URL = 'https://laciamemeframe.space/messenger';
const SITE_URL = 'https://laciamemeframe.space/';
const HOST_ORIGINS = new Set(['https://laciamemeframe.space', 'https://www.laciamemeframe.space']);
const PARTITION = 'persist:lacia';
const ICON_PATH = path.join(__dirname, 'assets', 'lacia-mark.png');
const TRAY_ICON_PATH = path.join(__dirname, 'assets', 'lacia-tray.png');
const OFFLINE_HTML = path.join(__dirname, 'offline.html');

// Разрешаем только то, что нужно мессенджеру (камера/микрофон/экран/уведомления/буфер обмена)
const ALLOWED_PERMISSIONS = new Set([
  'media', 'notifications', 'fullscreen', 'display-capture', 'geolocation',
  'clipboard-read', 'clipboard-sanitized-write', 'pointerLock',
  'storage-access', 'top-level-storage-access', 'speaker-selection'
]);

let mainWindow = null;
let tray = null;
let isQuitting = false;
let trayHintShown = false;
let ses = null;

// ---- Screen share picker state (main process side) ----
let pendingDisplayCallback = null;
let pendingSourcesById = new Map();
let pickerTimer = null;

function getOrigin(url) {
  try { return new URL(String(url || '')).origin; } catch (e) { return ''; }
}

function createImageFromDataUrl(dataUrl) {
  try { return nativeImage.createFromDataURL(dataUrl); } catch (e) { return nativeImage.createEmpty(); }
}

// ---------- Window state ----------
function statePath() { return path.join(app.getPath('userData'), 'window-state.json'); }

function loadWindowState() {
  try {
    const raw = fs.readFileSync(statePath(), 'utf8');
    const s = JSON.parse(raw);
    if (s && typeof s === 'object') return s;
  } catch (e) {}
  return { width: 1320, height: 860, isMaximized: false };
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const b = mainWindow.getNormalBounds ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    const state = {
      x: b.x, y: b.y, width: b.width, height: b.height,
      isMaximized: mainWindow.isMaximized()
    };
    fs.mkdirSync(path.dirname(statePath()), { recursive: true });
    fs.writeFileSync(statePath(), JSON.stringify(state));
  } catch (e) {}
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ---------- Session: permissions, screen share picker, downloads ----------
function setupSession() {
  ses = session.fromPartition(PARTITION);

  // В десктоп-клиенте telegram-web-app.js не нужен: он грузится с telegram.org и может
  // надолго блокировать загрузку страницы в сетях, где telegram.org недоступен.
  try {
    ses.webRequest.onBeforeRequest({ urls: ['https://telegram.org/js/telegram-web-app.js*'] }, (details, callback) => callback({ cancel: true }));
  } catch (e) {}

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const origin = getOrigin((details && details.requestingUrl) || (webContents && webContents.getURL()));
    callback(HOST_ORIGINS.has(origin) && ALLOWED_PERMISSIONS.has(permission));
  });

  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    const origin = getOrigin(requestingOrigin || (webContents && webContents.getURL()));
    return HOST_ORIGINS.has(origin) && ALLOWED_PERMISSIONS.has(permission);
  });

  // Демонстрация экрана: показываем свой выбор источника (экраны и окна) в окне мессенджера
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      if (pendingDisplayCallback) {
        try { pendingDisplayCallback({}); } catch (e) {}
        pendingDisplayCallback = null;
      }
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 300, height: 180 },
        fetchWindowIcons: true
      });
      const items = [];
      pendingSourcesById = new Map();
      for (const s of sources) {
        if (!s || !s.id) continue;
        let thumbData = '';
        try { thumbData = (s.thumbnail && !s.thumbnail.isEmpty()) ? s.thumbnail.toDataURL() : ''; } catch (e) {}
        // окна без превью (например, свёрнутый OBS) тоже показываем — с заглушкой
        let appIcon = null;
        try { if (s.appIcon && !s.appIcon.isEmpty()) appIcon = s.appIcon.toDataURL(); } catch (e) {}
        pendingSourcesById.set(s.id, s);
        items.push({ id: s.id, name: s.name || 'Источник', thumbnail: thumbData, appIcon: appIcon });
      }
      if (!items.length) { try { callback({}); } catch (e) {} return; }
      pendingDisplayCallback = callback;
      if (mainWindow && !mainWindow.isDestroyed()) {
        showMainWindow();
        mainWindow.webContents.send('desktop:pick-source', { sources: items });
      } else {
        pendingDisplayCallback = null;
        try { callback({}); } catch (e) {}
      }
      if (pickerTimer) clearTimeout(pickerTimer);
      pickerTimer = setTimeout(() => {
        if (pendingDisplayCallback === callback) {
          pendingDisplayCallback = null;
          try { callback({}); } catch (e) {}
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('desktop:pick-cancel');
        }
      }, 90000);
    } catch (e) {
      try { callback({}); } catch (e2) {}
    }
  });

  ses.on('will-download', (event, item) => {
    item.once('done', (e, state) => {
      if (state === 'completed') {
        try {
          const n = new Notification({
            title: 'Lacia Messenger',
            body: 'Файл загружен: ' + item.getFilename(),
            icon: ICON_PATH
          });
          n.on('click', () => { showMainWindow(); shell.showItemInFolder(item.getSavePath()); });
          n.show();
        } catch (e) {}
      }
    });
  });
}

ipcMain.on('desktop:source-picked', (event, sourceId) => {
  const cb = pendingDisplayCallback;
  pendingDisplayCallback = null;
  if (pickerTimer) { clearTimeout(pickerTimer); pickerTimer = null; }
  if (!cb) return;
  try {
    if (!sourceId) { cb({}); return; }
    const source = pendingSourcesById.get(sourceId);
    if (!source) { cb({}); return; }
    const grant = { video: source };
    // На Windows вместе с экраном захватываем системный звук (WASAPI loopback)
    if (process.platform === 'win32') grant.audio = 'loopback';
    cb(grant);
  } catch (e) {
    try { cb({}); } catch (e2) {}
  }
  pendingSourcesById = new Map();
});

// ---------- Геолокация (службы Windows) ----------
// Chromium в Electron не получает координаты через сетевой сервис (нужен Google API key),
// поэтому на Windows берём местоположение через системный GeoCoordinateWatcher (.NET/WinRT).
const GEO_PS_SCRIPT = [
  "$ProgressPreference = 'SilentlyContinue'",
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Device',
  '$w = New-Object System.Device.Location.GeoCoordinateWatcher',
  '$w.Start()',
  '$deadline = (Get-Date).AddSeconds(12)',
  'while ((Get-Date) -lt $deadline) {',
  '  $loc = $w.Position.Location',
  '  if ($loc -and -not $loc.IsUnknown) { break }',
  "  if ($w.Status -eq 'Disabled') { break }",
  '  Start-Sleep -Milliseconds 200',
  '}',
  '$loc = $w.Position.Location',
  '$status = [string]$w.Status',
  '$perm = [string]$w.Permission',
  '$out = @{ ok = [bool]($loc -and -not $loc.IsUnknown); status = $status; permission = $perm }',
  'if ($out.ok) { $out.latitude = $loc.Latitude; $out.longitude = $loc.Longitude; $out.accuracy = $loc.HorizontalAccuracy }',
  '$w.Stop()',
  '$out | ConvertTo-Json -Compress'
].join('\n');
const GEO_PS_B64 = Buffer.from(GEO_PS_SCRIPT, 'utf16le').toString('base64');

let geoCache = null;
let geoPending = null;

function queryWindowsLocation() {
  if (process.platform !== 'win32') return Promise.resolve({ ok: false, unsupported: true });
  return new Promise((resolve) => {
    try {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', GEO_PS_B64], {
        windowsHide: true, timeout: 20000, maxBuffer: 64 * 1024
      }, (err, stdout) => {
        try {
          const lines = String(stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          const data = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
          const lat = data ? Number(data.latitude) : NaN;
          const lon = data ? Number(data.longitude) : NaN;
          if (data && data.ok && Number.isFinite(lat) && Number.isFinite(lon)) {
            resolve({ ok: true, latitude: lat, longitude: lon, accuracy: Math.max(0, Number(data.accuracy) || 0), source: 'windows' });
            return;
          }
          const denied = !!data && String(data.permission || '') === 'Denied';
          const disabled = !!data && String(data.status || '') === 'Disabled';
          resolve({ ok: false, code: denied ? 1 : 2, error: denied ? 'PERMISSION_DENIED' : (disabled ? 'LOCATION_DISABLED' : 'POSITION_UNAVAILABLE') });
        } catch (e) {
          resolve({ ok: false, code: 2, error: 'POSITION_UNAVAILABLE' });
        }
      });
    } catch (e) {
      resolve({ ok: false, code: 2, error: 'POSITION_UNAVAILABLE' });
    }
  });
}

function getDesktopLocation() {
  const now = Date.now();
  if (geoCache && now - geoCache.at < 8000) return Promise.resolve(geoCache.data);
  if (geoPending) return geoPending;
  geoPending = queryWindowsLocation().then((data) => {
    if (data && data.ok) geoCache = { at: Date.now(), data };
    return data;
  }).finally(() => { geoPending = null; });
  return geoPending;
}

ipcMain.handle('desktop:get-location', async () => {
  try { return await getDesktopLocation(); } catch (e) { return { ok: false, code: 2, error: 'POSITION_UNAVAILABLE' }; }
});

ipcMain.on('desktop:reload', () => {
  if (mainWindow && !mainWindow.isDestroyed()) loadApp();
});

ipcMain.on('desktop:open-external', (event, url) => {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol === 'https:' || u.protocol === 'http:') shell.openExternal(u.toString());
  } catch (e) {}
});

// Системные уведомления Windows (сообщения, звонки) — даже когда окно свёрнуто в трей
ipcMain.on('desktop:notify', (event, data) => {
  try {
    if (!Notification.isSupported()) return;
    const d = data || {};
    const n = new Notification({
      title: String(d.title || 'Lacia Messenger').slice(0, 120),
      body: String(d.body || '').slice(0, 400),
      icon: ICON_PATH,
      silent: true // звук уже играет само приложение
    });
    n.on('click', () => {
      showMainWindow();
      try {
        if (event.sender && !event.sender.isDestroyed()) {
          event.sender.send('desktop:notification-click', { chatId: d.chatId || null, chatType: d.chatType || null, tag: d.tag || '' });
        }
      } catch (e) {}
    });
    n.show();
  } catch (e) {}
});

// ---------- App menu (скрытое меню: Alt — показать; горячие клавиши работают всегда) ----------
function buildMenu() {
  const template = [
    {
      label: 'Файл',
      submenu: [
        { label: 'Обновить', accelerator: 'F5', click: () => loadApp() },
        { type: 'separator' },
        { label: 'Свернуть в трей', accelerator: 'Ctrl+W', click: () => { if (mainWindow) mainWindow.hide(); } },
        { label: 'Выход', accelerator: 'Alt+F4', click: () => { isQuitting = true; app.quit(); } }
      ]
    },
    {
      label: 'Правка',
      submenu: [
        { role: 'undo', label: 'Отменить' },
        { role: 'redo', label: 'Повторить' },
        { type: 'separator' },
        { role: 'cut', label: 'Вырезать' },
        { role: 'copy', label: 'Копировать' },
        { role: 'paste', label: 'Вставить' },
        { role: 'selectAll', label: 'Выделить всё' }
      ]
    },
    {
      label: 'Вид',
      submenu: [
        { label: 'Перезагрузить', accelerator: 'CmdOrCtrl+R', click: () => loadApp() },
        { role: 'forceReload', label: 'Перезагрузить без кэша' },
        { role: 'toggleDevTools', label: 'Инструменты разработчика' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Обычный масштаб' },
        { role: 'zoomIn', label: 'Увеличить' },
        { role: 'zoomOut', label: 'Уменьшить' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Во весь экран' }
      ]
    },
    {
      label: 'Справка',
      submenu: [
        { label: 'Открыть сайт', click: () => shell.openExternal(SITE_URL) },
        {
          label: 'О приложении',
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'Lacia Messenger',
              message: 'Lacia Messenger для Windows',
              detail: 'Версия ' + app.getVersion() + '\nElectron ' + process.versions.electron + ' · Chromium ' + process.versions.chrome + '\n\n' + APP_URL,
              buttons: ['OK']
            });
          }
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function attachContextMenu(win) {
  win.webContents.on('context-menu', (event, params) => {
    const items = [];
    if (params.misspelledWord) {
      for (const s of (params.dictionarySuggestions || []).slice(0, 5)) {
        items.push({ label: s, click: () => win.webContents.replaceMisspelling(s) });
      }
      if (items.length) items.push({ type: 'separator' });
    }
    if (params.isEditable) {
      items.push({ role: 'cut', label: 'Вырезать', enabled: params.editFlags.canCut });
      items.push({ role: 'copy', label: 'Копировать', enabled: params.editFlags.canCopy });
      items.push({ role: 'paste', label: 'Вставить', enabled: params.editFlags.canPaste });
      items.push({ role: 'selectAll', label: 'Выделить всё' });
    } else if (params.selectionText) {
      items.push({ role: 'copy', label: 'Копировать' });
    }
    if (params.linkURL && /^https?:\/\//i.test(params.linkURL)) {
      items.push({ type: 'separator' });
      items.push({ label: 'Открыть ссылку в браузере', click: () => shell.openExternal(params.linkURL) });
      items.push({ label: 'Копировать ссылку', click: () => require('electron').clipboard.writeText(params.linkURL) });
    }
    if (!items.length) return;
    items.push({ type: 'separator' });
    items.push({ label: 'Обновить', click: () => loadApp() });
    Menu.buildFromTemplate(items).popup({ window: win });
  });
}

// ---------- Tray ----------
function createTray() {
  let img = nativeImage.createFromPath(TRAY_ICON_PATH);
  if (img.isEmpty()) img = nativeImage.createFromPath(ICON_PATH);
  if (img.isEmpty()) return;
  tray = new Tray(img.resize({ width: 16, height: 16 }));
  tray.setToolTip('Lacia Messenger');
  const menu = Menu.buildFromTemplate([
    { label: 'Открыть Lacia Messenger', click: () => showMainWindow() },
    { label: 'Свернуть в трей', click: () => { if (mainWindow) mainWindow.hide(); } },
    { type: 'separator' },
    { label: 'Выход', click: () => { isQuitting = true; app.quit(); } }
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => {
    if (mainWindow && mainWindow.isVisible() && !mainWindow.isMinimized()) mainWindow.hide();
    else showMainWindow();
  });
  tray.on('double-click', () => showMainWindow());
}

function hintTrayOnce() {
  if (trayHintShown) return;
  trayHintShown = true;
  try {
    const n = new Notification({
      title: 'Lacia Messenger',
      body: 'Приложение свёрнуто в трей и продолжает работать. Нажмите на значок в трее, чтобы открыть.',
      icon: ICON_PATH,
      silent: true
    });
    n.on('click', () => showMainWindow());
    n.show();
  } catch (e) {}
}

// ---------- Main window ----------
function loadApp() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.loadURL(APP_URL).catch(() => {});
}

function createWindow() {
  const state = loadWindowState();
  const opts = {
    width: Math.max(980, state.width || 1320),
    height: Math.max(640, state.height || 860),
    minWidth: 980,
    minHeight: 640,
    show: false,
    backgroundColor: '#0b1220',
    title: 'Lacia Messenger',
    icon: ICON_PATH,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: true,
      backgroundThrottling: false,
      partition: PARTITION,
      webSecurity: true,
      safeDialogs: true
    }
  };
  if (Number.isFinite(state.x) && Number.isFinite(state.y)) { opts.x = state.x; opts.y = state.y; }

  mainWindow = new BrowserWindow(opts);
  if (state.isMaximized) mainWindow.maximize();

  // Притворяемся обычным Chrome, чтобы сайт не считал клиент тестовым окружением
  try {
    const ua = app.userAgentFallback
      .replace(/\sElectron\/\S+/g, '')
      .replace(new RegExp('\\s' + app.getName().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\/\\S+', 'g'), '');
    mainWindow.webContents.setUserAgent(ua);
  } catch (e) {}

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (process.argv.includes('--hidden')) mainWindow.hide();
  });

  let saveTimer = null;
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveWindowState, 400);
  };
  mainWindow.on('resize', scheduleSave);
  mainWindow.on('move', scheduleSave);
  mainWindow.on('maximize', scheduleSave);
  mainWindow.on('unmaximize', scheduleSave);

  // Закрытие окна прячет приложение в трей (звонки и сообщения продолжают работать)
  mainWindow.on('close', (e) => {
    saveWindowState();
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
      hintTrayOnce();
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });

  const wc = mainWindow.webContents;

  wc.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.protocol === 'https:' || u.protocol === 'http:') shell.openExternal(url);
    } catch (e) {}
    return { action: 'deny' };
  });

  wc.on('will-navigate', (event, url) => {
    try {
      const u = new URL(url);
      if (HOST_ORIGINS.has(u.origin)) return;
      event.preventDefault();
      if (u.protocol === 'https:' || u.protocol === 'http:') shell.openExternal(url);
    } catch (e) { event.preventDefault(); }
  });

  wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    if (errorCode === -3) return; // ERR_ABORTED
    const cur = wc.getURL();
    if (cur.startsWith('file://')) return; // уже на офлайн-странице
    mainWindow.loadFile(OFFLINE_HTML).catch(() => {});
  });

  wc.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      wc.toggleDevTools();
      event.preventDefault();
    }
  });

  attachContextMenu(mainWindow);
  mainWindow.loadURL(APP_URL).catch(() => {});
}

// ---------- App lifecycle ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.on('before-quit', () => { isQuitting = true; });

  app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID);
    nativeTheme.themeSource = 'dark';
    setupSession();
    buildMenu();
    createTray();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else showMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (isQuitting) app.quit();
  });
}
