// Repositories (REPO-1..REPO-4): naming a repository, git hosts, and tcb's clone cache.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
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

function gitAsync(args: string[], cwd?: string): Promise<string> {
  return new Promise((ok, fail) => {
    execFile('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
      if (err) fail(new Error(String(stderr || err.message).trim().split('\n').slice(-3).join(' ')));
      else ok(stdout.trim());
    });
  });
}

const locks = new Map<string, Promise<unknown>>();

/** Run one task per cache folder at a time (REPO-3). */
function serial<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(task, task);
  locks.set(
    key,
    next.catch(() => undefined),
  );
  return next;
}

/** REPO-3: clone the repository into the cache the first time, then fetch it. */
export function syncRepo(r: Extract<ResolvedRepo, { kind: 'remote' }>): Promise<'cloned' | 'fetched'> {
  return serial(r.cache, async () => {
    const cred = credentialArgs(r.url);
    let result: 'cloned' | 'fetched' = 'fetched';
    if (!existsSync(join(r.cache, 'HEAD'))) {
      mkdirSync(dirname(r.cache), { recursive: true });
      await gitAsync([...cred, 'clone', '--quiet', '--bare', r.url, r.cache]);
      await gitAsync(['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'], r.cache);
      if (cred.length) {
        const key = `credential.${r.host.url.replace(/\/+$/, '')}.helper`;
        await gitAsync(['config', '--add', key, ''], r.cache);
        await gitAsync(['config', '--add', key, '!gh auth git-credential'], r.cache);
      }
      result = 'cloned';
    }
    await gitAsync([...cred, 'fetch', '--quiet', '--prune', 'origin'], r.cache);
    return result;
  });
}

/** The ref an item's work is compared with: `origin/<base>` for a cached repository (REPO-3). */
export function baseRef(repo: string | null, base: string, runDir: string): string {
  return isCached(repo, runDir) ? `origin/${base}` : base;
}
