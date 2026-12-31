// Repositories (REPO-1..REPO-4): naming a repository, git hosts, and tcb's clone cache.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { HostDef, RepoDef } from './config/types.ts';

/** The host every flow has without declaring it (REPO-2). */
export const DEFAULT_HOSTS: Record<string, HostDef> = { github: { id: 'github', kind: 'github', url: 'https://github.com' } };

/** `<host>:<owner>/<name>` */
export const REMOTE_RE = /^([\w.-]+):([\w.-]+\/[\w.-]+?)(?:\.git)?$/;

export type ResolvedRepo =
  | { kind: 'local'; path: string; base_branch?: string }
  | { kind: 'remote'; host: HostDef; name: string; url: string; cache: string; base_branch?: string };

export interface RepoConfig {
  repos: Record<string, RepoDef>;
  hosts: Record<string, HostDef>;
}

/** REPO-7: the repositories a task names: a list, or text with commas or lines between them. The first
 * is the main one; one named twice counts once. */
export function repoNames(value: unknown): string[] {
  const parts = Array.isArray(value) ? value.map((v) => String(v ?? '')) : typeof value === 'string' ? value.split(/[,\n]/) : [];
  return [...new Set(parts.map((p) => p.trim()).filter(Boolean))];
}

/** REPO-8: a folder name for each repository's checkout: its own name, with its owner when two share it. */
export function checkoutNames(repos: string[]): string[] {
  const parts = repos.map((r) => r.replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).filter(Boolean).map((p) => p.replace(/[^\w.-]/g, '-').replace(/^\.+/, '')));
  const own = parts.map((p) => p.at(-1) || 'repository');
  const out: string[] = [];
  for (const [i, n] of own.entries()) {
    const shared = own.filter((x) => x === n).length > 1;
    const base = shared && parts[i].length > 1 ? `${parts[i].at(-2)}-${n}` : n;
    let name = base;
    for (let k = 2; out.includes(name); k++) name = `${base}-${k}`;
    out.push(name);
  }
  return out;
}

/** REPO-1: a `repos` name, then `<host>:<owner>/<name>`, then a folder. */
export function resolveRepo(value: string, cfg: RepoConfig, home: string, runDir: string): ResolvedRepo {
  const def = cfg.repos[value];
  if (def?.path) return { kind: 'local', path: resolve(home, def.path), base_branch: def.base_branch };
  const remote = def?.remote ?? value;
  const m = REMOTE_RE.exec(remote);
  const hosts = { ...DEFAULT_HOSTS, ...cfg.hosts };
  if (m && !isAbsolute(remote)) {
    const host = hosts[m[1]];
    if (!host) {
      if (def) throw new Error(`repo '${value}' names an unknown host '${m[1]}'`);
    } else {
      const name = m[2];
      return { kind: 'remote', host, name, url: `${host.url.replace(/\/+$/, '')}/${name}.git`, cache: join(runDir, 'repos', host.id, `${name}.git`), base_branch: def?.base_branch };
    }
  }
  return { kind: 'local', path: resolve(home, value) };
}

/** Is this repository folder one of tcb's cache clones? */
export function isCached(repo: string | null, runDir: string): boolean {
  return !!repo && resolve(repo).startsWith(join(resolve(runDir), 'repos') + '/');
}

/** REPO-2: git uses the person's gh sign-in for https hosts. */
export function credentialArgs(url: string): string[] {
  return url.startsWith('https://') ? ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'] : [];
}

/** How long a clone or fetch may go without any progress before it counts as the host not answering
 * (ENG-28). A large repository that keeps downloading has no limit. */
export const SYNC_TIMEOUT_MS = 600_000;

/** A line of git's progress report (`Receiving objects:  42% (…)`, `Total 3 (delta 0)`), left out of
 * error messages. */
const PROGRESS_RE = /^(remote: )?([A-Z][a-z]+( [a-z]+)*: .*(\d+%|, done\.)|Total \d+ \()/;

/** Runs git; with a time limit it stops git once it has written nothing for that long. Settles only
 * after git has exited, also when `signal` stops it. */
function gitAsync(args: string[], cwd?: string, o: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<string> {
  o.signal?.throwIfAborted();
  const limit = o.timeoutMs ?? SYNC_TIMEOUT_MS;
  return new Promise((ok, fail) => {
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    let stdout = '';
    let stderr = '';
    let stalled = false;
    let timer: NodeJS.Timeout | undefined;
    // git's helpers (git-remote-http) may hold the pipes open after git itself is gone
    const stop = () => {
      child.stdout.destroy();
      child.stderr.destroy();
      child.kill('SIGKILL');
    };
    const progress = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        stop();
      }, limit);
    };
    progress();
    o.signal?.addEventListener('abort', stop, { once: true });
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      stdout += d;
      progress();
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      stderr = (stderr + d).slice(-16_384);
      progress();
    });
    child.on('error', (err) => {
      stderr += err.message;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', stop);
      if (o.signal?.aborted) fail(o.signal.reason);
      else if (stalled) {
        const secs = Math.max(1, Math.round(limit / 1000));
        fail(new Error(`the git host did not answer within ${secs} second${secs === 1 ? '' : 's'}`));
      } else if (code !== 0) {
        const lines = stderr.split(/[\r\n]+/).filter((l) => l.trim() && !PROGRESS_RE.test(l));
        fail(new Error((lines.slice(-3).join(' ') || `git ${args[0]} failed`).trim()));
      } else ok(stdout.trim());
    });
  });
}

