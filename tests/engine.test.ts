import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Admission } from '../src/engine/engine.ts';
import { sectionOf } from '../src/engine/ops.ts';
import { runOp } from '../src/engine/ops.ts';
import { boot, gitRepo, stagesOf, tmpHome, until, wf } from './helpers.ts';

const ACTORS = `actors:
  agent: { adapter: mock }
  me: { human: true }
`;

test('engine: create enters the first stage', async () => {
  const b = await boot(tmpHome(wf(`${ACTORS}  hold: { run: "sleep 30" }\nstages:\n  - { id: one, steps: [{ id: s, actor: hold }] }\n  - { id: two, steps: [{ id: s, actor: hold }] }\n`)));
  try {
    const it = b.e.create({ title: 'first' });
    assert.equal(it.stage, 'one');
    assert.equal(it.route, 'main');
    assert.equal(b.store.visits(it.id, 'one'), 1);
    assert.equal(b.store.trail(it.id)[0].reason, 'created');
    assert.ok(b.store.sessions(it.id).some((s) => s.role === 'coordinator'));
  } finally {
    await b.close();
  }
});

test('engine: second open item for a source ref is refused', async () => {
  const b = await boot(tmpHome(wf(`${ACTORS}  hold: { run: "sleep 30" }\nstages: [{ id: one, steps: [{ id: s, actor: hold }] }]\n`)));
  try {
    b.e.create({ title: 'a', key: 'K-1' });
    assert.throws(() => b.e.create({ title: 'again', key: 'K-1' }), /already exists/);
  } finally {
    await b.close();
  }
});

test('engine: steps run in order then the gate', async () => {
  const home = tmpHome(
    wf(`${ACTORS}  s1: { run: "echo one >> $TCB_HOME/order" }\n  s2: { run: "echo two >> $TCB_HOME/order" }\nstages:\n  - id: a\n    steps: [{ id: x, actor: s1 }, { id: y, actor: s2 }]\n    gate: [{ check: "grep -q two $TCB_HOME/order && echo gate >> $TCB_HOME/order" }]\n`),
  );
  const b = await boot(home);
  try {
    const it = b.e.create({ title: 'order' });
    await until(() => b.e.mustItem(it.id).status === 'done');
    assert.equal(readFileSync(join(home, 'order'), 'utf8'), 'one\ntwo\ngate\n');
  } finally {
    await b.close();
  }
});

test('engine: when false skips the step', async () => {
  const b = await boot(tmpHome(wf(`${ACTORS}  s: { run: "true" }\nstages:\n  - id: a\n    steps: [{ id: x, actor: s, when: "autonomy == 'a4'" }, { id: y, actor: s }]\n`)));
  try {
    const it = b.e.create({ title: 'skip', autonomy: 'a1' });
    await until(() => b.e.mustItem(it.id).status === 'done');
    assert.deepEqual(b.store.stepRuns(it.id).map((r) => `${r.step}:${r.status}`), ['x:skipped', 'y:passed']);
  } finally {
    await b.close();
  }
});

test('engine: failed step retries then errors', async () => {
  const b = await boot(tmpHome(wf(`${ACTORS}  bad: { run: "echo nope; exit 3" }\nstages: [{ id: a, steps: [{ id: x, actor: bad, retry: 2 }] }]\n`)));
  try {
    const it = b.e.create({ title: 'retry' });
    await until(() => b.e.mustItem(it.id).status === 'blocked');
    const runs = b.store.stepRuns(it.id);
    assert.deepEqual(runs.map((r) => r.attempt), [1, 2, 3]);
    assert.ok(runs.every((r) => r.status === 'failed'));
    assert.match(b.e.mustItem(it.id).blocked_reason ?? '', /a failed: exit code 3/);
  } finally {
    await b.close();
  }
});

test('engine: allow_failure continues', async () => {
  const b = await boot(tmpHome(wf(`${ACTORS}  bad: { run: "exit 1" }\n  ok: { run: "true" }\nstages: [{ id: a, steps: [{ id: x, actor: bad, allow_failure: true }, { id: y, actor: ok }] }]\n`)));
  try {
    const it = b.e.create({ title: 'allow' });
    await until(() => b.e.mustItem(it.id).status === 'done');
  } finally {
    await b.close();
  }
});

