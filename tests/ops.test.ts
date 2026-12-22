import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { OpError, permissionAsk, runOp, sectionOf, upgradeAll } from '../src/engine/ops.ts';
import { boot, stagesOf, tmpHome, until, wf } from './helpers.ts';

const BASE = wf(`actors:
  agent: { adapter: mock }
  s: { run: "true" }
  hold: { run: "sleep 30" }
stages:
  - { id: a, steps: [{ id: x, actor: hold }] }
  - { id: b, steps: [{ id: x, actor: s }], gate: [{ approval: { id: G, choices: [approve, rework] } }], on: { rework: a } }
  - { id: c, steps: [{ id: x, actor: s }] }
`);

test('ops: stale revision is 409', async () => {
  const b = await boot(tmpHome(BASE));
  try {
    const it = b.e.create({ title: 'rev' });
    const seen = b.e.mustItem(it.id).rev;
    await runOp(b.e, it.id, { action: 'name', args: ['new name'], reason: 'r', rev: seen });
    await assert.rejects(runOp(b.e, it.id, { action: 'note', args: ['again'], reason: 'r', rev: seen }), (e: OpError) => e.status === 409);
    await assert.rejects(runOp(b.e, it.id, { action: 'note', args: [], reason: '' }), /needs a reason/);
  } finally {
    await b.close();
  }
});

test('ops: final item accepts only note and name', async () => {
  const b = await boot(tmpHome(BASE));
  try {
    const it = b.e.create({ title: 'final' });
    await runOp(b.e, it.id, { action: 'cancel', reason: 'stop' });
    await runOp(b.e, it.id, { action: 'name', args: ['renamed'], reason: 'tidy' });
    assert.equal(b.e.mustItem(it.id).name, 'renamed');
    await assert.rejects(runOp(b.e, it.id, { action: 'resume', reason: 'x' }), (e: OpError) => e.status === 409 && /only note, name and reopen/.test(e.message));
  } finally {
    await b.close();
  }
});

test('ops: goto and force', async () => {
  const b = await boot(tmpHome(BASE));
  try {
    const it = b.e.create({ title: 'goto' });
    await until(() => b.e.sessions.live.size > 0 && b.store.activeStepRuns(it.id).length);
    await runOp(b.e, it.id, { action: 'goto', args: ['b'], reason: 'skip ahead' });
    await until(() => b.store.openDecisions(it.id).some((d) => d.kind === 'approval'));
    assert.equal(b.store.stepRuns(it.id)[0].status, 'cancelled');
    // force settles the open approval with a choice
    await runOp(b.e, it.id, { action: 'force', args: ['approve'], reason: 'owner said ok' });
    await until(() => b.e.mustItem(it.id).status === 'done');
    assert.deepEqual(stagesOf(b.e, it.id), ['a', 'b', 'c', 'done']);
    // force on a blocked item takes the outcome as the stage outcome
    const two = b.e.create({ title: 'blocked' });
    b.e.block(two.id, 'test');
    await runOp(b.e, two.id, { action: 'force', args: ['pass'], reason: 'move on' });
    await until(() => b.e.mustItem(two.id).stage === 'b');
  } finally {
    await b.close();
  }
});

test('ops: standing order decides the next approval', async () => {
  const b = await boot(tmpHome(BASE));
  try {
    const it = b.e.create({ title: 'order' });
    await runOp(b.e, it.id, { action: 'standing_order', args: ['b', 'approve'], opts: { if: 'always' }, reason: 'pre-approved' });
    await runOp(b.e, it.id, { action: 'goto', args: ['b'], reason: 'go' });
    await until(() => b.e.mustItem(it.id).status === 'done');
    const ap = b.store.findDecision(it.id, 'approval', b.store.trail(it.id)[1] ? (b.store.stepRuns(it.id).find((r) => r.stage === 'b')?.entry ?? 0) : 0, 'G');
    assert.equal(ap?.choice, 'approve');
    assert.equal(ap?.comment, 'standing order');
    assert.deepEqual(b.e.mustItem(it.id).standing_orders, {});
    await assert.rejects(runOp(b.e, b.e.create({ title: 'x' }).id, { action: 'standing_order', args: ['a', 'approve'], reason: 'r' }), /has no approval/);
  } finally {
    await b.close();
  }
});

