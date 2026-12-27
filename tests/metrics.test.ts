// MET-35..MET-48, MET-60..MET-79: metrics read from what Towercab records, GitHub and plugins. Most tests build tasks straight in a
// test store; two run real flows with mock agents, one with made-up step names.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { numbersLine } from '../src/engine/engine.ts';
import { METRICS, type PanelId } from '../src/metrics.ts';
import { type Figure, formatReport, observe, type Report, type ReportOptions } from '../src/observe.ts';
import { oneLine } from '../src/reasons.ts';
import { alike, reasons } from '../src/reasons.ts';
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
function flowJson(version: 2 | 3, flows: Record<string, string[]>, extra: { prompt?: string; levels?: string[]; agents?: string[]; steps?: Record<string, object>; more?: object } = {}) {
  const stages: Record<string, unknown> = {};
  for (const steps of Object.values(flows))
    for (const s of steps) stages[s] = { id: s, title: s, steps: [{ id: s, actor: `${s}-agent`, prompt_text: extra.prompt ?? 'do it' }], gate: [], on: {}, ...extra.steps?.[s] };
  const actors = Object.fromEntries([...Object.values(flows).flat().map((s) => `${s}-agent`), ...(extra.agents ?? [])].map((a) => [a, { id: a, kind: 'agent' }]));
  return JSON.stringify({ version, name: 't', workflows: Object.entries(flows).map(([id, st]) => ({ id, title: id, stages: st })), stages, actors, autonomy: { levels: extra.levels ?? ['careful', 'normal'], defs: {} }, ...extra.more });
}

