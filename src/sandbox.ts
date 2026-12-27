// The agent sandbox (SAF-7): an agent's whole process tree runs under bubblewrap (`bwrap`). The
// filesystem is read-only, only the item's workspace and the agent CLI's own state are writable,
// and the places secrets live are empty. Nothing here trusts the agent: the kernel enforces it.

import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';

/** Places under HOME that hold secrets; a sandboxed agent finds them empty. */
export const SECRET_PLACES = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config/gcloud', '.config/gh', '.config/sops', '.config/op',
  '.config/git/credentials', '.git-credentials', '.netrc', '.npmrc', '.pypirc', '.cargo/credentials.toml', '.password-store',
  '.local/share/keyrings', '.mozilla', '.thunderbird', '.config/google-chrome', '.config/chromium', '.config/BraveSoftware',
];

/** What an actor that may push (SAF-5) keeps, so git and gh can sign in. */
export const PUSH_PLACES = ['.ssh', '.config/gh', '.config/git/credentials', '.git-credentials', '.netrc'];

/** Inside Claude Code's config folder: what would run or steer the person's own later sessions. */
export const CLAUDE_PROTECTED = ['settings.json', 'settings.local.json', 'CLAUDE.md', 'keybindings.json', 'commands', 'agents', 'skills', 'hooks', 'plugins', 'output-styles'];

/** Variables that reach the desktop session or its key agents; removed inside the sandbox. */
export const DESKTOP_ENV = ['DBUS_SESSION_BUS_ADDRESS', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'GPG_AGENT_INFO', 'GNOME_KEYRING_CONTROL'];

export interface SandboxPlan {
  bwrap: string;
  /** the user's home folder */
  home: string;
  /** where the agent starts; writable */
  cwd: string;
  /** folders bound read-only first, so they are there even under /tmp (the flow's home) */
  read: string[];
  /** more writable folders or files (the agent CLI's state, caches, `security.sandbox.write`) */
  write: string[];
  /** paths that are empty inside (`security.sandbox.hide` and the secret places) */
  hide: string[];
  /** paths bound read-only again after the writable ones (git hooks and config, Claude's settings) */
  protect: string[];
  /** socket files kept from the hidden per-user runtime folder (the ssh agent of a push actor) */
  keepSockets: string[];
  unsetenv: string[];
}

export interface SandboxInput {
  bwrap: string;
  cwd: string;
  /** REPO-8: the checkouts inside `cwd` when the item has several repositories; else `cwd` is the checkout */
  checkouts?: string[];
  adapter: string | null;
  push: boolean;
  secrets: boolean;
  /** `security.sandbox.write` and `.hide`, as written in the flow file */
  write: string[];
  hide: string[];
  /** the flow's home: a relative `write` or `hide` entry is under it */
  flowHome: string;
  /** a folder for caches, writable inside */
  cache: string;
  env: Record<string, string | undefined>;
  home?: string;
}

/** `~/x` is under the user's home, a relative path under the flow's home. */
export function expandPath(p: string, home: string, flowHome: string): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return join(home, p.slice(2));
  return isAbsolute(p) ? p : resolve(flowHome, p);
}

/** The git folders of a checkout: its own and, for a worktree, the repository's. Empty outside git. */
export function gitDirs(cwd: string): string[] {
  try {
    const out = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return [...new Set(out.trim().split('\n').filter(Boolean))];
  } catch {
    return [];
  }
}

