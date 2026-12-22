// Transparent, always-on-top, click-through desktop window hosting the Dream Journey overlay page.
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { agentLink } = require('./paseo-link.js');
const { computeExpandedBounds, computeCollapsedBounds, collapsedOrigin } = require('./window-layout.js');
const { createPaseoSessionBridge, readPaseoConfig } = require('./paseo-sessions.js');
const characters = require('../spike/pose-viewer/characters.json');

// Once Windows reports the window as occluded (screen lock/sleep, a full-screen app, being
// parked off-screen), Chromium stops delivering mousedown to this non-focusable transparent
// window after it reappears: she ignores clicks and drags, and looks hung. Opt out.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const OVERLAY_URL =process.env.OVERLAY_URL || 'http://127.0.0.1:9870/?overlay=1';
const WIDTH = 360, HEIGHT = 480, PANEL_WIDTH = 340, MARGIN = 12;
const captureArg = process.argv.indexOf('--capture'); // dev aid: --capture <file.png> saves a screenshot after 20 s
const capturePath = captureArg > 0 ? process.argv[captureArg + 1] : null;

let win = null, tray = null, dragTimer = null, muted = false;
let panelOpen = false, panelExpanded = false, panelSide = 'left', overlayMode = 'character';
let paseoBridge = null;

const PASEO_HOME = process.env.PASEO_HOME || path.join(os.homedir(), '.paseo');
const PASEO_EXE = process.env.PASEO_EXE || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Paseo', 'Paseo.exe');
const positionFile = () => path.join(app.getPath('userData'), 'position.json');
const characterFile = () => path.join(app.getPath('userData'), 'character.json');
const modeFile = () => path.join(app.getPath('userData'), 'mode.json');
const CHARACTER_ID = /^[a-z0-9-]{1,60}$/;
const VALID_MODES = new Set(['character', 'tasks']);

function loadOverlayMode() {
  try {
    const { mode } = JSON.parse(fs.readFileSync(modeFile(), 'utf8'));
    if (VALID_MODES.has(mode)) return mode;
  } catch { /* nothing saved yet */ }
  return 'character';
}

function saveOverlayMode(mode) {
  if (!VALID_MODES.has(mode)) return;
  overlayMode = mode;
  try { fs.writeFileSync(modeFile(), JSON.stringify({ mode })); } catch { /* ignore */ }
  if (tray) buildTrayMenu();
}

// Start on the character picked last time (the page validates it against characters.json).
function startUrl() {
  try {
    const { id } = JSON.parse(fs.readFileSync(characterFile(), 'utf8'));
    if (CHARACTER_ID.test(id)) {
      const url = new URL(OVERLAY_URL);
      if (characters.find((character) => character.id === id)?.renderer === 'live2d') {
        url.pathname = new URL('./live2d.html', url).pathname;
      }
      url.searchParams.set('character', id);
      return url.toString();
    }
  } catch { /* nothing saved yet */ }
  return OVERLAY_URL;
}

function initialPosition() {
  try {
    const { x, y } = JSON.parse(fs.readFileSync(positionFile(), 'utf8'));
    const fits = screen.getAllDisplays().some(({ workArea: a }) =>
      x >= a.x && y >= a.y && x + WIDTH <= a.x + a.width && y + HEIGHT <= a.y + a.height);
    if (Number.isFinite(x) && Number.isFinite(y) && fits) return { x, y };
  } catch { /* no saved position yet */ }
  const a = screen.getPrimaryDisplay().workArea;
  return { x: a.x + a.width - WIDTH - MARGIN, y: a.y + a.height - HEIGHT };
}

function savePosition() {
  if (!win) return;
  const [x, y] = win.getPosition();
  const origin = collapsedOrigin({ x, y, panelWidth: PANEL_WIDTH, panelOpen: panelOpen && panelExpanded, side: panelSide });
  fs.writeFileSync(positionFile(), JSON.stringify(origin));
}

let intendedSize = { width: WIDTH, height: HEIGHT };

function applyBounds(bounds) {
  if (!win) return;
  intendedSize = { width: Math.round(bounds.width), height: Math.round(bounds.height) };
  win.setResizable(true);
  win.setBounds({ x: Math.round(bounds.x), y: Math.round(bounds.y), ...intendedSize });
  win.setResizable(false);
}

