import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { isExternalLink, isOwnUrl } from '../desktop/guard.mjs';
import { notices } from '../desktop/notices.mjs';
import { appArmorFix, appArmorProfile, entryPath, execArg, installDesktopEntry, launchApp } from '../src/cli/app.ts';

test("desktop: the window keeps to tcb's own address", () => {
  const base = 'http://127.0.0.1:7420/?token=t';
  assert.equal(isOwnUrl(base, 'http://127.0.0.1:7420/#/WI-3/outputs'), true);
  assert.equal(isOwnUrl(base, 'http://127.0.0.1:7421/'), false);
  assert.equal(isOwnUrl(base, 'https://github.com/x/y/pull/1'), false);
  assert.equal(isOwnUrl(base, 'file:///etc/passwd'), false);
  assert.equal(isOwnUrl('http://example.com/', 'http://example.com/'), false);
  assert.equal(isExternalLink('https://github.com/x/y/pull/1'), true);
  assert.equal(isExternalLink('file:///etc/passwd'), false);
});

const TOKEN = 'secret-token-123';
const URL_ = `http://127.0.0.1:7420/?token=${TOKEN}`;

/** A temp home, an executable fake Electron and a fake opener that records the address it got. */
function fakes(electronBody: string, openerExit = 0, restricted = true) {
  const dir = mkdtempSync(join(tmpdir(), 'tcb-app-'));
  const script = (name: string, body: string) => {
    const p = join(dir, name);
    writeFileSync(p, `#!/bin/sh\n${body}\n`);
    chmodSync(p, 0o755);
    return p;
  };
  writeFileSync(join(dir, 'userns'), restricted ? '1\n' : '0\n');
  mkdirSync(join(dir, 'apparmor.d'));
  return {
    home: join(dir, 'home'),
    electron: script('electron', `echo "$@" > "${dir}/args"\n${electronBody}`),
    opener: [script('open', `echo "$1" > "${dir}/opened"\nexit ${openerExit}`)],
    host: { platform: 'linux' as const, usernsFile: join(dir, 'userns'), apparmorDir: join(dir, 'apparmor.d') },
    opened: () => (existsSync(join(dir, 'opened')) ? readFileSync(join(dir, 'opened'), 'utf8').trim() : null),
    args: () => readFileSync(join(dir, 'args'), 'utf8'),
  };
}

test('desktop: tcb app returns once the window is up', async () => {
  const f = fakes('touch "$TCB_READY_FILE"\nexec sleep 3');
  const t0 = Date.now();
  const r = await launchApp(URL_, f.home, { ...f, waitMs: 5000 });
  assert.equal(r.opened, 'window');
  assert.equal(r.message, '');
  assert.ok(Date.now() - t0 < 4000, 'it returns as soon as the window is up');
  assert.equal(f.opened(), null, 'no browser');
  assert.doesNotMatch(f.args(), /--no-sandbox/);
  assert.doesNotMatch(f.args(), new RegExp(TOKEN), 'the address is not on the command line');

  // neither up nor gone: it leaves Electron starting and says where the page is
  const slow = fakes('exec sleep 2');
  const s = await launchApp(URL_, slow.home, { ...slow, waitMs: 300 });
  assert.equal(s.opened, 'starting');
  assert.match(s.message, /taking longer than usual.*http:\/\/127\.0\.0\.1:7420\/\?token=/);
});