class TestStore {
  store = new Store(':memory:');
  private n = 0;
  version(json: string, at = NOW - 90 * DAY): number {
    return this.store.addVersion('test', json, at);
  }
  /** One task through its steps, one after another from `at`; each run takes `ms` (an hour by default). */
  task(o: { flow: string; version: number; at: number; level?: string; repo?: string; steps: StepSpec[]; end?: 'done' | 'dropped' | 'cancelled' }): Item {
    const s = this.store;
    const it = s.insertItem({
      key: null, source: 'manual', source_ref: null, title: `t${++this.n}`, name: `t${this.n}`, status: o.end ?? 'active', autonomy: o.level ?? 'normal', route: o.flow,
      stage: o.steps[0].step, step_idx: 0, gate_idx: 0, entry: 0, version_id: o.version, repo: o.repo ?? null, base_branch: 'main', repos: [], branch: null, workspace: null, stage_base: null,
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

const see = (b: TestStore, o: Partial<ReportOptions> = {}) => observe(b.store, { now: NOW, ...o });
const fig = (r: Report, name: string): Figure => {
  const f = r.panels.flatMap((p) => p.figures).find((x) => x.name === name);
  assert.ok(f, `no figure ${name}`);
  return f;
};
/** a row by its title */
const row = (r: Report, name: string, title: string) => {
  const f = fig(r, name);
  const x = f.rows.find((y) => y.title === title);
  assert.ok(x, `no row ${title} in ${name}: ${f.rows.map((y) => y.title).join(', ')}`);
  return x;
};
const panel = (r: Report, id: PanelId) => r.panels.find((p) => p.id === id) as Report['panels'][number];

/** A task through three made-up steps, the first try of `pick` sent back to `sow` when asked. */
function crop(b: TestStore, v: number, at: number, back: boolean, extra: Partial<StepSpec> = {}) {
  const steps: StepSpec[] = [{ step: 'sow', to: 'pick' }];
  if (back) steps.push({ step: 'pick', to: 'sow', why: 'the rows are crooked' }, { step: 'sow', to: 'pick' });
  steps.push({ step: 'pick', to: 'weigh', ...extra }, { step: 'weigh', to: 'done', approval: { ms: 20 * 60_000 } });
  return b.task({ flow: 'harvest', version: v, at, steps, end: 'done' });
}

// ------------------------------------------------------------ MET-35..MET-43

test('metrics: a flow with made-up step names is measured under those names', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  for (let i = 0; i < 6; i++) crop(b, v, NOW - (10 + i) * DAY, i < 2);
  const r = see(b);
  assert.deepEqual(fig(r, 'step_right_first_time').rows.map((x) => x.title), ['sow', 'pick', 'weigh']);
  assert.equal(row(r, 'step_right_first_time', 'pick').text, '67% (4 of 6)');
  assert.equal(row(r, 'step_right_first_time', 'sow').text, '100% (6 of 6)');
  assert.equal(row(r, 'step_sent_back', 'pick').text, '33% (2 of 6)');
  assert.equal(row(r, 'sent_back_to', 'pick → sow').text, '2');
  assert.equal(row(r, 'approval_wait', 'Before weigh').text, '20 min');
  assert.equal(row(r, 'approved_as_is', 'Before weigh').text, '100% (6 of 6)');
  assert.equal(fig(r, 'finished').said, '100% (6 of 6)');
  // nothing in the code knows these names: the rows are the flow's own
  const names = [...r.stuck.flatMap((s) => s.steps.map((x) => x.title)), ...r.panels.flatMap((p) => p.figures.flatMap((f) => f.rows.map((x) => x.title)))].join(' ');
  assert.doesNotMatch(names, /\b(build|review|merge)\b/);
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
    const r = observe(b.store, { now: b.e.now() + 1 });
    assert.equal(row(r, 'step_right_first_time', 'kneading').text, '2 of 2');
    assert.equal(row(r, 'step_right_first_time', 'tasting').text, '1 of 2');
    assert.equal(row(r, 'step_sent_back', 'tasting').text, '1 of 2');
    assert.equal(row(r, 'sent_back_to', 'tasting → kneading').text, '1');
    assert.equal(r.reasons[0].said[0].text, 'sour: too salty');
    assert.equal(row(r, 'approval_wait', 'oven door (in tasting)').items.length, 2);
    assert.equal(row(r, 'approved_as_is', 'oven door (in tasting)').text, '2 of 2');
    assert.equal(fig(r, 'finished_without_help').said, '2 of 2');
    assert.equal(row(r, 'reported_number', 'tasting: salt').text, '5, latest 3');
    assert.equal(row(r, 'agent_problems', 'agent').text, '0 of 6');
    assert.equal(panel(r, 'back').says[0], '"tasting" sends work back most: 1 of 2 items.');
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
    const r = observe(b3.store, { now: b3.e.now() + 1 });
    assert.deepEqual(fig(r, 'step_right_first_time').rows.map((x) => x.title), ['build', 'review', 'checks']);
    assert.equal(row(r, 'step_right_first_time', 'review').text, '0 of 1');
    assert.equal(row(r, 'step_sent_back', 'review').text, '1 of 1');
    // the person's send back before the checks is not the checks' doing
    assert.equal(row(r, 'step_right_first_time', 'checks').text, '1 of 1');
    assert.equal(row(r, 'step_sent_back', 'checks').text, '0 of 1');
    assert.equal(row(r, 'approved_as_is', 'Before checks').text, '1 of 2');
    assert.equal(fig(r, 'finished_without_help').said, '0 of 1');
    assert.equal(row(r, 'reported_number', 'build: files').text, '4, latest 4');
    assert.equal(r.reasons[0].said[0].text, 'there is no test');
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
  const r = see(b);
  // the flow as it is now first; the old name follows with its own history
  assert.deepEqual(fig(r, 'step_right_first_time').rows.map((x) => x.title), ['sow', 'gather', 'weigh', 'pick']);
  assert.equal(row(r, 'step_right_first_time', 'gather').text, '1 of 1');
  assert.equal(row(r, 'step_right_first_time', 'pick').text, '0 of 1');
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
  const r = see(b);
  assert.equal(fig(r, 'finished_without_help').said, '43% (3 of 7)');
  assert.equal(fig(r, 'finished').said, '88% (7 of 8)');
  assert.equal(fig(see(b, { level: 'careful' }), 'finished_without_help').said, '1 of 1');
  assert.equal(fig(see(b, { level: 'normal' }), 'finished_without_help').said, '33% (2 of 6)');
  // a question or a block is time waiting for the person
  assert.equal(fig(r, 'waited_for_you').said, '<1 min, slowest 20 min (WI-6)');
});

test('metrics: tokens count a continued conversation once', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick'] }, { agents: ['farmer'] }));
  // pick continues sow's conversation: its session's total includes what sow wrote
  b.task({
    flow: 'harvest', version: v, at: NOW - DAY, end: 'done',
    steps: [{ step: 'sow', to: 'pick', agent: 'farmer', tokens: { written: 1000, conversation: 'c' } }, { step: 'pick', to: 'done', agent: 'farmer', tokens: { written: 1500, conversation: 'c' } }],
  });
  const r = see(b);
  assert.equal(row(r, 'agent_tokens', 'farmer').text, '750, 1.5k in all');
  assert.equal(fig(r, 'tokens_per_task').said, '1.5k, 1.5k in all');
});

test("metrics: a step's own numbers show with median, latest and trend", () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  for (let i = 0; i < 5; i++) crop(b, v, NOW - (40 + i) * DAY, false, { numbers: { bruised: 10 } });
  for (let i = 0; i < 5; i++) crop(b, v, NOW - (5 + i) * DAY, false, { numbers: { bruised: i, 'not a number': Number.NaN } });
  const x = row(see(b), 'reported_number', 'pick: bruised');
  assert.equal(x.text, '2, latest 0');
  assert.equal(x.before, 'was 10');
});

test("v3: a script's numbers line is kept with its run", () => {
  assert.deepEqual(numbersLine('working\nnumbers: {"pages": 12, "broken": 0, "name": "x"}\npass\n'), { pages: 12, broken: 0 });
  assert.deepEqual(numbersLine('\x1b[32mnumbers: {"pages": 3}\x1b[0m\r\npass'), { pages: 3 });
  assert.equal(numbersLine('numbers: not json\npass'), null);
  assert.equal(numbersLine('pass'), null);
});

// ------------------------------------------------------------ MET-44..MET-48, MET-60..MET-62

test('metrics: compare by period and by change of the flow', () => {
  const b = new TestStore();
  const v1 = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'], other: ['x'] }), NOW - 90 * DAY);
  // a change elsewhere is not a change of this flow
  const v2 = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'], other: ['x', 'y'] }), NOW - 50 * DAY);
  const v3 = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'], other: ['x', 'y'] }, { prompt: 'do it carefully' }), NOW - 20 * DAY);
  for (let i = 0; i < 5; i++) crop(b, v1, NOW - (70 + i) * DAY, true);
  for (let i = 0; i < 5; i++) crop(b, v2, NOW - (40 + i) * DAY, i < 4);
  // one that began before the change and ended after it still counts as before
  for (let i = 0; i < 6; i++) crop(b, v3, NOW - (5 + i) * DAY, i < 1);
  crop(b, v2, NOW - 4 * DAY, true);

  const p = see(b, { flow: 'harvest' });
  assert.equal(p.period, 'in the last 30 days');
  assert.equal(row(p, 'step_right_first_time', 'pick').text, '71% (5 of 7)');
  assert.equal(row(p, 'step_right_first_time', 'pick').before, 'was 20%');

  const c = see(b, { flow: 'harvest', since: 'change' });
  assert.match(c.period, /^since the flow changed on \d+ [A-Z][a-z]+$/);
  assert.equal(row(c, 'step_right_first_time', 'pick').text, '83% (5 of 6)');
  assert.equal(row(c, 'step_right_first_time', 'pick').before, 'was 9%');
  assert.match(c.notes[0], /Compared with the items before that change: harvest: new instructions for /);

  const never = new TestStore();
  crop(never, never.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] })), NOW - DAY, false);
  assert.match(see(never, { since: 'change' }).notes[0], /has not changed since its first item/);
});