test('engine: unhandled outcome blocks with a reason', async () => {
  const b = await boot(tmpHome(wf(`${ACTORS}  s: { run: "echo '{\\"outcome\\":\\"weird\\"}' > $TCB_OUTPUT" }\nstages: [{ id: a, steps: [{ id: x, actor: s, outcomes: [pass, weird] }] }]\n`)));
  try {
    const it = b.e.create({ title: 'odd' });
    await until(() => b.e.mustItem(it.id).status === 'blocked');
    assert.equal(b.e.mustItem(it.id).blocked_reason, "unhandled outcome 'weird' in stage a");
  } finally {
    await b.close();
  }
});

test('engine: invalid output nudges then fails', async () => {
  const bad = '- submit: { report: { nope: 1 } }\n';
  const home = tmpHome(wf(`actors:\n  agent: { adapter: mock }\n  builder: { adapter: mock, mock: mocks/bad.yaml }\nstages:\n  - id: a\n    steps: [{ id: x, actor: builder, prompt: prompts/p.md, output: { report: schemas/report.json } }]\n`), {
    'mocks/bad.yaml': bad.repeat(4),
  });
  const b = await boot(home);
  try {
    const it = b.e.create({ title: 'nudge' });
    await until(() => b.e.mustItem(it.id).status === 'blocked');
    const run = b.store.stepRuns(it.id)[0];
    assert.equal(run.nudges, 3);
    assert.match(run.error ?? '', /invalid outputs after 2 nudges: report: must have required property 'summary'/);
  } finally {
    await b.close();
  }
});

test('engine: trail logs attempt and reason', async () => {
  const b = await boot(tmpHome(wf(`${ACTORS}  s: { run: "true" }\nstages:\n  - { id: a, steps: [{ id: x, actor: s }] }\n  - { id: b, steps: [{ id: x, actor: s }] }\n`)));
  try {
    const it = b.e.create({ title: 'trail' });
    await until(() => b.e.mustItem(it.id).status === 'done');
    assert.deepEqual(
      b.store.trail(it.id).map((t) => [t.stage, t.visit, t.reason]),
      [
        ['a', 1, 'created'],
        ['b', 1, 'a: pass'],
        ['done', 0, 'b: pass'],
      ],
    );
  } finally {
    await b.close();
  }
});

test('engine: progress bar groups by phase', async () => {
  const b = await boot(
    tmpHome(
      wf(
        `${ACTORS}  hold: { run: "sleep 30" }\nstages:\n  - { id: a, phase: Build, steps: [{ id: x, actor: hold }] }\n  - { id: b, phase: Build }\n  - { id: c, phase: Ship, gate: [{ approval: { id: G } }] }\n  - { id: hidden, progress: hide }\nworkflows: [{ id: w, stages: [a, b, c, hidden] }]\n`,
      ),
    ),
  );
  try {
    const it = b.e.create({ title: 'bar' });
    assert.deepEqual(b.e.progress(it), [
      { phase: 'Build', state: 'current', gate: false },
      { phase: 'Ship', state: 'todo', gate: true },
    ]);
  } finally {
    await b.close();
  }
});

test('engine: route is the first true when', async () => {
  const b = await boot(
    tmpHome(
      wf(
        `${ACTORS}  hold: { run: "sleep 30" }\nworkflows:\n  - { id: docs, when: "'docs' in item.labels", stages: [d] }\n  - { id: low, when: "autonomy <= 'a2'", stages: [l] }\n  - { id: rest, stages: [r] }\nstages:\n  - { id: d, steps: [{ id: x, actor: hold }] }\n  - { id: l, steps: [{ id: x, actor: hold }] }\n  - { id: r, steps: [{ id: x, actor: hold }] }\n`,
      ),
    ),
  );
  try {
    assert.equal(b.e.create({ title: 'a', autonomy: 'a1', labels: ['docs'] }).route, 'docs');
    assert.equal(b.e.create({ title: 'b', autonomy: 'a2' }).route, 'low');
    assert.equal(b.e.create({ title: 'c', autonomy: 'a4' }).route, 'rest');
    assert.equal(b.e.create({ title: 'd', autonomy: 'a4', workflow: 'docs' }).route, 'docs');
  } finally {
    await b.close();
  }
});

