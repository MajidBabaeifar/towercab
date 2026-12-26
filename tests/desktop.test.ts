import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isExternalLink, isOwnUrl } from '../desktop/guard.mjs';
import { appArmorFix, appArmorProfile, launchApp } from '../src/cli/app.ts';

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