test('metrics: totals and rates are compared only over times of the same kind', () => {
  // records from `oldest` days ago: `n` tasks right after it, each sent back once, and as many now
  const made = (oldest: number, n = 5) => {
    const b = new TestStore();
    const v1 = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }), NOW - 90 * DAY);
    for (let i = 0; i < n; i++) crop(b, v1, NOW - oldest * DAY + i * 60_000, true);
    const v2 = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }, { prompt: 'do it carefully' }), NOW - 20 * DAY);
    for (let i = 0; i < n + 2; i++) crop(b, v2, NOW - (2 + i) * DAY, true);
    return b;
  };
  const befores = (r: Report) => [fig(r, 'finished_per_week').before, fig(r, 'your_actions').before, row(r, 'sent_back_to', 'pick → sow').before];
  // the records start a day before the time shown
  assert.deepEqual(befores(see(made(31))), [null, null, null]);
  // the time before is cut short, but long enough for a rate
  assert.deepEqual(befores(see(made(50))), ['was 1.8', null, null]);
  // the same length on both sides
  const b = made(59);
  b.task({ flow: 'harvest', version: 1, at: NOW - 61 * DAY, steps: [{ step: 'sow' }] });
  assert.deepEqual(befores(see(b)), ['was 1.2', 'was 5', 'was 5']);
  // before and after a change the lengths differ: rates only, and a share as always
  const c = see(b, { since: 'change' });
  assert.deepEqual(befores(c).slice(1), [null, null]);
  assert.match(befores(c)[0] ?? '', /^was /);
  // a time shown of under a week is a count, not a rate
  assert.equal(fig(see(made(4.5), { since: 3 * DAY }), 'finished_per_week').before, null);

  // commands refused also need records of the whole time before
  const it = b.store.items()[0];
  for (let i = 0; i < 6; i++) b.store.addEvent(it.id, 'refused', { by: 'sow' }, NOW - (3 + i) * DAY);
  for (let i = 0; i < 5; i++) b.store.addEvent(it.id, 'refused', { by: 'sow' }, NOW - (33 + i) * DAY);
  b.store.setMeta('waits_since', String(NOW - 40 * DAY));
  assert.equal(fig(see(b), 'commands_refused').before, null);
  b.store.setMeta('waits_since', String(NOW - 61 * DAY));
  assert.equal(fig(see(b), 'commands_refused').before, 'was 5');
});

test('metrics: under five shows counts and no trend', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  for (let i = 0; i < 4; i++) crop(b, v, NOW - (40 + i) * DAY, true);
  for (let i = 0; i < 3; i++) crop(b, v, NOW - (5 + i) * DAY, i === 0);
  const r = see(b);
  const x = row(r, 'step_right_first_time', 'pick');
  assert.deepEqual([x.text, x.before], ['2 of 3', null]);
  assert.equal(fig(r, 'finished_first_pass').few, true);
  assert.equal(fig(r, 'finished_per_week').said, '3 in all');
  assert.equal(r.stuck[0].steps[1].back?.share, null);
  const words = r.panels.flatMap((p) => p.figures.filter((f) => f.few).flatMap((f) => [f.said, ...f.rows.map((y) => y.text)]));
  assert.doesNotMatch(words.join(' '), /%/);
});

test('metrics: the first sentences say what stands out', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  for (let i = 0; i < 14; i++) crop(b, v, NOW - (2 + i) * DAY, i < 6);
  const r = see(b);
  assert.deepEqual(panel(r, 'back').says, ['"pick" sends work back most: 6 of 14 items.', 'The most frequent reason, 6 times: "the rows are crooked".']);
  assert.deepEqual(panel(r, 'you').says, ['Items wait longest for you before "weigh": 20 min in the middle case.', 'You approved all 14 approvals before "weigh" as they were, so a level could stop asking there.']);
  const text = formatReport(r);
  assert.match(text, /^14 items in the last 30 days\n/);
  assert.match(text, /\nA\. Where is it stuck\?\n/);
  assert.match(text, /\nD\. Why does work come back\?\n"pick" sends work back most/);
  assert.match(formatReport(see(new TestStore())), /^No items yet/);
  assert.match(formatReport(see(b, { flow: 'nothing like it' })), /^No item matches flow nothing like it in the last 30 days\./);
});

test('metrics: every metric has one definition with a stable name, a unit and its labels', () => {
  const names = new Set<string>();
  for (const m of METRICS) {
    assert.ok(/^[a-z_]+$/.test(m.name) && !names.has(m.name), m.name);
    names.add(m.name);
    assert.ok(m.title && m.text.endsWith('.') && m.none.endsWith('.') && m.unit, m.name);
    assert.ok(!!m.of !== !!m.stretches, `${m.name} is read one way`);
  }
  // a new entry shows on the page and in the command without other code
  const b = new TestStore();
  crop(b, b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] })), NOW - DAY, false);
  METRICS.push({ name: 'runs_in_all', title: 'Runs in all', text: 'Every run.', unit: 'runs', kind: 'count', by: ['step'], panel: 'back', from: 'records', none: 'None.', of: (f) => f.runs.map((r) => ({ ts: r.start, v: 1, item: r.item, row: [`${r.item.flow}\0${r.step}`] })) });
  try {
    const r = see(b);
    assert.equal(row(r, 'runs_in_all', 'pick').text, '1');
    assert.match(formatReport(r), /Runs in all\n {2}sow +1\n/);
  } finally {
    METRICS.pop();
  }
});

test('metrics: every figure is a series over time with the tasks behind each point', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  const ids = [1, 8, 15].map((d) => crop(b, v, NOW - d * DAY - 6 * 3_600_000, false).id);
  const f = fig(see(b), 'finished_per_week');
  assert.equal(f.points.at(-1)?.to, NOW);
  assert.equal(f.points.reduce((n, p) => n + (p.v ?? 0), 0), 3);
  assert.deepEqual(f.points.flatMap((p) => p.items).sort(), [...ids].sort());
  for (let i = 1; i < f.points.length; i++) assert.equal(f.points[i].from, f.points[i - 1].to);
  const r = see(b);
  assert.ok(Object.values(r.tasks).every((t) => t.key.startsWith('WI-') && t.title));
});

