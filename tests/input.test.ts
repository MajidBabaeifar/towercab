// AGT-14, UI-17, UI-20: only what the person typed is kept; what the terminal sent by itself (mouse,
// focus, answers to queries) is passed on and nothing else; an agent that talks with you is heard.

import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { claudeTranscript } from '../src/claude-trust.ts';
import { cleanTyped, newTyping, readTyped } from '../src/util/typed.ts';
import { boot, tmpHome, until, wf } from './helpers.ts';

const MOUSE = '\x1b[<35;1;6M\x1b[<35;3;6M\x1b[<0;3;6M\x1b[<0;3;6m\x1b[<64;3;6M';
const FOCUS = '\x1b[O\x1b[I';
const QUERY = '\x1b[?1;2c\x1b[12;40R\x1b]11;rgb:0000/0000/0000\x1b\\\x1bP>|xterm.js(6.0)\x1b\\';
/** a coordinator only when asked for, so none runs here */
const onDemand = (body: string) => wf(body).replace(', start: always', '');
const asks = { 'mocks/ask.yaml': '- ask: which table?\n- sleep: 600000\n' };

test('input: terminal reports in a line with real text leave only the text', async () => {
  const t = newTyping();
  assert.deepEqual(readTyped(t, `${FOCUS}${QUERY}${MOUSE}use the ${MOUSE}EU table${FOCUS}\r`), { lines: ['use the EU table'], typed: true });
  assert.deepEqual(readTyped(t, `${MOUSE}${FOCUS}${QUERY}`), { lines: [], typed: false }, 'reports alone are not typing');
  assert.equal(t.line, '');

  const b = await boot(tmpHome(onDemand(`actors:\n  agent: { adapter: mock }\n  asker: { adapter: mock, mock: mocks/ask.yaml }\nstages:\n  - { id: a, steps: [{ id: x, actor: asker, prompt: prompts/p.md }] }\n`), asks));
  try {
    const it = b.e.create({ title: 'reports' });
    const q = await until(() => b.store.openDecisions(it.id).find((d) => d.kind === 'question'), 10_000, 'the question');
    const sid = String(q.data.from);
    assert.equal(b.hub.personInput(sid, `${FOCUS}${QUERY}${MOUSE}`), true, 'reports still reach the agent');
    assert.equal(b.store.session(sid)?.last_input_at, null);
    assert.equal(b.e.sessions.get(sid)?.personInputAt, 0);
    // Escape interrupts the agent: that is the person at the terminal
    b.hub.personInput(sid, '\x1b');
    assert.ok(b.store.session(sid)?.last_input_at, 'Escape alone counts as input');
    assert.ok(b.e.sessions.get(sid)?.personInputAt);
    b.hub.personInput(sid, `${MOUSE}use the ${MOUSE}EU table${FOCUS}\r`);
    const told = b.store.events(it.id).filter((e) => e.type === 'relayed').map((e) => (e.data as { text: string }).text);
    assert.deepEqual(told, ['use the EU table']);
    assert.deepEqual(b.store.ownerPrompts(sid, 0), ['use the EU table']);
    assert.equal(b.store.decisions(it.id).find((d) => d.id === q.id)?.comment, 'use the EU table', "the question's answer");
    assert.ok(b.store.session(sid)?.last_input_at, 'typing counts as the person talking');
    // a menu answer in the terminal, one key and Enter, is kept as keys and is no message
    b.hub.personInput(sid, '2\r');
    const d = b.hub.describe(b.e.mustItem(it.id));
    assert.deepEqual(d.messages.filter((m) => m.from === 'you').map((m) => m.text), ['use the EU table']);
    assert.ok(b.store.events(it.id).some((e) => e.type === 'relayed' && (e.data as { keys: boolean; text: string }).keys && (e.data as { text: string }).text === '2'));
  } finally {
    await b.close();
  }
});

