// The tcb desktop app (UI-10): one window around tcb's local page. Started by `tcb app`.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, Menu, session, shell } from 'electron';
import { isExternalLink, isOwnUrl } from './guard.mjs';

// the address carries the token: it comes in the environment, never on a command line or in the log
const url = process.env.TCB_URL;
const readyFile = process.env.TCB_READY_FILE;
delete process.env.TCB_URL;
if (!url || !isOwnUrl(url, url)) {
  console.error('tcb app: start it with `tcb app`, which passes the local address');
  app.exit(2);
}

// the app id is `towercab`, so the desktop shows the icon and name of towercab.desktop, which `tcb app` installs
app.setDesktopName('towercab.desktop');
// keep the page's stored settings in the folder the name `tcb` gave them
app.setPath('userData', join(app.getPath('appData'), 'tcb'));
app.setName('Towercab');
// no menu: Ctrl+W, Ctrl+T, Ctrl+R and the rest reach the focused terminal
Menu.setApplicationMenu(null);

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'notifications'));
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    title: 'Towercab',
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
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
  // tells `tcb app` the window is really up
  const ready = () => readyFile && writeFileSync(readyFile, '');
  win.once('ready-to-show', ready);
  win.webContents.once('did-fail-load', ready);
  win.loadURL(url).catch(() => console.error('tcb app: the page did not load; is the tcb server running?'));
});

app.on('window-all-closed', () => app.quit());