test('metrics: one set of filters narrows every figure, and a figure that cannot follow says so', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick'], orchard: ['prune'] }));
  const two = (repo: string, level: string) => b.task({ flow: 'harvest', version: v, at: NOW - 2 * DAY, level, repo, steps: [{ step: 'sow', to: 'pick' }, { step: 'pick', to: 'done' }], end: 'done' });
  two('github:me/farm', 'normal');
  two('github:me/barn', 'careful');
  b.task({ flow: 'orchard', version: v, at: NOW - 2 * DAY, repo: 'github:me/farm', steps: [{ step: 'prune', to: 'done' }], end: 'done' });
  const n = (o: Partial<ReportOptions>) => fig(see(b, o), 'finished').said;
  assert.deepEqual([n({}), n({ flow: 'harvest' }), n({ level: 'careful' }), n({ repo: 'me/farm' }), n({ repo: 'me/farm', flow: 'harvest' })], ['3 of 3', '2 of 2', '1 of 1', '2 of 2', '1 of 1']);
  assert.deepEqual(see(b).options, { flows: [{ id: 'harvest', title: 'harvest' }, { id: 'orchard', title: 'orchard' }], levels: ['careful', 'normal'], repos: ['me/barn', 'me/farm'], agents: ['pick-agent', 'prune-agent', 'sow-agent'] });
  const a = see(b, { agent: 'sow-agent' });
  assert.deepEqual(fig(a, 'step_right_first_time').rows.map((x) => x.title), ['sow (harvest)']);
  assert.match(panel(a, 'you').notes[0], /does not follow the agent filter/);
  assert.match(fig(a, 'finished_first_pass').notes[0], /does not follow the agent filter/);
  assert.equal(a.stuck[0].steps.length, 2, 'the diagram keeps every step');
});

test('metrics: a change of the flow or of the instructions of an agent is a mark', () => {
  const b = new TestStore();
  const v1 = b.version(flowJson(3, { harvest: ['sow', 'pick'] }), NOW - 40 * DAY);
  b.version(flowJson(3, { harvest: ['sow', 'pick'] }, { prompt: 'carefully' }), NOW - 20 * DAY);
  b.version(flowJson(3, { harvest: ['sow', 'dry', 'pick'] }, { prompt: 'carefully' }), NOW - 20 * DAY + 60_000);
  b.version(flowJson(3, { harvest: ['sow', 'dry', 'pick'] }, { prompt: 'carefully', levels: ['other'] }), NOW - 5 * DAY);
  crop(b, v1, NOW - 28 * DAY, false);
  const { marks } = see(b);
  assert.equal(marks.length, 1, 'changes close together share a mark, and a change of levels is none');
  assert.match(marks[0].text, /harvest: new instructions for sow-agent, pick-agent\n.*harvest: its steps changed/);
});

// ------------------------------------------------------------ MET-63..MET-68

test('metrics: every moment of a task counts once: you, a queue, another system, or work', () => {
  const b = new TestStore();
  const waits = { check: { steps: [{ id: 'check', kind: 'github', github: { action: 'wait_for_checks' } }] } };
  const v = b.version(flowJson(3, { harvest: ['sow', 'check'] }, { steps: waits }));
  const at = NOW - 2 * DAY;
  const min = 60_000;
  const it = b.task({ flow: 'harvest', version: v, at, steps: [{ step: 'sow', to: 'check', ms: 60 * min, question: 10 * min }, { step: 'check', to: 'done', ms: 30 * min, agent: 'none' }], end: 'done' });
  // it queued for 20 minutes, the first 10 of them while a question was open
  b.store.openWait(it.id, 1, 'queue', at);
  b.store.openWait(it.id, 1, 'queue', at + min);
  b.store.closeWait(it.id, 1, 'queue', at + 20 * min);
  assert.equal(b.store.waits().length, 1, 'the same wait is not opened twice');
  const r = see(b);
  const split = Object.fromEntries(fig(r, 'task_time_split').rows.map((x) => [x.title, x.text]));
  assert.deepEqual(split, { 'Agents working': '40 min', 'Waiting for you': '10 min', 'Waiting for checks or other systems': '30 min', 'Waiting in a queue': '10 min' });
  assert.equal(row(r, 'step_time_split', 'check: Waiting for checks or other systems').text, '30 min');
  assert.match(panel(r, 'time').says[0], /^A finished item took 1 h 30 min on average; 40 min of it went to agents working\.$/);
});

test('metrics: the time a task waited for other tasks is no time in the flow', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick'] }));
  const it = b.task({ flow: 'harvest', version: v, at: NOW - 2 * DAY, steps: [{ step: 'sow', to: 'pick' }, { step: 'pick', to: 'done' }], end: 'done' });
  // made three days before it could start, and then started by hand
  b.store.db.prepare('UPDATE items SET created_at = ? WHERE id = ?').run(NOW - 5 * DAY, it.id);
  b.store.addEvent(it.id, 'waits', { for: ['WI-9'] }, NOW - 5 * DAY);
  b.store.addEvent(it.id, 'op', { action: 'start_now', by: 'owner' }, NOW - 2 * DAY);
  // another one still waits: it is in no step yet
  const { id: _id, rev: _rev, ...row_ } = it;
  const w = b.store.insertItem({ ...row_, status: 'active', waits: 1, run_after: [{ item: 9 }], created_at: NOW - 4 * DAY });
  b.store.addEvent(w.id, 'waits', { for: ['WI-9'] }, NOW - 4 * DAY);
  const r = see(b);
  assert.equal(fig(r, 'task_time').said, '2 h');
  assert.equal(row(r, 'task_time_split', 'Agents working').text, '2 h');
  assert.equal(fig(r, 'finished_without_help').said, '1 of 1');
  assert.equal(fig(r, 'your_actions').said, '1');
  assert.deepEqual([r.count, r.ever], [1, 2]);
  assert.match(r.stuck[0].sentence, /^No item is in the flow now\./);
});

