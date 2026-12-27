import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { OpError, runOp } from '../src/engine/ops.ts';
import { type Booted, boot, gitRepo, stagesOf, tmpHome, until, wf } from './helpers.ts';

// each item stops at an approval in `a`, so a test decides when it finishes
const GATED = wf(`limits: { max_running_sessions: 1 }
actors:
  agent: { adapter: mock }
  s: { run: "true" }
stages:
  - { id: a, steps: [{ id: x, actor: s }], gate: [{ approval: { id: G, choices: [approve] } }] }
  - { id: b, steps: [{ id: y, actor: s }] }
`);

const section = (b: Booted, id: number) => {
  const { section, reason } = b.hub.section(b.e.mustItem(id));
  return { section, reason };
};
async function finish(b: Booted, id: number) {
  const d = await until(() => b.store.openDecisions(id).find((x) => x.kind === 'approval'), 10_000, `the approval of WI-${id}`);
  b.e.decide(d.id, 'approve');
  await until(() => b.e.mustItem(id).status === 'done', 10_000, `WI-${id} done`);
}
const started = (b: Booted, id: number) => until(() => b.store.stepRuns(id).length > 0, 10_000, `WI-${id} started`);
const op = (b: Booted, id: number, action: string, ...args: string[]) => runOp(b.e, id, { action: action as never, args, reason: 'test' });
const refused = (status: number, words: RegExp) => (e: OpError) => e.status === status && words.test(e.message);

test('order: an item waits without agent, workspace or slot, and starts by itself', async () => {
  const b = await boot(tmpHome(GATED));
  try {
    const one = b.e.create({ title: 'Sign in' });
    const two = b.e.create({ title: 'Export' });
    const last = b.e.create({ title: 'Screen', after: ['WI-1', '2', 'WI-1'] });
    assert.deepEqual(last.run_after, [{ item: 1 }, { item: 2 }]);
    assert.deepEqual(section(b, last.id), { section: 'waiting', reason: 'waits for WI-1: Sign in; WI-2: Export' });
    await finish(b, one.id);
    // one of the two is not enough
    assert.deepEqual(section(b, last.id), { section: 'waiting', reason: 'waits for WI-2: Export' });
    assert.equal(b.e.isDriving(last.id), false);
    assert.equal(b.e.mustItem(last.id).workspace, null);
    assert.equal(existsSync(join(b.e.runDir, 'ws', `WI-${last.id}`)), false);
    assert.deepEqual(b.store.sessions(last.id), []);
    assert.deepEqual(stagesOf(b.e, last.id), []);
    assert.equal(b.e.admission.queue.length, 0);
    assert.ok(b.e.progress(b.e.mustItem(last.id)).every((p) => p.state === 'todo'));
    await finish(b, two.id);
    await started(b, last.id);
    await until(() => b.store.sessions(last.id).some((s) => s.role === 'coordinator'), 5000, 'its coordinator');
    await finish(b, last.id);
    assert.deepEqual(stagesOf(b.e, last.id), ['a', 'b', 'done']);
    // an order that is through already holds nothing up
    const after = b.e.create({ title: 'Later', after: ['WI-1'] });
    assert.equal(after.waits, 0);
    assert.deepEqual(stagesOf(b.e, after.id), ['a']);
    assert.throws(() => b.e.create({ title: 'x', after: ['WI-99'] }), /there is no item WI-99/);
    assert.throws(() => b.e.create({ title: 'x', after: ['soon'] }), /'soon' is not an item like WI-3/);
  } finally {
    await b.close();
  }
});

