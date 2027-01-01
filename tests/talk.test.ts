// UI-11..UI-15, ENG-18..ENG-20: the person talks only to the coordinator, agents stop rarely, and
// waiting on the person costs no step time.

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import WebSocket from 'ws';
import { noisePatterns } from '../src/adapters.ts';
import { needsPerson, HARMLESS } from '../src/commands.ts';
import { atPrompt, sectionOf, waitsForPerson } from '../src/engine/ops.ts';
import { usageOfFile } from '../src/usage.ts';
import { Clock } from '../src/util/clock.ts';
import { loadWorkflowFile } from '../src/config/load.ts';
import { boot, tmpHome, until, wf } from './helpers.ts';

const MODES = `security:
  agent_allowed_commands: [make demo]
commands:
  default: approve
  modes:
    approve: { description: Approve each command }
    read_only: { description: Read-only commands run freely, allow: [npm ci] }
    workspace: { description: Run freely inside the workspace, allow: '*' }
`;
const files = { 'mocks/ask.yaml': '- ask: which table?\n- sleep: 600000\n' };
const policy = { allow: [] as string[], harmless: HARMLESS, granted: [] as string[] };

test('commands: harmless commands never need the person', () => {
  for (const c of ['git status', 'git log --oneline -5', 'git diff --stat main', 'cat README.md | head -20', 'grep -rn "a|b" src', 'npm test', 'npx tsc -p .', 'ls -la && git status 2>&1'])
    assert.equal(needsPerson(c, policy), null, c);
  assert.equal(needsPerson('rm -rf build', policy), 'rm -rf build');
  assert.equal(needsPerson('git status && git reset --hard', policy), 'git reset --hard');
  assert.equal(needsPerson('git add -A && git commit -m wip', policy), null);
});

test('commands: a command that writes or runs something else is not harmless', () => {
  assert.equal(needsPerson('cat a > b', policy), 'cat a > b');
  assert.equal(needsPerson('echo $(rm -rf x)', policy), 'echo $(rm -rf x)');
  assert.equal(needsPerson('find . -name x -delete', policy), 'find . -name x -delete');
  assert.equal(needsPerson('grep x f 2>/dev/null', policy), null);
  assert.equal(needsPerson('rm -rf build', { ...policy, granted: ['rm -rf build'] }), null);
  assert.equal(needsPerson('anything at all', { ...policy, allow: '*' }), null);
});

test('workflow: command modes are read', () => {
  const ok = loadWorkflowFile(tmpHome(wf(`${MODES}actors:\n  agent: { adapter: mock }\nstages:\n  - { id: a, gate: [{ approval: { id: G1 } }] }\n`)));
  assert.ok(ok.workflow, ok.diagnostics.map((d) => d.message).join('; '));
  assert.equal(ok.workflow.commands.default, 'approve');
  assert.equal(ok.workflow.commands.ask, true);
  assert.equal(ok.workflow.commands.modes.workspace.allow, '*');
  assert.ok(ok.workflow.interview, 'asking for the mode turns the interview on');
  const bad = loadWorkflowFile(tmpHome(wf(`commands: { default: nope, modes: { a: { description: A } } }\nactors:\n  agent: { adapter: mock }\nstages:\n  - { id: a, gate: [{ approval: { id: G1 } }] }\n`)));
  assert.ok(bad.diagnostics.some((d) => /unknown mode 'nope'/.test(d.message)));
});

test('engine: the interview asks for the command mode', async () => {
  const b = await boot(tmpHome(wf(`${MODES}actors:\n  agent: { adapter: mock }\n  hold: { run: "sleep 30" }\nstages:\n  - { id: build, title: Build, steps: [{ id: x, actor: hold }] }\n`)));
  try {
    const it = b.e.create({ title: 'pick a mode', fields: { mock: { interview: { outputs: { fields: { commands: 'workspace' } } } } } });
    assert.equal(it.stage, '@interview');
    // the coordinator leads it: the interview step runs in the coordinator's session
    await until(() => b.store.stepRuns(it.id).find((r) => r.step === 'interview')?.session_id === b.hub.coordId(it.id), 5000, 'interview in the coordinator');
    assert.match(b.hub.describe(b.e.mustItem(it.id)).reason, /coordinator interviews you/);
    const ready = await until(() => {
      const cur = b.e.mustItem(it.id);
      return cur.stage === 'build' ? cur : undefined;
    }, 15_000, 'build after the interview');
    assert.equal(ready.commands.mode, 'workspace');
    assert.equal(b.e.commandMode(ready), 'workspace');
  } finally {
    await b.close();
  }
});