// expand=false keeps the window as-is (Tasks mode draws the chat over the card's own spot).
function setPanelState(open, expand = true) {
  if (!win) return { open: false, side: panelSide };
  const wantOpen = !!open;
  if (wantOpen === panelOpen) return { open: panelOpen, side: panelSide };
  const current = win.getBounds();
  const workArea = screen.getDisplayMatching(current).workArea;
  if (wantOpen) {
    panelOpen = true;
    panelExpanded = !!expand;
    if (panelExpanded) {
      const expanded = computeExpandedBounds({
        x: current.x, y: current.y, collapsedWidth: WIDTH, height: HEIGHT, panelWidth: PANEL_WIDTH, workArea,
      });
      panelSide = expanded.side;
      applyBounds(expanded);
    }
    win.setFocusable(true);
    win.setIgnoreMouseEvents(false, { forward: true });
    win.focus();
  } else {
    panelOpen = false;
    if (win.isFocused()) win.blur();
    win.setFocusable(false);
    if (panelExpanded) {
      applyBounds(computeCollapsedBounds({
        x: current.x, y: current.y, collapsedWidth: WIDTH, height: HEIGHT, panelWidth: PANEL_WIDTH, side: panelSide, workArea,
      }));
    }
    panelExpanded = false;
    win.setIgnoreMouseEvents(true, { forward: true });
  }
  return { open: panelOpen, side: panelSide };
}

function trayIcon() {
  const size = 16, bgra = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    const inside = (px - 7.5) ** 2 + (py - 7.5) ** 2 <= 49, i = (py * size + px) * 4;
    if (inside) bgra.set([0xe6, 0x7a, 0xb4, 0xff], i); // lilac dot
  }
  return nativeImage.createFromBitmap(bgra, { width: size, height: size });
}

function buildTrayMenu() {
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: 'Show running tasks',
      type: 'checkbox',
      checked: overlayMode === 'tasks',
      click: (item) => {
        const next = item.checked ? 'tasks' : 'character';
        saveOverlayMode(next);
        win?.webContents.send('overlay:mode', next);
      },
    },
    { label: 'Mute voice', type: 'checkbox', checked: muted, click: (item) => { muted = item.checked; win.webContents.send('overlay:mute', muted); } },
    { label: overlayHidden ? 'Show' : 'Hide', click: () => { overlayHidden ? restoreOverlay() : minimizeOverlay(); } },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
}

