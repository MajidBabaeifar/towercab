import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { isExternalLink, isOwnUrl } from '../desktop/guard.mjs';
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
  for (const line of ['[Desktop Entry]', 'Name=Towercab', 'Icon=towercab', 'StartupWMClass=towercab', 'Terminal=false', 'X-Towercab=true'])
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
