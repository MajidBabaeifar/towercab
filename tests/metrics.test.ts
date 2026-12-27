// MET-35..MET-48: measures read from what Towercab records. Most tests build tasks straight in a
// test store; two run real flows with mock agents, one with made-up step names.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { numbersLine } from '../src/engine/engine.ts';
import { type FlowReport, formatReport, MEASURES, type Report, stats } from '../src/metrics.ts';
import { FINAL, type Item, Store } from '../src/store.ts';
import { boot, tmpHome, until, wf } from './helpers.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 25, 12);

// ------------------------------------------------------------ a test store

interface StepSpec {
  step: string;
  /** how the run ended: the step it went to, or done/dropped/@ask; nothing while it runs */
  to?: string;
  why?: string;
  /** the person sent it back before the step ran (version 3) */
  you?: boolean;
  ms?: number;
  /** an approval before the step: how long it waited and how it was answered */
  approval?: { ms: number; choice?: string; by?: 'level' };
  question?: number;
  agent?: string;
  failed?: boolean;
  numbers?: Record<string, number>;
  tokens?: { written: number; conversation?: string };
}

/** A minimal flow version: what the measures read of it. */
function flowJson(version: 2 | 3, flows: Record<string, string[]>, extra: { prompt?: string; levels?: string[]; agents?: string[] } = {}) {
  const stages: Record<string, unknown> = {};
  for (const steps of Object.values(flows))
    for (const s of steps) stages[s] = { id: s, title: s, steps: [{ id: s, actor: `${s}-agent`, prompt_text: extra.prompt ?? 'do it' }], gate: [], on: {} };
  const actors = Object.fromEntries([...Object.values(flows).flat().map((s) => `${s}-agent`), ...(extra.agents ?? [])].map((a) => [a, { id: a, kind: 'agent' }]));
  return JSON.stringify({ version, name: 't', workflows: Object.entries(flows).map(([id, st]) => ({ id, title: id, stages: st })), stages, actors, autonomy: { levels: extra.levels ?? ['careful', 'normal'], defs: {} } });
}