test('security: the command mode decides which commands run', async () => {
  const b = await boot(tmpHome(wf(`${MODES.replace('modes:', 'ask: false\n  modes:')}actors:\n  agent: { adapter: mock, permissions: edit }\n  reader: { adapter: mock }\nstages:\n  - { id: a, gate: [{ approval: { id: G1 } }] }\n`)));
  try {
    const it = b.e.create({ title: 'modes' });
    const sid = b.hub.coordId(it.id);
    await until(() => b.store.session(sid));
    const step = { ...(b.store.session(sid) as NonNullable<ReturnType<typeof b.store.session>>), role: 'step' as const, flags: { permissions: 'edit' } };
    const check = (command: string, row = step) => b.hub.canEdit(row, { tool: 'Bash', command });
    // the flow's default: approve each command, harmless ones and the flow's own additions excepted
    assert.deepEqual(check('git status'), { allow: true, decision: 'allow' });
    assert.equal(check('make demo').allow, true);
    assert.equal(check('npm ci').allow, false);
    const op = async (action: string, args: string[]) => {
      const { runOp } = await import('../src/engine/ops.ts');
      await runOp(b.e, it.id, { action: action as never, args, reason: 'test' });
    };
    await op('command_mode', ['read_only']);
    assert.equal(check('npm ci').allow, true);
    assert.equal(check('npm ci > out.txt').allow, false);
    await op('command_mode', ['workspace']);
    assert.equal(check('rm -rf build && make').allow, true);
    // a read-only session keeps to harmless commands even when the mode allows everything
    assert.equal(check('rm -rf build', { ...step, flags: { permissions: 'read_only' } }).allow, false);
    // remote tools stay denied whatever the mode (SAF-3)
    assert.equal(check('curl https://example.com').allow, false);
    await op('command_mode', ['approve']);
    await op('allow_command', ['rm', '-rf', 'build']);
    assert.equal(check('rm -rf build').allow, true);
    await assert.rejects(op('command_mode', ['nope']), /unknown command mode/);
  } finally {
    await b.close();
  }
});

