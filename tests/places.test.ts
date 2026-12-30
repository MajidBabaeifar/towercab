// Who gets a place for an agent, and who gives one away (ENG-50..ENG-52, WF-45).

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Admission } from '../src/engine/engine.ts';
import { OpError, runOp } from '../src/engine/ops.ts';
import { loadSource } from '../src/engine/sources.ts';
import { type Booted, boot, gitRepo, tmpHome, until, wf } from './helpers.ts';

const flow = (limits: string) =>
  wf(`limits: { ${limits} }
actors:
  agent: { adapter: mock }
stages:
  - { id: a, steps: [{ id: build, actor: agent, prompt: prompts/p.md, timeout: P90D, idle_timeout: P90D, output: { report: schemas/report.json } }] }
`).replace('start: always', 'start: on_demand');

/** An agent that works until the test stops it, one that is done at once, and one that asks. A list holds
 * what each run of the step does. */
const BUSY = { mock: { build: [[{ say: 'working' }, { sleep: 9e8 }]] } };
const QUICK = { mock: { build: [{}] } };
const ASKS = { mock: { build: [[{ ask: 'Which VAT table?' }, { sleep: 9e8 }]] } };

const runs = (b: Booted, id: number) => b.e.store.sessions(id).some((s) => s.role === 'step' && b.e.sessions.get(s.id));
const reason = (b: Booted, id: number) => b.hub.section(b.e.mustItem(id)).reason;
const op = (b: Booted, id: number, action: string, ...args: string[]) => runOp(b.e, id, { action: action as never, args, reason: 'test' });
/** The items in the order their first agents started. */
const startedOrder = (b: Booted) =>
  b.store
    .sessions()
    .filter((s) => s.role === 'step')
    .sort((x, y) => x.started_at - y.started_at)
    .map((s) => b.e.mustItem(s.item_id as number).title);
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, stdio: 'pipe', encoding: 'utf8' });

test('places: a free place goes by how far, how important, and who came first', async () => {
  const a = new Admission(1, 1);
  const { signal } = new AbortController();
  const order: string[] = [];
  const first = await a.acquire(signal, () => {});
  const ask = (name: string, turn: object) => a.acquire(signal, () => {}, turn).then((r) => (order.push(name), r()));
  const all = [
    ask('no priority, later', { item: 6 }),
    ask('no priority', { item: 2 }),
    ask('low', { item: 1, priority: -3 }),
    ask('high, later', { item: 5, priority: 8 }),
    ask('high', { item: 4, priority: 8 }),
    ask('high, started', { item: 9, priority: 8, started: true }),
    ask('started, no priority', { item: 10, started: true }),
    ask('further', { item: 7, rank: 1 }),
    ask('cut off', { item: 8, begun: true }),
  ];
  assert.deepEqual([8, 7, 9, 4, 5, 1, 10, 2, 6].map((i) => a.ahead(i)), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(a.ahead(99), null);
  first();
  await Promise.all(all);
  assert.deepEqual(order, ['cut off', 'further', 'high, started', 'high', 'high, later', 'low', 'started, no priority', 'no priority', 'no priority, later']);
});

test('places: a place is kept for more important work on its way, and only while places are short', async () => {
  const a = new Admission(2, 1);
  const { signal } = new AbortController();
  a.expect(1, { priority: 9 });
  let queued = 0;
  // two places and one more important item on its way: one is free for the next
  const low = await a.acquire(signal, () => queued++, { item: 2, priority: 1 });
  const lower = a.acquire(signal, () => queued++, { item: 3 });
  assert.deepEqual([a.running, queued, a.ahead(3)], [1, 1, 1]);
  // the reserved place stays for closing work, whatever is on its way
  (await a.acquire(signal, () => queued++, { item: 4, finishing: true }))();
  assert.equal(queued, 1);
  // it does something else first, so nothing is kept for it any more
  a.forget(1);
  (await lower)();
  low();
  assert.equal(a.running, 0);
});

test('places: items fetched in another order than their priority start by priority', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tcb-host-'));
  const work = gitRepo(join(root, 'work'));
  execFileSync('git', ['clone', '-q', '--bare', work, join(root, 'octo', 'shop.git')]);
  const yaml = flow('max_running_sessions: 1')
    .replace('workspace: none', 'workspace: worktree')
    .replace('manual }\n', 'manual }\n  fx: { kind: mock, path: "fx/*.yaml" }\n')
    .replace('actors:', `hosts:\n  disk: { kind: github, url: "file://${root}" }\nactors:`);
  const mock = 'mock: { build: [{}] }';
  const home = tmpHome(yaml, {
    'fx/1.yaml': `- { ref: A, title: none, repo: near, ${mock} }\n- { ref: B, title: low, priority: 1, repo: near, ${mock} }\n- { ref: C, title: high, priority: 9, repo: "disk:octo/shop", ${mock} }\n`,
  });
  gitRepo(join(home, 'near'));
  const b = await boot(home);
  try {
    const r = await loadSource(b.e, 'fx');
    // the last one still clones when the others are ready
    await until(() => r.created.every((c) => b.e.mustItem(c.id).status === 'done'), 20_000, 'all done');
    assert.deepEqual(startedOrder(b), ['high', 'low', 'none']);
    assert.ok(b.store.events(3).some((e) => e.type === 'repo_cloned'));
  } finally {
    await b.close();
  }
});

