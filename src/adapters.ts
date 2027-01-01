// Adapters (AGT-2): how an agent CLI is launched. claude, shell, mock; codex and opencode refuse.

import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutSetup } from './claude-setup.ts';
import type { AdapterDef, AgentActor } from './config/types.ts';

export const SRC_DIR = dirname(fileURLToPath(import.meta.url));
export const TCB_MAIN = join(SRC_DIR, 'cli', 'tcb.ts');
/** AGT-15: the small files behind `tcb hook pretool` and `tcb mcp`, which agents start all the time. */
const HOOK_MAIN = join(SRC_DIR, 'cli', 'hook.mjs');
const MCP_MAIN = join(SRC_DIR, 'cli', 'mcp.mjs');
export const NODE_ARGS = ['--disable-warning=ExperimentalWarning'];

/** Terminal text that means a Claude Code session waits for the person (trust and permission prompts). */
export const CLAUDE_PROMPT_PATTERNS = ['Do you trust the files in this folder', 'Is this a project you created or one you trust', 'Do you want to proceed', 'Do you want to make this edit'];

/** AGT-10: Claude Code dialogs that ask nothing about the work (tips, surveys, onboarding). tcb closes them
 * with Escape, since typed text would otherwise land in the dialog and be lost. */
export const CLAUDE_NOISE_PATTERNS = ['Teach auto mode about your environment', 'How is Claude doing this session', 'Enable auto-updates'];

/** ENG-19: terminal text a Claude Code session shows while it works on its turn (under its spinner).
 * The mock agent shows the same while it works. */
export const CLAUDE_BUSY_PATTERNS = ['esc to interrupt'];

export function busyPatterns(adapter: string | null): string[] {
  return adapter === 'claude' || adapter === 'mock' ? CLAUDE_BUSY_PATTERNS : [];
}

export function noisePatterns(adapter: string | null): string[] {
  return adapter === 'claude' ? CLAUDE_NOISE_PATTERNS : [];
}

export function promptPatterns(adapter: string, configured: string[] | undefined): string[] {
  if (configured?.length) return configured;
  return adapter === 'claude' ? CLAUDE_PROMPT_PATTERNS : [];
}

/** Remote tools agents may never run (SAF-3); a push actor may still use gh (SAF-5). */
export const REMOTE_COMMANDS = ['glab', 'gh', 'curl', 'wget', 'ssh', 'scp', 'rsync', 'nc', 'ncat', 'telnet', 'ftp', 'sftp'];

/** The remote tools denied to a session: none with network (SAF-6), all but gh for a push actor (SAF-5), else all. */
export function remoteDenied(push: boolean, network = false): string[] {
  if (network) return [];
  return push ? REMOTE_COMMANDS.filter((c) => c !== 'gh') : REMOTE_COMMANDS;
}

export interface LaunchInput {
  actor: AgentActor;
  adapter: string;
  adapterDef?: AdapterDef;
  level: string;
  /** read_only override for helpers and `edits: never` coordinators */
  permissions?: AgentActor['permissions'];
  prompt: string;
  /** agent session id to resume, if any */
  resume?: string | null;
  /** a new try in an earlier conversation (`context: continue | resume`): send the prompt too */
  continuing?: boolean;
  /** resumed after tcb restarted mid-try: this short note is sent instead of the prompt, so the agent carries on */
  restarted?: boolean;
  home: string;
  /** where the session starts */
  cwd: string;
  env: Record<string, string>;
  disallowed: string[];
  /** commands the flow lets agents run without asking, on top of SAFE_COMMANDS (ENG-20) */
  allowed?: string[];
  /** ENG-18: Claude Code allow rules from the item's command mode */
  allowRules?: string[];
  mockFile?: string;
  role: string;
  /** SAF-5: this session may push, fetch, pull and use gh */
  push?: boolean;
  /** SAF-6: this session may use remote tools and the network */
  network?: boolean;
}

export interface Launch {
  argv: string[];
  env: Record<string, string>;
  agentSession: string | null;
}

function cmdArgv(c: string[] | string | undefined, fallback: string[]): string[] {
  if (!c) return fallback;
  return Array.isArray(c) ? c : ['/bin/sh', '-c', c];
}

export function effectiveActor(a: AgentActor, level: string): AgentActor {
  const pl = a.per_level[level];
  if (!pl) return a;
  return { ...a, model: pl.model ?? a.model, permissions: pl.permissions ?? a.permissions, args: pl.args ?? a.args };
}

const PERMISSION_MODE = { read_only: 'default', review: 'auto', edit: 'acceptEdits', auto: 'auto' } as const;
const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit'];

/** Read-only commands an agent may run without asking (ENG-20). They read files and git history and change nothing. */
export const SAFE_COMMANDS = [
  'git status', 'git log', 'git diff', 'git show', 'git branch', 'git rev-parse', 'git ls-files', 'git blame',
  'git grep', 'git merge-base', 'git describe', 'git remote -v', 'git worktree list', 'git stash list',
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'pwd', 'which', 'file', 'stat', 'tree', 'diff', 'sort', 'uniq', 'echo',
  'sed -n', 'gh pr view', 'gh pr list', 'gh pr diff', 'gh pr checks', 'gh issue view', 'gh issue list', 'gh run view', 'gh run list',
];