test('desktop: tcb app opens the browser and says how to allow the window when AppArmor stops it', async () => {
  const f = fakes(`echo "FATAL: No usable sandbox! loading $TCB_URL" >&2\nkill -TRAP $$`);
  const r = await launchApp(URL_, f.home, f);
  assert.equal(r.opened, 'browser');
  assert.equal(f.opened(), URL_);
  assert.match(r.message, /opened the page in your browser/);
  assert.match(r.message, /AppArmor/);
  assert.ok(r.message.includes(`profile towercab-electron "${f.electron}" flags=(unconfined) {`));
  assert.ok(r.message.includes(appArmorFix(f.electron)));
  assert.match(appArmorFix(f.electron), /sudo tee \/etc\/apparmor\.d\/towercab-electron > \/dev\/null && sudo apparmor_parser -r /);
  assert.doesNotMatch(r.message, /sysctl|apparmor_restrict_unprivileged_userns|--no-sandbox/);
  assert.ok(r.message.includes(join(f.home, 'run', 'app.log')));
  assert.doesNotMatch(r.message, new RegExp(TOKEN));
  const log = readFileSync(r.log, 'utf8');
  assert.match(log, /No usable sandbox/);
  assert.doesNotMatch(log, new RegExp(TOKEN), 'the token is taken out of the log');

  // a failure that is not the sandbox's, such as no display, is not blamed on AppArmor
  const display = fakes('echo "The platform failed to initialize.  Exiting." >&2\nexit 1');
  const d = await launchApp(URL_, display.home, display);
  assert.equal(d.opened, 'browser');
  assert.doesNotMatch(d.message, /AppArmor/);

  // once a profile names this Electron, AppArmor is not the cause
  writeFileSync(join(f.host.apparmorDir, 'towercab-electron'), appArmorProfile(f.electron).join('\n'));
  const again = await launchApp(URL_, f.home, f);
  assert.equal(again.opened, 'browser');
  assert.doesNotMatch(again.message, /AppArmor/);
  assert.match(again.message, /closed before it opened \(signal SIGTRAP\)/);
});

test('desktop: tcb app prints the address and fails only when nothing opens', async () => {
  const f = fakes('exit 1', 1, false);
  const r = await launchApp(URL_, f.home, f);
  assert.equal(r.opened, 'none');
  assert.match(r.message, /could not open its window or a browser/);
  assert.ok(r.message.includes(URL_), 'the address the person needs');
  assert.match(r.message, /closed before it opened \(exit code 1\)/);
  assert.doesNotMatch(r.message, /AppArmor/);

  // without Electron installed the browser still opens
  const g = fakes('exit 0');
  const m = await launchApp(URL_, g.home, { ...g, electron: null });
  assert.equal(m.opened, 'browser');
  assert.match(m.message, /optional package electron, which is not installed/);
});

test("desktop: tcb app puts Towercab's entry and icon in the person's data folder", () => {
  const data = mkdtempSync(join(tmpdir(), 'tcb-data-'));
  const home = '/srv/my flows/50% "done"$x\\y';
  installDesktopEntry(home, { platform: 'linux', env: { XDG_DATA_HOME: data }, node: '/opt/node 24/bin/node', tcb: '/src/towercab/src/cli/tcb.ts' });
  const file = join(data, 'applications', 'towercab.desktop');
  const entry = readFileSync(file, 'utf8');
  for (const line of ['[Desktop Entry]', 'Name=Towercab', 'Icon=towercab', 'StartupWMClass=towercab', 'StartupNotify=true', 'Terminal=false', 'X-Towercab=true'])
    assert.ok(entry.split('\n').includes(line), line);
  assert.ok(entry.includes(`Exec=env "PATH=/opt/node 24/bin" "/opt/node 24/bin/node" "/src/towercab/src/cli/tcb.ts" "--home" "/srv/my flows/50%% \\\\"done\\\\"\\\\$x\\\\\\\\y" "app"\n`), entry);
  assert.equal(execArg('a\nb'), '"a\\nb"');
  assert.doesNotMatch(entry, /token/i);
  const icon = join(data, 'icons', 'hicolor', 'scalable', 'apps', 'towercab.svg');
  assert.equal(readFileSync(icon, 'utf8'), readFileSync(new URL('../ui/public/favicon.svg', import.meta.url), 'utf8'), "a copy of the page's icon");

  // unchanged content is not written again
  utimesSync(file, new Date(0), new Date(0));
  installDesktopEntry(home, { platform: 'linux', env: { XDG_DATA_HOME: data }, node: '/opt/node 24/bin/node', tcb: '/src/towercab/src/cli/tcb.ts' });
  assert.equal(statSync(file).mtimeMs, 0, 'the same content is left alone');
  // a new home is
  installDesktopEntry('/srv/other', { platform: 'linux', env: { XDG_DATA_HOME: data }, node: '/n', tcb: '/t' });
  assert.match(readFileSync(file, 'utf8'), /^Exec=env "PATH=\/" "\/n" "\/t" "--home" "\/srv\/other" "app"$/m);

  // without $XDG_DATA_HOME (or with a relative one) it is ~/.local/share
  const user = mkdtempSync(join(tmpdir(), 'tcb-user-'));
  installDesktopEntry('/h', { platform: 'linux', env: { HOME: user, XDG_DATA_HOME: 'relative' }, node: '/n', tcb: '/t' });
  assert.ok(existsSync(join(user, '.local', 'share', 'applications', 'towercab.desktop')));

  // nothing on macOS or Windows
  const mac = mkdtempSync(join(tmpdir(), 'tcb-mac-'));
  for (const platform of ['darwin', 'win32'] as const) installDesktopEntry('/h', { platform, env: { XDG_DATA_HOME: mac, HOME: mac } });
  assert.deepEqual(readdirSync(mac), []);
});