test('input: a one-key answer closes the question and is not shown as a message', async () => {
  const b = await boot(tmpHome(wf(`actors:\n  agent: { adapter: mock }\n  asker: { adapter: mock, mock: mocks/ask.yaml }\nstages:\n  - { id: a, steps: [{ id: x, actor: asker, prompt: prompts/p.md }] }\n`), asks));
  try {
    const it = b.e.create({ title: 'one key' });
    const q = await until(() => b.store.openDecisions(it.id).find((d) => d.kind === 'question'), 10_000, 'the question');
    // an agent's question answered with its option's number in the terminal
    b.hub.personInput(String(q.data.from), '1\r');
    assert.equal(b.store.openDecisions(it.id).some((d) => d.id === q.id), false, 'the question is closed');
    assert.equal(b.store.decisions(it.id).find((d) => d.id === q.id)?.comment, '1');
    const d = b.hub.describe(b.e.mustItem(it.id));
    assert.equal(d.messages.find((m) => m.kind === 'question')?.answer, '1', 'it shows as the answer to the question');
    assert.deepEqual(d.messages.filter((m) => m.kind === 'relayed'), [], 'not as a message');
    assert.deepEqual(d.activity.filter((a) => a.text.startsWith('told')), [], 'nor in the history');
    // the coordinator's own question, answered with one key in its terminal
    const coord = b.hub.coordId(it.id);
    await b.hub.tool(coord, 'tcb_ask', { question: 'ship it today? y or n' });
    await until(() => b.e.sessions.get(coord), 10_000, 'the coordinator');
    b.hub.personInput(coord, 'y\r');
    assert.equal(b.e.mustItem(it.id).ask, null, "the coordinator's ask is settled");
  } finally {
    await b.close();
  }
});

test('input: a one-character reply sent from the page is shown', async () => {
  const b = await boot(tmpHome(onDemand(`actors:\n  agent: { adapter: mock }\n  asker: { adapter: mock, mock: mocks/ask.yaml }\nstages:\n  - { id: a, steps: [{ id: x, actor: asker, prompt: prompts/p.md }] }\n`), asks));
  try {
    const it = b.e.create({ title: 'short reply' });
    const q = await until(() => b.store.openDecisions(it.id).find((d) => d.kind === 'question'), 10_000, 'the question');
    const sid = String(q.data.from);
    const shown = () => {
      const d = b.hub.describe(b.e.mustItem(it.id));
      return [d.messages.filter((m) => m.kind === 'relayed').map((m) => m.text), d.activity.filter((a) => a.text === 'told x').map((a) => a.detail)];
    };
    // the card and `tcb answer` go through answer(), the field under the conversation through tell()
    b.hub.answer(b.e.mustItem(it.id), '2');
    assert.deepEqual(shown(), [['2'], ['2']]);
    b.hub.tell(sid, 'y');
    assert.deepEqual(shown(), [['2', 'y'], ['2', 'y']]);
    // the same key pressed in the terminal is a menu pick
    b.hub.personInput(sid, '2\r');
    assert.deepEqual(shown(), [['2', 'y'], ['2', 'y']]);
  } finally {
    await b.close();
  }
});

test('input: a report split over two inputs is still a report', async () => {
  const t = newTyping();
  for (const [a, rest] of [
    ['\x1b', '[<35;1;6M'],
    ['\x1b[<35;1', ';6M'],
    ['\x1b[?1;2', 'c'],
    ['\x1b]11;rgb:00', '00/0000/0000\x07'],
    ['\x1b[M', ' !!'],
  ]) {
    assert.deepEqual(readTyped(t, `ok${a}`), { lines: [], typed: true });
    assert.deepEqual(readTyped(t, `${rest}\r`), { lines: ['ok'], typed: true }, JSON.stringify(a + rest));
  }
  assert.equal(readTyped(t, '\x1b[<35;').typed, false);
  assert.equal(readTyped(t, '1;6M').typed, false, 'the second half alone is no typing either');

  const b = await boot(tmpHome(onDemand(`actors:\n  agent: { adapter: mock }\n  asker: { adapter: mock, mock: mocks/ask.yaml }\nstages:\n  - { id: a, steps: [{ id: x, actor: asker, prompt: prompts/p.md }] }\n`), asks));
  try {
    const it = b.e.create({ title: 'split' });
    const q = await until(() => b.store.openDecisions(it.id).find((d) => d.kind === 'question'), 10_000, 'the question');
    const sid = String(q.data.from);
    b.hub.personInput(sid, 'yes\x1b[<35;4');
    b.hub.personInput(sid, '0;48M go ahead\r');
    assert.deepEqual(b.store.ownerPrompts(sid, 0), ['yes go ahead']);
  } finally {
    await b.close();
  }
});

