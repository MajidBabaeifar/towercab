// Workspaces (ENG-7, ENG-8) and the push block (SAF-2). tcb never clones, fetches, commits or pushes.

import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: env ?? process.env }).trim();
}

export function slugify(s: string, max = 40): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, max)
      .replace(/-+$/, '') || 'item'
  );
}

export function branchName(pattern: string, id: number, title: string, key?: string | null): string {
  return pattern.replace('{id}', String(id)).replace('{slug}', slugify(title)).replace('{key}', key ?? String(id));
}

/** Hooks folder whose pre-push always refuses. */
export function ensureNoPushHooks(runDir: string): string {
  const dir = join(runDir, 'git-hooks');
  mkdirSync(dir, { recursive: true });
  const hook = join(dir, 'pre-push');
  writeFileSync(hook, '#!/bin/sh\necho "tcb: pushing is blocked in tcb workspaces" >&2\nexit 1\n');
  chmodSync(hook, 0o755);
  return dir;
}

/**
 * Git config injected into every session's environment (SAF-2): a pre-push hook that refuses,
 * and push URLs rewritten to an unreachable scheme for every common remote form.
 */
export function noPushEnv(runDir: string): Record<string, string> {
  const hooks = ensureNoPushHooks(runDir);
  const pairs: [string, string][] = [['core.hooksPath', hooks]];
  for (const p of ['https://', 'http://', 'ssh://', 'git@', 'git://', 'file://', '/', '.']) pairs.push(['url.no-push-blocked://.pushInsteadOf', p]);
  pairs.push(['push.default', 'nothing']);
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return env;
}

export interface WorkspaceSpec {
  kind: 'worktree' | 'none';
  repo?: string | null;
  baseBranch: string;
  branch: string;
  dir: string;
  /** SAF-10: the branch and its history, with none of the project's files */
  bare?: boolean;
}

/** No hook of the repository or of git's settings runs. */
export const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];
/** a sparse checkout of this one name, which no project has, leaves the folder empty and git calling it clean */
export const NO_FILES = '/.tcb-no-files';

/** A folder that is a git repository, plain or bare. */
export function isGitRepo(dir: string): boolean {
  return existsSync(join(dir, '.git')) || existsSync(join(dir, 'HEAD'));
}

export function createWorkspace(spec: WorkspaceSpec): { dir: string; branch: string | null } {
  if (spec.kind === 'none' || !spec.repo) {
    mkdirSync(spec.dir, { recursive: true });
    return { dir: spec.dir, branch: null };
  }
  const repo = resolve(spec.repo);
  if (!isGitRepo(repo)) throw new Error(`repo ${repo} is not a local git repository`);
  if (existsSync(spec.dir)) return { dir: spec.dir, branch: spec.branch };
  const exists = (() => {
    try {
      git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${spec.branch}`]);
      return true;
    } catch {
      return false;
    }
  })();
  if (spec.bare) {
    git(repo, [...NO_HOOKS, 'worktree', 'add', '--no-checkout', ...(exists ? [spec.dir, spec.branch] : ['-b', spec.branch, spec.dir, spec.baseBranch])]);
    try {
      git(spec.dir, [...NO_HOOKS, 'sparse-checkout', 'set', '--no-cone', NO_FILES]);
      git(spec.dir, [...NO_HOOKS, 'read-tree', '-m', '-u', 'HEAD']);
    } catch (e) {
      // never leave a folder behind that a later try would take for a finished one
      git(repo, ['worktree', 'remove', '--force', spec.dir]);
      throw e;
    }
  } else if (exists) git(repo, ['worktree', 'add', spec.dir, spec.branch]);
  else git(repo, ['worktree', 'add', '-b', spec.branch, spec.dir, spec.baseBranch]);
  return { dir: spec.dir, branch: spec.branch };
}

/** SAF-10: the project's files come to a workspace made without them, because the person's flow works here now. */
export function fillWorkspace(dir: string) {
  git(dir, [...NO_HOOKS, 'sparse-checkout', 'disable']);
}

export function removeWorkspace(repo: string | null, dir: string) {
  if (repo && existsSync(dir)) {
    try {
      git(resolve(repo), ['worktree', 'remove', '--force', dir]);
      return;
    } catch {
      /* fall through to a plain delete */
    }
  }
}

export function headCommit(dir: string): string | null {
  try {
    return git(dir, ['rev-parse', 'HEAD']);
  } catch {
    return null;
  }
}

/** Diff of the working tree (committed and not) against a base. */
/** `plain`: with git alone, whatever programs git's settings name for showing changes (SAF-10). */
export function diff(dir: string, base: string, stat = false, plain = false): string {
  const args = ['diff', ...(plain ? ['--no-ext-diff', '--no-textconv'] : []), ...(stat ? ['--stat'] : []), base];
  // include untracked files as intent-to-add would mutate the index; list them instead
  const out = git(dir, args);
  const untracked = git(dir, ['ls-files', '--others', '--exclude-standard']);
  return untracked ? `${out}${out ? '\n' : ''}${untracked.split('\n').map((f) => `?? ${f}`).join('\n')}` : out;
}

export function mergeBase(dir: string, baseBranch: string): string {
  try {
    return git(dir, ['merge-base', 'HEAD', baseBranch]);
  } catch {
    return baseBranch;
  }
}