test('desktop: tcb app keeps a towercab.desktop it did not write and never stops for a folder', () => {
  const data = mkdtempSync(join(tmpdir(), 'tcb-data-'));
  const file = join(data, 'applications', 'towercab.desktop');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '[Desktop Entry]\nName=Mine\n');
  installDesktopEntry('/h', { platform: 'linux', env: { XDG_DATA_HOME: data }, node: '/n', tcb: '/t' });
  assert.equal(readFileSync(file, 'utf8'), '[Desktop Entry]\nName=Mine\n');
  assert.equal(existsSync(join(data, 'icons')), false, 'nor the icon beside it');

  // a data folder that cannot be written: no error, and the window still starts
  const blocked = join(mkdtempSync(join(tmpdir(), 'tcb-data-')), 'file');
  writeFileSync(blocked, '');
  assert.doesNotThrow(() => installDesktopEntry('/h', { platform: 'linux', env: { XDG_DATA_HOME: blocked }, node: '/n', tcb: '/t' }));
});

test('desktop: the entry starts tcb app with the PATH of the terminal it was last started from', () => {
  const data = mkdtempSync(join(tmpdir(), 'tcb-data-'));
  const file = join(data, 'applications', 'towercab.desktop');
  const node = '/home/me/.local/node/bin/node';
  const exec = () => readFileSync(file, 'utf8').match(/^Exec=(.*)$/m)?.[1];
  const run = (PATH?: string) => installDesktopEntry('/h', { platform: 'linux', env: { XDG_DATA_HOME: data, PATH }, node, tcb: '/t' });

  // a terminal whose PATH lacks node's folder: it is added in front, the rest kept as it was
  run('/home/me/bin:/usr/bin:/bin');
  assert.equal(exec(), 'env "PATH=/home/me/.local/node/bin:/home/me/bin:/usr/bin:/bin" "/home/me/.local/node/bin/node" "/t" "--home" "/h" "app"');

  // started from the entry, PATH is the recorded one: nothing changes, nothing is written
  utimesSync(file, new Date(0), new Date(0));
  run('/home/me/.local/node/bin:/home/me/bin:/usr/bin:/bin');
  assert.equal(statSync(file).mtimeMs, 0, 'neither grows nor shrinks');

  // another terminal with another PATH: the last one wins
  run('/opt/tools/bin:/home/me/.local/node/bin:/usr/bin');
  assert.match(exec() ?? '', /^env "PATH=\/opt\/tools\/bin:\/home\/me\/.local\/node\/bin:\/usr\/bin" /);

  // a PATH with a space, a percent sign or a quote is quoted like any argument
  assert.equal(execArg(`PATH=${entryPath('/a b/50%:/q"x', node)}`), '"PATH=/home/me/.local/node/bin:/a b/50%%:/q\\\\"x"');
  assert.equal(entryPath(undefined, node), '/home/me/.local/node/bin');
});