class TestStore {
  store = new Store(':memory:');
  private n = 0;
  version(json: string, at = NOW - 90 * DAY): number {
    return this.store.addVersion('test', json, at);
  }
  /** One task through its steps, one after another from `at`; each run takes `ms` (an hour by default). */
  task(o: { flow: string; version: number; at: number; level?: string; steps: StepSpec[]; end?: 'done' | 'dropped' | 'cancelled' }): Item {
    const s = this.store;
    const it = s.insertItem({
      key: null, source: 'manual', source_ref: null, title: `t${++this.n}`, name: `t${this.n}`, status: o.end ?? 'active', autonomy: o.level ?? 'normal', route: o.flow,
      stage: o.steps[0].step, step_idx: 0, gate_idx: 0, entry: 0, version_id: o.version, repo: null, base_branch: 'main', repos: [], branch: null, workspace: null, stage_base: null,
      fields: {}, labels: [], carried: {}, blocked_reason: null, standing_orders: {}, ask: null, escalate: 0, held: null, commands: {}, run_after: [], waits: 0, created_at: o.at, updated_at: o.at,
    } as Omit<Item, 'id' | 'rev'>);
    let t = o.at;
    let reason = 'created';
    for (const st of o.steps) {
      const entry = s.addTrail(it.id, st.step, 1, reason, t);
      const ms = st.ms ?? 3_600_000;
      if (st.approval) {
        const d = s.addDecision({ item_id: it.id, kind: 'approval', stage: st.step, visit: 1, entry, ref: st.step, prompt: null, choices: ['approve', 'send_back'], data: {}, created_at: t, due_at: null });
        s.closeDecision(d.id, st.approval.choice ?? 'approve', st.approval.by === 'level' ? `autonomy ${o.level ?? 'normal'}` : st.you ? 'not like this' : null, t + st.approval.ms);
      }
      if (st.question) {
        const d = s.addDecision({ item_id: it.id, kind: 'question', stage: st.step, visit: 1, entry, ref: 'q', prompt: 'which?', choices: [], data: {}, created_at: t + 1, due_at: null });
        s.closeDecision(d.id, 'answered', 'this one', t + 1 + st.question);
      }
      if (!st.you) {
        const run = s.addStepRun({ item_id: it.id, stage: st.step, visit: 1, entry, step: st.step, actor: st.agent ?? `${st.step}-agent`, attempt: 1, status: st.failed ? 'failed' : 'passed', outcome: null, outputs: st.numbers ? { report: { summary: 's', numbers: st.numbers } } : {}, session_id: null, agent_session: null, error: st.failed ? 'agent exited (code 1) without submitting' : null, nudges: 0, started_at: t, ended_at: t + ms });
        if (st.tokens)
          s.addSession({ id: `s${run.id}`, item_id: it.id, role: 'step', name: st.step, step_run: run.id, actor: st.agent ?? `${st.step}-agent`, adapter: 'claude', state: 'ended', agent_session: st.tokens.conversation ?? `c${run.id}`, log: '', interactive: 1, flags: { usage: { output: st.tokens.written, input: 10, cached: 100, turns: 1, model: null } }, started_at: t, ended_at: t + ms, last_output_at: null, last_input_at: null, exit_code: 0 });
      }
      if (!st.to) return s.item(it.id) as Item;
      t += ms;
      if (st.to === st.step || (st.to !== 'done' && st.to !== 'dropped' && !st.to.startsWith('@') && st.why !== undefined) || st.you) {
        s.addEvent(it.id, 'sent_back', { from: st.step, to: st.to, why: st.why ?? 'no comment', by: st.you ? 'you' : st.step }, t);
        reason = `${st.step}: sent back`;
      } else reason = `${st.step}: pass`;
      if (st.to === 'done' || st.to === 'dropped') s.addTrail(it.id, st.to, 0, reason, t);
      else if (st.to.startsWith('@')) {
        s.addEvent(it.id, 'asks_you', { stage: st.step, why: 'it said no' }, t);
        reason = 'it said no';
      }
    }
    if (o.end === 'cancelled') s.addTrail(it.id, 'cancelled', 0, 'not needed', t);
    return s.item(it.id) as Item;
  }
}

const flowOf = (r: Report, flow: string) => r.flows.find((f) => f.flow === flow) as FlowReport;
const cell = (f: FlowReport, per: string, row: string, col: string) => {
  const t = f.tables.find((x) => x.per === per);
  const r = t?.rows.find((x) => x.key === row || x.title === row);
  assert.ok(r, `no row ${row} in ${per}: ${t?.rows.map((x) => x.key).join(', ')}`);
  return r.cells[col];
};

/** A task through three made-up steps, the first try of `pick` sent back to `sow` when asked. */
function crop(b: TestStore, v: number, at: number, back: boolean, extra: Partial<StepSpec> = {}) {
  const steps: StepSpec[] = [{ step: 'sow', to: 'pick' }];
  if (back) steps.push({ step: 'pick', to: 'sow', why: 'the rows are crooked' }, { step: 'sow', to: 'pick' });
  steps.push({ step: 'pick', to: 'weigh', ...extra }, { step: 'weigh', to: 'done', approval: { ms: 20 * 60_000 } });
  return b.task({ flow: 'harvest', version: v, at, steps, end: 'done' });
}

// ------------------------------------------------------------ MET-35..MET-41