test('input: keys, paste and backspace leave the words', () => {
  const t = newTyping();
  // arrows, Home, Delete, F5, Shift+Tab, application-mode arrows, Ctrl+A, Alt+b
  assert.deepEqual(readTyped(t, 'go\x1b[A\x1b[1;5C\x1b[H\x1b[3~\x1b[15~\x1b[Z\x1bOB\x01\x1bb ahead\r'), { lines: ['go ahead'], typed: true });
  assert.deepEqual(readTyped(t, 'tpyo\x7f\x7f\x7fypo\r'), { lines: ['typo'], typed: true });
  assert.deepEqual(readTyped(t, 'x\b\x7f\x7fy\r'), { lines: ['y'], typed: true }, 'Backspace on an empty line does nothing');
  assert.deepEqual(readTyped(t, 'see: \x1b[200~first line\r\nsecond\tline\x1b[201~\r'), { lines: ['see: first line\nsecond\tline'], typed: true });
  assert.deepEqual(readTyped(t, '\x1b[200~\x1b[201~'), { lines: [], typed: true }, 'an empty paste is typing all the same');
  // Escape pressed alone at the end of one input, then a key
  for (const text of ['hi', 'OK go', 'Please', 'b']) {
    assert.deepEqual(readTyped(t, '\x1b'), { lines: [], typed: true }, 'Escape is a key the person pressed');
    assert.deepEqual(readTyped(t, `${text}\r`), { lines: [text], typed: true });
  }
  readTyped(t, '\x1b');
  assert.equal(readTyped(t, '\x1b').typed, true, 'Escape twice');
  assert.deepEqual(readTyped(t, 'OK\r'), { lines: ['OK'], typed: true });
  // Alt+] or Alt+P alone is a key, not the start of an answer that would swallow what follows
  assert.deepEqual(readTyped(t, '\x1b]'), { lines: [], typed: true });
  assert.deepEqual(readTyped(t, 'still here\r'), { lines: ['still here'], typed: true });
});

test('input: a stored entry full of terminal reports reads clean', async () => {
  assert.equal(cleanTyped(`${FOCUS}${QUERY}${MOUSE}yes only towercab`), 'yes only towercab');
  assert.equal(cleanTyped(`${MOUSE}\x1b[O\x1b[O\x1b`), '', 'a lone Escape at the end is dropped');
  assert.equal(cleanTyped('two\nlines\tkept'), 'two\nlines\tkept');
  const b = await boot(tmpHome(onDemand(`actors:\n  agent: { adapter: mock }\n  asker: { adapter: mock, mock: mocks/ask.yaml }\nstages:\n  - { id: a, steps: [{ id: x, actor: asker, prompt: prompts/p.md }] }\n`), asks));
  try {
    const it = b.e.create({ title: 'stored' });
    const q = await until(() => b.store.openDecisions(it.id).find((d) => d.kind === 'question'), 10_000, 'the question');
    const sid = String(q.data.from);
    // what an earlier tcb stored, as it was: written straight to the store
    const told = (text: string) => b.e.event(it.id, 'relayed', { from: 'you', to: 'x', session: sid, text, keys: false });
    told(`${FOCUS}${QUERY}${MOUSE.repeat(200)}yes`);
    told(MOUSE.repeat(50));
    told('ok');
    told('a');
    told(`${MOUSE}go\x1b[<35;2;29M ahead${FOCUS}\x1b`);
    b.e.event(it.id, 'ask_answered', { text: `${MOUSE}${FOCUS}` });
    b.store.closeDecision(q.id, 'answered', `${MOUSE}the EU one`, b.e.now());
    b.e.event(it.id, 'decided', { decision: q.id, kind: 'question', choice: 'answered', comment: `${MOUSE}the EU one`, ref: 'x' });
    const d = b.hub.describe(b.e.mustItem(it.id));
    assert.deepEqual(d.messages.filter((m) => m.kind === 'relayed').map((m) => m.text), ['yes', 'ok', 'go ahead']);
    assert.equal(d.messages.find((m) => m.kind === 'question')?.answer, 'the EU one');
    const history = d.activity.filter((a) => a.who === 'you').map((a) => [a.text, a.detail]);
    assert.deepEqual(history, [
      ['told x', 'yes'],
      ['told x', 'ok'],
      ['told x', 'go ahead'],
      ['answered a question', 'the EU one'],
    ]);
    assert.ok(!JSON.stringify(d.messages).includes('\\u001b') && !JSON.stringify(d.activity).includes('\\u001b'), 'no terminal codes are shown');
    // the database is not rewritten
    assert.ok(b.store.events(it.id).some((e) => e.type === 'relayed' && (e.data as { text: string }).text.startsWith('\x1b[O')));
  } finally {
    await b.close();
  }
});