test('metrics: queue time from before waits were recorded is rough and says so', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow'] }));
  const at = NOW - 2 * DAY;
  const it = b.task({ flow: 'harvest', version: v, at, steps: [{ step: 'sow', to: 'done' }], end: 'done' });
  b.store.addSession({ id: 'q', item_id: it.id, role: 'step', name: 'sow', step_run: 1, actor: 'sow-agent', adapter: 'claude', state: 'ended', agent_session: null, log: '', interactive: 1, flags: {}, started_at: at + 15 * 60_000, ended_at: at, last_output_at: null, last_input_at: null, exit_code: 0 });
  b.store.patchStepRun(1, { session_id: 'q' });
  b.store.setMeta('waits_since', String(NOW - DAY));
  const r = see(b);
  assert.equal(row(r, 'task_time_split', 'Waiting in a queue').text, '15 min');
  assert.match(panel(r, 'time').notes[0], /^Queue time before \d+ \w+ is a rough figure/);
});

test('metrics: the bottleneck is the step whose tasks wait longest beyond its usual time, with one sentence why', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  for (let i = 0; i < 5; i++) crop(b, v, NOW - (10 + i) * DAY, i === 0);
  const calm = see(b).stuck[0];
  assert.equal(calm.sentence, 'No item is in the flow now. Most time in the last 30 days went to "sow", mainly agents working.');
  assert.deepEqual(calm.backs.map((x) => [x.from, x.to, x.n]), [['pick', 'sow', 1]]);

  b.task({ flow: 'harvest', version: v, at: NOW - 30 * 60_000, steps: [{ step: 'sow' }] });
  assert.match(see(b).stuck[0].sentence, /^Nothing is stuck: the open item is within the usual time of its step\. /);

  // two wait at pick, one of them at "Your call", which is where pick left it
  b.task({ flow: 'harvest', version: v, at: NOW - 3 * DAY, steps: [{ step: 'sow', to: 'pick' }, { step: 'pick' }] });
  const asked = b.task({ flow: 'harvest', version: v, at: NOW - 2 * DAY, steps: [{ step: 'sow', to: 'pick' }, { step: 'pick', to: '@ask' }] });
  b.store.addTrail(asked.id, '@ask', 1, 'it said no', NOW - DAY);
  const s = see(b).stuck[0];
  assert.deepEqual(s.steps.map((x) => [x.title, x.now.length, x.bottleneck]), [['sow', 1, false], ['pick', 2, true], ['weigh', 0, false]]);
  assert.equal(s.sentence, '"pick" is the bottleneck: 2 items are there longer than usual, the longest for 2 d 23 h, and 1 h is usual. 1 of them is being worked on.');
  assert.deepEqual(s.steps[1].now.map((x) => x.text), ['being worked on, here for 2 d 23 h', 'waiting for you, here for 1 d']);
});

test('metrics: a task in a step that nobody finished yet is never called within the usual time', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  const first = b.task({ flow: 'harvest', version: v, at: NOW - 3 * DAY, steps: [{ step: 'sow' }] });
  let s = see(b).stuck[0];
  assert.equal(s.sentence, 'One item has been in "sow" for 3 d, being worked on. There is nothing to compare that with yet, because no item has finished this step.');
  assert.deepEqual(s.steps.map((x) => [x.usual, x.bottleneck]), [[null, true], [null, false], [null, false]]);

  // it says what the task waits for
  b.store.addDecision({ item_id: first.id, kind: 'approval', stage: 'sow', visit: 1, entry: first.entry, ref: 'sow', prompt: null, choices: ['approve'], data: {}, created_at: NOW - 3 * DAY, due_at: null });
  assert.match(see(b).stuck[0].sentence, /^One item has been in "sow" for 3 d, waiting for you\. /);

  // only the ones with a usual time count as within it
  const c = new TestStore();
  const w = c.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  for (const d of [3, 2]) c.task({ flow: 'harvest', version: w, at: NOW - d * DAY, steps: [{ step: 'sow', to: 'pick' }, { step: 'pick' }] });
  c.task({ flow: 'harvest', version: w, at: NOW - 30 * 60_000, steps: [{ step: 'sow' }] });
  s = see(c).stuck[0];
  assert.equal(s.sentence, '2 items are in a step that no item has finished yet. The longest has been in "pick" for 2 d 23 h, being worked on. There is nothing to compare them with yet. The other open item is within the usual time of its step.');
  assert.deepEqual(s.steps.map((x) => x.bottleneck), [false, true, false]);

  // beside a late task the others are still named
  c.task({ flow: 'harvest', version: w, at: NOW - 5 * DAY, steps: [{ step: 'sow' }] });
  s = see(c).stuck[0];
  assert.match(s.sentence, /^"sow" is the bottleneck: an item has been there for 5 d, and 1 h is usual\. It is being worked on\. 2 items are in a step that no item has finished yet\. /);
});

test('metrics: tasks in each step and agents at once, moment by moment', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  for (let i = 0; i < 3; i++) b.task({ flow: 'harvest', version: v, at: NOW - (3 - i) * DAY, steps: [{ step: 'sow', to: 'pick' }, { step: 'pick' }] });
  // two that run side by side, and one of them is sent back
  crop(b, v, NOW - 10 * DAY, true);
  crop(b, v, NOW - 10 * DAY + 60_000, false);
  const r = see(b);
  const pick = row(r, 'tasks_in_step', 'pick');
  assert.deepEqual([pick.text, pick.points.at(-1)?.v], ['3 now', 3]);
  assert.ok(pick.points.every((p, i) => i === 0 || p.to > pick.points[i - 1].to));
  assert.equal(fig(r, 'agents_at_once').said, '0 now, 2 at most');
  assert.deepEqual(fig(r, 'sent_back_by_agents_at_once').rows.map((x) => x.title), ['1 agent', '2 agents']);
});