test('metrics: a flow with made-up step names is measured under those names', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  for (let i = 0; i < 6; i++) crop(b, v, NOW - (10 + i) * DAY, i < 2);
  const r = stats(b.store, { now: NOW });
  const f = flowOf(r, 'harvest');
  assert.deepEqual(f.tables.find((t) => t.per === 'step')?.rows.map((x) => x.title), ['sow', 'pick', 'weigh']);
  assert.equal(cell(f, 'step', 'pick', 'right_first_time').text, '67% (4 of 6)');
  assert.equal(cell(f, 'step', 'pick', 'sent_back').text, '33% (2 of 6) · to sow 2');
  assert.equal(cell(f, 'step', 'sow', 'right_first_time').text, '100% (6 of 6)');
  assert.equal(cell(f, 'approval', 'weigh', 'answer_wait').text, '20 min');
  assert.equal(cell(f, 'approval', 'weigh', 'approved_as_is').text, '100% (6 of 6)');
  assert.equal(cell(f, 'flow', 'harvest', 'finished').text, '100% (6 of 6)');
  const notes = f.tables.find((t) => t.per === 'step')?.notes ?? [];
  assert.deepEqual(notes.map((n) => [n.title, n.items.map((x) => x.text)]), [['pick', ['the rows are crooked', 'the rows are crooked']]]);
  // newest first
  assert.equal(notes[0].items[0].item, 'WI-1');
  // nothing in the code knows these names: the texts are the flow's own
  assert.doesNotMatch(JSON.stringify(r), /\b(build|review|merge)\b/);
});

test('metrics: a version 2 flow and a version 3 flow are measured from their records', async () => {
  // version 2, with stage names nobody would guess, run by the engine with mock agents
  const home = tmpHome(
    wf(
      `actors:
  agent: { adapter: mock }
stages:
  - { id: kneading, max_visits: 5, steps: [{ id: knead, actor: agent, prompt: prompts/p.md, output: { report: schemas/report.json } }] }
  - id: tasting
    max_visits: 5
    steps: [{ id: taste, actor: agent, prompt: prompts/p.md, output: { report: schemas/report.json }, outcomes: [pass, sour] }]
    gate: [{ approval: { id: oven door, choices: [approve, rework], comment: { required_if: [rework] } } }]
    on: { sour: kneading, rework: kneading }
`,
    ),
  );
  const b = await boot(home);
  try {
    const mock = {
      taste: [
        { outcome: 'sour', outputs: { report: { summary: 'tasted' }, why: 'too salty', numbers: { salt: 7 } } },
        { outcome: 'pass', outputs: { report: { summary: 'tasted' }, numbers: { salt: 3 } } },
      ],
    };
    const one = b.e.create({ title: 'loaf', fields: { mock } });
    const two = b.e.create({ title: 'roll' });
    await until(() => {
      for (const d of b.store.openDecisions()) if (d.kind === 'approval') b.e.decide(d.id, 'approve');
      return [one.id, two.id].every((id) => b.e.mustItem(id).status === 'done');
    }, 20_000, 'both done');
    const f = flowOf(stats(b.store, { now: b.e.now() + 1 }), b.e.mustItem(one.id).route);
    assert.equal(cell(f, 'step', 'kneading', 'right_first_time').text, '2 of 2');
    assert.equal(cell(f, 'step', 'tasting', 'right_first_time').text, '1 of 2');
    assert.equal(cell(f, 'step', 'tasting', 'sent_back').text, '1 of 2 · to kneading 1');
    assert.match(f.tables.find((t) => t.per === 'step')?.notes[0]?.items[0]?.text ?? '', /^sour: too salty$/);
    assert.equal(cell(f, 'approval', 'oven door', 'asked').text, '2');
    assert.equal(cell(f, 'approval', 'oven door', 'approved_as_is').text, '2 of 2');
    assert.equal(cell(f, 'flow', f.flow, 'without_help').text, '2 of 2');
    assert.match(cell(f, 'number', 'tasting\0salt', 'number').text, /^median 5 · latest 3 · 2 reports$/);
    assert.equal(cell(f, 'agent', 'agent', 'agent_runs').text, '6');
    assert.equal(f.headline[0], '"tasting" sends work back most: 1 of 2 tasks.');
  } finally {
    await b.close();
  }

  // version 3: the plain example, a review that says no once, and a send back before the checks
  const home3 = join(mkdtempSync(join(tmpdir(), 'tcb-met-')), 'flow');
  cpSync(resolve('examples/plain'), home3, { recursive: true });
  const b3 = await boot(home3, { mock: false });
  try {
    const mock = {
      build: [{ outputs: { report: { summary: 'built', numbers: { files: 4 } } } }],
      review: [{ outputs: { report: { summary: 'r' }, verdict: { verdict: 'fail', notes: 'there is no test' } } }, { outputs: { report: { summary: 'r' }, verdict: { verdict: 'pass', notes: '' } } }],
    };
    const one = b3.e.create({ title: 'Try a change', source: 'try it', autonomy: 'normal', fields: { acceptance: 'it works', mock } });
    let sent = false;
    await until(() => {
      for (const d of b3.store.openDecisions(one.id))
        if (d.kind === 'approval') {
          if (!sent) b3.e.decide(d.id, 'send_back', 'name the function better');
          else b3.e.decide(d.id, 'approve');
          sent = true;
        }
      const it = b3.e.mustItem(one.id);
      return FINAL.includes(it.status) || it.status === 'blocked';
    }, 30_000, 'the task to finish');
    assert.equal(b3.e.mustItem(one.id).status, 'done', b3.e.mustItem(one.id).blocked_reason ?? '');
    const f = flowOf(stats(b3.store, { now: b3.e.now() + 1 }), 'try a change');
    assert.deepEqual(f.tables.find((t) => t.per === 'step')?.rows.map((x) => x.title), ['build', 'review', 'checks']);
    assert.equal(cell(f, 'step', 'review', 'right_first_time').text, '0 of 1');
    assert.equal(cell(f, 'step', 'review', 'sent_back').text, '1 of 1 · to build 1');
    // the person's send back before the checks is not the checks' doing
    assert.equal(cell(f, 'step', 'checks', 'right_first_time').text, '1 of 1');
    assert.equal(cell(f, 'step', 'checks', 'sent_back').text, '0 of 1');
    assert.equal(cell(f, 'approval', 'checks', 'approved_as_is').text, '1 of 2');
    assert.equal(cell(f, 'flow', 'try a change', 'without_help').text, '0 of 1');
    assert.equal(cell(f, 'number', 'build\0files', 'number').text, 'median 4 · latest 4 · 3 reports');
    assert.equal(f.tables.find((t) => t.per === 'step')?.notes[0]?.items[0]?.text, 'there is no test');
  } finally {
    await b3.close();
  }
});