test('engine: pass without edge goes to next stage', async () => {
  const b = await boot(tmpHome(wf(`${ACTORS}  s: { run: "true" }\nworkflows: [{ id: w, stages: [b, a] }]\nstages:\n  - { id: a, steps: [{ id: x, actor: s }] }\n  - { id: b, steps: [{ id: x, actor: s }] }\n`)));
  try {
    const it = b.e.create({ title: 'line' });
    await until(() => b.e.mustItem(it.id).status === 'done');
    assert.deepEqual(stagesOf(b.e, it.id), ['b', 'a', 'done']);
  } finally {
    await b.close();
  }
});

test('engine: back edge until max_visits then on_exhausted', async () => {
  const b = await boot(
    tmpHome(
      wf(`${ACTORS}  s: { run: "true" }\n  bad: { run: "exit 1" }\nstages:\n  - { id: build, steps: [{ id: x, actor: s }] }\n  - { id: check, max_visits: 2, on_exhausted: dropped, gate: [{ check: "exit 1", else: rework }], on: { rework: build } }\n`),
    ),
  );
  try {
    const it = b.e.create({ title: 'loop' });
    await until(() => b.e.mustItem(it.id).status === 'dropped');
    // the third entry into check hits the cap: logged, then on_exhausted
    assert.deepEqual(stagesOf(b.e, it.id), ['build', 'check', 'build', 'check', 'build', 'check', 'dropped']);
    assert.equal(b.store.trail(it.id)[5].reason, 'visit cap 2 reached');
  } finally {
    await b.close();
  }
});

test('engine: conditional edge first match wins', async () => {
  const b = await boot(
    tmpHome(
      wf(
        `${ACTORS}  s: { run: "true" }\nstages:\n  - id: a\n    gate: [{ check: "exit 1", else: odd }]\n    on:\n      odd:\n        - { if: "autonomy == 'a1'", to: x }\n        - { if: "autonomy != 'a4'", to: y }\n        - { to: z }\n  - { id: x, steps: [{ id: s, actor: s }], on: { pass: done } }\n  - { id: y, steps: [{ id: s, actor: s }], on: { pass: done } }\n  - { id: z, steps: [{ id: s, actor: s }], on: { pass: done } }\nworkflows: [{ id: w, stages: [a] }]\ndefaults_unused: null\n`.replace('defaults_unused: null\n', ''),
      ),
    ),
  );
  try {
    const one = b.e.create({ title: 'one', autonomy: 'a2' });
    const two = b.e.create({ title: 'two', autonomy: 'a4' });
    await until(() => b.e.mustItem(one.id).status === 'done' && b.e.mustItem(two.id).status === 'done');
    assert.deepEqual(stagesOf(b.e, one.id), ['a', 'y', 'done']);
    assert.deepEqual(stagesOf(b.e, two.id), ['a', 'z', 'done']);
  } finally {
    await b.close();
  }
});

test('engine: @start picks the route again', async () => {
  const b = await boot(
    tmpHome(
      wf(
        `${ACTORS}  s: { run: "true" }\nworkflows:\n  - { id: fast, when: "autonomy == 'a4'", stages: [f] }\n  - { id: slow, stages: [s1] }\nstages:\n  - { id: f, steps: [{ id: x, actor: s }] }\n  - { id: s1, gate: [{ check: "exit 1", else: again }], on: { again: { to: '@start' } } }\n`,
      ),
    ),
  );
  try {
    const it = b.e.create({ title: 'restart', autonomy: 'a2' });
    await until(() => b.e.mustItem(it.id).stage === 's1');
    // raise autonomy, then let the stage send it back to @start: the route is picked again
    b.store.patchItem(it.id, { autonomy: 'a4' }, Date.now());
    await until(() => b.e.mustItem(it.id).status === 'done');
    assert.equal(b.e.mustItem(it.id).route, 'fast');
    assert.ok(stagesOf(b.e, it.id).includes('f'));
  } finally {
    await b.close();
  }
});