test('metrics: alike reasons are counted together and keep their own words', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }), NOW - 40 * DAY);
  const back = (d: number, why: string) => b.task({ flow: 'harvest', version: v, at: NOW - d * DAY, steps: [{ step: 'sow', to: 'pick' }, { step: 'pick', to: 'sow', why }, { step: 'sow', to: 'pick' }, { step: 'pick', to: 'done' }], end: 'done' });
  back(9, 'The test for the empty list is missing in src/a.ts:12');
  back(8, 'the test for the empty list is missing in src/a.ts:340');
  back(7, 'Conflicts with main in the lockfile');
  back(6, 'merge conflict in package.json');
  back(5, 'The name says nothing about what it does');
  // the instructions of the agent that does the work change after the repeat
  b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }, { prompt: 'test the empty list' }), NOW - 6.5 * DAY);
  const r = see(b);
  assert.deepEqual(r.reasons.map((x) => [x.text, x.n]), [['Conflict with the main branch', 2], ['the test for the empty list is missing in src/a.ts:340', 2], ['The name says nothing about what it does', 1]]);
  assert.deepEqual(r.reasons[1].said.map((x) => x.text), ['the test for the empty list is missing in src/a.ts:340', 'The test for the empty list is missing in src/a.ts:12']);
  assert.equal(fig(r, 'repeated_reasons').said, '40% (2 of 5)');
  assert.match(fig(r, 'reason_to_new_instructions').said, /^1 d \d+ h/);
  assert.equal(alike(new Set(), new Set()), 1);
  // the same failed checks are one reason, whatever the text says
  const run = (failed: string[], why: string, n: number) => ({ item: { id: n, flow: 'f' }, step: 's', result: 'back', end: n, failed, why }) as never;
  assert.deepEqual(reasons([run(['lint'], 'a', 1), run(['lint'], 'b', 2), run(['lint', 'unit'], 'c', 3)]).map((g) => [g.text, g.runs.length]), [['Failed: lint', 2], ['Failed: lint, unit', 1]]);
});

test('metrics: a failure fixed without the person counts, one they helped with does not', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  crop(b, v, NOW - 3 * DAY, true);
  const helped = crop(b, v, NOW - 5 * DAY, true);
  b.store.addEvent(helped.id, 'relayed', { from: 'you', text: 'use a line' }, NOW - 5 * DAY + 2.5 * 3_600_000);
  // still being fixed: not counted
  b.task({ flow: 'harvest', version: v, at: NOW - DAY, steps: [{ step: 'sow', to: 'pick' }, { step: 'pick', to: 'sow', why: 'no' }, { step: 'sow' }] });
  crop(b, v, NOW - 2 * DAY, false, { failed: true });
  const r = see(b);
  assert.equal(fig(r, 'fixed_without_you').said, '1 of 2');
  assert.equal(fig(r, 'failures_without_you').said, '1 of 1');
  assert.equal(fig(r, 'your_actions').said, '4');
});

// ------------------------------------------------------------ MET-71..MET-77

/** A flow whose task opened and merged a pull request. */
function merged(b: TestStore, v: number, d: number, n: number, more: object = {}) {
  const it = b.task({ flow: 'harvest', version: v, at: NOW - d * DAY, repo: 'github:me/farm', steps: [{ step: 'sow', to: 'pick' }, { step: 'pick', to: 'done', approval: { ms: 1000 } }], end: 'done' });
  const url = `https://github.com/me/farm/pull/${n}`;
  const at = it.created_at + 3_600_000;
  b.store.addEvent(it.id, 'pull_request', { url }, at);
  b.store.putPullRequest({ url, repo: 'me/farm', number: n, item_id: it.id, state: 'MERGED', opened_at: at, merged_at: at + 3_600_000, closed_at: at + 3_600_000, reviewed_at: null, merge_sha: `sha${n}`, added: [], reverted_at: null, ...more });
  return it;
}
const fact = (ref: string, more: object = {}) => ({ source: 'alerts', ref, kind: 'incident', ts: NOW - DAY, repo: 'me/farm', task: null, fixed_by: null, title: null, url: null, type: null, found_by: null, resolved_at: null, ...more });

test('metrics: what happened after merge comes from GitHub and the flow’s plugins', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick'] }));
  const bad = merged(b, v, 6, 1);
  merged(b, v, 5, 2, { reverted_at: NOW - 4 * DAY });
  merged(b, v, 4, 3, { state: 'CLOSED', merged_at: null });
  const fix = merged(b, v, 0.9, 4);
  b.store.putDeployment({ repo: 'me/farm', id: 'd1', environment: 'production', sha: 'sha1', created_at: NOW - 6 * DAY + 3 * 3_600_000, state: 'INACTIVE' });
  b.store.putDeployment({ repo: 'me/farm', id: 'd2', environment: 'preview', sha: 'sha2', created_at: NOW - 3 * DAY, state: 'SUCCESS' });
  b.store.putDeployment({ repo: 'me/farm', id: 'd3', environment: 'production', sha: 'x', created_at: NOW - 3 * DAY, state: 'FAILURE' });
  b.store.putOutsideFact(fact('INC-1', { task: `WI-${bad.id}`, type: 'crash', resolved_at: NOW - DAY + 30 * 60_000, fixed_by: `WI-${fix.id}` }));
  b.store.putOutsideFact(fact('INC-2', { ts: NOW - 3_600_000, type: 'crash' }));
  b.store.putOutsideFact(fact('CVE-1', { kind: 'finding', found_by: 'nightly scan' }));
  const r = see(b);
  const said = (n: string) => fig(r, n).said;
  assert.equal(said('pull_requests_merged'), '3 of 4');
  assert.equal(said('changes_reverted'), '1 of 3');
  assert.equal(said('change_failures'), '2 of 3');
  assert.deepEqual(panel(r, 'merge').says, ['1 of 3 merged pull requests was reverted, and 1 more merged item had an incident.']);
  assert.equal(said('deployments_per_week'), '1 in all');
  assert.equal(said('merge_to_deployment'), '1 h');
  assert.equal(said('recovery_time'), '30 min');
  assert.equal(said('repeat_incidents'), '1 of 2');
  assert.equal(said('incidents_past_approval'), '1');
  assert.match(said('incident_to_task'), /^2 h/);
  assert.match(said('incident_to_fix'), /^4 h/);
  assert.equal(said('caught_before_merge'), '0 of 1');
  assert.equal(row(r, 'findings_by_origin', 'nightly scan').text, '1');
  assert.equal(said('time_to_merge'), '2 h');
});