test('places: work that was sent back goes before new work of the same priority', async () => {
  const yaml = wf(`limits: { max_running_sessions: 1 }
actors:
  agent: { adapter: mock }
stages:
  - { id: a, steps: [{ id: build, actor: agent, prompt: prompts/p.md, timeout: P90D, idle_timeout: P90D, output: { report: schemas/report.json } }] }
  - id: b
    max_visits: 2
    on_exhausted: { to: done }
    steps: [{ id: review, actor: agent, prompt: prompts/p.md, output: { verdict: schemas/verdict.json }, outcomes: [pass, fail] }]
    on: { fail: { to: a } }
`).replace('start: always', 'start: on_demand');
  const b = await boot(tmpHome(yaml));
  try {
    const hold = b.e.create({ title: 'holds the place', fields: BUSY });
    await until(() => runs(b, hold.id), 10_000, 'the first agent');
    const fresh = b.e.create({ title: 'new', fields: { ...BUSY, priority: 3 } });
    const urgent = b.e.create({ title: 'new and urgent', fields: { ...BUSY, priority: 4 } });
    // the newest item is reviewed first, since it is furthest along, and the review sends it back
    const back = b.e.create({ title: 'sent back', fields: { priority: 3, mock: { build: [[{ sleep: 9e8 }]], review: { outputs: { verdict: { verdict: 'fail' } }, outcome: 'fail' } } } });
    await op(b, back.id, 'goto', 'b');
    await op(b, hold.id, 'cancel');
    await until(() => runs(b, urgent.id), 10_000, 'the most important one');
    await until(() => b.e.mustItem(back.id).stage === 'a' && b.e.admission.queue.length === 2, 10_000, 'the item sent back in line');
    assert.deepEqual([back.id, fresh.id].map((id) => reason(b, id)), ['next in line', '1 ahead'].map((x) => `build waits for a free slot, ${x}`));
    await op(b, urgent.id, 'cancel');
    await until(() => runs(b, back.id), 10_000, 'the item sent back');
    assert.equal(runs(b, fresh.id), false);
  } finally {
    await b.close();
  }
});

