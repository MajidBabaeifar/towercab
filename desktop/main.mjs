// The tcb desktop app (UI-10): one window around tcb's local page. Started by `tcb app`.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, Notification, session, shell } from 'electron';
import { dockAdds, onDockStart } from './dock.mjs';
import { isExternalLink, isOwnUrl } from './guard.mjs';
import { notices } from './notices.mjs';

// the address carries the token: it comes in the environment, never on a command line or in the log
let url = process.env.TCB_URL;
const readyFile = process.env.TCB_READY_FILE;
const lockDir = process.env.TCB_LOCK_DIR;
for (const k of ['TCB_URL', 'TCB_READY_FILE', 'TCB_LOCK_DIR']) delete process.env[k];
if (!url || !lockDir || !isOwnUrl(url, url)) {
  console.error('tcb app: start it with `tcb app`, which passes the local address');
  app.exit(2);
}

// Electron warns with the whole address when a page does not load; what it writes is kept in the log
process.removeAllListeners('warning');
process.on('warning', (w) => console.error(`${w.name}: ${w.message.replace(/https?:\/\/\S+/g, '<address>')}`));

// the app id is `towercab`, so the desktop shows the icon and name of towercab.desktop, which `tcb app` installs
app.setDesktopName('towercab.desktop');
// One window per home. Electron's lock belongs to the userData folder at this moment, so it is taken in the home's
// own folder. A second start hands its address to the open window over the lock's private socket, and ends.
app.setPath('userData', lockDir);
const first = app.requestSingleInstanceLock({ url, readyFile });
// keep the page's stored settings in the folder the name `tcb` gave them
app.setPath('userData', join(app.getPath('appData'), 'tcb'));
app.setName('Towercab');
// no menu: Ctrl+W, Ctrl+T, Ctrl+R and the rest reach the focused terminal
Menu.setApplicationMenu(null);

/** Tells the `tcb app` that waits on this file that the window is really up. */
const tellReady = (file) => file && writeFileSync(file, '');

let win;
// the page is not there: it did not load, or its process died
let broken = false;

const linux = process.platform === 'linux';
// how many items are under Needs you
let needed = 0;
// the dock adds the notifications it lists to our number
let adds = false;

/** UI-10: the window owns its notifications, so they can be taken back after the page was loaded again. */
const listed = notices((item) => {
  if (!Notification.isSupported()) return null;
  const n = new Notification({ title: item.title, body: `Needs you: ${item.reason}` });
  const gone = () => {
    listed.gone(item.key, n);
    showNumber();
  };
  n.on('close', gone);
  n.on('failed', gone);
  n.on('click', () => {
    n.close();
    gone();
    if (!win) return;
    raise();
    win.webContents.send('open-item', item.key);
  });
  n.show();
  return n;
});

/** UI-59: the icon shows how many items need the person, whatever the dock counts itself. */
function sendNumber() {
  if (linux) app.setBadgeCount(adds ? Math.max(0, needed - listed.size) : needed);
}

/** Sends the number again when the dock's setting turns out to be another than it was. */
function checkDock() {
  if (!linux) return;
  void dockAdds().then((now) => {
    if (now === adds) return;
    adds = now;
    sendNumber();
  });
}

/** At once with what is known of the dock, and right after with what it says now. */
function showNumber() {
  sendNumber();
  checkDock();
}

function needsYou(items) {
  const before = `${needed} ${listed.size}`;
  needed = items.length;
  listed.update(items);
  if (`${needed} ${listed.size}` !== before) showNumber();
}

/** The page is gone, and with it the list the number stands for. */
function forget() {
  listed.clear();
  needed = 0;
  sendNumber();
}

function load() {
  broken = false;
  win.loadURL(url).catch(() => console.error('tcb app: the page did not load; is the tcb server running?'));
}

function lost() {
  broken = true;
  forget();
}

function open() {
  ipcMain.on('needs-you', (e, items) => {
    if (win && e.sender === win.webContents && isOwnUrl(url, e.senderFrame?.url)) needsYou(items);
  });
  if (linux) onDockStart(showNumber);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(['notifications', 'clipboard-sanitized-write'].includes(permission)));
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    title: 'Towercab',
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: fileURLToPath(new URL('preload.cjs', import.meta.url)) },
  });
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (isExternalLink(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, target) => {
    if (isOwnUrl(url, target)) return;
    e.preventDefault();
    if (isExternalLink(target)) void shell.openExternal(target);
  });
  win.once('ready-to-show', () => tellReady(readyFile));
  win.webContents.once('did-fail-load', () => tellReady(readyFile));
  win.webContents.on('did-fail-load', (_e, code, _text, _url, mainFrame) => {
    // -3: replaced by a newer load
    if (mainFrame && code !== -3) lost();
  });
  win.webContents.on('render-process-gone', lost);
  win.on('focus', () => {
    win.flashFrame(false);
    checkDock();
  });
  // a start from here on opens a window of its own
  win.on('closed', () => {
    win = undefined;
    forget();
    app.releaseSingleInstanceLock();
  });
  load();
}

/** Brings the window to the front, or asks for attention where the desktop does not let a program do that. */
function raise() {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  setTimeout(() => {
    if (win && !win.isFocused()) win.flashFrame(true);
  }, 500);
}

/** `tcb app` was started again: keep the page unless its address or key changed, or it is not there. */
function again(next) {
  if (!win) return;
  if (isOwnUrl(next.url, next.url) && (next.url !== url || broken)) {
    url = next.url;
    load();
  }
  raise();
  tellReady(next.readyFile);
}

if (first) {
  const opened = app.whenReady().then(open);
  app.on('second-instance', (_e, _argv, _cwd, next) => void opened.then(() => again(next)));
  app.on('window-all-closed', () => app.quit());
} else {
  app.exit(0);
}