test('metrics: a task built on the result of another is linked to it', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick'] }));
  const [a, c, d] = [merged(b, v, 9, 1), merged(b, v, 6, 2), merged(b, v, 3, 3)];
  assert.match(fig(see(b), 'linked_result_time').missing?.text ?? '', /ticket of a later item points to that file/);
  b.store.putLink({ from_item: a.id, to_item: c.id, path: 'specs/a.md', changed_at: null });
  b.store.putLink({ from_item: c.id, to_item: d.id, path: 'specs/b.md', changed_at: NOW - 2 * DAY });
  const r = see(b);
  assert.equal(fig(r, 'linked_result_time').said, '3 d');
  assert.equal(fig(r, 'result_changed_later').said, '1 of 2');
});

test('metrics: each of the 36 playbook metrics has a place, and one without data says what is missing', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick'] }));
  for (const r of [see(b), (crop(b, v, NOW - DAY, false), see(b))]) {
    assert.deepEqual(r.playbook.map((x) => x.n), Array.from({ length: 36 }, (_, i) => i + 1));
    for (const x of r.playbook) {
      assert.ok(x.said !== null || (x.missing ?? '').length > 20, `${x.n} ${x.name}`);
      const names = panel(r, x.panel).figures.map((f) => f.name);
      assert.ok(x.n === 11 || x.metrics.length > 0, `${x.n} has a metric`);
      assert.ok(x.metrics.some((m) => names.includes(m)) || x.n === 11, `${x.n} is in its panel`);
    }
  }
  const r = see(b);
  const missing = (n: number) => r.playbook[n - 1].missing ?? '';
  assert.match(missing(2), /open_pull_request/);
  assert.match(missing(11), /one owner/);
  assert.match(missing(19), /open_pull_request/);
  assert.match(missing(20), /numbers: \{ <number>: eval_pass_rate \}/);
  assert.match(missing(30), /Add a plugin under `facts`/);
  // a figure without data is a dash, never a zero
  assert.equal(fig(r, 'recovery_time').value, null);
  assert.equal(fig(r, 'recovery_time').said, '–');
});

test('metrics: a number of a step stands for the playbook metric the flow names', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }, { more: { stands_for: { bruised: 'findings_per_scan', 'weigh.score': 'plan_match' } } }));
  crop(b, v, NOW - DAY, false, { numbers: { bruised: 4, score: 9 } });
  const r = see(b);
  assert.equal(fig(r, 'findings_per_scan').said, '4');
  // `score` counts only from the step the flow names
  assert.deepEqual(fig(r, 'plan_match').missing, { lacks: false, text: 'No step reported it in this time.' });
  assert.match(fig(r, 'eval_pass_rate').missing?.text ?? '', /No step reports/);
});

test('metrics: a task with pull requests in two repositories is merged at the last one', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick'], other: ['x'] }));
  const it = merged(b, v, 3, 1);
  const repo = (name: string) => ({ named: name, repo: name, base_branch: 'main', name, workspace: null, stage_base: null, ready: true });
  b.store.patchItem(it.id, { repos: [repo('github:me/farm'), repo('github:me/shop')] }, NOW);
  b.task({ flow: 'other', version: v, at: NOW - 3 * DAY, repo: 'github:me/barn', steps: [{ step: 'x', to: 'done' }], end: 'done' });
  const first = it.created_at + 2 * 3_600_000;
  const url = 'https://github.com/me/shop/pull/9';
  b.store.addEvent(it.id, 'pull_request', { url, repo: 'shop' }, first - 3_600_000);
  const missing = () => fig(see(b), 'time_to_merge').missing !== null;
  // GitHub was not asked about it yet, then it is still open: the task is not merged
  assert.equal(missing(), true);
  const shop = { url, repo: 'me/shop', number: 9, item_id: it.id, state: 'OPEN' as const, opened_at: first - 3_600_000, merged_at: null, closed_at: null, reviewed_at: null, merge_sha: null, added: [], reverted_at: null };
  b.store.putPullRequest(shop);
  assert.equal(missing(), true);
  assert.equal(fig(see(b), 'change_failures').missing !== null, true);
  // what broke after the first merge got out all the same
  b.store.putOutsideFact(fact('INC-1', { ts: first + 3_600_000, task: `WI-${it.id}` }));
  assert.equal(fig(see(b), 'caught_before_merge').said, '0 of 1');

  const last = first + 5 * 3_600_000;
  b.store.putPullRequest({ ...shop, state: 'MERGED', merged_at: last, closed_at: last, merge_sha: 'sha9' });
  assert.equal(fig(see(b), 'time_to_merge').said, '7 h');

  // each repository of the task keeps its deployments and facts under every filter
  for (const [id, name, sha] of [['d1', 'me/farm', 'sha1'], ['d2', 'me/shop', 'sha9'], ['d3', 'me/barn', 'z']]) b.store.putDeployment({ repo: name, id, environment: 'production', sha, created_at: last + 3_600_000, state: 'SUCCESS' });
  b.store.putOutsideFact(fact('CVE-1', { kind: 'finding', repo: 'me/shop', found_by: 'scan' }));
  const said = (o: Partial<ReportOptions>) => ['time_to_merge', 'pull_requests_merged', 'deployments_per_week', 'findings_by_origin'].map((n) => fig(see(b, o), n).said);
  assert.deepEqual(said({}), ['7 h', '2 of 2', '3 in all', '1']);
  assert.deepEqual(said({ flow: 'harvest' }), ['7 h', '2 of 2', '2 in all', '1']);
  assert.deepEqual(said({ repo: 'me/farm' }), ['7 h', '1 of 1', '1 in all', '–']);
  assert.deepEqual(said({ repo: 'me/shop' }), ['7 h', '1 of 1', '1 in all', '1']);
  assert.deepEqual(see(b).options.repos, ['me/barn', 'me/farm', 'me/shop']);
});