test('sections: one section per item with a reason', async () => {
  const b = await boot(
    tmpHome(
      wf(`actors:
  agent: { adapter: mock }
  hold: { run: "sleep 30" }
workflows:
  - { id: ap, when: "'ap' in item.labels", stages: [g] }
  - { id: wt, when: "'wt' in item.labels", stages: [w] }
  - { id: run, stages: [r] }
stages:
  - { id: g, gate: [{ approval: { id: G1 } }] }
  - { id: w, steps: [{ id: poll, wait: { until: "echo no", every: PT1H, outcomes: [yes], on: person } }] }
  - { id: r, steps: [{ id: x, actor: hold }] }
`),
    ),
  );
  try {
    const ap = b.e.create({ title: 'ap', labels: ['ap'] });
    const wt = b.e.create({ title: 'wt', labels: ['wt'] });
    const run = b.e.create({ title: 'run' });
    const bl = b.e.create({ title: 'bl' });
    await until(() => b.store.openDecisions(ap.id).length && b.store.openDecisions(wt.id).length && b.store.activeStepRuns(run.id).length);
    b.e.block(bl.id, 'stuck');
    const sec = (id: number) => sectionOf(b.e, b.e.mustItem(id));
    assert.deepEqual(sec(ap.id), { section: 'your_move', reason: 'waits for your approval (G1)' });
    assert.deepEqual(sec(wt.id), { section: 'waiting', reason: 'waits for poll' });
    assert.deepEqual(sec(run.id), { section: 'agent_working', reason: 'x running' });
    assert.deepEqual(sec(bl.id), { section: 'your_move', reason: 'blocked: stuck' });
    await runOp(b.e, run.id, { action: 'cancel', reason: 'done with it' });
    assert.deepEqual(sec(run.id), { section: 'done', reason: 'cancelled' });
  } finally {
    await b.close();
  }
});

test('sections: an item remembers since when it is in its section', async () => {
  const b = await boot(tmpHome(BASE));
  try {
    const it = b.e.create({ title: 'aged', autonomy: 'a3' });
    await until(() => b.store.activeStepRuns(it.id).length);
    const t0 = Date.now();
    assert.equal(b.hub.section(b.e.mustItem(it.id)).section, 'agent_working');
    // three hours in the same section: the time is kept, not reset on each look
    b.store.setItemSection(it.id, 'agent_working', t0 - 3 * 3600_000);
    const row = b.srv.row(b.e.mustItem(it.id));
    assert.equal(row.autonomy, 'a3');
    assert.equal(row.section_since, t0 - 3 * 3600_000);
    // a new section starts the clock again
    b.e.block(it.id, 'stuck');
    const sec = b.hub.section(b.e.mustItem(it.id));
    assert.equal(sec.section, 'your_move');
    assert.ok(sec.since >= t0, 'since restarts on a section change');
    assert.equal(b.hub.describe(b.e.mustItem(it.id)).section_since, sec.since);
  } finally {
    await b.close();
  }
});

test('ops: a remembered answer decides later items', async () => {
  const b = await boot(tmpHome(BASE));
  try {
    const first = b.e.create({ title: 'first' });
    await runOp(b.e, first.id, { action: 'standing_order', args: ['b', 'approve'], opts: { if: 'always', for: 'all' }, reason: 'remember this' });
    for (const title of ['second', 'third']) {
      const it = b.e.create({ title });
      await runOp(b.e, it.id, { action: 'goto', args: ['b'], reason: 'go' });
      await until(() => b.e.mustItem(it.id).status === 'done');
      const ap = b.store.decisions(it.id).find((d) => d.ref === 'G');
      assert.deepEqual([ap?.choice, ap?.comment], ['approve', 'remembered answer']);
    }
    await runOp(b.e, first.id, { action: 'standing_order_clear', args: ['b'], opts: { for: 'all' }, reason: 'forget it' });
    assert.deepEqual(b.store.rememberedAnswers(), {});
  } finally {
    await b.close();
  }
});

test('ops: upgrade moves an item to the latest flow', async () => {
  const home = tmpHome(BASE);
  const b = await boot(home);
  try {
    const it = b.e.create({ title: 'old flow' });
    await until(() => b.store.activeStepRuns(it.id).length);
    const before = b.e.mustItem(it.id).version_id;
    await assert.rejects(runOp(b.e, it.id, { action: 'upgrade', args: [], reason: 'r' }), (e: OpError) => e.status === 409);
    writeFileSync(join(home, 'workflow.yaml'), BASE.replace('hold: { run: "sleep 30" }', 'hold: { run: "sleep 31" }'));
    assert.equal(b.e.reload().ok, true);
    await runOp(b.e, it.id, { action: 'upgrade', args: [], reason: 'flow fixed' });
    assert.notEqual(b.e.mustItem(it.id).version_id, before);
    assert.equal(b.e.mustItem(it.id).stage, 'a');
    await until(() => b.store.activeStepRuns(it.id).length);
  } finally {
    await b.close();
  }
});

