// Pre-trusted workspaces (SAF-4): Claude Code asks once per folder whether to trust it. tcb marks
// the folders it creates itself as trusted, so a new item's agents start without that prompt.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';

export function claudeConfigFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, '.claude.json') : join(homedir(), '.claude.json');
}

/** True when dir is the tcb home, a workspace under <home>/run/ws/ or a repository cache under <home>/run/repos/. */
export function ownedByWf(home: string, dir: string): boolean {
  const d = resolve(dir);
  if (d === resolve(home)) return true;
  return ['ws', 'repos'].some((sub) => {
    const rel = relative(resolve(home, 'run', sub), d);
    return !!rel && !rel.startsWith('..') && !rel.startsWith('/');
  });
}

/** Mark dir trusted in Claude Code's config, keeping every other key. Returns whether it wrote. */
export function trustFolder(dir: string, file = claudeConfigFile()): boolean {
  const key = resolve(dir);
  let cfg: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      cfg = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      return false; // never overwrite a config we cannot read
    }
  }
  const projects = (cfg.projects && typeof cfg.projects === 'object' ? cfg.projects : {}) as Record<string, Record<string, unknown>>;
  if (projects[key]?.hasTrustDialogAccepted === true) return false;
  projects[key] = { ...(projects[key] ?? {}), hasTrustDialogAccepted: true };
  cfg.projects = projects;
  const tmp = `${file}.tcb-${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  return true;
}

/** Claude Code keeps each conversation as <config>/projects/<cwd with every non-alphanumeric as '-'>/<id>.jsonl. */
export function claudeTranscript(cwd: string, id: string, env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
  return join(dir, 'projects', resolve(cwd).replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`);
}

/** A conversation can be resumed only if Claude Code saved it (a session stopped at a prompt before its first message saved nothing). */
export function canResume(cwd: string, id: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return existsSync(claudeTranscript(cwd, id, env));
}