/** What a step agent hears when tcb restarted while it was working (WF-10). */
export const RESTART_NOTE =
  'tcb restarted while you were working on this step. Carry on from where you were. If you were waiting for an answer from the person or the coordinator, keep waiting.';

export function buildLaunch(i: LaunchInput): Launch {
  const actor = effectiveActor(i.actor, i.level);
  const perms = i.permissions ?? actor.permissions;
  const env = { ...i.env, ...(i.adapterDef?.env ?? {}), ...actor.env };
  switch (i.adapter) {
    case 'codex':
    case 'opencode':
      throw new Error(`the ${i.adapter} adapter is declared but not built yet; use claude, shell or mock`);
    case 'mock': {
      const argv = [process.execPath, ...NODE_ARGS, join(SRC_DIR, 'mock-agent.ts')];
      if (i.mockFile) argv.push(resolve(i.home, i.mockFile));
      return { argv, env: { ...env, TCB_MOCK_ROLE: i.role }, agentSession: i.resume ?? randomUUID() };
    }
    case 'claude': {
      const base = cmdArgv(actor.command ?? i.adapterDef?.command, ['claude']);
      const agentSession = i.resume ?? randomUUID();
      const mcp = {
        mcpServers: { tcb: { command: process.execPath, args: [...NODE_ARGS, MCP_MAIN], env: pick(env, ['TCB_URL', 'TCB_TOKEN', 'TCB_SESSION', 'TCB_HOME']) } },
      };
      const deny = [...remoteDenied(!!i.push, !!i.network), ...i.disallowed].flatMap((c) => [`Bash(${c}:*)`, `Bash(${c})`]);
      if (!i.push) deny.push('Bash(git push:*)');
      if (!i.push && !i.network) deny.push('Bash(git fetch:*)', 'Bash(git pull:*)');
      if (!i.network) deny.push('Bash(git clone:*)', 'WebFetch');
      // read_only: Claude's normal mode, but no file edits (plan mode would ask before every tcb tool)
      if (perms === 'read_only' || perms === 'review') deny.push(...EDIT_TOOLS);
      // AGT-20: without the person's own setup, unless the flow asks for it (WF-47)
      const bare = actor.personal_setup ? null : withoutSetup(i.cwd, env);
      const settings = {
        ...bare?.settings,
        // tcb's own tools are always allowed: they enforce the owner's-word rule themselves (AGT-8)
        // ENG-18, ENG-20: harmless commands and what the item's command mode allows run without
        // asking; a session outside Claude's auto mode is never offered auto mode
        permissions: {
          ...bare?.permissions,
          allow: [...new Set(['mcp__tcb', ...[...SAFE_COMMANDS, ...(i.allowed ?? [])].flatMap((c) => [`Bash(${c}:*)`, `Bash(${c})`]), ...(i.allowRules ?? [])])],
          deny: [...new Set([...deny, ...(bare?.permissions.deny ?? [])])],
          ...(PERMISSION_MODE[perms] === 'auto' ? {} : { disableAutoMode: 'disable' }),
        },
        hooks: {
          PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: `${shq(process.execPath)} ${NODE_ARGS.join(' ')} ${shq(HOOK_MAIN)}` }] }],
        },
      };
      const argv = [
        ...base,
        ...(i.adapterDef?.extra_args ?? []),
        ...(actor.model ? ['--model', actor.model] : []),
        '--permission-mode',
        PERMISSION_MODE[perms],
        '--mcp-config',
        JSON.stringify(mcp),
        '--strict-mcp-config',
        ...(bare?.args ?? []),
        '--settings',
        JSON.stringify(settings),
        ...(i.resume ? ['--resume', i.resume] : ['--session-id', agentSession]),
        ...actor.args,
      ];
      if (i.prompt && (!i.resume || i.continuing)) argv.push(i.prompt);
      else if (i.resume && i.restarted) argv.push(RESTART_NOTE);
      return { argv, env: { ...env, ...bare?.env }, agentSession };
    }
    default: {
      // shell (or a custom adapter id): an argv template; {prompt} and {model} are filled in.
      const tmpl = cmdArgv(actor.command ?? i.adapterDef?.command, []);
      if (!tmpl.length) throw new Error(`adapter '${i.adapter}' needs a command`);
      const argv = [...tmpl, ...(i.adapterDef?.extra_args ?? []), ...actor.args].map((a) =>
        a.replaceAll('{prompt}', i.prompt).replaceAll('{model}', actor.model ?? ''),
      );
      return { argv, env, agentSession: null };
    }
  }
}

function pick(env: Record<string, string>, keys: string[]): Record<string, string> {
  return Object.fromEntries(keys.filter((k) => env[k] !== undefined).map((k) => [k, env[k]]));
}

export function shq(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