test('engine: check gate failing takes else', async () => {
  const b = await boot(tmpHome(wf(`${ACTORS}stages:\n  - { id: a, gate: [{ check: "exit 2", else: nope }], on: { nope: dropped } }\n`)));
  try {
    const it = b.e.create({ title: 'check' });
    await until(() => b.e.mustItem(it.id).status === 'dropped');
  } finally {
    await b.close();
  }
});

test('engine: verdict gate maps the value', async () => {
  const home = tmpHome(
    wf(
      `actors:\n  agent: { adapter: mock }\n  rev: { adapter: mock, mock: mocks/fail.yaml }\nstages:\n  - id: a\n    steps: [{ id: review, actor: rev, prompt: prompts/p.md, output: { verdict: schemas/verdict.json } }]\n    gate: [{ verdict: review, map: { fail: rework } }]\n    on: { rework: dropped }\n`,
    ),
    { 'mocks/fail.yaml': '- submit: { verdict: { verdict: fail } }\n' },
  );
  const b = await boot(home);
  try {
    const it = b.e.create({ title: 'verdict' });
    await until(() => b.e.mustItem(it.id).status === 'dropped');
    assert.ok(b.store.events(it.id).some((e) => e.type === 'verdict' && (e.data as { outcome: string }).outcome === 'rework'));
  } finally {
    await b.close();
  }
});

test('engine: approval waits for the person', async () => {
  const b = await boot(
    tmpHome(wf(`${ACTORS}stages:\n  - { id: a, gate: [{ approval: { id: G1, choices: [approve, rework], comment: { required_if: [rework] } } }], on: { rework: dropped } }\n`)),
  );
  try {
    const it = b.e.create({ title: 'approve me' });
    const d = await until(() => b.store.openDecisions(it.id).find((x) => x.kind === 'approval'));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(b.e.mustItem(it.id).status, 'active');
    assert.throws(() => b.e.decide(d.id, 'rework'), /comment is required/);
    b.e.decide(d.id, 'approve');
    await until(() => b.e.mustItem(it.id).status === 'done');
  } finally {
    await b.close();
  }
});

const LEVELS = `autonomy:
  default: a1
  levels:
    a1: { description: the owner approves }
    a2: { description: G1 passes on its own, passes: [G1] }
`;

test('engine: an approval the level passes is decided without waiting', async () => {
  const b = await boot(tmpHome(wf(`${ACTORS}${LEVELS}stages:\n  - { id: a, gate: [{ approval: { id: G1, choices: [approve, rework] } }], on: { rework: dropped } }\n`)));
  try {
    const low = b.e.create({ title: 'waits', autonomy: 'a1' });
    const high = b.e.create({ title: 'passes', autonomy: 'a2' });
    await until(() => b.e.mustItem(high.id).status === 'done');
    const d = b.store.decisions(high.id).find((x) => x.kind === 'approval');
    assert.equal(d?.choice, 'approve');
    assert.equal(d?.comment, 'autonomy a2');
    await until(() => b.store.openDecisions(low.id).find((x) => x.kind === 'approval'));
    assert.equal(b.e.mustItem(low.id).status, 'active');
  } finally {
    await b.close();
  }
});

test('engine: an escalated item waits even when its level passes the approval', async () => {
  const b = await boot(
    tmpHome(wf(`${ACTORS}${LEVELS}stages:\n  - { id: a, steps: [{ id: ok, actor: me, outcomes: [pass] }], gate: [{ approval: { id: G1 } }] }\n`)),
  );
  try {
    const it = b.e.create({ title: 'escalated', autonomy: 'a2' });
    const person = await until(() => b.store.openDecisions(it.id).find((x) => x.kind === 'person'));
    await runOp(b.e, it.id, { action: 'escalate', args: [], reason: 'look at this one', by: 'test' });
    b.e.decide(person.id, 'pass');
    const d = await until(() => b.store.openDecisions(it.id).find((x) => x.kind === 'approval'));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(b.store.decision(d.id)?.status, 'open');
  } finally {
    await b.close();
  }
});