test('input: moving the mouse over a finished agent does not hold it', async () => {
  const home = tmpHome(onDemand(`actors:\n  agent: { adapter: mock }\n  slow: { adapter: mock, mock: mocks/slow.yaml }\nstages:\n  - { id: a, steps: [{ id: x, actor: slow, prompt: prompts/p.md }] }\n`), { 'mocks/slow.yaml': '- sleep: 1500\n- submit: {}\n' });
  const b = await boot(home, { scale: 1 });
  try {
    const run = async (title: string, input: string) => {
      const it = b.e.create({ title });
      const s = await until(() => b.store.sessions(it.id).find((x) => x.role === 'step' && b.e.sessions.get(x.id)), 10_000, 'the agent');
      b.hub.personInput(s.id, input);
      return { it, s };
    };
    const moved = await run('mouse', `${MOUSE}${FOCUS}${MOUSE}`);
    assert.equal(b.e.sessions.get(moved.s.id)?.personInputAt, 0);
    assert.equal(b.e.sessions.get(moved.s.id)?.lastInputAt, 0, 'nor does it count as input for going idle');
    await until(() => b.store.events(moved.it.id).some((e) => e.type === 'step_done'), 10_000, 'the agent to finish');
    assert.equal(b.store.decisions(moved.it.id).filter((d) => d.kind === 'held').length, 0, 'not held');
    assert.equal(b.store.session(moved.s.id)?.last_input_at, null);
    // real typing still holds it
    const typed = await run('typing', 'wait, one more');
    await until(() => b.store.openDecisions(typed.it.id).find((d) => d.kind === 'held'), 10_000, 'the agent to be held');
    assert.equal(b.hub.lineBuf.get(typed.s.id)?.line, 'wait, one more');
  } finally {
    await b.close();
  }
});

test('talk: what an agent that talks with you said is part of the conversation', async () => {
  const cfg = mkdtempSync(join(tmpdir(), 'tcb-claude-cfg-'));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  const b = await boot(tmpHome(onDemand(`actors:\n  agent: { adapter: mock }\n  hold: { run: "sleep 30" }\nstages:\n  - { id: a, steps: [{ id: x, actor: hold }] }\n`)));
  try {
    const it = b.e.create({ title: 'brainstorm' });
    const cwd = mkdtempSync(join(tmpdir(), 'tcb-talk-ws-'));
    const file = claudeTranscript(cwd, 'conv-1');
    mkdirSync(dirname(file), { recursive: true });
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const line = (o: object) => `${JSON.stringify(o)}\n`;
    const said = (id: string, content: object[], ms: number, more: object = {}) => line({ type: 'assistant', timestamp: at(ms), message: { id, model: 'claude-x', role: 'assistant', content }, ...more });
    writeFileSync(
      file,
      [
        line({ type: 'user', timestamp: at(-5000), message: { role: 'user', content: 'You shape an intent with the person. tcb wrote this prompt.' } }),
        said('m1', [{ type: 'thinking', thinking: 'they probably mean towercab' }], -4000),
        said('m1', [{ type: 'text', text: 'Which repository should this go to?' }], -4000),
        said('m2', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }], -3000),
        line({ type: 'user', timestamp: at(-2900), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'README.md' }] } }),
        said('m3', [{ type: 'text', text: 'notes of a sub-agent' }], -2800, { isSidechain: true }),
        said('m4', [{ type: 'text', text: 'API Error' }], -2700, { message: { id: 'm4', model: '<synthetic>', content: [{ type: 'text', text: 'API Error' }] } }),
      ].join(''),
    );
    const sid = 'talker';
    b.e.spawnSession({ id: sid, item_id: it.id, role: 'step', name: 'shape', step_run: null, actor: null, adapter: 'claude', state: 'running', agent_session: 'conv-1', interactive: 1, flags: { talk: 'required' } }, ['sh', '-c', 'sleep 30'], cwd, {});
    b.hub.personInput(sid, `${MOUSE}towercab\r`);
    await new Promise((r) => setTimeout(r, 30));
    appendFileSync(file, said('m5', [{ type: 'text', text: 'Shall I write it up as an intent?' }], 0));
    await new Promise((r) => setTimeout(r, 30));
    b.hub.personInput(sid, 'ok\r');
    const conversation = () =>
      b.hub
        .describe(b.e.mustItem(it.id))
        .messages.filter((m) => m.session === sid)
        .map((m) => `${m.from}: ${m.text}`);
    const expected = ['shape: Which repository should this go to?', 'you: towercab', 'shape: Shall I write it up as an intent?', 'you: ok'];
    assert.deepEqual(conversation(), expected);
    const history = b.hub.describe(b.e.mustItem(it.id)).activity.filter((a) => a.said);
    assert.deepEqual(history.map((a) => [a.who, a.text, a.detail]), [
      ['shape', 'said', 'Which repository should this go to?'],
      ['shape', 'said', 'Shall I write it up as an intent?'],
    ]);
    // kept when the session ends: the file can disappear
    await b.e.sessions.stop(sid, 500);
    await until(() => (b.store.session(sid)?.flags.said as unknown[] | undefined)?.length, 5000, 'what it said to be kept');
    rmSync(file);
    assert.deepEqual(conversation(), expected);
  } finally {
    await b.close();
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
  }
});
