// `tcb doctor` (CLI-8): is this machine ready to run items? Read-only; it never installs or signs in.

import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { flowSize, formatDiagnostic, loadWorkflowFile } from '../config/load.ts';
import type { Workflow } from '../config/types.ts';
import { SRC_DIR } from '../adapters.ts';
import { resolveRepo } from '../repos.ts';
import { probeSandbox } from '../sandbox.ts';
import { appArmorBlocks, appArmorFix, findElectron, type Host } from './app.ts';
import { runningServer, type ServerInfo } from './headless.ts';
import { hasUserSession, SCOPE } from './scope.ts';

/** The `engines` floor in package.json: what tcb is tested on. */
export const MIN_NODE = 24;
/** The oldest Node that runs tcb at all: it runs .ts files without flags. */
export const RUNS_NODE: [number, number] = [22, 18];
const TIMEOUT_MS = 5000;

export interface Check {
  name: string;
  /** warn: worth fixing, but this flow does not need it, so it does not fail the doctor */
  state: 'ok' | 'warn' | 'fail';
  detail: string;
  /** what to do when it is not ok */
  fix?: string;
}

type Ran = { ok: true; out: string } | { ok: false; missing: boolean; out: string };

function run(cmd: string, args: string[]): Promise<Ran> {
  return new Promise((done) => {
    execFile(cmd, args, { encoding: 'utf8', timeout: TIMEOUT_MS, env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
      const out = `${stdout}\n${stderr}`.trim();
      if (!err) done({ ok: true, out });
      else done({ ok: false, missing: (err as NodeJS.ErrnoException).code === 'ENOENT', out: out || err.message });
    });
  });
}

const firstLine = (s: string) => s.split('\n')[0].trim();

/** The executable `name` on PATH, or null. */
export function onPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, name);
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

function nodeCheck(): Check {
  const v = process.versions.node;
  const [major, minor] = v.split('.').map(Number);
  const fix = `install Node ${MIN_NODE} or newer`;
  if (major >= MIN_NODE) return { name: 'node', state: 'ok', detail: `v${v}` };
  if (major > RUNS_NODE[0] || (major === RUNS_NODE[0] && minor >= RUNS_NODE[1])) return { name: 'node', state: 'warn', detail: `v${v} runs tcb, but tcb is tested on ${MIN_NODE}`, fix };
  return { name: 'node', state: 'fail', detail: `v${v} is too old`, fix };
}

async function gitCheck(): Promise<Check> {
  const r = await run('git', ['--version']);
  if (r.ok) return { name: 'git', state: 'ok', detail: firstLine(r.out) };
  return { name: 'git', state: 'fail', detail: r.missing ? 'not on PATH' : firstLine(r.out), fix: 'install git and put it on PATH' };
}

async function claudeCheck(): Promise<Check> {
  const r = await run('claude', ['--version']);
  if (r.ok) return { name: 'claude', state: 'ok', detail: firstLine(r.out) };
  return { name: 'claude', state: 'fail', detail: r.missing ? 'not on PATH' : `\`claude --version\` failed: ${firstLine(r.out)}`, fix: 'install Claude Code and put `claude` on PATH' };
}

/** The GitHub hosts (by hostname) of the repositories the flow names. */
export function githubHosts(wf: Workflow, home: string): string[] {
  // WF-29: version 3 finds repositories and does its GitHub steps with the GitHub sign-in, so it
  // needs one when a flow has a GitHub step or a task can name a repository
  if (wf.version === 3) {
    const github = Object.values(wf.stages).some((st) => st.steps.some((x) => x.kind === 'github'));
    const repos = Object.values(wf.sources).some((src) => src.defaults.repo || src.choose.includes('repo') || src.kind === 'plugin');
    const needs = Object.values(wf.stages).some((st) => 'repo' in st.needs);
    return github || repos || needs ? ['github.com'] : [];
  }
  const values = new Set<string>(Object.keys(wf.repos));
  if (wf.defaults.repo) values.add(wf.defaults.repo);
  for (const s of Object.values(wf.sources)) if (s.defaults.repo) values.add(s.defaults.repo);
  const hosts = new Set<string>();
  for (const v of values) {
    try {
      const r = resolveRepo(v, wf, home, join(home, 'run'));
      if (r.kind === 'remote' && r.host.kind === 'github') hosts.add(new URL(r.host.url).hostname);
    } catch {
      // the flow check reports a bad repo
    }
  }
  return [...hosts].sort();
}

async function ghCheck(hosts: string[]): Promise<Check> {
  const needed = hosts.length > 0;
  const bad = (detail: string, fix: string): Check => ({ name: 'gh', state: needed ? 'fail' : 'warn', detail: needed ? detail : `${detail} (this flow names no GitHub repository)`, fix });
  const signedIn: string[] = [];
  for (const h of needed ? hosts : ['github.com']) {
    const r = await run('gh', ['auth', 'status', '--hostname', h]);
    if (!r.ok && r.missing) return bad('not on PATH', 'install the GitHub CLI (gh), then run `gh auth login`');
    if (!r.ok) return bad(`not signed in to ${h}`, `run \`gh auth login --hostname ${h}\``);
    signedIn.push(h);
  }
  return { name: 'gh', state: 'ok', detail: `signed in to ${signedIn.join(', ')}` };
}