test('places: a restart with a full queue keeps the order, and what ran goes on first', async () => {
  const home = tmpHome(flow('max_running_sessions: 1'));
  let b = await boot(home);
  try {
    const one = b.e.create({ title: 'running', fields: { ...BUSY, priority: 1 } });
    await until(() => runs(b, one.id), 10_000, 'the first agent');
    for (const [title, priority] of [['none', undefined], ['low', 2], ['high', 7], ['also none', undefined]] as const) b.e.create({ title, fields: { ...QUICK, ...(priority ? { priority } : {}) } });
    const reasons = () => [4, 3, 2, 5].map((id) => reason(b, id));
    const want = ['next in line', '1 ahead', '2 ahead', '3 ahead'].map((x) => `build waits for a free slot, ${x}`);
    await until(() => b.e.admission.queue.length === 4, 10_000, 'a full queue');
    assert.deepEqual(reasons(), want);
    for (let i = 0; i < 2; i++) {
      await b.close();
      b = await boot(home);
      await until(() => runs(b, one.id) && b.e.admission.queue.length === 4, 10_000, 'the same after a restart');
      assert.deepEqual(reasons(), want);
    }
    await op(b, one.id, 'cancel');
    await until(() => [2, 3, 4, 5].every((id) => b.e.mustItem(id).status === 'done'), 20_000, 'all done');
    assert.deepEqual(startedOrder(b).filter((t) => t !== 'running'), ['high', 'low', 'none', 'also none']);
  } finally {
    await b.close();
  }
});

test('places: an agent that waits for the person gives its place away, and an answer reaches it at once', async () => {
  const b = await boot(tmpHome(flow('max_running_sessions: 1, waiting_agents: 1')));
  try {
    const one = b.e.create({ title: 'asks', fields: ASKS });
    await until(() => b.hub.section(b.e.mustItem(one.id)).section === 'your_move', 10_000, 'the question under Needs you');
    const two = b.e.create({ title: 'asks too', fields: ASKS });
    await until(() => runs(b, two.id), 10_000, 'the place given away');
    assert.ok(runs(b, one.id), 'its conversation stays open');
    await until(() => b.hub.section(b.e.mustItem(two.id)).section === 'your_move', 10_000, 'the second question');
    // only one may be left out of the count
    const three = b.e.create({ title: 'third', fields: BUSY });
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual([runs(b, three.id), b.e.admission.lent, b.e.admission.running], [false, 1, 1]);
    // every place is taken, and the answer still arrives
    const sid = b.store.sessions(one.id).find((s) => s.role === 'step')?.id as string;
    const q = b.store.openDecisions(one.id).find((d) => d.kind === 'question');
    b.e.sessions.type(sid, 'the new one');
    b.e.decide(q?.id as number, 'answered');
    await until(() => b.e.sessions.get(sid)?.tail.includes('the new one'), 5000, 'the answer in its terminal');
    // it counts again, so the other waiting agent is the one left out now, and nothing new starts
    await until(() => b.e.admission.running === 1 && b.e.admission.lent === 1, 5000, 'the count');
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual([runs(b, one.id), runs(b, two.id), runs(b, three.id)], [true, true, false]);
  } finally {
    await b.close();
  }
});

test('places: with waiting_agents 0 an agent that waits keeps its place', async () => {
  const b = await boot(tmpHome(flow('max_running_sessions: 1, waiting_agents: 0')));
  try {
    const one = b.e.create({ title: 'asks', fields: ASKS });
    await until(() => b.hub.section(b.e.mustItem(one.id)).section === 'your_move', 10_000, 'the question');
    const two = b.e.create({ title: 'next', fields: QUICK });
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual([runs(b, two.id), b.e.admission.running, reason(b, two.id)], [false, 1, 'build waits for a free slot, next in line']);
  } finally {
    await b.close();
  }
});