// Runs the real desktop/main.mjs in node, with a stand-in for the electron module that writes down what is asked of
// it. TAKEN says another window holds the lock; `act` then plays the desktop's part.
const FAKE_ELECTRON = `
import { EventEmitter } from 'node:events';
import { appendFileSync } from 'node:fs';
const log = (...a) => appendFileSync(process.env.CALLS, JSON.stringify(a) + '\\n');
export const app = Object.assign(new EventEmitter(), {
  paths: { appData: '/cfg' },
  setDesktopName() {}, setName() {},
  getPath(n) { return this.paths[n]; },
  setPath(n, p) { this.paths[n] = p; },
  requestSingleInstanceLock(data) { log('lock', this.paths.userData, data); return !process.env.TAKEN; },
  releaseSingleInstanceLock() { log('release'); },
  whenReady: () => Promise.resolve(),
  exit(code) { process.exit(code); },
  quit() { log('quit'); process.exit(0); },
  setBadgeCount(n) { log('badge', n); return !process.env.BARE; },
});
export const ipcMain = new EventEmitter();
export class Notification extends EventEmitter {
  static isSupported() { return !process.env.BARE; }
  constructor(o) { super(); this.title = o.title; log('notify', o.title, o.body); (globalThis.shown ??= []).push(this); }
  show() {}
  close() { log('take back', this.title); }
}
export class BrowserWindow extends EventEmitter {
  constructor() {
    super();
    log('window', app.paths.userData);
    this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, send(...a) { log('send', ...a); } });
    globalThis.win = this;
  }
  async loadURL(u) { log('load', u); }
  isMinimized() { return !!this.minimized; }
  restore() { this.minimized = false; log('restore'); }
  show() { log('show'); }
  focus() { log('focus'); this.focused = !this.refuses; if (this.focused) this.emit('focus'); }
  isFocused() { return !!this.focused; }
  flashFrame(on) { log('flash', on); }
}
export const Menu = { setApplicationMenu() {} };
export const session = { defaultSession: { setPermissionRequestHandler() {} } };
export const shell = {};
globalThis.app = app;
globalThis.ipcMain = ipcMain;
// the page's list under Needs you, by title
globalThis.needs = async (...titles) => {
  ipcMain.emit('needs-you', { sender: win.webContents, senderFrame: { url: process.env.PAGE } }, titles.map((t) => ({ key: 'WI-' + t, title: t, reason: 'asks' })));
  await wait(150);
};
globalThis.wait = (ms) => new Promise((r) => setTimeout(r, ms));
globalThis.again = async (url, readyFile) => { app.emit('second-instance', {}, [], '/', { url, readyFile }); await wait(10); };
`;
const MAIN = fileURLToPath(new URL('../desktop/main.mjs', import.meta.url));

function desktop(act: string, env: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tcb-window-'));
  const calls = join(dir, 'calls');
  writeFileSync(calls, '');
  writeFileSync(join(dir, 'electron.mjs'), FAKE_ELECTRON);
  writeFileSync(
    join(dir, 'run.mjs'),
    `import { registerHooks } from 'node:module';
registerHooks({ resolve: (s, c, next) => (s === 'electron' ? { url: ${JSON.stringify(pathToFileURL(join(dir, 'electron.mjs')).href)}, format: 'module', shortCircuit: true } : next(s, c)) });
await import(${JSON.stringify(pathToFileURL(MAIN).href)});
await wait(10);
${act}
process.exit(0);
`,
  );
  const second = join(dir, 'second.ready');
  // stand-ins for the desktop's tools: the dock's settings, and a dock that starts once the file is there
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const [name, body] of [['gsettings', 'echo "$DOCK_SETTINGS"'], ['gdbus', `while [ ! -e "${dir}/dock" ]; do sleep 0.05; done\necho "The name com.canonical.Unity is owned by :1.9"`]]) writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [join(dir, 'run.mjs')], {
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...process.env, CALLS: calls, SECOND: second, TCB_URL: URL_, TCB_LOCK_DIR: '/h/run/window', TCB_READY_FILE: join(dir, 'first.ready'), PAGE: URL_, DOCK: join(dir, 'dock'), PATH: `${bin}:${process.env.PATH}`, ...env },
  });
  const seen = readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as unknown[]);
  return { status: r.status, stderr: r.stderr, calls: seen, named: (n: string) => seen.filter((c) => c[0] === n), answered: existsSync(second) };
}