test('security: a refused command tells the agent to ask the owner once', async () => {
  const b = await boot(tmpHome(wf(`${MODES}actors:\n  agent: { adapter: mock, permissions: edit }\nstages:\n  - { id: a, gate: [{ approval: { id: G1 } }] }\n`)));
  try {
    const it = b.e.create({ title: 'refused', fields: { mock: { interview: { outputs: { fields: { commands: 'approve' } } } } } });
    const sid = b.hub.coordId(it.id);
    await until(() => b.store.session(sid));
    const row = { ...(b.store.session(sid) as NonNullable<ReturnType<typeof b.store.session>>), role: 'step' as const, flags: { permissions: 'edit' } };
    const r = b.hub.canEdit(row, { tool: 'Bash', command: 'npm publish' });
    assert.equal(r.allow, false);
    assert.match(r.reason ?? '', /needs the owner's OK/);
    assert.match(r.reason ?? '', /ask the owner once with tcb_ask/i);
    assert.match(r.reason ?? '', /keep working/);
    // agents are told the owner does not watch their terminal
    const stage = b.e.flow(it.version_id).stages.a;
    assert.match(b.e.agentPrompt(b.e.mustItem(it.id), stage, { ...stage.steps[0], id: 'x', output: {} } as never), /owner does not watch this terminal/);
  } finally {
    await b.close();
  }
});

test('engine: time waiting on the person does not count against the step timeout', async () => {
  const home = tmpHome(wf(`actors:\n  agent: { adapter: mock }\n  asker: { adapter: mock, mock: mocks/wait.yaml }\nstages:\n  - { id: a, steps: [{ id: x, actor: asker, prompt: prompts/p.md, timeout: PT30S, output: { report: schemas/report.json } }] }\n`), {
    'mocks/wait.yaml': '- ask: which table?\n- sleep: 60000\n- {}\n',
  });
  const b = await boot(home, { scale: 10 });
  try {
    const it = b.e.create({ title: 'slow owner' });
    // the limit is 3 s here; the agent waits 6 s on its open question and still passes
    const run = await until(() => b.store.stepRuns(it.id).find((r) => r.step === 'x' && ['passed', 'failed'].includes(r.status)), 30_000, 'the step to end');
    assert.equal(run.status, 'passed', run.error ?? '');
  } finally {
    await b.close();
  }
});

test('engine: a jump in the clock after the computer slept does not count against the step timeout', async () => {
  const home = tmpHome(wf(`actors:\n  agent: { adapter: mock }\n  worker: { adapter: mock, mock: mocks/work.yaml }\nstages:\n  - { id: a, steps: [{ id: x, actor: worker, prompt: prompts/p.md, timeout: PT1H, output: { report: schemas/report.json } }] }\n`), {
    'mocks/work.yaml': '- work: 3000\n- {}\n',
  });
  // real time, plus whatever the computer slept through
  const clock = new Clock(1);
  let slept = 0;
  clock.now = () => Date.now() + slept;
  const b = await boot(home, { clock });
  try {
    const it = b.e.create({ title: 'a nap mid-work' });
    await until(() => b.store.stepRuns(it.id).find((r) => r.step === 'x' && r.status === 'running'), 10_000, 'the step to run');
    await new Promise((ok) => setTimeout(ok, 1200));
    // two hours of sleep while the agent works: past the limit on the wall clock, not in agent time
    slept = 2 * 3_600_000;
    const run = await until(() => b.store.stepRuns(it.id).find((r) => r.step === 'x' && ['passed', 'failed'].includes(r.status)), 20_000, 'the step to end');
    assert.equal(run.status, 'passed', run.error ?? '');
  } finally {
    await b.close();
  }
});

test('talk: an agent that hangs in the middle of its work still times out', async () => {
  const home = tmpHome(wf(`actors:\n  agent: { adapter: mock }\n  talker: { adapter: mock, mock: mocks/hang.yaml }\nstages:\n  - { id: a, steps: [{ id: x, actor: talker, prompt: prompts/p.md, timeout: PT8S, session: { context: fresh, talk: required }, output: { report: schemas/report.json } }] }\n`), {
    'mocks/hang.yaml': '- work: 100000000\n',
  });
  const b = await boot(home, { scale: 1 });
  try {
    const it = b.e.create({ title: 'stuck agent' });
    const s = await until(() => b.store.sessions(it.id).find((x) => x.role === 'step' && b.e.sessions.get(x.id)), 8000, 'the talker');
    // its terminal is still, but it shows that the agent is in the middle of its turn
    await new Promise((ok) => setTimeout(ok, 5500));
    assert.equal(b.e.waitsOnPerson(it.id, s.id), false);
    const run = await until(() => b.store.stepRuns(it.id).find((r) => r.step === 'x' && ['passed', 'failed'].includes(r.status)), 20_000, 'the step to end');
    assert.equal(run.status, 'failed');
    assert.match(run.error ?? '', /timed out after PT8S/);
  } finally {
    await b.close();
  }
});

test('coordinator: a relayed answer closes the question, is recorded and clears the box', async () => {
  const b = await boot(tmpHome(wf(`actors:\n  agent: { adapter: mock }\n  asker: { adapter: mock, mock: mocks/ask.yaml }\nstages:\n  - { id: a, steps: [{ id: x, actor: asker, prompt: prompts/p.md }] }\n`).replace('hibernate_after: PT1H', 'hibernate_after: PT1H, relay_timeout: PT0.1S'), files));
  try {
    const it = b.e.create({ title: 'relay' });
    const coord = b.hub.coordId(it.id);
    await until(() => b.store.openDecisions(it.id).find((d) => d.kind === 'question' && d.data.relayed), 10_000, 'a relayed question');
    const before = b.hub.describe(b.e.mustItem(it.id));
    assert.equal(before.attention?.what, 'A question from x');
    assert.equal(before.attention?.reply, true);
    assert.equal(before.attention?.who, 'x');
    await b.hub.tool(coord, 'tcb_message', { to: 'x', text: 'use the 2024 table' });
    const after = b.hub.describe(b.e.mustItem(it.id));
    assert.equal(after.open.some((d) => d.kind === 'question'), false);
    assert.notEqual(after.attention?.what, 'A question from x');
    const relayed = after.messages.find((m) => m.kind === 'relayed');
    assert.equal(relayed?.text, 'use the 2024 table');
    assert.equal(after.messages.find((m) => m.kind === 'question')?.answer, 'use the 2024 table');
    // the coordinator's own question goes away once the owner answers it in the coordinator
    await b.hub.tool(coord, 'tcb_ask', { question: 'ship it today?' });
    assert.equal(b.hub.describe(b.e.mustItem(it.id)).attention?.what, 'The coordinator has a question');
    await until(() => b.e.sessions.get(coord));
    b.hub.personInput(coord, 'yes, today\r');
    assert.equal(b.e.mustItem(it.id).ask, null);
  } finally {
    await b.close();
  }
});

test("coordinator: tcb_decide settles an approval with the owner's words", async () => {
  const b = await boot(tmpHome(wf(`actors:\n  agent: { adapter: mock }\nstages:\n  - { id: a, title: Approve it, gate: [{ approval: { id: G1 } }] }\n`)));
  try {
    const it = b.e.create({ title: 'approve' });
    const coord = b.hub.coordId(it.id);
    await until(() => b.store.openDecisions(it.id).some((d) => d.kind === 'approval'));
    const box = b.hub.describe(b.e.mustItem(it.id)).attention;
    assert.equal(box?.what, 'Approve it?');
    assert.deepEqual(box?.choices.map((c) => c.id), ['approve', 'rework']);
    await assert.rejects(b.hub.tool(coord, 'tcb_decide', { choice: 'approve', owner_quote: 'go ahead' }), /owner's own recent words/);
    await until(() => b.e.sessions.get(coord));
    b.hub.personInput(coord, 'looks good, go ahead\r');
    await b.hub.tool(coord, 'tcb_decide', { choice: 'approve', owner_quote: 'go ahead' });
    await until(() => b.e.mustItem(it.id).status === 'done', 5000, 'done');
    assert.equal(b.hub.describe(b.e.mustItem(it.id)).attention, null);
    assert.ok(b.store.events(it.id).some((e) => e.type === 'relayed' && /go ahead/.test(String((e.data as { text: string }).text))));
  } finally {
    await b.close();
  }
});

const ON_DEMAND = (body: string) => wf(body).replace(', start: always', '');

test('coordinator: on demand, an item starts without one and its question reaches the person at once', async () => {
  const b = await boot(tmpHome(ON_DEMAND(`actors:\n  agent: { adapter: mock }\n  asker: { adapter: mock, mock: mocks/ask.yaml }\nstages:\n  - { id: a, steps: [{ id: x, actor: asker, prompt: prompts/p.md }] }\n`), files));
  try {
    const it = b.e.create({ title: 'direct' });
    const q = await until(() => b.store.openDecisions(it.id).find((d) => d.kind === 'question' && d.data.relayed), 10_000, 'the question in Needs you');
    assert.equal(b.store.session(b.hub.coordId(it.id)), undefined, 'no coordinator was started');
    const box = b.hub.describe(b.e.mustItem(it.id)).attention;
    assert.equal(box?.kind, 'question');
    assert.equal(box?.decision, q.id);
    assert.equal(box?.why, 'which table?');
    // the person answers from the page: it goes to the agent that asked and into the history
    const res = await fetch(`http://127.0.0.1:${b.srv.port}/api/items/${it.id}/answer`, { method: 'POST', headers: { authorization: `Bearer ${b.srv.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'the 2024 table' }) });
    assert.deepEqual(await res.json(), { ok: true, to: 'x' });
    const after = b.hub.describe(b.e.mustItem(it.id));
    assert.equal(after.open.some((d) => d.kind === 'question'), false);
    assert.equal(after.messages.find((m) => m.kind === 'question')?.answer, 'the 2024 table');
    assert.deepEqual(after.messages.filter((m) => m.kind === 'relayed').map((m) => [m.from, m.to, m.text]), [['you', 'x', 'the 2024 table']]);
    assert.ok(after.activity.some((a) => a.who === 'you' && a.text === 'told x' && a.detail === 'the 2024 table'));
  } finally {
    await b.close();
  }
});

test('coordinator: on demand, it starts when the person asks for it', async () => {
  const b = await boot(tmpHome(ON_DEMAND(`actors:\n  agent: { adapter: mock }\nstages:\n  - { id: a, title: Approve it, gate: [{ approval: { id: G1 } }] }\n`)));
  try {
    const it = b.e.create({ title: 'on call' });
    await until(() => b.store.openDecisions(it.id).some((d) => d.kind === 'approval'));
    const sid = b.hub.coordId(it.id);
    assert.equal(b.hub.describe(b.e.mustItem(it.id)).coordinator.started, false);
    const res = await fetch(`http://127.0.0.1:${b.srv.port}/api/items/${it.id}/coordinator`, { method: 'POST', headers: { authorization: `Bearer ${b.srv.token}` } });
    assert.deepEqual(await res.json(), { ok: true, session: sid });
    await until(() => b.e.sessions.get(sid), 5000, 'the coordinator to run');
    assert.equal(b.hub.describe(b.e.mustItem(it.id)).coordinator.started, true);
  } finally {
    await b.close();
  }
});

test('server: the page types into any agent, and it is kept in the history', async () => {
  const b = await boot(tmpHome(wf(`actors:\n  agent: { adapter: mock }\n  asker: { adapter: mock, mock: mocks/ask.yaml }\nstages:\n  - { id: a, steps: [{ id: x, actor: asker, prompt: prompts/p.md }] }\n`), files));
  try {
    const it = b.e.create({ title: 'type' });
    const step = await until(() => b.store.sessions(it.id).find((s) => s.role === 'step' && b.e.sessions.get(s.id)));
    const ro = await new Promise<boolean>((res, rej) => {
      const ws = new WebSocket(`ws://127.0.0.1:${b.srv.port}/ws?token=${b.srv.token}`);
      ws.on('open', () => ws.send(JSON.stringify({ t: 'attach', session: step.id })));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as { t: string; ro?: boolean };
        if (m.t !== 'replay') return;
        ws.close();
        res(!!m.ro);
      });
      ws.on('error', rej);
    });
    assert.equal(ro, false, 'a step agent takes typing from the page');
    b.hub.personInput(step.id, 'carry on\r');
    assert.ok(b.store.events(it.id).some((e) => e.type === 'relayed' && (e.data as { from: string; text: string }).from === 'you' && (e.data as { text: string }).text === 'carry on'));
  } finally {
    await b.close();
  }
});

test('adapters: a Claude dialog that asks nothing about the work is recognised', () => {
  const screen = ['  Teach auto mode about your environment?', '', '  Auto mode works better when it knows your environment.', '  ❯ 1. Yes', '    2. Not now'].join('\n');
  assert.ok(noisePatterns('claude').some((p) => waitsForPerson(screen, [p])));
  assert.equal(noisePatterns('claude').some((p) => waitsForPerson('Do you want to proceed?\n❯ 1. Yes', [p])), false, 'a permission prompt is never closed');
  // read like a prompt, from the bottom of the screen: the agent printing the words is no dialog
  const dialog = screen.split('\n');
  assert.equal(atPrompt({ screen: () => [...dialog, ''] }, noisePatterns('claude')), true);
  assert.equal(atPrompt({ screen: () => [...dialog, ...Array.from({ length: 12 }, (_, i) => `step ${i}`)] }, noisePatterns('claude')), false);
  assert.deepEqual(noisePatterns('shell'), []);
});

test('explain: the history reads as sentences, with links and the last summary', async () => {
  const home = tmpHome(wf(`actors:\n  agent: { adapter: mock }\nstages:\n  - { id: a, title: Build, steps: [{ id: x, actor: agent, prompt: prompts/p.md, output: { report: schemas/report.json } }] }\n  - { id: b, title: Approve it, gate: [{ approval: { id: G1 } }] }\n`));
  const b = await boot(home);
  try {
    const it = b.e.create({ title: 'history', fields: { mock: { x: { outputs: { report: { summary: 'Opened https://github.com/acme/shop/pull/12 with the fix.' } } } } } });
    const d0 = await until(() => b.store.openDecisions(it.id).find((d) => d.kind === 'approval'), 10_000, 'the approval');
    const d = b.hub.describe(b.e.mustItem(it.id));
    assert.equal(d.summary, 'Opened https://github.com/acme/shop/pull/12 with the fix.');
    assert.deepEqual(d.links, [{ url: 'https://github.com/acme/shop/pull/12', label: 'Pull request #12' }]);
    assert.deepEqual(d.activity.map((a) => `${a.who}: ${a.text}`), ['tcb: Created', 'tcb: Started Build', 'x: finished', 'tcb: Started Approve it: Build ended with pass', 'tcb: Waits for your decision']);
    b.e.decide(d0.id, 'approve');
    await until(() => b.e.mustItem(it.id).status === 'done');
    assert.deepEqual(b.hub.describe(b.e.mustItem(it.id)).activity.slice(-2).map((a) => `${a.who}: ${a.text}`), ['you: chose approve on G1', 'tcb: Done']);
    // the home page gets the item at a glance
    const state = b.srv.state();
    assert.equal(state.finished[0].summary, d.summary);
    assert.equal(state.finished[0].links[0].label, 'Pull request #12');
    assert.equal(state.inbox.length, 0);
    // and what a person coming back would want to know, newest first
    assert.deepEqual(state.feed.map((a) => `${a.item} ${a.text}`), ['WI-1 Done']);
  } finally {
    await b.close();
  }
});

test('explain: an output says what it meant for the item', async () => {
  const b = await boot(tmpHome(wf(`actors:\n  agent: { adapter: mock }\nstages:\n  - { id: a, title: Build, steps: [{ id: x, actor: agent, prompt: prompts/p.md, output: { report: schemas/report.json } }] }\n  - { id: b, title: Approve it, gate: [{ approval: { id: G1 } }] }\n`)));
  try {
    const it = b.e.create({ title: 'meaning' });
    await until(() => b.store.openDecisions(it.id).some((d) => d.kind === 'approval'), 10_000, 'the approval');
    const d = b.hub.describe(b.e.mustItem(it.id));
    const run = d.steps.find((r) => r.step === 'x');
    assert.equal(run?.meaning, 'It finished, so the item went to Approve it.');
    assert.equal(run?.stage_title, 'Build');
    // the box names the agent whose work waits for approval
    assert.equal(d.attention?.who, 'x');
  } finally {
    await b.close();
  }
});

test('security: a flow without command modes keeps Claude Code own prompts', async () => {
  const b = await boot(tmpHome(wf(`actors:\n  agent: { adapter: mock, permissions: edit }\nstages:\n  - { id: a, gate: [{ approval: { id: G1 } }] }\n`)));
  try {
    const it = b.e.create({ title: 'no modes' });
    assert.equal(it.stage, 'a', 'no interview without modes or needs');
    const sid = b.hub.coordId(it.id);
    await until(() => b.store.session(sid));
    const row = { ...(b.store.session(sid) as NonNullable<ReturnType<typeof b.store.session>>), role: 'step' as const, flags: { permissions: 'edit' } };
    const check = (command: string) => b.hub.canEdit(row, { tool: 'Bash', command });
    // harmless commands still run without a prompt (ENG-20), including recording work on the branch
    assert.deepEqual(check('git status'), { allow: true, decision: 'allow' });
    assert.deepEqual(check('git add -A && git commit -m wip'), { allow: true, decision: 'allow' });
    // anything else goes to Claude Code's own prompt, as before command modes existed
    for (const c of ['npm install', 'mkdir -p build', 'touch x', 'cat a > b']) assert.deepEqual(check(c), { allow: true, decision: 'ask' }, c);
    // remote tools stay denied (SAF-3)
    assert.equal(check('curl https://example.com').allow, false);
  } finally {
    await b.close();
  }
});

test('security: push and fetch stay denied whatever the command mode', async () => {
  const b = await boot(tmpHome(wf(`${MODES.replace('default: approve', 'default: workspace').replace('modes:', 'ask: false\n  modes:')}actors:\n  agent: { adapter: mock, permissions: edit }\nstages:\n  - { id: a, gate: [{ approval: { id: G1 } }] }\n`)));
  try {
    const it = b.e.create({ title: 'free' });
    const sid = b.hub.coordId(it.id);
    await until(() => b.store.session(sid));
    const row = { ...(b.store.session(sid) as NonNullable<ReturnType<typeof b.store.session>>), role: 'step' as const, flags: { permissions: 'edit' } };
    const check = (command: string) => b.hub.canEdit(row, { tool: 'Bash', command });
    assert.equal(b.e.commandMode(b.e.mustItem(it.id)), 'workspace');
    assert.deepEqual(check('rm -rf build'), { allow: true, decision: 'allow' });
    const git = (sub: string) => `git ${sub}`;
    for (const c of [git('push origin main'), `git status && ${git('fetch')}`, git('pull'), git(['cl', 'one x'].join('')), 'gh pr list']) {
      const r = check(c);
      assert.equal(r.allow, false, c);
      assert.equal(r.decision, undefined, c);
    }
  } finally {
    await b.close();
  }
});

test('adapters: claude settings carry the command mode and turn auto mode off', async () => {
  const { buildLaunch } = await import('../src/adapters.ts');
  const { runOp } = await import('../src/engine/ops.ts');
  const b = await boot(tmpHome(wf(`${MODES.replace('modes:', 'ask: false\n  modes:')}actors:\n  agent: { adapter: mock, permissions: edit }\nstages:\n  - { id: a, gate: [{ approval: { id: G1 } }] }\n`)));
  try {
    const it = b.e.create({ title: 'launch' });
    const settings = (allowRules: string[]) => {
      const argv = buildLaunch({
        actor: { id: 'a', kind: 'agent', adapter: 'claude', permissions: 'edit', args: [], per_level: {}, env: {}, push: false, network: false, secrets: false, keep_env: [], sandbox: false },
        adapter: 'claude',
        level: 'a2',
        prompt: 'do it',
        home: '/h',
        cwd: '/h',
        env: { HOME: '/h' },
        disallowed: [],
        role: 'step',
        allowRules,
      }).argv;
      return JSON.parse(argv[argv.indexOf('--settings') + 1]) as { permissions: { allow: string[]; disableAutoMode: string } };
    };
    const approve = settings(b.e.allowRules(b.e.mustItem(it.id), false));
    assert.equal(approve.permissions.disableAutoMode, 'disable');
    assert.ok(approve.permissions.allow.includes('mcp__tcb'));
    assert.ok(approve.permissions.allow.includes('Bash(git status:*)'));
    assert.ok(approve.permissions.allow.includes('Bash(make demo:*)'), "the flow's own harmless commands");
    assert.ok(!approve.permissions.allow.includes('Bash'));
    await runOp(b.e, it.id, { action: 'command_mode', args: ['workspace'], reason: 'test' });
    assert.ok(settings(b.e.allowRules(b.e.mustItem(it.id), false)).permissions.allow.includes('Bash'));
    assert.ok(!settings(b.e.allowRules(b.e.mustItem(it.id), true)).permissions.allow.includes('Bash'), 'a read-only session never gets every command');
  } finally {
    await b.close();
  }
});

test('usage: a Claude conversation file is summed, each model message once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tcb-usage-'));
  const file = join(dir, 'c.jsonl');
  const msg = (id: string, out: number) => JSON.stringify({ type: 'assistant', message: { id, model: 'claude-x', usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: out } } });
  // Claude Code writes one line per content block, so a message appears more than once
  writeFileSync(file, [msg('m1', 50), msg('m1', 50), JSON.stringify({ type: 'user', message: { content: 'hi' } }), 'not json "usage"', msg('m2', 70)].join('\n'));
  assert.deepEqual(usageOfFile(file), { output: 120, input: 204, cached: 2000, turns: 2, model: 'claude-x' });
  assert.equal(usageOfFile(join(dir, 'missing.jsonl')), null);
});