test('places: an item that waits for its first place can be lined up', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tcb-host-'));
  const work = gitRepo(join(root, 'work'));
  const bare = join(root, 'octo', 'shop.git');
  execFileSync('git', ['clone', '-q', '--bare', work, bare]);
  const home = tmpHome(flow('max_running_sessions: 1').replace('workspace: none', 'workspace: worktree').replace('actors:', `hosts:\n  disk: { kind: github, url: "file://${root}" }\nactors:`));
  const b = await boot(home);
  try {
    const repo = 'disk:octo/shop';
    const one = b.e.create({ title: 'first', repo, fields: BUSY });
    await until(() => runs(b, one.id), 20_000, 'the first agent');
    const two = b.e.create({ title: 'second', repo, fields: { ...BUSY, priority: 5 } });
    const three = b.e.create({ title: 'third', repo, fields: BUSY });
    await until(() => b.e.admission.queue.length === 2, 20_000, 'both in line');
    const [old] = [b.e.mustItem(two.id)];
    assert.ok(existsSync(old.workspace as string));
    assert.equal(b.hub.describe(old).can_line_up, true);
    await op(b, two.id, 'run_after', 'WI-1');
    assert.deepEqual([reason(b, two.id), b.e.admission.queue.length, b.e.isDriving(two.id), existsSync(old.workspace as string)], ['waits for WI-1: first', 1, false, false]);
    assert.equal(reason(b, three.id), 'build waits for a free slot, next in line');
    assert.equal(b.hub.describe(b.e.mustItem(two.id)).can_line_up, undefined);
    // an agent has started on the first: its order stays
    await assert.rejects(op(b, one.id, 'run_after', 'WI-3'), (e: OpError) => e.status === 409 && /has started/.test(e.message));
    await assert.rejects(op(b, three.id, 'run_after', 'WI-3'), /cannot run after itself/);
    // what it waited for was merged meanwhile; it starts from there
    writeFileSync(join(work, 'merged.txt'), 'the first work\n');
    git(work, 'add', '.');
    git(work, 'commit', '-q', '-m', 'merged');
    git(work, 'push', '-q', bare, 'main');
    await op(b, one.id, 'goto', 'done');
    await until(() => runs(b, two.id) || runs(b, three.id), 20_000, 'the next agent');
    await until(() => b.e.mustItem(two.id).workspace, 20_000, 'its new workspace');
    assert.ok(existsSync(join(b.e.mustItem(two.id).workspace as string, 'merged.txt')));
    assert.equal(b.store.visits(two.id, 'a'), 1);
    if (runs(b, three.id)) await op(b, three.id, 'cancel');
    await until(() => runs(b, two.id), 20_000, 'the second agent');
  } finally {
    await b.close();
  }
});

test('places: a priority that is not a number does not count, and the source says so once', async () => {
  const yaml = flow('max_running_sessions: 1').replace('manual }\n', 'manual }\n  fx: { kind: mock, path: "fx/*.yaml", poll: PT1M }\n');
  const home = tmpHome(yaml, { 'fx/1.yaml': '- { ref: A, title: one, priority: high }\n- { ref: B, title: two, priority: "3" }\n- { ref: C, title: three, priority: 3 }\n- { ref: D, title: four }\n' });
  const said: string[] = [];
  const log = console.error;
  console.error = (x: unknown) => said.push(String(x));
  const b = await boot(home);
  try {
    const at = () => b.e.poller.view()[0]?.last_at;
    for (let i = 0; i < 3; i++) {
      const last = at();
      await until(() => at() && at() !== last, 10_000, 'a check');
    }
    const note = 'The priority of A and 1 more ticket is not a number, so it does not count.';
    assert.equal((await loadSource(b.e, 'fx', { poll: true })).created.length, 0);
    const view = b.e.poller.view()[0];
    // finished work is no longer named
    assert.ok(view.note === undefined || view.note === note || /^The priority of [AB] is not/.test(view.note));
    assert.equal(said.filter((x) => x.includes(note)).length, 1);
  } finally {
    console.error = log;
    await b.close();
  }
});

test('places: an item in a check keeps no place, after a restart too', async () => {
  const yaml = wf(`limits: { max_running_sessions: 1 }
actors:
  agent: { adapter: mock }
stages:
  - id: a
    steps: [{ id: build, actor: agent, prompt: prompts/p.md, timeout: P90D, idle_timeout: P90D }]
    gate: [{ check: "sleep 60", timeout: P90D }]
`).replace('start: always', 'start: on_demand');
  const home = tmpHome(yaml);
  let b = await boot(home);
  const checking = (id: number) => b.store.sessions(id).some((s) => s.role === 'check' && b.e.sessions.get(s.id));
  try {
    const one = b.e.create({ title: 'in a check', fields: { ...QUICK, priority: 9 } });
    await until(() => checking(one.id), 10_000, 'the check');
    await b.close();
    b = await boot(home);
    const two = b.e.create({ title: 'next', fields: { ...BUSY, priority: 1 } });
    await until(() => runs(b, two.id), 10_000, 'the next agent');
    assert.ok(checking(one.id), 'the check still runs');
    assert.equal(b.e.admission.waits(one.id), false);
  } finally {
    await b.close();
  }
});

