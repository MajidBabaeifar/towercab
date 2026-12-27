// A store with open and finished items written straight into the tables, on a clock that stands still,
// so what the server answers about it is the same on every run (ENG-35).

import { StatementSync, DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { Engine } from '../src/engine/engine.ts';
import { Hub } from '../src/engine/hub.ts';
import { WfServer } from '../src/server/server.ts';
import { Sessions, type Live } from '../src/sessions.ts';
import { type ItemStatus, type SessionRow, Store } from '../src/store.ts';
import { FakeClock, tmpHome, wf } from './helpers.ts';

export const T0 = 1_800_000_000_000;
const HOUR = 3600_000;

const YAML = wf(`actors:
  agent: { adapter: mock }
stages:
  - { id: a, title: Build, steps: [{ id: build, actor: agent, prompt: prompts/p.md, output: { report: schemas/report.json } }] }
  - { id: b, title: Ship, gate: [{ approval: { id: G1 } }] }
`);

/** An engine, hub and server over a seeded store; nothing is started, so nothing happens by itself. */
export function seeded(finished: number) {
  const home = tmpHome(YAML);
  const clock = new FakeClock(T0);
  const store = new Store(join(home, 'run', 'tcb.db'));
  const e = new Engine({ home, store, clock, sessions: new Sessions() });
  if (!e.reload().ok) throw new Error('the seed flow is invalid');
  const hub = new Hub(e);
  const srv = new WfServer(e, hub);
  for (const kind of ['blocked', 'approval', 'question', 'running'] as const) open(store, kind);
  for (let i = 0; i < finished; i++) finish(store, i);
  return { home, clock, store, e, hub, srv, close: () => store.close() };
}

function item(store: Store, title: string, stage: string, status: ItemStatus, at: number) {
  return store.insertItem({
    key: null, source: 'manual', source_ref: null, title, name: title, status, autonomy: 'a2', route: 'default', stage, step_idx: 0, gate_idx: 0, entry: 0,
    version_id: 1, repo: '/repos/shop.git', base_branch: 'main', repos: [], branch: null, workspace: null, stage_base: null, fields: { description: `About ${title}` }, labels: ['x'], carried: {},
    blocked_reason: status === 'blocked' ? 'no such file' : null, standing_orders: {}, ask: null, escalate: 0, held: null, commands: {}, run_after: [], waits: 0, created_at: at - 5 * HOUR, updated_at: at,
  });
}

function session(store: Store, item_id: number, role: SessionRow['role'], state: SessionRow['state'], at: number, step_run: number | null = null): string {
  const id = role === 'coordinator' ? `wi${item_id}-coordinator` : `wi${item_id}-build-1`;
  store.addSession({ id, item_id, role, name: role === 'coordinator' ? 'coordinator' : 'build', step_run, actor: 'agent', adapter: 'mock', state, agent_session: `conversation-${id}`, log: `${id}.log`, interactive: 1, flags: { permissions: 'edit', prompt_patterns: ['proceed\\?'] }, started_at: at - 2 * HOUR, ended_at: state === 'ended' ? at : null, last_output_at: at, last_input_at: null, exit_code: state === 'ended' ? 0 : null });
  return id;
}

/** The item's first stage: entered, worked on once by an agent. */
function build(store: Store, id: number, at: number, passed: boolean) {
  const entry = store.addTrail(id, 'a', 1, 'created', at - 4 * HOUR);
  store.setVisits(id, 'a', 1);
  store.addEvent(id, 'created', { source: 'manual' }, at - 5 * HOUR);
  store.addEvent(id, 'stage', { stage: 'a', visit: 1, reason: 'created' }, at - 4 * HOUR);
  const run = store.addStepRun({ item_id: id, stage: 'a', visit: 1, entry, step: 'build', actor: 'agent', attempt: 1, status: passed ? 'passed' : 'running', outcome: passed ? 'pass' : null, outputs: passed ? { report: { summary: `Built WI-${id}, see https://github.com/o/shop/pull/${id}` } } : {}, session_id: `wi${id}-build-1`, agent_session: null, error: null, nudges: 0, started_at: at - 3 * HOUR, ended_at: passed ? at - HOUR : null });
  const sid = session(store, id, 'step', passed ? 'ended' : 'running', at, run.id);
  if (passed) store.addEvent(id, 'step_done', { step: 'build', outcome: 'pass' }, at - HOUR);
  return { entry, sid };
}

function open(store: Store, kind: 'blocked' | 'approval' | 'question' | 'running') {
  const at = T0 - HOUR;
  const { id } = item(store, `open ${kind}`, kind === 'approval' ? 'b' : 'a', kind === 'blocked' ? 'blocked' : 'active', at);
  const { entry, sid } = build(store, id, at, kind === 'approval' || kind === 'blocked');
  store.patchItem(id, { entry }, at);
  if (kind === 'approval') {
    const next = store.addTrail(id, 'b', 1, 'a: pass', at);
    store.setVisits(id, 'b', 1);
    store.patchItem(id, { entry: next }, at);
    store.addDecision({ item_id: id, kind: 'approval', stage: 'b', visit: 1, entry: next, ref: 'G1', prompt: 'G1: approve?', choices: ['approve', 'rework'], data: {}, created_at: at, due_at: null });
  }
  if (kind === 'question') store.addDecision({ item_id: id, kind: 'question', stage: 'a', visit: null, entry, ref: 'build', prompt: 'Which VAT table?', choices: [], data: { from: sid, relayed: true }, created_at: at, due_at: at });
  if (kind === 'running') session(store, id, 'coordinator', 'running', at);
}

/** Finished `i` times six hours ago: done, dropped or cancelled in turn, every fourth one never seen in its section. */
function finish(store: Store, i: number) {
  const at = T0 - i * 6 * HOUR;
  const status = (['done', 'dropped', 'cancelled'] as const)[i % 3];
  const { id } = item(store, `finished ${i}`, 'b', status, at);
  build(store, id, at, true);
  const by = session(store, id, 'coordinator', 'hibernated', at);
  store.addTrail(id, 'b', 1, 'a: pass', at - HOUR);
  store.setVisits(id, 'b', 1);
  store.addTrail(id, status, 0, 'b: pass', at);
  store.addEvent(id, 'verdict', { step: 'review', value: i % 2 ? 'fail' : 'pass' }, at - HOUR);
  store.addEvent(id, 'op', { action: 'note', args: ['looks fine'], by }, at - HOUR);
  store.addEvent(id, status, { reason: 'b: pass' }, at);
  if (i % 4) store.setItemSection(id, 'done', at);
}

/** A session that runs, without a terminal: it shows nothing and has just written something. */
export function pretendLive(e: Engine, id: string) {
  const l = { id, lastOutputAt: T0, lastInputAt: 0, personInputAt: 0, tail: '', screen: () => [], write() {}, pass() {}, resize() {}, kill() {}, cols: 80, rows: 24, pid: 0, exited: new Promise<number>(() => {}) } satisfies Live;
  e.sessions.live.set(id, l);
}

export interface Reads {
  /** statements run that can answer rows */
  calls: number;
  rows: number;
  /** statements prepared */
  prepared: number;
  sql: Set<string>;
}

/** What `fn` reads from any database in this process. */
export function countReads(fn: () => void): Reads {
  const n: Reads = { calls: 0, rows: 0, prepared: 0, sql: new Set() };
  const { all, get } = StatementSync.prototype;
  const { prepare } = DatabaseSync.prototype;
  StatementSync.prototype.all = function (this: StatementSync, ...p: never) {
    const r = all.apply(this, p);
    n.calls++;
    n.rows += r.length;
    n.sql.add(this.sourceSQL);
    return r;
  } as typeof all;
  StatementSync.prototype.get = function (this: StatementSync, ...p: never) {
    const r = get.apply(this, p);
    n.calls++;
    n.rows += r ? 1 : 0;
    n.sql.add(this.sourceSQL);
    return r;
  } as typeof get;
  DatabaseSync.prototype.prepare = function (this: DatabaseSync, ...a: Parameters<typeof prepare>) {
    n.prepared++;
    return prepare.apply(this, a);
  } as typeof prepare;
  try {
    fn();
  } finally {
    Object.assign(StatementSync.prototype, { all, get });
    DatabaseSync.prototype.prepare = prepare;
  }
  return n;
}