test('metrics: a renamed step starts anew', () => {
  const b = new TestStore();
  const v1 = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }), NOW - 60 * DAY);
  const v2 = b.version(flowJson(3, { harvest: ['sow', 'gather', 'weigh'] }), NOW - 20 * DAY);
  crop(b, v1, NOW - 25 * DAY, true);
  b.task({ flow: 'harvest', version: v2, at: NOW - 5 * DAY, steps: [{ step: 'sow', to: 'gather' }, { step: 'gather', to: 'weigh' }, { step: 'weigh', to: 'done' }], end: 'done' });
  const f = flowOf(stats(b.store, { now: NOW }), 'harvest');
  // the flow as it is now first; the old name follows with its own history
  assert.deepEqual(f.tables.find((t) => t.per === 'step')?.rows.map((x) => x.title), ['sow', 'gather', 'weigh', 'pick']);
  assert.equal(cell(f, 'step', 'gather', 'right_first_time').text, '1 of 1');
  assert.equal(cell(f, 'step', 'pick', 'right_first_time').text, '0 of 1');
});

test('metrics: without your help counts only finished tasks nobody helped', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  const at = NOW - 3 * DAY;
  const plain = (level?: string) => b.task({ flow: 'harvest', version: v, at, level, steps: [{ step: 'sow', to: 'pick' }, { step: 'pick', to: 'weigh' }, { step: 'weigh', to: 'done', approval: { ms: 1000 } }], end: 'done' });
  plain();
  plain('careful');
  // an answered question
  b.task({ flow: 'harvest', version: v, at, steps: [{ step: 'sow', to: 'pick', question: 60_000 }, { step: 'pick', to: 'weigh' }, { step: 'weigh', to: 'done' }], end: 'done' });
  // sent back at the approval
  b.task({ flow: 'harvest', version: v, at, steps: [{ step: 'sow', to: 'pick' }, { step: 'pick', to: 'sow', you: true, approval: { ms: 1000, choice: 'send_back' } }, { step: 'sow', to: 'pick' }, { step: 'pick', to: 'weigh' }, { step: 'weigh', to: 'done' }], end: 'done' });
  // the person typed to an agent
  const typed = plain();
  b.store.addSession({ id: 'x1', item_id: typed.id, role: 'step', name: 'sow', step_run: null, actor: 'sow-agent', adapter: 'claude', state: 'ended', agent_session: null, log: '', interactive: 1, flags: {}, started_at: at, ended_at: at, last_output_at: null, last_input_at: null, exit_code: 0 });
  b.store.addOwnerPrompt('x1', 'use the other file', at);
  // blocked, and an operator action
  const blocked = plain();
  b.store.addEvent(blocked.id, 'blocked', { reason: 'x' }, at + 30 * 60_000);
  b.store.addEvent(blocked.id, 'op', { action: 'resume', by: 'owner' }, at + 50 * 60_000);
  // a note by the person is no help with the work; a dropped task is not finished
  const noted = plain();
  b.store.addEvent(noted.id, 'op', { action: 'note', by: 'owner' }, at);
  b.task({ flow: 'harvest', version: v, at, steps: [{ step: 'sow', to: 'dropped' }], end: 'dropped' });
  const f = flowOf(stats(b.store, { now: NOW }), 'harvest');
  assert.equal(cell(f, 'flow', 'harvest', 'without_help').text, '43% (3 of 7)');
  assert.equal(cell(f, 'flow', 'harvest', 'finished').text, '88% (7 of 8) · 1 dropped');
  assert.equal(cell(f, 'level', 'careful', 'level_without_help').text, '1 of 1');
  assert.equal(cell(f, 'level', 'normal', 'level_without_help').text, '33% (2 of 6)');
  // time: a question or a block is waiting for you, the rest working
  assert.equal(cell(f, 'step', 'sow', 'waiting').text, '<1 min · slowest 20 min (WI-6)');
  assert.equal(cell(f, 'step', 'sow', 'working').text, '1 h');
});