test('desktop: a second start raises the open window and ends well', async () => {
  // the second start: hands over its address and ends, with no window
  const second = desktop('', { TAKEN: '1' });
  assert.equal(second.status, 0, second.stderr);
  assert.equal((second.calls[0][2] as { url: string }).url, URL_);
  assert.deepEqual(second.named('window'), []);

  // the open window: restored, in front, and it answers
  const open = desktop(`win.minimized = true; await again(${JSON.stringify(URL_)}, process.env.SECOND); await wait(700);`);
  assert.equal(open.status, 0, open.stderr);
  assert.equal(open.named('window').length, 1);
  assert.deepEqual(open.calls.slice(-4), [['restore'], ['show'], ['focus'], ['flash', false]]);
  assert.ok(open.answered);

  // where the desktop refuses the focus it asks for attention, until it gets it
  const refused = desktop(`win.refuses = true; await again(${JSON.stringify(URL_)}, process.env.SECOND); await wait(700); win.emit('focus');`);
  assert.deepEqual(refused.named('flash'), [['flash', true], ['flash', false]]);

  // tcb app: Electron ends first, the answer comes a moment later
  const f = fakes('(sleep 0.3; touch "$TCB_READY_FILE") &\nexit 0');
  const t0 = Date.now();
  const r = await launchApp(URL_, f.home, { ...f, waitMs: 5000 });
  assert.equal(r.opened, 'window');
  assert.equal(r.message, '');
  assert.ok(Date.now() - t0 < 4000, 'it does not wait out its 5 seconds');
  assert.equal(f.opened(), null, 'no browser');
  assert.doesNotMatch(f.args(), new RegExp(`${TOKEN}|7420`));
  assert.doesNotMatch(readFileSync(r.log, 'utf8'), new RegExp(TOKEN));
});

test('desktop: a second start that gets no answer from the open window opens the browser', async () => {
  const f = fakes('exit 0');
  const r = await launchApp(URL_, f.home, { ...f, waitMs: 300 });
  assert.equal(r.opened, 'browser');
  assert.equal(f.opened(), URL_);
});

test('desktop: the open window loads again only when the address changed or the page is gone', () => {
  const next = 'http://127.0.0.1:7999/?token=new';
  const r = desktop(`
    await again(${JSON.stringify(URL_)});
    await again(${JSON.stringify(next)});
    await again(${JSON.stringify(next)});
    win.webContents.emit('render-process-gone');
    await again(${JSON.stringify(next)});
    win.webContents.emit('did-fail-load', {}, -102, '', '', true);
    await again(${JSON.stringify(next)});
    await again('https://example.com/');
  `);
  assert.deepEqual(r.named('load').map((c) => c[1]), [URL_, next, next, next], r.stderr);
  assert.equal(r.named('window').length, 1);
});

test("desktop: the window's lock is the home's own and is released when it closes", async () => {
  const r = desktop("win.emit('closed'); app.emit('window-all-closed');");
  assert.equal(r.calls[0][0], 'lock');
  assert.equal(r.calls[0][1], '/h/run/window');
  assert.deepEqual(r.named('window'), [['window', join('/cfg', 'tcb')]], "the page's settings stay in their folder");
  assert.deepEqual(r.calls.slice(-2), [['release'], ['quit']]);

  // tcb app gives each home a folder of its own
  const dirs: string[] = [];
  for (let i = 0; i < 2; i++) {
    const f = fakes('echo "$TCB_LOCK_DIR" >&2\ntouch "$TCB_READY_FILE"');
    const w = await launchApp(URL_, f.home, f);
    dirs.push(readFileSync(w.log, 'utf8').trim());
    assert.equal(dirs[i], join(f.home, 'run', 'window'));
    assert.ok(statSync(dirs[i]).isDirectory());
  }
  assert.notEqual(dirs[0], dirs[1]);
});