function tcbCheck(): Check {
  const p = onPath('tcb');
  if (p) return { name: 'tcb', state: 'ok', detail: p };
  return { name: 'tcb', state: 'fail', detail: 'not on PATH', fix: `run \`npm link\` in ${resolve(SRC_DIR, '..')}` };
}

function flowCheck(home: string, file: string): { check: Check; wf?: Workflow } {
  const r = loadWorkflowFile(home, file);
  if (r.workflow) return { check: { name: 'flow', state: 'ok', detail: `${r.workflow.name} (${r.workflow.version === 3 ? flowSize(r.workflow) : `${Object.keys(r.workflow.stages).length} stages`})` }, wf: r.workflow };
  const errors = r.diagnostics.filter((d) => d.severity === 'error');
  const first = errors[0] ? formatDiagnostic(errors[0]) : 'invalid';
  return { check: { name: 'flow', state: 'fail', detail: errors.length > 1 ? `${first} (and ${errors.length - 1} more)` : first, fix: `fix it; \`tcb validate\` lists every problem` } };
}

function serverCheck(home: string, s: ServerInfo | null): Check {
  if (s) return { name: 'server', state: 'ok', detail: `answers at ${s.base}` };
  return { name: 'server', state: 'fail', detail: `no tcb server answers for ${home}`, fix: 'run `tcb start`' };
}

/** CLI-21: does the server live on when the program that started it closes? A running one knows; else what this machine allows. */
export function backgroundCheck(s: Pick<ServerInfo, 'own_group'> | null, possible = hasUserSession() && !!onPath(SCOPE[0])): Check {
  if (s ? s.own_group : possible) return { name: 'background', state: 'ok', detail: 'the server keeps running when the program that started it closes' };
  const detail = 'the server stops with the program that started it';
  if (possible) return { name: 'background', state: 'warn', detail, fix: 'run `tcb restart`; if this stays, systemd refused to give it a group of its own' };
  return { name: 'background', state: 'warn', detail: `${detail}, because this computer has no systemd user session to run it in` };
}

/** True when any agent of the flow runs in the sandbox (SAF-7). */
export function usesSandbox(wf: Workflow): boolean {
  return Object.values(wf.actors).some((a) => a.kind === 'agent' && a.sandbox);
}

function sandboxCheck(): Check {
  const p = probeSandbox();
  if (p.ok) return { name: 'sandbox', state: 'ok', detail: 'agents run in it: secrets are hidden and only the workspace can be written' };
  return { name: 'sandbox', state: 'fail', detail: 'sandboxed agents cannot start', fix: p.why };
}

/** UI-10: can `tcb app` open its window? Never fails: the page opens in a browser without it. */
export function appCheck(electron = findElectron(), host?: Host): Check {
  if (!electron) return { name: 'app', state: 'warn', detail: 'the optional package electron is not installed, so `tcb app` opens a browser instead', fix: `run \`npm install\` in ${resolve(SRC_DIR, '..')}` };
  if (appArmorBlocks(electron, host)) return { name: 'app', state: 'warn', detail: "AppArmor will stop the desktop window: it blocks the user namespaces Electron's sandbox needs, so `tcb app` opens a browser instead", fix: `allow it for this Electron only: ${appArmorFix(electron)}` };
  return { name: 'app', state: 'ok', detail: electron };
}

/** Every check, in a fixed order; the slow ones run side by side. */
export async function doctor(home: string, workflowFile = 'workflow.yaml'): Promise<Check[]> {
  const flow = flowCheck(home, workflowFile);
  const [git, claude, gh, server] = await Promise.all([gitCheck(), claudeCheck(), ghCheck(flow.wf ? githubHosts(flow.wf, home) : []), runningServer(home)]);
  // SAF-7: only a flow that sandboxes an agent needs bwrap
  return [nodeCheck(), git, claude, gh, tcbCheck(), flow.check, ...(flow.wf && usesSandbox(flow.wf) ? [sandboxCheck()] : []), serverCheck(home, server), backgroundCheck(server), appCheck()];
}

export function formatChecks(checks: Check[]): string {
  const w = Math.max(...checks.map((c) => c.name.length));
  const lines = checks.map((c) => `${c.state === 'fail' ? 'FAIL' : c.state.padEnd(4)}  ${c.name.padEnd(w)}  ${c.detail}${c.state !== 'ok' && c.fix ? ` → ${c.fix}` : ''}`);
  const failed = checks.filter((c) => c.state === 'fail').length;
  lines.push(failed ? `${failed} check${failed > 1 ? 's' : ''} failed` : 'ready');
  return lines.join('\n');
}