test('ops: reopen puts a finished item back to work', async () => {
  const b = await boot(tmpHome(BASE));
  try {
    const it = b.e.create({ title: 'closed too early' });
    await until(() => b.store.activeStepRuns(it.id).length);
    await runOp(b.e, it.id, { action: 'cancel', args: [], reason: 'r' });
    await until(() => b.e.mustItem(it.id).status === 'cancelled');
    await assert.rejects(runOp(b.e, it.id, { action: 'goto', args: ['b'], reason: 'r' }), (e: OpError) => e.status === 409);
    await runOp(b.e, it.id, { action: 'reopen', args: ['b'], reason: 'it was not finished' });
    await until(() => b.store.openDecisions(it.id).some((d) => d.kind === 'approval'));
    assert.equal(b.e.mustItem(it.id).status, 'active');
    await assert.rejects(runOp(b.e, it.id, { action: 'reopen', args: [], reason: 'r' }), (e: OpError) => e.status === 409);
  } finally {
    await b.close();
  }
});

test('ops: upgrade at an open gate asks again', async () => {
  const home = tmpHome(BASE);
  const b = await boot(home);
  try {
    const it = b.e.create({ title: 'at the gate' });
    await until(() => b.store.activeStepRuns(it.id).length);
    await runOp(b.e, it.id, { action: 'goto', args: ['b'], reason: 'r' });
    await until(() => b.store.openDecisions(it.id).some((d) => d.kind === 'approval'));
    writeFileSync(join(home, 'workflow.yaml'), BASE.replace('hold: { run: "sleep 30" }', 'hold: { run: "sleep 31" }'));
    assert.equal(b.e.reload().ok, true);
    await runOp(b.e, it.id, { action: 'upgrade', args: [], reason: 'new flow' });
    await until(() => b.store.openDecisions(it.id).some((d) => d.kind === 'approval'));
    assert.equal(b.e.mustItem(it.id).status, 'active');
  } finally {
    await b.close();
  }
});