test('metrics: tokens count a continued conversation once', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick'] }, { agents: ['farmer'] }));
  // pick continues sow's conversation: its session's total includes what sow wrote
  b.task({
    flow: 'harvest', version: v, at: NOW - DAY, end: 'done',
    steps: [{ step: 'sow', to: 'pick', agent: 'farmer', tokens: { written: 1000, conversation: 'c' } }, { step: 'pick', to: 'done', agent: 'farmer', tokens: { written: 1500, conversation: 'c' } }],
  });
  const f = flowOf(stats(b.store, { now: NOW }), 'harvest');
  assert.equal(cell(f, 'agent', 'farmer', 'agent_tokens').text, '750 a run · 1.5k in all');
  assert.equal(cell(f, 'flow', 'harvest', 'tokens_per_task').text, '1.5k a task');
  assert.equal(cell(f, 'agent', 'farmer', 'agent_runs').text, '2');
  assert.equal((cell(f, 'agent', 'farmer', 'agent_tokens').value as { total: number }).total, 1500);
});

test("metrics: a step's own numbers show with median, latest and trend", () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  for (let i = 0; i < 5; i++) crop(b, v, NOW - (40 + i) * DAY, false, { numbers: { bruised: 10 } });
  for (let i = 0; i < 5; i++) crop(b, v, NOW - (5 + i) * DAY, false, { numbers: { bruised: i, 'not a number': Number.NaN } });
  const f = flowOf(stats(b.store, { now: NOW }), 'harvest');
  const c = cell(f, 'number', 'pick\0bruised', 'number');
  assert.equal(c.text, 'median 2 · latest 0 · 5 reports');
  assert.equal(c.before, 'was 10');
  assert.equal(f.tables.find((t) => t.per === 'number')?.rows.length, 1);
});