test('metrics: the panel says how old the figures from GitHub and the plugins are', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick'] }));
  const from = merged(b, v, 2, 1);
  const o = { github: [{ name: 'me/farm', at: NOW - 3 * 3_600_000, error: 'no network' }], plugins: [{ name: 'alerts', at: NOW - 120_000, error: null }, { name: 'scans', at: null, error: 'no token' }] };
  const r = see(b, o);
  assert.deepEqual(panel(r, 'merge').notes, [
    'GitHub (me/farm) last answered 3 h ago, so its figures are that old. The last try failed: no network.',
    '"alerts" last answered 2 min ago.',
    '"scans" has not answered yet: no token.',
  ]);
  // B shows the time to the merge; D has nothing from GitHub until a task was made from another's result
  const old = ['GitHub (me/farm) last answered 3 h ago, so its figures are that old. The last try failed: no network.'];
  assert.deepEqual(panel(r, 'time').notes, old);
  assert.equal(fig(r, 'result_changed_later').missing !== null, true);
  assert.deepEqual(panel(r, 'back').notes, []);
  const to = crop(b, v, NOW - DAY, false);
  b.store.putLink({ from_item: from.id, to_item: to.id, path: 'specs/a.md', changed_at: null });
  const linked = see(b, o);
  assert.equal(fig(linked, 'result_changed_later').missing, null);
  assert.deepEqual(panel(linked, 'back').notes, old);
  for (const id of ['stuck', 'piling', 'you'] as const) assert.deepEqual(panel(linked, id).notes, []);
});

test('metrics: what is older than the first task stands at its own time in the charts', () => {
  const made = (age: number) => {
    const b = new TestStore();
    merged(b, b.version(flowJson(3, { harvest: ['sow', 'pick'] })), age, 1);
    for (let i = 0; i < 30; i++) b.store.putDeployment({ repo: 'me/farm', id: `d${i}`, environment: 'production', sha: `s${i}`, created_at: NOW - i * DAY - 3_600_000, state: 'SUCCESS' });
    b.store.putOutsideFact(fact('INC-1', { ts: NOW - 20 * DAY }));
    return see(b);
  };
  const r = made(1);
  const f = fig(r, 'deployments_per_week');
  assert.equal(r.axis.from, NOW - 29 * DAY - 3_600_000);
  assert.equal(f.points[0].from, r.axis.from);
  assert.equal(f.points.reduce((n, p) => n + (p.v ?? 0), 0), 30);
  assert.ok(f.points.every((p) => (p.v ?? 0) <= 3), f.points.map((p) => p.v).join());
  // the other charts share the axis, and nothing stands before the first task
  const done = fig(r, 'finished_per_week').points;
  assert.deepEqual([done[0].from, done[0].v, done.at(-1)?.v], [r.axis.from, 0, 1]);
  // the rate is over the weeks the deployments cover, however old the first task is
  assert.equal(f.said, '7.2');
  assert.equal(fig(made(8), 'deployments_per_week').said, '7.2');
});

test('metrics: a figure recorded only since a day says which', () => {
  const b = new TestStore();
  const it = crop(b, b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] })), NOW - 20 * DAY, false);
  b.store.setMeta('waits_since', String(NOW - 5 * DAY));
  b.store.addEvent(it.id, 'refused', { by: 'sow' }, NOW - DAY);
  const f = fig(see(b), 'commands_refused');
  assert.equal(f.said, '1');
  assert.match(f.notes[0], /^Recorded since \d+ [A-Z][a-z]+\.$/);
  assert.deepEqual(fig(see(b, { since: 2 * DAY }), 'commands_refused').notes, []);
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
  const r = see(b, { since: 90 * DAY });
  const ms = performance.now() - t0;
  assert.equal(r.options.flows.length, 2);
  assert.ok(ms < 1000, `took ${Math.round(ms)} ms`);
});

test('cli: stats shows the panels of the Observability tab from the server', async () => {
  const home = join(mkdtempSync(join(tmpdir(), 'tcb-stats-')), 'flow');
  cpSync(resolve('examples/plain'), home, { recursive: true });
  const b = await boot(home, { mock: false });
  try {
    const it = b.e.create({ title: 'Try a change', source: 'try it', autonomy: 'hands_off', fields: { acceptance: 'it works' } });
    await until(() => b.e.mustItem(it.id).status === 'done', 30_000, 'done');
    const text = await tcb(home, 'stats', '--since', '7d');
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /^1 item in the last 7 days\n/);
    for (const q of ['A. Where is it stuck?', 'B. Where does the time go?', 'C. Is work piling up?', 'D. Why does work come back?', 'E. Am I the bottleneck?', 'F. What happened after merge?', 'Towercab itself']) assert.ok(text.stdout.includes(q), q);
    assert.match(text.stdout, /\n {2}Right first time\n {2}build +1 of 1\n/);
    const json = await tcb(home, 'stats', '--flow', 'try a change', '--change', '--json');
    const r = JSON.parse(json.stdout) as Report;
    assert.equal(r.since, 'change');
    assert.equal(r.filters.flow, 'try a change');
    // the page asks the same address, so it shows the same figures
    const page = (await (await fetch(`http://127.0.0.1:${b.srv.port}/api/stats?flow=try+a+change&since=change`, { headers: { authorization: `Bearer ${b.srv.token}` } })).json()) as Report;
    assert.deepEqual(page.panels.flatMap((p) => p.figures.map((f) => [f.name, f.unit])), r.panels.flatMap((p) => p.figures.map((f) => [f.name, f.unit])));
    assert.equal(fig(page, 'finished').said, fig(r, 'finished').said);
    const bad = await fetch(`http://127.0.0.1:${b.srv.port}/api/stats?since=soon`, { headers: { authorization: `Bearer ${b.srv.token}` } });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /'soon' is not a length of time; write it like 30d/);
    const none = await tcb(home, 'stats', '--agent', 'nobody', '--repo', 'no/where');
    assert.match(none.stdout, /^No item matches repository no\/where, agent nobody in the last 30 days\./);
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

test('metrics: a reason is one line without marks', () => {
  assert.equal(oneLine('## Not yet\n\n- see `rows.ts`\n- **two** rows, [here](https://example.org/x)\n'), 'Not yet see rows.ts two rows, here');
  assert.equal(oneLine('2 * 3 is not snake_case'), '2 * 3 is not snake_case');
});