test('places: only the agent a restart cut off goes first, not the ones after it', async () => {
  const step = (id: string) => `{ id: ${id}, actor: agent, prompt: prompts/p.md, timeout: P90D, idle_timeout: P90D }`;
  const home = tmpHome(wf(`limits: { max_running_sessions: 1 }
actors:
  agent: { adapter: mock }
stages:
  - { id: a, steps: [${step('build')}, ${step('polish')}] }
`).replace('start: always', 'start: on_demand'));
  let b = await boot(home);
  try {
    const one = b.e.create({ title: 'cut off', fields: { priority: 1, mock: { build: [[{ sleep: 9e8 }]], polish: [[{ sleep: 9e8 }]] } } });
    await until(() => runs(b, one.id), 10_000, 'the first agent');
    const two = b.e.create({ title: 'important', fields: { ...BUSY, priority: 9 } });
    await until(() => b.e.admission.queue.length === 1, 10_000, 'the second in line');
    await b.close();
    b = await boot(home);
    await until(() => runs(b, one.id) && b.e.admission.queue.length === 1, 10_000, 'the agent that was cut off');
    // it finishes; the next agent of the same stage takes its turn after the important item
    const sid = b.store.activeStepRuns(one.id)[0].session_id as string;
    assert.equal(b.e.submitters.get(sid)?.({ outputs: {} }).ok, true);
    await until(() => runs(b, two.id), 10_000, 'the important one');
    // at that moment the item itself may still be asking, so look once it is in line
    await until(() => b.e.admission.queue.length === 1, 10_000, 'the next agent in line');
    assert.equal(b.e.admission.queue[0].turn.item, one.id);
    assert.equal(b.e.admission.queue[0].turn.begun, false);
  } finally {
    await b.close();
  }
});

test('places: a script before the first agent does not stop an item from being lined up', async () => {
  const yaml = wf(`limits: { max_running_sessions: 1 }
actors:
  agent: { adapter: mock }
  s: { run: "true" }
stages:
  - { id: prepare, steps: [{ id: script, actor: s }] }
  - { id: a, steps: [{ id: build, actor: agent, prompt: prompts/p.md, timeout: P90D, idle_timeout: P90D }] }
`).replace('start: always', 'start: on_demand');
  const b = await boot(tmpHome(yaml));
  try {
    const one = b.e.create({ title: 'first', fields: BUSY });
    await until(() => runs(b, one.id), 10_000, 'the first agent');
    const two = b.e.create({ title: 'second', fields: BUSY });
    await until(() => b.e.admission.queue.length === 1, 10_000, 'the second in line');
    assert.equal(b.hub.describe(b.e.mustItem(two.id)).can_line_up, true);
    await op(b, two.id, 'run_after', 'WI-1');
    assert.equal(reason(b, two.id), 'waits for WI-1: first');
    await op(b, one.id, 'goto', 'done');
    await until(() => runs(b, two.id), 10_000, 'the second agent');
    // it began anew, so the script ran again
    assert.equal(b.store.stepRuns(two.id).filter((r) => r.step === 'script' && r.status === 'passed').length, 2);
    await assert.rejects(op(b, two.id, 'run_after', 'WI-1'), /has started/);
  } finally {
    await b.close();
  }
});