test("v3: a script's numbers line is kept with its run", () => {
  assert.deepEqual(numbersLine('working\nnumbers: {"pages": 12, "broken": 0, "name": "x"}\npass\n'), { pages: 12, broken: 0 });
  assert.deepEqual(numbersLine('\x1b[32mnumbers: {"pages": 3}\x1b[0m\r\npass'), { pages: 3 });
  assert.equal(numbersLine('numbers: not json\npass'), null);
  assert.equal(numbersLine('pass'), null);
});

// ------------------------------------------------------------ MET-44..MET-48

test('metrics: compare by period and by change of the flow', () => {
  const b = new TestStore();
  const v1 = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'], other: ['x'] }), NOW - 90 * DAY);
  // a change elsewhere is not a change of this flow
  const v2 = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'], other: ['x', 'y'] }), NOW - 50 * DAY);
  const v3 = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'], other: ['x', 'y'] }, { prompt: 'do it carefully' }), NOW - 20 * DAY);
  for (let i = 0; i < 5; i++) crop(b, v1, NOW - (70 + i) * DAY, true);
  for (let i = 0; i < 5; i++) crop(b, v2, NOW - (40 + i) * DAY, i < 4);
  for (let i = 0; i < 6; i++) crop(b, v3, NOW - (5 + i) * DAY, i < 1);

  const p = flowOf(stats(b.store, { now: NOW }), 'harvest');
  assert.equal(p.now.label, 'in the last 30 days');
  assert.equal(p.before?.label, 'in the 30 days before');
  const rft = cell(p, 'step', 'pick', 'right_first_time');
  assert.equal(rft.text, '83% (5 of 6)');
  assert.equal(rft.before, 'was 20%');
  assert.equal(rft.bar, 5 / 6);

  const c = flowOf(stats(b.store, { now: NOW, compare: 'change' }), 'harvest');
  assert.equal(c.now.label, `since the flow changed on ${new Date(NOW - 20 * DAY).toISOString().slice(0, 10)} (version ${v3})`);
  assert.equal(c.now.tasks, 6);
  assert.equal(c.before?.tasks, 10);
  assert.equal(cell(c, 'step', 'pick', 'right_first_time').before, 'was 10%');

  const never = new TestStore();
  const v = never.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  crop(never, v, NOW - DAY, false);
  const n = flowOf(stats(never.store, { now: NOW, compare: 'change' }), 'harvest');
  assert.equal(n.before, null);
  assert.match(n.note ?? '', /has not changed since its first task/);
});

test('metrics: under five shows counts and no trend', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  for (let i = 0; i < 4; i++) crop(b, v, NOW - (40 + i) * DAY, true);
  for (let i = 0; i < 3; i++) crop(b, v, NOW - (5 + i) * DAY, i === 0);
  const f = flowOf(stats(b.store, { now: NOW }), 'harvest');
  const c = cell(f, 'step', 'pick', 'right_first_time');
  assert.equal(c.text, '2 of 3');
  assert.equal(c.before, null);
  assert.equal(c.bar, null);
  assert.doesNotMatch(JSON.stringify(f.tables.map((t) => t.rows.map((r) => Object.values(r.cells).map((x) => x.text)))), /%/);
});

test('metrics: the first sentences say what stands out', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  for (let i = 0; i < 14; i++) crop(b, v, NOW - (2 + i) * DAY, i < 6);
  const f = flowOf(stats(b.store, { now: NOW }), 'harvest');
  assert.deepEqual(f.headline, ['"pick" sends work back most: 6 of 14 tasks.', 'You approved all 14 approvals before "weigh" as they were, so a level could stop asking there.']);
  const text = formatReport(stats(b.store, { now: NOW }), NOW);
  assert.match(text, /^harvest: 14 tasks in the last 30 days; 0 in the 30 days before\n\n"pick" sends work back most/);
  assert.match(text, /Why pick sent work back, newest first:\n {4}WI-1 to sow, 1 d \d+ h ago: the rows are crooked/);

  const quiet = new TestStore();
  const qv = quiet.version(flowJson(3, { harvest: ['sow'] }));
  quiet.task({ flow: 'harvest', version: qv, at: NOW - 60 * DAY, steps: [{ step: 'sow', to: 'done' }], end: 'done' });
  assert.deepEqual(flowOf(stats(quiet.store, { now: NOW }), 'harvest').headline, ['No task ran a step of this flow in the last 30 days.']);
});

