// Headless control (CLI-3) and the guide for Claude sessions (CLI-4).

import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import xterm from '@xterm/headless';
import { NODE_ARGS, TCB_MAIN } from '../adapters.ts';
import { meanToStop } from '../engine/uptime.ts';
import { canScope, serverCommand } from './scope.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface ServerInfo {
  base: string;
  token: string;
  pid: number;
  url: string;
  /** CLI-21: it runs in a group of its own */
  own_group: boolean;
}

/** The running server of a home, or null when none answers. */
export async function runningServer(home: string): Promise<ServerInfo | null> {
  const sj = join(home, 'run', 'server.json');
  const tf = join(home, 'run', 'server.token');
  if (!existsSync(sj) || !existsSync(tf)) return null;
  try {
    const { port, pid, own_group } = JSON.parse(readFileSync(sj, 'utf8')) as { port: number; pid: number; own_group?: boolean };
    const token = readFileSync(tf, 'utf8').trim();
    const base = `http://127.0.0.1:${port}`;
    const r = await fetch(`${base}/api/status`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
    return r.ok ? { base, token, pid, url: `${base}/?token=${token}`, own_group: !!own_group } : null;
  } catch {
    return null;
  }
}

/** `tcb start`: run `tcb serve` in the background, in a group of its own where possible (CLI-21), and return once it answers. */
export async function startServer(home: string, serveArgs: string[], timeoutMs = 20_000): Promise<ServerInfo & { started: boolean }> {
  const running = await runningServer(home);
  if (running) return { ...running, started: false };
  mkdirSync(join(home, 'run'), { recursive: true });
  const logFile = join(home, 'run', 'server.log');
  const fd = openSync(logFile, 'a');
  const [file, ...args] = serverCommand([process.execPath, ...process.execArgv, ...NODE_ARGS, TCB_MAIN, '--home', home, 'serve', ...serveArgs], await canScope());
  const child = spawn(file, args, {
    detached: true,
    stdio: ['ignore', fd, fd],
    env: process.env,
  });
  closeSync(fd);
  let exited: number | null = null;
  child.on('exit', (c) => {
    exited = c ?? 1;
  });
  child.unref();
  const t0 = Date.now();
  for (;;) {
    const s = await runningServer(home);
    if (s) return { ...s, started: true };
    if (exited !== null || Date.now() - t0 > timeoutMs) {
      const tail = existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').slice(-8).join('\n') : '';
      throw new Error(`the server did not start (${exited !== null ? `exit ${exited}` : 'no answer'}); ${logFile}:\n${tail}`);
    }
    await sleep(150);
  }
}

/** `tcb stop`: stop the background server and wait until it is gone. */
export async function stopServer(home: string, timeoutMs = 20_000): Promise<boolean> {
  const s = await runningServer(home);
  if (!s) return false;
  meanToStop(join(home, 'run'), s.pid);
  process.kill(s.pid, 'SIGTERM');
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (!existsSync(join(home, 'run', 'server.json'))) return true;
    await sleep(150);
  }
  throw new Error(`the server (pid ${s.pid}) did not stop within ${Math.round(timeoutMs / 1000)}s`);
}

/** `tcb restart` (CLI-11): stop the server and start it again on its port with the options it was started with; null when none runs. */
export async function restartServer(home: string): Promise<ServerInfo | null> {
  if (!(await runningServer(home))) return null;
  const { port, args = [] } = JSON.parse(readFileSync(join(home, 'run', 'server.json'), 'utf8')) as { port: number; args?: string[] };
  await stopServer(home);
  return startServer(home, ['--port', String(port), ...args]);
}

export type WaitFor = 'your_move' | 'done' | 'blocked';
export interface Row {
  key: string;
  name: string;
  section: string;
  status: string;
  stage: string;
  reason: string;
}

export function matches(r: Row, what: WaitFor): boolean {
  if (what === 'your_move') return r.section === 'your_move';
  if (what === 'blocked') return r.status === 'blocked';
  return r.section === 'done';
}