test('desktop: a warning about a page that did not load names no address', () => {
  const r = desktop(`process.emitWarning('Failed to load URL: ${URL_} with error: ERR_CONNECTION_REFUSED', 'electron'); await wait(20);`);
  assert.match(r.stderr, /electron: Failed to load URL: <address> with error: ERR_CONNECTION_REFUSED/);
  assert.doesNotMatch(r.stderr, new RegExp(TOKEN));
});

test('desktop: a notification goes away when its item no longer needs you, and comes back when it does', () => {
  const r = desktop(`
    await needs('old'); await needs('old', 'a', 'b'); await needs('old', 'b');
    await needs('old', 'b');           // the page was loaded again
    shown[1].emit('close');            // b: dismissed by the person
    await needs('old'); await needs('old', 'a'); win.emit('closed');
  `);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls.filter((c) => ['notify', 'take back'].includes(c[0] as string)), [
    ['notify', 'a', 'Needs you: asks'], ['notify', 'b', 'Needs you: asks'],
    ['take back', 'a'],
    ['notify', 'a', 'Needs you: asks'], ['take back', 'a'],
  ]);

  // the page in a browser: one it dismissed late is not the newer one of the same item
  const closed: string[] = [];
  const made: { close(): void }[] = [];
  const list = notices((i) => {
    const n = { close: () => void closed.push(i.key) };
    made.push(n);
    return n;
  });
  const a = { key: 'a', title: 'A', reason: 'asks' };
  for (const items of [[], [a], [], [a]]) list.update(items);
  list.gone('a', made[0]);
  assert.equal(list.size, 1);
  list.clear();
  assert.deepEqual(closed, ['a', 'a']);
  list.update([a]);
  assert.equal(made.length, 2, 'what needs you at the start is not announced');
});

test('desktop: a click on a notification opens its item in the window', () => {
  const r = desktop("await needs(); await needs('a'); shown[0].emit('click'); await wait(20);");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.named('send'), [['send', 'open-item', 'WI-a']]);
  assert.equal(r.named('focus').length, 1);
});

const LINUX = { skip: process.platform === 'linux' ? false : 'the number is for Linux' };
const badges = (r: ReturnType<typeof desktop>) => r.named('badge').map((c) => c[1]);

test('desktop: the icon shows how many items need you', LINUX, () => {
  const r = desktop(`
    await needs('a', 'b'); await needs('b'); await needs(); await needs('c');
    shown[0].emit('close'); await wait(50);
    win.webContents.emit('render-process-gone');
    ipcMain.emit('needs-you', { sender: {}, senderFrame: { url: process.env.PAGE } }, [1, 2, 3]);
    ipcMain.emit('needs-you', { sender: win.webContents, senderFrame: { url: 'https://example.com/' } }, [1, 2, 3]);
  `);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(badges(r), [2, 1, 0, 1, 1, 0]);
});

test('desktop: the number is right in a dock that adds its own count', LINUX, () => {
  const schema = 'org.gnome.shell.extensions.dash-to-dock';
  const adds = `${schema} application-counter-overrides-notifications false`;
  const act = "await needs('a'); await needs('a', 'b'); await needs('a', 'b', 'c'); shown[0].emit('close'); await wait(600);";
  // what the dock lists is taken off: the last is 3 items with one notification left
  const r = desktop(act, { DOCK_SETTINGS: `${adds}\n${schema} show-icons-notifications-counter true` });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(badges(r).at(-1), 2);
  // a dock that does not count notifications adds nothing
  assert.equal(badges(desktop(act, { DOCK_SETTINGS: `${adds}\n${schema} show-icons-notifications-counter false` })).at(-1), 3);
});

test('desktop: the number is sent again when the dock starts', LINUX, () => {
  const r = desktop("await needs('a', 'b'); (await import('node:fs')).writeFileSync(process.env.DOCK, ''); await wait(600);");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(badges(r), [2, 2]);
});

test('desktop: a desktop without numbers or notifications works without errors', () => {
  // no gsettings, gdbus or sh either
  const r = desktop("await needs(); await needs('a', 'b'); await needs('b');", { BARE: '1', PATH: '/nowhere' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.deepEqual(r.named('notify'), []);
});