test('engine: the interview is a form the person fills in', async () => {
  const b = await boot(tmpHome(ON_DEMAND(`${MODES}actors:\n  agent: { adapter: mock }\n  hold: { run: "sleep 30" }\nstages:\n  - id: build\n    title: Build\n    needs: { acceptance: what done looks like }\n    steps: [{ id: x, actor: hold }]\n`)));
  try {
    const it = b.e.create({ title: 'form' });
    assert.equal(it.stage, '@interview');
    const box = await until(() => {
      const a = b.hub.describe(b.e.mustItem(it.id)).attention;
      return a?.kind === 'interview' && a.fields.length ? a : undefined;
    }, 5000, 'the interview card');
    assert.equal(b.store.session(b.hub.coordId(it.id)), undefined, 'no coordinator is needed to ask');
    assert.deepEqual(box.fields.map((f) => [f.id, f.options.map((o) => o.id)]), [['acceptance', []], ['commands', ['approve', 'read_only', 'workspace']]]);
    const post = (fields: Record<string, string>) => fetch(`http://127.0.0.1:${b.srv.port}/api/items/${it.id}/interview`, { method: 'POST', headers: { authorization: `Bearer ${b.srv.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ fields }) });
    const bad = await post({ acceptance: 'orders export as CSV', commands: 'nope' });
    assert.equal(bad.status, 409);
    assert.match(((await bad.json()) as { error: string }).error, /nope/);
    assert.equal((await post({ acceptance: 'orders export as CSV', commands: 'workspace' })).status, 200);
    const ready = await until(() => {
      const cur = b.e.mustItem(it.id);
      return cur.stage === 'build' ? cur : undefined;
    }, 10_000, 'build after the form');
    assert.equal(ready.fields.acceptance, 'orders export as CSV');
    assert.equal(ready.commands.mode, 'workspace');
  } finally {
    await b.close();
  }
});

test('talk: a step that must talk with you holds the conversation in its terminal', async () => {
  const yaml = (talk: string) => wf(`actors:\n  agent: { adapter: mock }\n  writer: { adapter: mock, mock: mocks/w.yaml }\nstages:\n  - id: shape\n    steps: [{ id: shape, actor: writer, prompt: prompts/p.md, session: { context: fresh${talk} } }]\n`, {});
  const b = await boot(tmpHome(yaml(', talk: required'), { 'mocks/w.yaml': 'shape:\n  - say: which repository?\n  - sleep: 100000000\n' }));
  try {
    const it = b.e.create({ title: 'an idea' });
    const s = await until(() => b.store.sessions(it.id).find((x) => x.role === 'step' && b.e.sessions.get(x.id)), 8000, 'the writer');
    const why = () => sectionOf(b.e, b.e.mustItem(it.id));
    await until(() => why().reason === 'talk to shape: it wants to go through this with you', 4000, 'first talk');
    b.hub.personInput(s.id, 'the first one\r');
    // once it has stopped writing it is your turn again, and its time limit stands still
    await until(() => why().reason === 'talk to shape: it waits for your reply in its terminal', 12_000, 'your turn again');
    assert.equal(why().section, 'your_move');
    assert.equal(b.e.waitsOnPerson(it.id, s.id), true);
    const at = b.hub.describe(b.e.mustItem(it.id)).attention;
    assert.equal(at?.kind, 'talk');
    assert.equal(at?.session, s.id);
    const item = b.e.mustItem(it.id);
    const stage = b.e.flow(item.version_id).stages.shape;
    const prompt = (step: object) => (b.e as unknown as { agentPrompt(i: unknown, s: unknown, p: unknown): string }).agentPrompt(item, stage, step);
    assert.match(prompt(stage.steps[0]), /talks with you in this terminal/);
    assert.doesNotMatch(prompt(stage.steps[0]), /does not watch this terminal/);
    assert.match(prompt({ ...stage.steps[0], session: { context: 'fresh' } }), /does not watch this terminal/);
  } finally {
    await b.close();
  }
});