const locks = new Map<string, Promise<unknown>>();

/** Run one task per cache folder at a time (REPO-3). A caller whose `signal` is aborted gets its
 * answer at once; its turn in the queue still waits for the task ahead, and its task is skipped. */
function serial<T>(key: string, task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = () => {
    signal?.throwIfAborted();
    return task();
  };
  const next = prev.then(run, run);
  locks.set(
    key,
    next.catch(() => undefined),
  );
  if (!signal) return next;
  return new Promise((ok, fail) => {
    const onAbort = () => fail(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    next.then(ok, fail).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** AGT-18: brings branches of a session into the cache, from where they are pushed to. */
export function fetchInto(cache: string, from: string, auth: string[], refspecs: string[], o: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<string> {
  return serial(cache, () => gitAsync(['-c', 'core.hooksPath=/dev/null', ...auth, 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', from, ...refspecs], cache, o), o.signal);
}

/** Work on a cache folder in turn with the fetches of it. */
export const withRepo = <T>(cache: string, task: () => Promise<T>, signal?: AbortSignal): Promise<T> => serial(cache, task, signal);

/** When tcb's last git process in each cache folder ended; before the first, when tcb started. */
const STARTED = Date.now();
const idleSince = new Map<string, number>();

/** Lock files a clone or fetch takes in the cache; agents and worktrees do not hold these for long. */
function fetchLocks(cache: string): string[] {
  const out = ['packed-refs.lock', 'shallow.lock', 'config.lock'].map((f) => join(cache, f)).filter((f) => existsSync(f));
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const f = join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.name.endsWith('.lock')) out.push(f);
    }
  };
  walk(join(cache, 'refs', 'remotes'));
  return out;
}

/** REPO-3: a fetch that was stopped (cancel, restart, crash) can leave git's lock files behind, and
 * every later fetch would fail on them. Runs in the cache's queue, so no git process of tcb's is using
 * the folder; a lock older than the moment the last one ended can only be left over. */
function removeStaleLocks(cache: string) {
  const since = idleSince.get(cache) ?? STARTED;
  for (const f of fetchLocks(cache)) {
    try {
      if (statSync(f).mtimeMs < since) rmSync(f, { force: true });
    } catch {
      /* gone already */
    }
  }
}

/** REPO-3: clone the repository into the cache the first time, then fetch it. Each git call gives up
 * after `timeoutMs` without progress and stops when `signal` is aborted (ENG-28); a clone that did not
 * finish is removed, so the next try clones again. */
export function syncRepo(r: Extract<ResolvedRepo, { kind: 'remote' }>, o: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<'cloned' | 'fetched'> {
  return serial(
    r.cache,
    async () => {
      try {
        return await sync(r, o);
      } finally {
        idleSince.set(r.cache, Date.now());
      }
    },
    o.signal,
  );
}

async function sync(r: Extract<ResolvedRepo, { kind: 'remote' }>, o: { signal?: AbortSignal; timeoutMs?: number }): Promise<'cloned' | 'fetched'> {
  const cred = credentialArgs(r.url);
  let result: 'cloned' | 'fetched' = 'fetched';
  if (!existsSync(join(r.cache, 'HEAD'))) {
    mkdirSync(dirname(r.cache), { recursive: true });
    try {
      await gitAsync([...cred, 'clone', '--quiet', '--progress', '--bare', r.url, r.cache], undefined, o);
    } catch (e) {
      rmSync(r.cache, { recursive: true, force: true });
      throw e;
    }
    await gitAsync(['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'], r.cache);
    if (cred.length) {
      const key = `credential.${r.host.url.replace(/\/+$/, '')}.helper`;
      await gitAsync(['config', '--add', key, ''], r.cache);
      await gitAsync(['config', '--add', key, '!gh auth git-credential'], r.cache);
    }
    result = 'cloned';
  } else removeStaleLocks(r.cache);
  await gitAsync([...cred, 'fetch', '--quiet', '--progress', '--prune', 'origin'], r.cache, o);
  return result;
}

/** The ref an item's work is compared with: `origin/<base>` for a cached repository (REPO-3). */
export function baseRef(repo: string | null, base: string, runDir: string): string {
  return isCached(repo, runDir) ? `origin/${base}` : base;
}