test('metrics: every measure has a title, a text and a table', () => {
  const ids = new Set<string>();
  for (const m of MEASURES) {
    assert.ok(m.title && m.text.endsWith('.') && !ids.has(m.id), m.id);
    ids.add(m.id);
    assert.ok(['step', 'approval', 'flow', 'level', 'agent', 'number'].includes(m.per), m.id);
  }
  // a new entry shows in its table without other code
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  crop(b, v, NOW - DAY, false);
  MEASURES.push({ id: 'longest', title: 'Longest', per: 'step', text: 'The longest run.', of: (f) => new Map(f.runs.map((r) => [r.step, { kind: 'count', n: 1 }])) });
  try {
    const t = flowOf(stats(b.store, { now: NOW }), 'harvest').tables.find((x) => x.per === 'step');
    assert.equal(t?.columns.at(-1)?.title, 'Longest');
    assert.equal(t?.rows[0].cells.longest.text, '1');
  } finally {
    MEASURES.pop();
  }
});

test('metrics: a thousand tasks are measured in under a second', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'], orchard: ['plant', 'prune'] }));
  b.store.tx(() => {
    for (let i = 0; i < 1000; i++) {
      if (i % 3) crop(b, v, NOW - (i % 60) * DAY - i * 1000, i % 4 === 0, { numbers: { bruised: i % 7 }, tokens: { written: 2000 + i } });
      else b.task({ flow: 'orchard', version: v, at: NOW - (i % 60) * DAY, steps: [{ step: 'plant', to: 'prune', question: 1000 }, { step: 'prune', to: 'done', approval: { ms: 5000 } }], end: 'done' });
    }
  });
  const t0 = performance.now();
  const r = stats(b.store, { now: NOW });
  const ms = performance.now() - t0;
  assert.equal(r.flows.length, 2);
  assert.ok(ms < 1000, `took ${Math.round(ms)} ms`);
});

test('cli: stats shows each flow from the server', async () => {
  const home = join(mkdtempSync(join(tmpdir(), 'tcb-stats-')), 'flow');
  cpSync(resolve('examples/plain'), home, { recursive: true });
  const b = await boot(home, { mock: false });
  try {
    const it = b.e.create({ title: 'Try a change', source: 'try it', autonomy: 'hands_off', fields: { acceptance: 'it works' } });
    await until(() => b.e.mustItem(it.id).status === 'done', 30_000, 'done');
    const text = await tcb(home, 'stats', '--since', '7d');
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /^try a change: 1 task in the last 7 days; 0 in the 7 days before\n/);
    assert.match(text.stdout, /\nSteps +Tasks +Right first time +Sent back +Working +Waiting for you\nbuild +1 +1 of 1 +0 of 1 /);
    const json = await tcb(home, 'stats', '--flow', 'try a change', '--change', '--json');
    const r = JSON.parse(json.stdout) as Report;
    assert.equal(r.compare, 'change');
    assert.deepEqual(r.flows.map((f) => f.flow), ['try a change']);
    const bad = await fetch(`http://127.0.0.1:${b.srv.port}/api/stats?since=soon`, { headers: { authorization: `Bearer ${b.srv.token}` } });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /'soon' is not a length of time; write it like 30d/);
    const none = await tcb(home, 'stats', '--flow', 'nothing like it');
    assert.match(none.stdout, /No flow by that name has tasks\. Flows with tasks: try a change\./);
  } finally {
    await b.close();
  }
});

/** The tcb command, without blocking this process's server. */
function tcb(home: string, ...args: string[]) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((res) => {
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/cli/tcb.ts', '--home', home, ...args]);
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => {
      stdout += d;
    });
    p.stderr.on('data', (d) => {
      stderr += d;
    });
    p.on('close', (status) => res({ status, stdout, stderr }));
  });
}
