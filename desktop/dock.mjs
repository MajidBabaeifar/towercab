// UI-59: what the number on the icon depends on in the dock of Ubuntu (and Dash to Dock), read with GLib's own
// tools. Where they or the dock are missing, nothing happens and the number is sent as it is.
import { execFile, spawn } from 'node:child_process';

const SCHEMA = 'org.gnome.shell.extensions.dash-to-dock';

/** True when the dock adds its count of notifications to the app's own number, which is not its default. */
export function dockAdds() {
  return new Promise((done) => {
    execFile('gsettings', ['list-recursively', SCHEMA], { timeout: 5000 }, (err, out) => {
      const off = (key) => new RegExp(` ${key} false$`, 'm').test(out ?? '');
      done(!err && off('application-counter-overrides-notifications') && !off('show-icons-notifications-counter'));
    });
  });
}

/** Calls `started` each time a dock starts: it forgets every number then, also after the screen was locked. */
export function onDockStart(started) {
  // a dock that shows numbers owns this name; the shell ends the watch when this program is gone, however it ended
  const p = spawn('sh', ['-c', 'gdbus monitor --session --dest com.canonical.Unity & cat > /dev/null; kill $!'], { stdio: ['pipe', 'pipe', 'ignore'] });
  p.on('error', () => {});
  p.stdin.on('error', () => {});
  p.stdout.on('data', (text) => {
    if (/ is owned by /.test(String(text))) started();
  });
}
