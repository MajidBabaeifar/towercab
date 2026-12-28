// `tcb app` (UI-10): open the desktop window on the running server's page, or the browser and say why.

import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WAIT_MS = 5000;
const PROFILE = 'towercab-electron';

/** Where AppArmor's settings live; tests point it at a temp folder. */
export interface Host {
  platform: NodeJS.Platform;
  usernsFile: string;
  apparmorDir: string;
}
const HOST: Host = { platform: process.platform, usernsFile: '/proc/sys/kernel/apparmor_restrict_unprivileged_userns', apparmorDir: '/etc/apparmor.d' };

/** The Electron binary's real path, or null when the optional dependency is not installed. */
export function findElectron(): string | null {
  try {
    // the electron package resolves to its binary's path; it throws when the binary was not downloaded
    return realpathSync(createRequire(import.meta.url)('electron') as string);
  } catch {
    return null;
  }
}

/** AppArmor stops this binary from making the user namespace its sandbox needs (Ubuntu 24.04 and later). */
export function appArmorBlocks(electron: string, host: Host = HOST): boolean {
  if (host.platform !== 'linux') return false;
  try {
    if (readFileSync(host.usernsFile, 'utf8').trim() !== '1') return false;
  } catch {
    return false;
  }
  try {
    for (const f of readdirSync(host.apparmorDir)) {
      try {
        if (readFileSync(join(host.apparmorDir, f), 'utf8').includes(electron)) return false;
      } catch {
        // a folder or a file we may not read
      }
    }
  } catch {
    // no profiles at all
  }
  return true;
}

/** The AppArmor profile that lets exactly this binary use user namespaces. */
export function appArmorProfile(electron: string): string[] {
  return ['abi <abi/4.0>,', 'include <tunables/global>', `profile ${PROFILE} "${electron}" flags=(unconfined) {`, '  userns,', '}'];
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** One command the person runs to install the profile; Towercab never runs it. */
export function appArmorFix(electron: string): string {
  const file = `/etc/apparmor.d/${PROFILE}`;
  return `printf '%s\\n' ${appArmorProfile(electron).map(shellQuote).join(' ')} | sudo tee ${file} > /dev/null && sudo apparmor_parser -r ${file}`;
}

/** Quotes one Exec argument by the Desktop Entry rules: in double quotes with `"`, `$`, backquote and backslash
 * escaped; then the file's own string escapes (backslash doubled, newline as \n) and `%%` for a percent sign. */
export function execArg(arg: string): string {
  const quoted = `"${arg.replace(/["`$\\]/g, '\\$&')}"`;
  return quoted.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t').replace(/\r/g, '\\r').replace(/%/g, '%%');
}

/** The PATH the entry runs with: the one `tcb app` got from its terminal, with node's own folder in it. Started
 * from the entry it is the same again, so the entry neither shrinks nor grows. */
export function entryPath(path: string | undefined, node: string): string {
  const dirs = path ? path.split(':') : [];
  return (dirs.includes(dirname(node)) ? dirs : [dirname(node), ...dirs]).join(':');
}

/** The app list's entry for the window of this home: `tcb app` again, by absolute paths and with the terminal's
 * PATH, so a server it starts finds the same tools; without the token. */
export function desktopEntry(node: string, tcb: string, home: string, path: string): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Towercab',
    'Comment=Run a team of coding agents from one page',
    `Exec=env ${[`PATH=${path}`, node, tcb, '--home', home, 'app'].map(execArg).join(' ')}`,
    'Icon=towercab',
    'StartupWMClass=towercab',
    // the desktop then passes the permission to come to the front, which the second start hands on
    'StartupNotify=true',
    'Terminal=false',
    'Categories=Development;',
    'X-Towercab=true',
    '',
  ].join('\n');
}

export interface EntryOptions {
  platform?: NodeJS.Platform;
  /** the environment that names the data folder and gives the PATH; tests pass their own */
  env?: NodeJS.ProcessEnv;
  node?: string;
  tcb?: string;
}

/** Puts towercab.desktop and the icon in the person's own data folder on Linux, so the desktop shows Towercab's
 * icon and name (UI-10). Writes only what differs, keeps an entry it did not write, and never throws. */
export function installDesktopEntry(home: string, o: EntryOptions = {}): void {
  if ((o.platform ?? process.platform) !== 'linux') return;
  const env = o.env ?? process.env;
  // the XDG rule: a relative or empty $XDG_DATA_HOME is ignored
  const data = env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : join(env.HOME || homedir(), '.local', 'share');
  const entry = join(data, 'applications', 'towercab.desktop');
  try {
    if (existsSync(entry) && !/^X-Towercab=true$/m.test(readFileSync(entry, 'utf8'))) return;
    writeIfChanged(join(data, 'icons', 'hicolor', 'scalable', 'apps', 'towercab.svg'), readFileSync(join(ROOT, 'ui', 'public', 'favicon.svg'), 'utf8'));
    const node = o.node ?? process.execPath;
    writeIfChanged(entry, desktopEntry(node, o.tcb ?? join(ROOT, 'src', 'cli', 'tcb.ts'), home, entryPath(env.PATH, node)));
  } catch {
    // a folder we may not write: the window opens all the same, only with the generic icon
  }
}