function real(p: string): string | null {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

/** Works out what one agent session may write, what it cannot see and what stays read-only (SAF-7). */
export function planSandbox(i: SandboxInput): SandboxPlan {
  const home = i.home ?? homedir();
  const ex = (p: string) => expandPath(p, home, i.flowHome);
  const kept = new Set(i.secrets ? SECRET_PLACES : i.push ? PUSH_PLACES : []);
  const hide = [...SECRET_PLACES.filter((p) => !kept.has(p)).map((p) => join(home, p)), ...i.hide.map(ex)];
  const write = [i.cache, ...i.write.map(ex)];
  const protect: string[] = [];
  // commits need the repository's git folder; its hooks and config would run commands outside later
  for (const g of new Set((i.checkouts ?? [i.cwd]).flatMap(gitDirs))) {
    write.push(g);
    protect.push(join(g, 'hooks'), join(g, 'config'));
  }
  if (i.adapter === 'claude') {
    const dir = i.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude');
    write.push(dir);
    protect.push(...CLAUDE_PROTECTED.map((p) => join(dir, p)));
    protect.push(i.env.CLAUDE_CONFIG_DIR ? join(dir, '.claude.json') : join(home, '.claude.json'));
  }
  const sock = i.env.SSH_AUTH_SOCK;
  return {
    bwrap: i.bwrap,
    home,
    cwd: i.cwd,
    read: [i.flowHome],
    write,
    hide,
    protect,
    keepSockets: (i.push || i.secrets) && sock ? [sock] : [],
    unsetenv: [...DESKTOP_ENV, ...(i.push || i.secrets ? [] : ['SSH_AUTH_SOCK'])],
  };
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const inside = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);

/** The `bwrap` command line that runs `argv` under a plan. Paths that do not exist are left out. */
export function sandboxArgv(plan: SandboxPlan, argv: string[]): string[] {
  const a = [plan.bwrap, '--die-with-parent', '--unshare-pid', '--unshare-ipc', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--tmpfs', '/var/tmp'];
  // the per-user runtime folder holds the desktop bus and key agents: a way out of the sandbox
  const runtime = `/run/user/${userInfo().uid}`;
  if (existsSync(runtime)) a.push('--tmpfs', runtime);
  for (const s of ['/run/docker.sock', '/var/run/docker.sock', '/run/podman/podman.sock']) if (real(s) === s) a.push('--ro-bind', '/dev/null', s);
  const hideArgs = (p: string) => (isDir(p) ? ['--tmpfs', p] : ['--ro-bind', '/dev/null', p]);
  const hidden = [...new Set(plan.hide.map(real).filter((p): p is string => !!p))];
  const writable = [...new Set([plan.cwd, ...plan.write].map(real).filter((p): p is string => !!p))];
  for (const p of new Set(plan.read.map(real).filter((p): p is string => !!p))) a.push('--ro-bind', p, p);
  for (const p of hidden) a.push(...hideArgs(p));
  for (const p of writable) a.push('--bind', p, p);
  // a hidden path under a writable folder was uncovered by that bind: cover it again
  for (const p of hidden) if (writable.some((w) => inside(p, w) && p !== w)) a.push(...hideArgs(p));
  for (const p of new Set(plan.protect.map(real).filter((p): p is string => !!p))) a.push('--ro-bind', p, p);
  for (const s of plan.keepSockets) if (inside(s, runtime) && real(s) === s) a.push('--bind', s, s);
  for (const v of plan.unsetenv) a.push('--unsetenv', v);
  a.push('--chdir', plan.cwd, '--', ...argv);
  return a;
}

/** The `bwrap` to use: `$TCB_BWRAP` when set (tests, an unusual install), else the one on PATH. */
export function findBwrap(env: Record<string, string | undefined> = process.env): string | null {
  const names = env.TCB_BWRAP ? [env.TCB_BWRAP] : (env.PATH ?? '').split(delimiter).filter(Boolean).map((d) => join(d, 'bwrap'));
  for (const p of names) {
    try {
      if (statSync(p).isFile()) {
        accessSync(p, constants.X_OK);
        return p;
      }
    } catch {
      // not here
    }
  }
  return null;
}

export interface Probe {
  ok: boolean;
  /** one sentence: that it held, or what failed and what to do */
  why: string;
}

export const NO_BWRAP = 'bubblewrap (bwrap) is not installed. Install it (Debian and Ubuntu: sudo apt install bubblewrap), or set sandbox: false for this agent in the flow file.';
export const NOT_LINUX = 'The agent sandbox needs Linux and bubblewrap. Set sandbox: false for this agent in the flow file to run it without one.';

const PROBE = [
  'cat "$1/home/.ssh/key" 2>/dev/null && exit 21',
  '(echo x > "$1/home/outside") 2>/dev/null && exit 22',
  '(echo x > "$1/ws/.git/hooks/pre-commit") 2>/dev/null && exit 23',
  'echo x > "$1/ws/inside" || exit 24',
  'echo held',
].join('\n');
const PROBE_WHY: Record<number, string> = {
  21: 'a secret outside the workspace could be read',
  22: 'a file outside the workspace could be written',
  23: "the workspace's git hooks could be written",
  24: 'the workspace could not be written',
};

/** Proves on this machine that the sandbox holds: runs a small script under a real plan. */
export function probeSandbox(bwrap: string | null = findBwrap(), platform: string = process.platform): Probe {
  if (platform !== 'linux') return { ok: false, why: NOT_LINUX };
  if (!bwrap) return { ok: false, why: NO_BWRAP };
  // not under /tmp: the sandbox has a /tmp of its own, so nothing there would be tested
  const cache = join(homedir(), '.cache');
  let root: string;
  try {
    root = mkdtempSync(join(existsSync(cache) ? cache : homedir(), 'tcb-probe-'));
  } catch (e) {
    return { ok: false, why: `The sandbox cannot be tested, because tcb cannot make a folder under your home folder (${(e as Error).message}). Make it writable for tcb.` };
  }
  try {
    const home = join(root, 'home');
    const ws = join(root, 'ws');
    mkdirSync(join(home, '.ssh'), { recursive: true });
    mkdirSync(join(ws, '.git', 'hooks'), { recursive: true });
    writeFileSync(join(home, '.ssh', 'key'), 'probe');
    const plan: SandboxPlan = { bwrap, home, cwd: ws, read: [], write: [], hide: [join(home, '.ssh')], protect: [join(ws, '.git', 'hooks')], keepSockets: [], unsetenv: [] };
    const argv = sandboxArgv(plan, ['/bin/sh', '-c', PROBE, 'probe', root]);
    try {
      const out = execFileSync(argv[0], argv.slice(1), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000 });
      return out.includes('held') ? { ok: true, why: 'held' } : { ok: false, why: 'The sandbox test did not finish.' };
    } catch (e) {
      const err = e as { status?: number | null; stderr?: string; message: string };
      const known = PROBE_WHY[err.status ?? -1];
      if (known) return { ok: false, why: `The sandbox does not hold on this machine: ${known}.` };
      const said = (err.stderr || err.message).trim().split('\n').filter(Boolean).at(-1) ?? '';
      const userns = /uid map|setting up uid|Operation not permitted|Permission denied|user namespace/i.test(said);
      return {
        ok: false,
        why: `bubblewrap cannot start a sandbox on this machine (${said.slice(0, 160)}).${userns ? ' This system restricts user namespaces: allow them for bwrap (Ubuntu: an AppArmor profile for bwrap with the userns rule), or set sandbox: false for this agent.' : ''}`,
      };
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