test('engine: admission queue is FIFO', async () => {
  const a = new Admission(1);
  const order: number[] = [];
  const ac = new AbortController();
  const r1 = await a.acquire(ac.signal, () => {});
  let queued = 0;
  const p2 = a.acquire(ac.signal, () => queued++).then((r) => (order.push(2), r));
  const p3 = a.acquire(ac.signal, () => queued++).then((r) => (order.push(3), r));
  assert.equal(queued, 2);
  r1();
  const r2 = await p2;
  r2();
  const r3 = await p3;
  r3();
  assert.deepEqual(order, [2, 3]);
  assert.equal(a.running, 0);
});

test('engine: admission serves the furthest item first', async () => {
  const a = new Admission(1);
  const order: string[] = [];
  const ac = new AbortController();
  const r1 = await a.acquire(ac.signal, () => {});
  const build = a.acquire(ac.signal, () => {}, { rank: 0 }).then((r) => (order.push('build'), r));
  const review = a.acquire(ac.signal, () => {}, { rank: 2 }).then((r) => (order.push('review'), r));
  r1();
  (await review)();
  (await build)();
  assert.deepEqual(order, ['review', 'build']);
});

test('engine: a finishing step uses the reserved slot', async () => {
  const a = new Admission(1, 1);
  const ac = new AbortController();
  const build = await a.acquire(ac.signal, () => {});
  let waiting = 0;
  const build2 = a.acquire(ac.signal, () => waiting++, { rank: 0 });
  // the merge gets the reserved slot at once although a build holds the only normal slot
  const merge = await a.acquire(ac.signal, () => waiting++, { rank: 6, finishing: true });
  assert.equal(waiting, 1);
  assert.equal(a.running, 2);
  // the second build still waits for the normal slot, never the reserved one
  merge();
  assert.equal(a.running, 1);
  build();
  (await build2)();
  assert.equal(a.running, 0);
});

test('engine: cancel stops the item', async () => {
  const { runOp } = await import('../src/engine/ops.ts');
  const b = await boot(tmpHome(wf(`${ACTORS}  hold: { run: "sleep 30" }\nstages: [{ id: a, steps: [{ id: x, actor: hold }] }]\n`)));
  try {
    const it = b.e.create({ title: 'cancel' });
    await until(() => b.store.activeStepRuns(it.id).length && b.e.sessions.live.size > 0);
    await runOp(b.e, it.id, { action: 'cancel', reason: 'not needed' });
    assert.equal(b.e.mustItem(it.id).status, 'cancelled');
    await until(() => ![...b.e.sessions.live.keys()].some((k) => k.includes('-x-')));
    assert.equal(b.store.stepRuns(it.id)[0].status, 'cancelled');
  } finally {
    await b.close();
  }
});

test('engine: wait polls until an outcome', async () => {
  const home = tmpHome(wf(`${ACTORS}stages:\n  - id: a\n    steps: [{ id: w, wait: { until: "cat $TCB_HOME/flag 2>/dev/null || echo not-yet", every: PT10S, outcomes: [go, stop] } }]\n    on: { go: done, stop: dropped }\n`));
  const b = await boot(home);
  try {
    const it = b.e.create({ title: 'wait' });
    await until(() => b.store.openDecisions(it.id).some((d) => d.kind === 'wait'));
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(b.e.mustItem(it.id).status, 'active');
    await until(() => sectionOf(b.e, b.e.mustItem(it.id)).reason === 'polling w, last said: not-yet');
    writeFileSync(join(home, 'flag'), 'go\n');
    await until(() => b.e.mustItem(it.id).status === 'done');
  } finally {
    await b.close();
  }
});