test('order: a started item contains the work it waited for', async () => {
  const home = tmpHome(GATED.replace('  workspace: none', '  workspace: worktree\n  repo: repo\n  base_branch: main'));
  const repo = gitRepo(join(home, 'repo'));
  const b = await boot(home);
  try {
    const one = b.e.create({ title: 'first' });
    const two = b.e.create({ title: 'second', after: ['WI-1'] });
    writeFileSync(join(repo, 'merged.txt'), 'the first work\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'merged'], { cwd: repo });
    await finish(b, one.id);
    await started(b, two.id);
    assert.equal(existsSync(join(b.e.mustItem(one.id).workspace as string, 'merged.txt')), false);
    assert.equal(existsSync(join(b.e.mustItem(two.id).workspace as string, 'merged.txt')), true);
  } finally {
    await b.close();
  }
});

test('order: the wait survives a restart', async () => {
  const home = tmpHome(GATED);
  let b = await boot(home);
  try {
    const one = b.e.create({ title: 'first' });
    const two = b.e.create({ title: 'second', after: ['WI-1'] });
    await b.close();
    b = await boot(home);
    assert.deepEqual(section(b, two.id), { section: 'waiting', reason: 'waits for WI-1: first' });
    assert.equal(b.e.isDriving(two.id), false);
    // finished without anyone looking at what waits: the next start does
    b.store.patchItem(one.id, { status: 'done' }, b.e.now());
    await b.close();
    b = await boot(home);
    await started(b, two.id);
  } finally {
    await b.close();
  }
});

test('order: the interview comes after the wait', async () => {
  const b = await boot(tmpHome(GATED.replace('- { id: a,', '- { id: a, needs: { acceptance: what done looks like },')));
  try {
    const one = b.e.create({ title: 'first', fields: { acceptance: 'it works' } });
    const two = b.e.create({ title: 'second', after: ['WI-1'] });
    assert.equal(section(b, two.id).section, 'waiting');
    await finish(b, one.id);
    assert.equal(b.e.mustItem(two.id).stage, '@interview');
  } finally {
    await b.close();
  }
});

test('order: a cancelled or blocked earlier item keeps it under Waiting', async () => {
  const b = await boot(tmpHome(GATED));
  try {
    const one = b.e.create({ title: 'first' });
    const other = b.e.create({ title: 'other' });
    const two = b.e.create({ title: 'second', after: ['WI-2', 'WI-1'] });
    await b.e.stopDriver(one.id);
    b.e.block(one.id, 'stuck');
    assert.deepEqual(section(b, two.id), { section: 'waiting', reason: 'waits for WI-2: other; WI-1: first' });
    await op(b, one.id, 'cancel');
    assert.deepEqual(section(b, two.id), { section: 'waiting', reason: 'waits for WI-1, which was cancelled; WI-2: other' });
    await finish(b, other.id);
    assert.deepEqual(section(b, two.id), { section: 'waiting', reason: 'waits for WI-1, which was cancelled' });
    // cancelled before it started, it waits again when reopened
    await op(b, two.id, 'cancel');
    assert.equal(section(b, two.id).section, 'done');
    await op(b, two.id, 'reopen');
    assert.equal(section(b, two.id).section, 'waiting');
    await op(b, two.id, 'start_now');
    await started(b, two.id);
    // what was never finished is not something it ran after
    assert.deepEqual(b.e.mustItem(two.id).run_after, [{ item: 2 }]);
  } finally {
    await b.close();
  }
});

test('order: actions on running work are refused while it waits', async () => {
  const b = await boot(tmpHome(GATED));
  try {
    b.e.create({ title: 'first' });
    const two = b.e.create({ title: 'second', after: ['WI-1'] });
    for (const [action, arg] of [['goto', 'b'], ['rerun', 'x'], ['start', 'x'], ['force', 'pass'], ['reroute', 'main'], ['ask', 'what?']])
      await assert.rejects(op(b, two.id, action, arg), refused(409, /WI-2 has not started yet: it waits for WI-1: first\. Start it now/));
    const r = await fetch(`http://127.0.0.1:${b.srv.port}/api/items/WI-2/coordinator`, { method: 'POST', headers: { authorization: `Bearer ${b.srv.token}` } });
    assert.equal(r.status, 409);
    // a note, or another level, changes nothing about the wait
    await op(b, two.id, 'note', 'remember');
    await op(b, two.id, 'set_autonomy', 'a4');
    assert.equal(b.e.mustItem(two.id).autonomy, 'a4');
    assert.equal(section(b, two.id).section, 'waiting');
    assert.equal(b.e.isDriving(two.id), false);
    assert.deepEqual(b.store.sessions(two.id), []);
  } finally {
    await b.close();
  }
});

test('order: the order changes while it waits, and not after', async () => {
  const b = await boot(tmpHome(GATED));
  try {
    for (const title of ['one', 'two']) b.e.create({ title });
    const it = b.e.create({ title: 'three', after: ['WI-1'] });
    await op(b, it.id, 'run_after', 'WI-1', 'WI-2');
    assert.equal(section(b, it.id).reason, 'waits for WI-1: one; WI-2: two');
    await op(b, it.id, 'run_after', 'WI-2');
    assert.equal(section(b, it.id).reason, 'waits for WI-2: two');
    await assert.rejects(op(b, it.id, 'run_after', 'WI-77'), refused(400, /there is no item WI-77/));
    // nothing left to wait for
    await op(b, it.id, 'run_after');
    await started(b, it.id);
    await assert.rejects(op(b, it.id, 'run_after', 'WI-2'), refused(409, /WI-3 has started, so what it runs after cannot change any more/));
    await assert.rejects(op(b, it.id, 'start_now'), refused(409, /WI-3 has started already/));
    // an item made without an order has started too
    await assert.rejects(op(b, 1, 'run_after', 'WI-2'), refused(409, /has started/));
  } finally {
    await b.close();
  }
});

test('order: a circle is refused and names the items', async () => {
  const b = await boot(tmpHome(GATED));
  try {
    b.e.create({ title: 'base' });
    b.e.create({ title: 'a', after: ['WI-1'] });
    b.e.create({ title: 'b', after: ['WI-2'] });
    b.e.create({ title: 'c', after: ['WI-3'] });
    await assert.rejects(op(b, 2, 'run_after', 'WI-1', 'WI-4'), refused(409, /this order goes in a circle: WI-2 would run after WI-4, which runs after WI-3, which runs after WI-2$/));
    await assert.rejects(op(b, 2, 'run_after', 'WI-2'), refused(409, /WI-2 cannot run after itself/));
    assert.deepEqual(b.e.mustItem(2).run_after, [{ item: 1 }]);
    // two ways to the same item are no circle
    await op(b, 4, 'run_after', 'WI-3', 'WI-2');
  } finally {
    await b.close();
  }
});

test('order: the page is told what an item runs after and what waits for it', async () => {
  const b = await boot(tmpHome(GATED));
  try {
    const one = b.e.create({ title: 'Sign in' });
    const call = async (method: string, path: string, body?: unknown) =>
      (await (await fetch(`http://127.0.0.1:${b.srv.port}${path}`, { method, headers: { authorization: `Bearer ${b.srv.token}` }, body: body ? JSON.stringify(body) : undefined })).json()) as Record<string, never>;
    const view = { id: 'WI-1', item: 1, title: 'Sign in', status: 'active', finished: false, label: 'WI-1: Sign in' };
    const made = await call('POST', '/api/items', { title: 'Screen', after: ['WI-1'] });
    assert.deepEqual(made.waits_for, [view]);
    assert.equal(made.attention, null);
    assert.deepEqual((await call('GET', '/api/items/WI-1')).waited_by, [{ id: 'WI-2', title: 'Screen' }]);
    const state = b.srv.state();
    const row = state.sections.find((s) => s.id === 'waiting')?.items[0];
    assert.deepEqual([row?.key, row?.reason, row?.waits_for], ['WI-2', 'waits for WI-1: Sign in', [view]]);
    assert.deepEqual(state.running.find((r) => r.id === 'WI-2')?.waits_for, [view]);
    await finish(b, one.id);
    await started(b, 2);
    const now = await call('GET', '/api/items/WI-2');
    assert.equal(now.waits_for, undefined);
    assert.deepEqual(now.runs_after, [{ ...view, status: 'done', finished: true }]);
    assert.equal((await call('GET', '/api/items/WI-1')).waited_by, undefined);
    assert.deepEqual(
      b.hub.describe(b.e.mustItem(2)).activity.slice(0, 3).map((a) => a.text),
      ['Created', 'Waits for WI-1: Sign in', 'Everything it runs after is finished, so it starts'],
    );
  } finally {
    await b.close();
  }
});