function writeIfChanged(file: string, content: string): void {
  try {
    if (readFileSync(file, 'utf8') === content) return;
  } catch {
    // not there yet
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function defaultOpener(): string[] {
  if (process.platform === 'darwin') return ['open'];
  if (process.platform === 'win32') return ['cmd', '/c', 'start', '""'];
  return ['xdg-open'];
}

/** Hands the address to the browser; true when the opener took it (or is still busy opening it). */
function openBrowser(opener: string[], url: string): Promise<boolean> {
  return new Promise((done) => {
    const p = spawn(opener[0], [...opener.slice(1), url], { stdio: 'ignore', detached: true });
    const t = setTimeout(() => {
      p.unref();
      done(true);
    }, 3000);
    p.on('error', () => {
      clearTimeout(t);
      done(false);
    });
    p.on('exit', (code) => {
      clearTimeout(t);
      done(code === 0);
    });
  });
}

type Started = { kind: 'ready' } | { kind: 'exited'; code: number | null; signal: string | null } | { kind: 'failed'; error: string } | { kind: 'slow' };

function startElectron(electron: string, url: string, runDir: string, log: string, waitMs: number): Promise<Started> {
  const ready = join(runDir, `app-${process.pid}.ready`);
  rmSync(ready, { force: true });
  // Electron keeps the lock of this home's one window here
  const lock = join(runDir, 'window');
  mkdirSync(lock, { recursive: true, mode: 0o700 });
  // emptied, then appended to: a window already open writes to the same file
  writeFileSync(log, '', { mode: 0o600 });
  const fd = openSync(log, 'a');
  const env: NodeJS.ProcessEnv = { ...process.env, TCB_URL: url, TCB_READY_FILE: ready, TCB_LOCK_DIR: lock };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [join(ROOT, 'desktop', 'main.mjs')], { detached: true, stdio: ['ignore', fd, fd], env });
  closeSync(fd);
  return new Promise((done) => {
    const t0 = Date.now();
    const finish = (r: Started) => {
      clearInterval(poll);
      child.removeAllListeners();
      rmSync(ready, { force: true });
      if (r.kind === 'ready' || r.kind === 'slow') child.unref();
      done(r);
    };
    // exit 0: it handed over to the window already open, which writes the ready file once it is in front
    let handedOver = false;
    const poll = setInterval(() => {
      if (existsSync(ready)) finish({ kind: 'ready' });
      else if (Date.now() - t0 >= waitMs) finish(handedOver ? { kind: 'exited', code: 0, signal: null } : { kind: 'slow' });
    }, 100);
    child.on('error', (e) => finish({ kind: 'failed', error: e.message }));
    child.on('exit', (code, signal) => {
      if (code === 0) handedOver = true;
      else finish({ kind: 'exited', code, signal });
    });
  });
}

export interface Launched {
  /** window: the app is up; browser: the page opened there instead; starting: the window is slow; none: nothing opened */
  opened: 'window' | 'browser' | 'starting' | 'none';
  /** what to tell the person; empty when the window is up */
  message: string;
  log: string;
}

export interface LaunchOptions {
  /** the Electron binary; null when it is not installed */
  electron?: string | null;
  /** the command that opens an address in the default browser */
  opener?: string[];
  host?: Host;
  waitMs?: number;
}

export async function launchApp(url: string, home: string, o: LaunchOptions = {}): Promise<Launched> {
  const runDir = join(home, 'run');
  mkdirSync(runDir, { recursive: true });
  const log = join(runDir, 'app.log');
  const electron = o.electron === undefined ? findElectron() : o.electron;
  let why: string;
  if (!electron) {
    why = 'The desktop window needs the optional package electron, which is not installed (run `npm install` in the Towercab checkout).';
  } else {
    const r = await startElectron(electron, url, runDir, log, o.waitMs ?? WAIT_MS);
    if (r.kind === 'ready') return { opened: 'window', message: '', log };
    if (r.kind === 'slow') return { opened: 'starting', message: `The window is taking longer than usual to open. If it does not appear, open this address in a browser: ${url}\nWhat Electron wrote is in ${log}.`, log };
    const wrote = redact(log, url);
    // Chromium aborts (SIGTRAP) when it cannot set up its sandbox; other failures, such as no display, are not AppArmor's
    const sandbox = r.kind === 'exited' && (r.signal === 'SIGTRAP' || /sandbox/i.test(wrote));
    if (sandbox && appArmorBlocks(electron, o.host)) {
      why = [
        "The desktop window could not start: AppArmor stops programs without a profile of their own from creating the user namespaces Electron's sandbox needs.",
        `To allow the window for good, install this profile for ${electron}:`,
        '',
        ...appArmorProfile(electron).map((l) => `    ${l}`),
        '',
        'with this command (sudo asks for your password):',
        '',
        `    ${appArmorFix(electron)}`,
        '',
        'Then run tcb app again.',
      ].join('\n');
    } else {
      const how = r.kind === 'failed' ? `could not start (${r.error})` : `closed before it opened (${r.signal ? `signal ${r.signal}` : `exit code ${r.code}`})`;
      why = `The desktop window ${how}. Run \`tcb doctor\` to check the machine.`;
    }
    why += `\nWhat Electron wrote is in ${log}.`;
  }
  if (await openBrowser(o.opener ?? defaultOpener(), url)) return { opened: 'browser', message: `Towercab opened the page in your browser instead of its own window.\n${why}`, log };
  return { opened: 'none', message: `Towercab could not open its window or a browser. Open this address in a browser yourself: ${url}\n${why}`, log };
}

/** Takes the server's token out of what Electron wrote, should any of it carry the address; returns the rest. */
function redact(log: string, url: string): string {
  const token = new URL(url).searchParams.get('token');
  try {
    const text = readFileSync(log, 'utf8');
    if (!token || !text.includes(token)) return text;
    const clean = text.replaceAll(token, '<token>');
    writeFileSync(log, clean);
    return clean;
  } catch {
    return '';
  }
}