test('engine: wait timeout takes its outcome', async () => {
  const b = await boot(tmpHome(wf(`${ACTORS}stages:\n  - id: a\n    steps: [{ id: w, wait: { until: "echo no", every: PT10S, outcomes: [yes], timeout: { after: PT1M, outcome: stale } } }]\n    on: { stale: dropped }\n`)));
  try {
    const it = b.e.create({ title: 'timeout' });
    await until(() => b.e.mustItem(it.id).status === 'dropped');
  } finally {
    await b.close();
  }
});

test('engine: item keeps its pinned flow after reload', async () => {
  const v1 = wf(`${ACTORS}  s: { run: "true" }\nstages:\n  - { id: a, gate: [{ approval: { id: G } }] }\n  - { id: b, steps: [{ id: x, actor: s }] }\n`);
  const home = tmpHome(v1);
  const b = await boot(home);
  try {
    const it = b.e.create({ title: 'pinned' });
    const d = await until(() => b.store.openDecisions(it.id).find((x) => x.kind === 'approval'));
    writeFileSync(join(home, 'workflow.yaml'), v1.replace('  - { id: b, steps', '  - { id: extra, steps: [{ id: x, actor: s }] }\n  - { id: b, steps'));
    const r = b.e.reload();
    assert.ok(r.ok);
    assert.notEqual(r.version, it.version_id);
    b.e.decide(d.id, 'approve');
    await until(() => b.e.mustItem(it.id).status === 'done');
    assert.deepEqual(stagesOf(b.e, it.id), ['a', 'b', 'done']);
    const fresh = b.e.create({ title: 'new' });
    assert.equal(fresh.version_id, r.version);
  } finally {
    await b.close();
  }
});

test('engine: an item pinned to a flow saved by an older tcb still opens', async () => {
  const b = await boot(tmpHome(wf(`${ACTORS}  s: { run: "true" }\nstages:\n  - { id: a, gate: [{ approval: { id: G } }] }\n  - { id: b, steps: [{ id: x, actor: s }] }\n`)));
  try {
    const it = b.e.create({ title: 'old flow' });
    const d = await until(() => b.store.openDecisions(it.id).find((x) => x.kind === 'approval'));
    const old = JSON.parse(b.store.version(it.version_id)!.json);
    delete old.commands;
    delete old.security.agent_allowed_commands;
    b.store.patchItem(it.id, { version_id: b.store.addVersion('old', JSON.stringify(old), 0) }, 0);
    const res = await fetch(`http://127.0.0.1:${b.srv.port}/api/items/${it.id}`, { headers: { authorization: `Bearer ${b.srv.token}` } });
    assert.equal(res.status, 200, await res.text());
    assert.equal(b.e.commandMode(b.e.mustItem(it.id)), null);
    b.e.decide(d.id, 'approve');
    await until(() => b.e.mustItem(it.id).status === 'done');
  } finally {
    await b.close();
  }
});

test('engine: restart reruns idempotent scripts and blocks unsafe ones', async () => {
  const home = tmpHome(
    wf(
      `${ACTORS}  idem: { run: "echo run >> $TCB_HOME/idem; sleep 0.4", idempotent: true }\n  unsafe: { run: "echo run >> $TCB_HOME/unsafe; sleep 30" }\nworkflows:\n  - { id: i, when: "'idem' in item.labels", stages: [a] }\n  - { id: u, stages: [b] }\nstages:\n  - { id: a, steps: [{ id: x, actor: idem }] }\n  - { id: b, steps: [{ id: x, actor: unsafe }] }\n`,
    ),
  );
  let b = await boot(home);
  const i1 = b.e.create({ title: 'idem', labels: ['idem'] });
  const i2 = b.e.create({ title: 'unsafe' });
  await until(() => {
    try {
      return readFileSync(join(home, 'idem'), 'utf8') && readFileSync(join(home, 'unsafe'), 'utf8');
    } catch {
      return false;
    }
  });
  await b.close();
  assert.equal(b.store.db.isOpen, false);
  b = await boot(home);
  try {
    await until(() => b.e.mustItem(i1.id).status === 'done');
    assert.equal(readFileSync(join(home, 'idem'), 'utf8'), 'run\nrun\n');
    await until(() => b.e.mustItem(i2.id).status === 'blocked');
    assert.match(b.e.mustItem(i2.id).blocked_reason ?? '', /restart interrupted b.x/);
    assert.equal(readFileSync(join(home, 'unsafe'), 'utf8'), 'run\n');
  } finally {
    await b.close();
  }
});