// Claude Code permission prompts as the terminal showed them on 2026-12-17/18
const RULE = '─'.repeat(60);
const DASH = '╌'.repeat(60);
const box = (...lines: string[]) => ['● Running a command…', '', RULE, ...lines, ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend'];

test('sections: a permission prompt says what it asks', () => {
  const symlink = box(
    ' Bash command',
    ' Remove the borrowed node_modules link',
    DASH,
    ' rm node_modules; git status --short',
    DASH,
    ' │ /home/m/ws/WI-4/node_modules resolves through a symlink to',
    ' │ /home/m/towercab-canary/node_modules, which is outside the allowed working directories',
    '',
    ' Do you want to proceed?',
  );
  assert.equal(permissionAsk(symlink), 'use /…/node_modules outside the workspace');
  const read = box(
    ' Read file · from the general-purpose agent',
    ' This will read /home/m/agent-instructions/skills/review/SKILL.md (outside working',
    ' directory) via a symlink',
    '',
    DASH,
    ' Read(/home/m/.claude/skills/review/SKILL.md)',
    DASH,
    ' Do you want to proceed?',
  );
  assert.equal(permissionAsk(read), 'read /…/SKILL.md outside the workspace');
  const ops = box(
    ' Bash command',
    ' Tip: auto mode handles these prompts for you — choose "switch to auto mode" below',
    ' Run shell command',
    DASH,
    ' │ git status --short | head; ls; (npx tsc --noEmit 2>&1 | tail -5); (timeout 300 npm test 2>&1 | tail -25)',
    DASH,
    ' This command uses shell operators that require approval for safety',
    '',
    ' Do you want to proceed?',
  );
  assert.equal(permissionAsk(ops), 'run git status --short | head; ls; (npx tsc --noEmi… (shell operators)');
  const variable = box(' Bash command', ' Run tests', DASH, ' export PATH=$PATH:~/go/bin && go test ./...', DASH, " A variable in this command can't be checked before it runs", '', ' Do you want to proceed?');
  assert.equal(permissionAsk(variable), "run export PATH=$PATH:~/go/bin && go test ./... (a variable it can't check)");
  assert.equal(permissionAsk(box(' Edit file', ' src/a.ts', DASH, ' -old', ' +new', DASH, ' Do you want to make this edit to a.ts?')), 'edit a.ts');
  assert.equal(permissionAsk([' Quick safety check: Is this a project you created or one you trust?', ' ❯ 1. Yes, I trust this folder']), 'trust this folder');
  assert.equal(permissionAsk(['● All 12 tests pass.', '', '❯ ']), null);
});

test('sections: a step waiting at a permission prompt names it in its reason', async () => {
  const home = tmpHome('');
  const screen = box(' Bash command', ' Read the dependencies', DASH, ' ls /home/m/other/node_modules', DASH, ' │ /home/m/other/node_modules is outside the allowed working directories', '', ' Do you want to proceed?');
  writeFileSync(join(home, 'box.txt'), `${screen.join('\r\n')}\r\n`);
  writeFileSync(
    join(home, 'workflow.yaml'),
    wf(`adapters:
  shell: { prompt_patterns: ["Do you want to proceed"] }
actors:
  agent: { adapter: mock }
  asker: { adapter: shell, command: ["sh", "-c", "cat ${join(home, 'box.txt')}; sleep 30"] }
stages:
  - { id: build, steps: [{ id: build, actor: asker, prompt: prompts/p.md }] }
`),
  );
  const b = await boot(home, { mock: false });
  try {
    const it = b.e.create({ title: 'asks' });
    const reason = () => sectionOf(b.e, b.e.mustItem(it.id)).reason;
    await until(() => reason().includes('outside'));
    assert.deepEqual(sectionOf(b.e, b.e.mustItem(it.id)), { section: 'your_move', reason: 'build waits for a permission: use /…/node_modules outside the workspace' });
    // the page shows the same reason, and tcb never answered the prompt
    assert.equal(b.srv.row(b.e.mustItem(it.id)).reason, 'build waits for a permission: use /…/node_modules outside the workspace');
    assert.equal(b.e.sessions.get(b.store.activeStepRuns(it.id)[0].session_id as string)?.lastInputAt, 0);
  } finally {
    await b.close();
  }
});

test('ops: upgrade all moves every active item and says why not for the rest', async () => {
  const home = tmpHome(BASE);
  const b = await boot(home);
  try {
    const old = b.e.create({ title: 'old flow' });
    const gone = b.e.create({ title: 'stage removed' });
    const closed = b.e.create({ title: 'finished' });
    await until(() => b.store.activeStepRuns(old.id).length && b.store.activeStepRuns(closed.id).length);
    await runOp(b.e, gone.id, { action: 'goto', args: ['b'], reason: 'r' });
    await until(() => b.store.openDecisions(gone.id).some((d) => d.kind === 'approval'));
    await runOp(b.e, closed.id, { action: 'cancel', args: [], reason: 'r' });
    await until(() => b.e.mustItem(closed.id).status === 'cancelled');
    writeFileSync(
      join(home, 'workflow.yaml'),
      BASE.replace('hold: { run: "sleep 30" }', 'hold: { run: "sleep 31" }').replace(/^ {2}- \{ id: b,.*\n/m, ''),
    );
    assert.equal(b.e.reload().ok, true);
    const fresh = b.e.create({ title: 'new flow' });
    await assert.rejects(upgradeAll(b.e, ' '), /needs a reason/);
    const rows = await upgradeAll(b.e, 'flow fixed');
    assert.deepEqual(
      rows.map((r) => [r.item, r.result]),
      [
        [`WI-${old.id}`, 'upgraded'],
        [`WI-${gone.id}`, 'refused'],
        [`WI-${fresh.id}`, 'latest'],
      ],
    );
    assert.match(rows[1].detail, /^not upgraded: the latest flow has no main\/b/);
    assert.equal(b.e.mustItem(old.id).version_id, b.e.latest?.id);
    assert.notEqual(b.e.mustItem(gone.id).version_id, b.e.latest?.id);
    assert.notEqual(b.e.mustItem(closed.id).version_id, b.e.latest?.id);
    assert.ok(b.store.events(old.id, 0).some((ev) => ev.type === 'op' && (ev.data as { action: string }).action === 'upgrade'));
  } finally {
    await b.close();
  }
});