/** A tracker that lists what `tickets.json` holds, and writes down every change it gets. */
const TRACKER = `import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
export const handles = ['started', 'order_changed'];
export const load = (o, { home }) => JSON.parse(readFileSync(join(home, 'tickets.json'), 'utf8'));
export const update = (o, change, { home }) => (appendFileSync(join(home, 'told.jsonl'), JSON.stringify(change) + '\\n'), 'done');
`;
function trackerHome(limits: string, defaults = ''): { home: string; list: (tickets: object[]) => void } {
  const yaml = flow(limits).replace('manual }\n', `manual }\n  tr: { kind: plugin, module: tracker.mjs${defaults} }\n`);
  const home = tmpHome(yaml, { 'tracker.mjs': TRACKER });
  return { home, list: (tickets) => writeFileSync(join(home, 'tickets.json'), JSON.stringify(tickets)) };
}
const ticketCard = (b: Booted, id: number) => b.store.openDecisions(id).find((d) => d.kind === 'ticket');

test('places: an agent that goes on while its closed ticket is asked about keeps its place', async () => {
  const { home, list } = trackerHome('max_running_sessions: 1');
  const b = await boot(home, { mock: false });
  try {
    const T = { ref: 'T-1', title: 'at work', ...BUSY };
    list([T]);
    await loadSource(b.e, 'tr');
    await until(() => runs(b, 1), 10_000, 'the agent');
    list([{ ...T, closed: 'dropped' }]);
    await loadSource(b.e, 'tr');
    assert.ok(ticketCard(b, 1));
    assert.equal(b.hub.section(b.e.mustItem(1)).section, 'your_move');
    const far = b.e.now() + 3_600_000;
    b.e.admission.review(far, 60_000);
    b.e.admission.review(far + 120_000, 60_000);
    assert.deepEqual([b.e.admission.lent, b.e.admission.running], [0, 1]);
  } finally {
    await b.close();
  }
});

test('places: lining up tells the ticket its order and keeps an item whose ticket was closed', async () => {
  const { home, list } = trackerHome('max_running_sessions: 1');
  const b = await boot(home, { mock: false });
  try {
    const one = b.e.create({ title: 'first', fields: BUSY });
    await until(() => runs(b, one.id), 10_000, 'the first agent');
    const T = { ref: 'T-1', title: 'second', ...BUSY };
    list([T]);
    await loadSource(b.e, 'tr');
    await until(() => b.e.admission.queue.length === 1, 10_000, 'the second in line');
    list([{ ...T, closed: 'dropped' }]);
    await loadSource(b.e, 'tr');
    assert.ok(ticketCard(b, 2));
    await op(b, 2, 'run_after', 'WI-1');
    assert.equal(ticketCard(b, 2), undefined);
    assert.equal(reason(b, 2), 'waits for WI-1: first');
    const told = () => (existsSync(join(home, 'told.jsonl')) ? readFileSync(join(home, 'told.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
    const order = await until(() => told().find((c) => c.what === 'order_changed'), 10_000, 'the order at the tracker');
    assert.deepEqual(order.item.after.map((a: { item: string }) => a.item), ['WI-1']);
    await loadSource(b.e, 'tr');
    assert.equal(b.e.mustItem(2).status, 'active');
    // it starts anew, which is no second start of work for its ticket
    await op(b, one.id, 'cancel');
    await op(b, 2, 'start_now');
    await until(() => runs(b, 2), 10_000, 'the second agent');
    await until(() => b.store.unsettledChanges('tr').length === 0, 10_000, 'every change settled');
    assert.deepEqual(told().map((c) => c.what), ['started', 'order_changed']);
  } finally {
    await b.close();
  }
});

test("places: a waiting item takes over its ticket's priority, or its source's default", async () => {
  const { home, list } = trackerHome('max_running_sessions: 1', ', defaults: { priority: 2 }');
  const b = await boot(home, { mock: false });
  try {
    const one = b.e.create({ title: 'first', fields: BUSY });
    const T = { ref: 'T-1', title: 'waits', after: ['T-2'] };
    const other = { ref: 'T-2', title: 'other', not_ready: 'not merged yet' };
    const read = async (t: object) => {
      list([t, other]);
      await loadSource(b.e, 'tr');
      return b.e.mustItem(one.id + 1).fields.priority;
    };
    assert.deepEqual([await read({ ...T, priority: 7 }), await read({ ...T, priority: 9 }), await read(T)], [7, 9, 2]);
  } finally {
    await b.close();
  }
});