test('engine: a ticket missing a need is interviewed first', async () => {
  const home = tmpHome(
    wf(`actors:\n  agent: { adapter: mock }\n  hold: { run: "sleep 30" }\nstages:\n  - id: build\n    needs: { repo: the repository to change, acceptance: what done looks like }\n    steps: [{ id: x, actor: hold }]\n`).replace('workspace: none', 'workspace: worktree'),
  );
  gitRepo(join(home, 'repo'));
  const b = await boot(home);
  try {
    const it = b.e.create({ title: 'thin ticket', fields: { mock: { interview: { outputs: { fields: { repo: 'repo', acceptance: 'paging works' } } } } } });
    assert.equal(it.stage, '@interview');
    assert.equal(it.workspace, null);
    const ready = await until(() => {
      const cur = b.e.mustItem(it.id);
      return cur.stage === 'build' && cur.workspace ? cur : undefined;
    }, 10_000, 'build with a workspace');
    assert.equal(ready.repo, join(home, 'repo'));
    assert.equal(ready.fields.acceptance, 'paging works');
    assert.ok(b.store.events(it.id).some((e) => e.type === 'interviewed'));
  } finally {
    await b.close();
  }
});

test('engine: a complete ticket skips the interview', async () => {
  const b = await boot(tmpHome(wf(`actors:\n  agent: { adapter: mock }\n  hold: { run: "sleep 30" }\nstages:\n  - id: build\n    needs: { acceptance: what done looks like }\n    steps: [{ id: x, actor: hold }]\n`)));
  try {
    const it = b.e.create({ title: 'full ticket', fields: { acceptance: 'paging works' } });
    assert.equal(it.stage, 'build');
    assert.ok(!b.store.events(it.id).some((e) => e.type === 'interview'));
  } finally {
    await b.close();
  }
});

test('engine: an agent or script that is killed fails its step and the others go on', async () => {
  // CLI-21: what Linux does to a process that uses too much memory
  const b = await boot(tmpHome(wf(`${ACTORS}  hold: { run: "sleep 30" }\n  dies: { run: "kill -9 $$" }\nstages:\n  - { id: a, steps: [{ id: x, actor: agent, prompt: prompts/p.md, output: { report: schemas/report.json } }] }\n  - { id: b, steps: [{ id: y, actor: dies }] }\n  - { id: c, steps: [{ id: z, actor: hold }] }\nworkflows:\n  - { id: agent, when: "autonomy == 'a1'", stages: [a] }\n  - { id: script, when: "autonomy == 'a2'", stages: [b] }\n  - { id: other, stages: [c] }\n`)));
  try {
    const other = b.e.create({ title: 'other', autonomy: 'a3' });
    const held = await until(() => b.store.sessions(other.id).find((s) => s.role === 'script' && b.e.sessions.get(s.id)));
    const script = b.e.create({ title: 'script', autonomy: 'a2' });
    await until(() => b.e.mustItem(script.id).status === 'blocked');
    assert.match(b.store.stepRuns(script.id).at(-1)?.error ?? '', /exit code 137/);
    // outside of Towercab: a kill of the agent's process, not a stop by its session
    const agent = b.e.create({ title: 'agent', autonomy: 'a1' });
    const live = await until(() => b.store.sessions(agent.id).filter((s) => s.role === 'step').map((s) => b.e.sessions.get(s.id)).find(Boolean));
    process.kill(live.pid, 'SIGKILL');
    await until(() => b.store.stepRuns(agent.id).some((r) => r.status === 'failed'));
    assert.match(b.store.stepRuns(agent.id).find((r) => r.status === 'failed')?.error ?? '', /^agent exited \(code 137\) without submitting/);
    assert.ok(b.e.sessions.get(held.id), 'the other one still runs');
  } finally {
    await b.close();
  }
});
