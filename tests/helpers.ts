// Test helpers: temp homes, an in-process engine + server with mock agents, and polling.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Engine, type EngineOpts } from '../src/engine/engine.ts';
import { Hub } from '../src/engine/hub.ts';
import { WfServer } from '../src/server/server.ts';
import { Sessions } from '../src/sessions.ts';
import type { ReadProcesses, ReadTable } from '../src/processes.ts';
import { Store } from '../src/store.ts';
import { Clock } from '../src/util/clock.ts';

// Tests are hermetic: git settings the runner inherited (a Towercab session's no-push config, a git
// hook's GIT_DIR) must not reach the local repositories the tests make and push to.
for (const k of Object.keys(process.env)) if (/^GIT_(CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)|DIR|WORK_TREE|INDEX_FILE|NAMESPACE)$/.test(k)) delete process.env[k];

// CLI-21: no test may start a real systemd scope: without this folder there is no user session to ask.
delete process.env.XDG_RUNTIME_DIR;

export const REPORT_SCHEMA = JSON.stringify({ type: 'object', required: ['summary'], properties: { summary: { type: 'string' } } });
export const VERDICT_SCHEMA = JSON.stringify({ type: 'object', required: ['verdict'], properties: { verdict: { enum: ['pass', 'fail'] } } });

/** A temp home with workflow.yaml and extra files. */
export function tmpHome(yaml: string, files: Record<string, string> = {}): string {
  const home = mkdtempSync(join(tmpdir(), 'tcb-test-'));
  writeFileSync(join(home, 'workflow.yaml'), yaml);
  const all = { 'prompts/p.md': 'Do the thing for {{item.title}}.', 'schemas/report.json': REPORT_SCHEMA, 'schemas/verdict.json': VERDICT_SCHEMA, ...files };
  for (const [p, c] of Object.entries(all)) {
    mkdirSync(dirname(join(home, p)), { recursive: true });
    writeFileSync(join(home, p), c);
  }
  return home;
}

/** A local git repo with one commit on main. */
export function gitRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  g('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'README.md'), 'hello\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'init');
  return dir;
}

/** Minimal valid v2 header; `body` adds actors/stages/etc. */
export function wf(body: string, opts: { coordinator?: boolean } = {}): string {
  return `version: 2
name: t
sources:
  manual: { kind: manual }
defaults:
  session: { context: fresh }
  workspace: none
${opts.coordinator === false ? '' : `coordinator: { actor: agent, prompt: prompts/p.md, debounce: PT0.1S, hibernate_after: PT1H, start: always }`}
${body}`;
}

export interface Booted {
  e: Engine;
  hub: Hub;
  srv: WfServer;
  store: Store;
  close(): Promise<void>;
}

/** A clock that stands still until a test moves it. */
export class FakeClock extends Clock {
  t: number;
  constructor(t: number) {
    super(1);
    this.t = t;
  }
  now(): number {
    return this.t;
  }
}

/** MET-49: a made-up computer where the server is all that runs, so no test reads real processes. */
export const madeUpProcesses: ReadProcesses = async () => ({ server: { procs: [{ key: 'server', cpu: 1000 }], mem: 90 * 1024 * 1024 }, helpers: { procs: [], mem: 0 }, agents: new Map(), ended: true, memory: 'shared' });

/** AGT-16: nor does one look for commands of its agents, unless it asks to. */
export const noTable: ReadTable = () => ({ tasks: new Map(), args: () => [], output: () => ({ output: null, terminal: false }) });

export async function boot(home: string, o: { scale?: number; mock?: boolean; hub?: boolean; clock?: Clock; engine?: Partial<EngineOpts> } = {}): Promise<Booted> {
  const store = new Store(join(home, 'run', 'tcb.db'));
  const e = new Engine({ home, store, clock: o.clock ?? new Clock(o.scale ?? 1000), sessions: new Sessions(), adapterOverride: o.mock === false ? {} : { '*': 'mock' }, readProcesses: madeUpProcesses, readTable: noTable, ...o.engine });
  const r = e.reload();
  if (!r.ok) throw new Error(`invalid workflow: ${r.diagnostics.map((d) => `${d.line}:${d.col} ${d.message}`).join('; ')}`);
  const hub = new Hub(e);
  const srv = new WfServer(e, hub);
  await srv.listen(0);
  e.start();
  if (o.hub !== false) hub.start();
  return {
    e,
    hub,
    srv,
    store,
    async close() {
      hub.stop();
      await e.shutdown();
      await srv.close();
      store.close();
    },
  };
}

export async function until<T>(fn: () => T | Promise<T>, ms = 10_000, what = 'condition'): Promise<NonNullable<T>> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

export function stagesOf(e: Engine, id: number): string[] {
  return e.store.trail(id).map((t) => t.stage);
}
