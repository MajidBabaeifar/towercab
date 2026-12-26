import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../src/store.ts';
import { runOp, sectionOf } from '../src/engine/ops.ts';
import { boot, tmpHome, until } from './helpers.ts';

const yaml = (coord: string, extra = '', stages = '  - { id: a, gate: [{ approval: { id: G1 } }] }\n') => `version: 2
name: t
sources: { manual: { kind: manual } }
actors:
  agent: { adapter: mock, permissions: edit }
  asker: { adapter: mock, mock: mocks/ask.yaml }
  builder: { adapter: mock, permissions: edit, mock: mocks/slow.yaml }
defaults: { session: { context: fresh }, workspace: none, person_quiet: PT60S }
coordinator: { actor: agent, prompt: prompts/p.md, start: always, ${coord} }
${extra}stages:
${stages}`;
const files = { 'mocks/ask.yaml': '- ask: which table?\n- sleep: 600000\n', 'mocks/slow.yaml': '- sleep: 600000\n' };

test('coordinator: informs are debounced and sent when idle', async () => {
  const b = await boot(tmpHome(yaml('debounce: PT1S, hibernate_after: PT1H'), files));
  try {
    const it = b.e.create({ title: 'inform' });
    const sid = b.hub.coordId(it.id);
    await until(() => b.e.sessions.get(sid));
    // a person is typing: informs wait until person_quiet has passed
    b.hub.personInput(sid, 'hello');
    await until(() => b.store.openDecisions(it.id).some((d) => d.kind === 'approval'));
    const log = () => readFileSync(b.store.session(sid)?.log as string, 'utf8');
    // the person's line is unfinished: the inform waits in the queue
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(b.hub.pending.has(sid), true);
    assert.doesNotMatch(log(), /noted: .*is open/);
    assert.doesNotMatch(log(), /\{"decision"/, 'informs are sentences, not JSON');
    b.hub.personInput(sid, '\r');
    await until(() => /noted: \[tcb\] WI-\d+ inform: a is open and waits for the owner \(approve \| rework\)/.test(log()), 8000, 'inform delivery');
    assert.equal(b.hub.pending.has(sid), false);
    assert.match(log(), /noted: hello\r/);
  } finally {
    await b.close();
  }
});

test('coordinator: hibernates and wakes on attach', async () => {
  const b = await boot(tmpHome(yaml('hibernate_after: PT2S, inform: [done]'), files));
  try {
    const it = b.e.create({ title: 'sleepy' });
    const sid = b.hub.coordId(it.id);
    await until(() => b.store.session(sid)?.state === 'hibernated' && !b.e.sessions.get(sid), 8000, 'hibernation');
    await b.hub.wake(sid);
    await until(() => b.e.sessions.get(sid));
    assert.equal(b.store.session(sid)?.state, 'running');
  } finally {
    await b.close();
  }
});

test('coordinator: child question relays to the person after timeout', async () => {
  const b = await boot(tmpHome(yaml('relay_timeout: PT30M, hibernate_after: PT2H', '', '  - { id: a, steps: [{ id: x, actor: asker, prompt: prompts/p.md }] }\n'), files));
  try {
    const it = b.e.create({ title: 'question' });
    const q = await until(() => b.store.openDecisions(it.id).find((d) => d.kind === 'question'));
    assert.equal(q.prompt, 'which table?');
    assert.notEqual(sectionOf(b.e, b.e.mustItem(it.id)).reason, 'agent asks: which table?');
    await until(() => sectionOf(b.e, b.e.mustItem(it.id)).reason === 'agent asks: which table?', 8000, 'relay');
    assert.equal(sectionOf(b.e, b.e.mustItem(it.id)).section, 'your_move');
    // answering in the child's terminal closes the question
    const child = b.store.sessions(it.id).find((s) => s.role === 'step')?.id as string;
    b.hub.personInput(child, 'use the EU table\r');
    assert.equal(b.store.openDecisions(it.id).some((d) => d.kind === 'question'), false);
  } finally {
    await b.close();
  }
});

test('coordinator: a question closes when its agent ends', async () => {
  const b = await boot(tmpHome(yaml('relay_timeout: PT1H, hibernate_after: PT1H', '', '  - { id: a, steps: [{ id: x, actor: asker, prompt: prompts/p.md }] }\n'), files));
  try {
    const it = b.e.create({ title: 'old question' });
    await until(() => b.store.openDecisions(it.id).find((d) => d.kind === 'question'));
    const child = b.store.sessions(it.id).find((s) => s.role === 'step')?.id as string;
    await b.e.sessions.stop(child, 1000);
    await until(() => !b.store.openDecisions(it.id).some((d) => d.kind === 'question'), 5000, 'question closed');
  } finally {
    await b.close();
  }
});

test('coordinator: at most two helpers', async () => {
  const b = await boot(tmpHome(yaml('hibernate_after: PT1H'), files));
  try {
    const it = b.e.create({ title: 'helpers' });
    const sid = b.hub.coordId(it.id);
    await until(() => b.e.sessions.get(sid));
    const r1 = (await b.hub.tool(sid, 'tcb_spawn', { prompt: 'look at the tests' })) as { session: string };
    await b.hub.tool(sid, 'tcb_spawn', { prompt: 'look at the docs' });
    await until(() => b.e.sessions.get(r1.session));
    await assert.rejects(b.hub.tool(sid, 'tcb_spawn', { prompt: 'third' }), /at most 2 helpers/);
    assert.equal(b.store.session(r1.session)?.flags.permissions, 'read_only');
  } finally {
    await b.close();
  }
});

test('coordinator: writer lock', async () => {
  const b = await boot(tmpHome(yaml('edits: while_no_writer, hibernate_after: PT1H', '', '  - { id: a, steps: [{ id: x, actor: builder, prompt: prompts/p.md }] }\n'), files));
  try {
    const it = b.e.create({ title: 'lock' });
    const sid = b.hub.coordId(it.id);
    const row = await until(() => b.store.session(sid));
    await until(() => b.store.sessions(it.id).some((s) => s.role === 'step' && b.e.sessions.get(s.id)));
    assert.equal(b.hub.canEdit(row, { tool: 'Edit' }).allow, false);
    assert.match(b.hub.canEdit(row, { tool: 'Edit' }).reason ?? '', /is writing/);
    assert.equal(b.hub.canEdit(row, { tool: 'Read' }).allow, true);
    assert.equal(b.hub.canEdit(row, { tool: 'Bash', command: 'ls && gh pr list' }).allow, false);
    assert.equal(b.hub.canEdit(row, { tool: 'Bash', command: 'git push origin main' }).allow, false);
    const { runOp } = await import('../src/engine/ops.ts');
    await runOp(b.e, it.id, { action: 'cancel', reason: 'stop the writer' });
    await until(() => !b.store.sessions(it.id).some((s) => s.role === 'step' && b.e.sessions.get(s.id)));
    assert.equal(b.hub.canEdit(row, { tool: 'Edit' }).allow, true);
  } finally {
    await b.close();
  }
  const never = await boot(tmpHome(yaml('edits: never, hibernate_after: PT1H'), files));
  try {
    const it = never.e.create({ title: 'never' });
    const row = await until(() => never.store.session(never.hub.coordId(it.id)));
    assert.equal(never.hub.canEdit(row, { tool: 'Write' }).allow, false);
  } finally {
    await never.close();
  }
});

test('owner word: other actions need a quote or become a proposal', async () => {
  const b = await boot(tmpHome(yaml('hibernate_after: PT1H', '', '  - { id: a, gate: [{ approval: { id: G1 } }] }\n  - { id: b, gate: [{ approval: { id: G2 } }] }\n'), files));
  try {
    const it = b.e.create({ title: 'owner' });
    const sid = b.hub.coordId(it.id);
    await until(() => b.e.sessions.get(sid));
    // harmless: done at once
    await b.hub.tool(sid, 'tcb_op', { action: 'note', args: ['looked at it'], reason: 'triage' });
    // not harmless, no quote: becomes a proposal
    const p = (await b.hub.tool(sid, 'tcb_op', { action: 'goto', args: ['b'], reason: 'skip' })) as { proposed: number };
    assert.ok(p.proposed);
    assert.equal(b.e.mustItem(it.id).stage, 'a');
    assert.equal(sectionOf(b.e, b.e.mustItem(it.id)).section, 'your_move');
    // a quote of a recent owner prompt in this session lets it act
    b.hub.personInput(sid, 'please skip to stage b\r');
    await b.hub.tool(sid, 'tcb_op', { action: 'goto', args: ['b'], reason: 'owner asked', owner_quote: 'skip to stage b' });
    await until(() => b.e.mustItem(it.id).stage === 'b');
    // a made-up quote does not
    const q = (await b.hub.tool(sid, 'tcb_op', { action: 'goto', args: ['a'], reason: 'x', owner_quote: 'go back to a' })) as { proposed?: number };
    assert.ok(q.proposed);
    // the owner confirms a proposal: it runs
    b.e.decide(q.proposed as number, 'confirm');
    await until(() => b.e.mustItem(it.id).stage === 'a');
  } finally {
    await b.close();
  }
});

test('sessions: a waiting Claude prompt is detected even without spaces', async () => {
  const { waitsForPerson } = await import('../src/engine/ops.ts');
  const { CLAUDE_PROMPT_PATTERNS } = await import('../src/adapters.ts');
  // Claude Code draws words with cursor moves, so the raw stream has no spaces between them
  const screen = '\x1b[1mQuick\x1b[1Csafety\x1b[1Ccheck:\x1b[0mIsthisaprojectyoucreatedoroneyoutrust?\r\n❯ No, exit';
  assert.equal(waitsForPerson(screen, CLAUDE_PROMPT_PATTERNS), true);
  assert.equal(waitsForPerson('Running tests… 12 passed', CLAUDE_PROMPT_PATTERNS), false);
  assert.equal(waitsForPerson('Do you want to proceed?', []), false);
});

test('coordinator: an item without one gets it when the person acts', async () => {
  const b = await boot(tmpHome(yaml('debounce: PT1S, hibernate_after: PT1H'), files));
  try {
    const it = b.e.create({ title: 'orphan' });
    const sid = b.hub.coordId(it.id);
    await until(() => b.e.sessions.get(sid));
    // as if creating the item had failed before its coordinator started
    await b.e.sessions.stop(sid, 1000);
    b.store.db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
    await runOp(b.e, it.id, { action: 'note', args: ['hello'], reason: 'r' });
    await until(() => b.e.sessions.get(sid), 10_000, 'coordinator started');
  } finally {
    await b.close();
  }
});

test('coordinator: a restart leaves it asleep, not crashed', async () => {
  const home = tmpHome(yaml('debounce: PT1S, hibernate_after: PT1H'), files);
  const b = await boot(home);
  const it = b.e.create({ title: 'restart' });
  const sid = b.hub.coordId(it.id);
  await until(() => b.e.sessions.get(sid));
  await b.close();
  // as an earlier tcb left it: a coordinator marked crashed by its own shutdown
  const st = new Store(join(home, 'run', 'tcb.db'));
  st.patchSession(sid, { state: 'crashed' });
  st.close();
  const b2 = await boot(home);
  try {
    assert.equal(b2.store.session(sid)?.state, 'hibernated');
    assert.equal(b2.hub.coordinatorDown(b2.e.mustItem(it.id)), false);
  } finally {
    await b2.close();
  }
});