/** `tcb screen`: what a terminal shows now, from its replay log, as plain text. */
export async function screenText(data: string, cols: number, rows: number, lines?: number): Promise<string> {
  const term = new xterm.Terminal({ cols, rows, scrollback: 0, allowProposedApi: true });
  await new Promise<void>((r) => term.write(data, r));
  const buf = term.buffer.active;
  const out: string[] = [];
  for (let y = 0; y < rows; y++) out.push(buf.getLine(buf.viewportY + y)?.translateToString(true) ?? '');
  term.dispose();
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return (lines ? out.slice(-lines) : out).join('\n');
}

export const GUIDE = `# Driving tcb from the command line

tcb runs work items through a flow defined in \`<home>/workflow.yaml\`. Each item moves through
stages; agents and scripts run its steps in terminal sessions, and some stages wait for a person
(approvals, questions, "where next?"). Use the \`tcb\` command; add \`--home <dir>\` when you are not in
the tcb home, and \`--json\` for machine-readable output.

## Seeing what is going on

- \`tcb start\` starts the server in the background if none runs (\`tcb stop\` stops it; \`tcb restart\`
  starts it again on the same port with the same options).
- \`tcb items\` lists every item with its autonomy level (a1..a4), section (your_move, agent_working,
  waiting, done), how long it has been in that section, and a reason. \`tcb items --section your_move\`
  shows only what waits for the person. Items cancelled or dropped more than a day ago are left out;
  \`--all\` shows them too.
- \`tcb show WI-3\` shows one item: route, stage, steps, open decisions and sessions.
- \`tcb screen WI-3\` prints what the coordinator's terminal shows now; \`--child <step>\` picks a step
  agent, \`--lines 40\` keeps the last lines.
- \`tcb log WI-3\` prints the item's events; \`tcb diff WI-3 --stat\` shows its changes.
- \`tcb wait [WI-3] --for your_move|done|blocked --timeout PT30M\` blocks until an item gets there
  (exit 4 on timeout).

## Acting

- \`tcb create --line "a2 KEY title"\` creates an item (level, optional key, title).
  \`--after WI-2\` (repeatable) makes it wait until that item is finished; \`tcb op WI-3 run_after WI-2 WI-4
  --reason r\` changes what an item runs after while it waits for others or for its first place (both also take the id of a ticket that has no item yet), and \`tcb op WI-3 start_now --reason r\` starts it now.
- \`tcb approve WI-3\`, \`tcb reject WI-3 --comment "why"\`, \`tcb decide WI-3 <choice> [--comment c]\`,
  \`tcb done WI-3\` settle the item's open decision.
- \`tcb answer WI-3 "text"\` answers the agent that asked (or tells the one working); \`tcb send WI-3 "text"\` types a line into the coordinator (\`--child <step>\` for a step agent).
- \`tcb op WI-3 <action> [args] --reason r\`: resume, goto <stage>, rerun <step>, set_autonomy <level>,
  escalate, note, cancel, standing_order <stage> <choice> (add --for all to remember
  the answer for every item), command_mode <mode>, allow_command <prefix>, and more.
- \`tcb op --all upgrade --reason r\` moves every active item to the latest flow after a fix to it,
  one line per item; every other action takes one item.
- \`tcb validate\` checks the workflow file; \`tcb reload\` loads it into the running server.
- \`tcb doctor\` checks the machine is ready (Node, git, claude, GitHub sign-in, tcb on PATH, the flow, the server) and says what to fix.

## Rules

- Act only on what the person asked for. Reading is always fine; approving, rejecting, deciding,
  cancelling or changing autonomy needs their word in this conversation.
- When an item waits for the person, tell them what is asked and the choices, and let them decide
  unless they already told you what to choose.
`;

export function skillText(): string {
  return `---
name: tcb
description: See and steer the tcb workflow server from the command line: list work items, what waits for the person, read agent terminals, approve or reject, send messages to coordinators. Use when the user asks about tcb, its items, or wants to act on them.
---

${GUIDE}`;
}

/** `tcb skill install`: write the guide as a Claude Code skill. */
export function installSkill(dir = join(homedir(), '.claude', 'skills')): string {
  const file = join(dir, 'tcb', 'SKILL.md');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, skillText());
  return file;
}