function createWindow() {
  overlayMode = loadOverlayMode();
  win = new BrowserWindow({
    ...initialPosition(), width: WIDTH, height: HEIGHT,
    transparent: true, frame: false, resizable: false, skipTaskbar: true, focusable: false,
    hasShadow: false, alwaysOnTop: true, show: false, backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true,
      autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(true, 'floating');
  win.setIgnoreMouseEvents(true, { forward: true });
  // With fractional display scaling Windows can create a non-resizable transparent window
  // larger than requested (e.g. 384x492 at 150%); pin the exact size the layout math assumes.
  applyBounds({ ...win.getBounds(), width: WIDTH, height: HEIGHT });

  const origin = new URL(OVERLAY_URL).origin;
  win.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) {
      event.preventDefault();
      return;
    }
    if (panelOpen) setPanelState(false);
    paseoBridge?.unsubscribeMessages();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('did-fail-load', (_e, _code, _desc, _url, isMainFrame) => {
    if (isMainFrame) setTimeout(() => win.loadURL(startUrl()), 3000); // voice server not up yet
  });
  win.once('ready-to-show', () => win.showInactive());
  win.loadURL(startUrl());

  if (capturePath) setTimeout(async () => {
    fs.writeFileSync(capturePath, (await win.webContents.capturePage()).toPNG());
    console.log('captured', capturePath);
  }, 20000);
}

// Opens (or focuses) the agent in the running Paseo app via its internal deep link.
ipcMain.on('overlay:open-agent', (_e, agentId) => {
  let serverId = '';
  try { serverId = fs.readFileSync(path.join(PASEO_HOME, 'server-id'), 'utf8').trim(); } catch { return; }
  const link = agentLink(serverId, String(agentId));
  if (!link || !fs.existsSync(PASEO_EXE)) return;
  spawn(PASEO_EXE, [link], { detached: true, stdio: 'ignore' }).unref();
});
ipcMain.on('overlay:character', (_e, id) => {
  if (CHARACTER_ID.test(id)) fs.writeFileSync(characterFile(), JSON.stringify({ id }));
});
ipcMain.handle('overlay:get-mute', () => muted);
ipcMain.handle('overlay:get-mode', () => overlayMode);
ipcMain.on('overlay:set-mode', (_e, mode) => saveOverlayMode(String(mode)));
ipcMain.handle('overlay:panel-open', (_e, open, expand) =>
  (open && overlayHidden) ? { open: false, side: panelSide } : setPanelState(open, expand !== false));
ipcMain.on('overlay:interactive', (_e, on) => {
  if (!win || overlayHidden) return;
  win.setIgnoreMouseEvents(!on, { forward: true });
});
ipcMain.on('overlay:drag-start', () => {
  if (!win) return;
  const cursor = screen.getCursorScreenPoint(), [wx, wy] = win.getPosition();
  const offset = { x: cursor.x - wx, y: cursor.y - wy };
  clearInterval(dragTimer);
  dragTimer = setInterval(() => {
    const p = screen.getCursorScreenPoint();
    // setPosition at fractional display scaling (e.g. 150%) rounds the size up on every
    // call, so a drag grows the window; setBounds re-asserts the intended size each tick.
    // Keep her fully on the display under the cursor, so later panel open/close
    // never has to pull the window back on-screen (which visibly shifts her).
    const a = screen.getDisplayNearestPoint(p).workArea;
    const x = Math.max(a.x, Math.min(p.x - offset.x, a.x + a.width - intendedSize.width));
    const y = Math.max(a.y, Math.min(p.y - offset.y, a.y + a.height - intendedSize.height));
    win.setBounds({ x, y, ...intendedSize });
  }, 16);
});
// "−" button / tray Hide: tuck the overlay away; the tray icon (click, or Show) brings it back.
// The window is parked far off-screen rather than hidden:
// - win.hide() + showInactive() makes Chromium swallow the first mousedown of this
//   non-focusable transparent window, so she silently stops responding to clicks;
// - Electron 45 crashed (access violation) twice while testing setOpacity(0) + full click-through.
let overlayHidden = false, parkedFrom = null;
function minimizeOverlay() {
  if (!win || overlayHidden) return;
  clearInterval(dragTimer);
  dragTimer = null;
  if (panelOpen) setPanelState(false);
  overlayHidden = true;
  parkedFrom = win.getBounds();
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  win.setIgnoreMouseEvents(true, { forward: true });
  win.setBounds({ ...intendedSize, x: left - intendedSize.width - 4000, y: parkedFrom.y });
  win.webContents.send('overlay:visibility', false);
  buildTrayMenu();
}
function restoreOverlay() {
  if (!win || !overlayHidden) return;
  overlayHidden = false;
  const a = screen.getDisplayNearestPoint(parkedFrom).workArea;
  const x = Math.max(a.x, Math.min(parkedFrom.x, a.x + a.width - intendedSize.width));
  const y = Math.max(a.y, Math.min(parkedFrom.y, a.y + a.height - intendedSize.height));
  win.setBounds({ ...intendedSize, x, y });
  win.setIgnoreMouseEvents(true, { forward: true });
  win.webContents.send('overlay:visibility', true);
  buildTrayMenu();
}
ipcMain.on('overlay:minimize', minimizeOverlay);
ipcMain.on('overlay:drag-end', () => {
  clearInterval(dragTimer);
  dragTimer = null;
  savePosition();
});

ipcMain.handle('overlay:list-sessions', () => paseoBridge ? paseoBridge.listSessions() : { ok: false, connected: false, sessions: [] });
ipcMain.handle('overlay:get-messages', (_e, agentId) => paseoBridge ? paseoBridge.getMessages(String(agentId)) : { ok: false, messages: [] });
ipcMain.handle('overlay:send-message', (_e, agentId, text) => paseoBridge ? paseoBridge.sendMessage(String(agentId), String(text)) : { ok: false, error: 'Bridge unavailable' });
ipcMain.handle('overlay:subscribe-session', (_e, agentId) => paseoBridge ? paseoBridge.subscribeMessages(String(agentId)) : { ok: false });
ipcMain.on('overlay:unsubscribe-session', () => paseoBridge?.unsubscribeMessages());

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(() => {
    const paseoCfg = readPaseoConfig(PASEO_HOME);
    paseoBridge = createPaseoSessionBridge({
      ...paseoCfg,
      onEvent: (payload) => {
        if (win && !win.isDestroyed()) win.webContents.send('overlay:session-event', payload);
      },
    });
    createWindow();
    tray = new Tray(trayIcon());
    tray.setToolTip('Dream Journey (click to show)');
    tray.on('click', restoreOverlay);
    buildTrayMenu();
  });
  app.on('before-quit', () => { paseoBridge?.dispose(); });
  app.on('window-all-closed', () => app.quit());
}
