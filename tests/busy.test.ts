// AGT-16, UI-57: an agent that waits for its command, and one that has really gone quiet.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { claudeTranscript } from '../src/claude-trust.ts';
import { sectionOf } from '../src/engine/ops.ts';
import { commandsOf, processTable, psTable, type ReadTable, type Table } from '../src/processes.ts';
import { boot, type Booted, FakeClock, tmpHome, until, wf } from './helpers.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;

interface P {
  pid: number;
  ppid: number;
  group: number;
  /** minutes ago */
  age: number;
  args?: string[];
  ended?: boolean;
  output?: number | null;
  terminal?: boolean;
}

const table = (now: number, ps: P[]): Table => {
  const by = new Map(ps.map((p) => [p.pid, p]));
  return {
    tasks: new Map(ps.map((p) => [p.pid, { pid: p.pid, ppid: p.ppid, sid: p.group, group: p.group, started: now - p.age * MIN, ended: !!p.ended }])),
    args: (pid) => by.get(pid)?.args ?? ['x'],
    output: (pid) => ({ output: by.get(pid)?.output ?? null, terminal: !!by.get(pid)?.terminal }),
  };
};

/** One item whose agent `build` runs in a terminal of its own; what runs below it is made up. */
async function quiet(o: { script?: string; read?: (root: number, now: number) => P[] } = {}) {
  const clock = new FakeClock(Date.now());
  const seen = { reads: 0, ps: o.read ?? (() => []) };
  let b: Booted | undefined;
  const readTable: ReadTable = () => {
    seen.reads++;
    const root = [...(b as Booted).e.sessions.live.values()][0].pid;
    return table(clock.t, [{ pid: root, ppid: 1, group: root, age: 600 }, ...seen.ps(root, clock.t)]);
  };
  const home = tmpHome(
    wf(`actors:\n  agent: { adapter: shell, command: [sh, -c, ${JSON.stringify(o.script ?? 'echo started; sleep 60')}] }\nadapters: { shell: { prompt_patterns: ["Do you want to proceed"] } }\ncoordinator: { actor: agent, prompt: prompts/p.md, start: on_demand }\nstages:\n  - { id: a, steps: [{ id: build, actor: agent, prompt: prompts/p.md, timeout: P9D }] }\n`, { coordinator: false }),
  );
  b = await boot(home, { mock: false, clock, engine: { readTable } });
  const it = b.e.create({ title: 'measure it' });
  const live = await until(() => b.e.sessions.get(b.store.activeStepRuns(it.id)[0]?.session_id ?? ''), 10_000, 'the agent');
  await until(() => live.screen().some((l) => l.trim()), 10_000, 'its first words');
  return { b, clock, seen, it, live, sec: () => sectionOf(b.e, b.e.mustItem(it.id)) };
}

test('busy: an agent with a command still running counts as working and says since when', async () => {
  const q = await quiet({ read: (root) => [{ pid: 900_001, ppid: root, group: 900_001, age: 20 }] });
  try {
    assert.deepEqual(q.sec(), { section: 'agent_working', reason: 'build running' });
    // the hub looks once a second, by the clock of the test
    await until(() => {
      q.clock.t += 200;
      return q.b.hub.reasons.has(q.it.id);
    }, 5000, 'the hub to look once');
    let told = 0;
    q.b.e.on('changed', () => told++);
    q.clock.t += 11 * MIN;
    assert.deepEqual(q.sec(), { section: 'agent_working', reason: 'build waits for a command it started 20 min ago' });
    assert.equal(q.b.hub.describe(q.b.e.mustItem(q.it.id)).attention, null);
    await until(() => told, 5000, 'the page to be told');
    // the command ended and the agent still says nothing
    q.seen.ps = () => [{ pid: 900_001, ppid: q.live.pid, group: 900_001, age: 31, ended: true }];
    q.clock.t += 11_000;
    assert.deepEqual(q.sec(), { section: 'your_move', reason: 'build has gone quiet' });
  } finally {
    await q.b.close();
  }
});

test('busy: a command silent for two hours counts as quiet, one that writes does not', async () => {
  const cmd = (more: Partial<P>) => (root: number) => [{ pid: 900_001, ppid: root, group: 900_001, age: 180, ...more }];
  const q = await quiet({ read: cmd({}) });
  const next = (read: typeof q.seen.ps) => {
    q.seen.ps = read;
    q.clock.t += 11_000;
    return q.sec();
  };
  try {
    q.clock.t += 11 * MIN;
    assert.deepEqual(q.sec(), { section: 'your_move', reason: 'build has gone quiet: a command it started 3 h ago writes nothing' });
    const card = q.b.hub.describe(q.b.e.mustItem(q.it.id)).attention;
    assert.deepEqual([card?.kind, card?.what, card?.why, card?.reply], ['idle', 'build has gone quiet', 'A command it started 3 h ago writes nothing.', true]);
    const working = { section: 'agent_working', reason: 'build waits for a command it started 3 h ago' };
    assert.deepEqual(next(cmd({ output: q.clock.t - HOUR })), working);
    assert.equal(next(cmd({ output: q.clock.t - 2.5 * HOUR })).section, 'your_move');
    // it writes to the agent's own terminal, which last did 11 minutes ago
    assert.deepEqual(next(cmd({ terminal: true })), working);
    assert.equal(next(cmd({ age: 119 })).section, 'agent_working');
    // output of a process further down counts for the command; the hanging one hides no newer one
    assert.deepEqual(next((r) => [...cmd({})(r), { pid: 900_002, ppid: 900_001, group: 900_001, age: 170, output: q.clock.t }]), working);
    assert.equal(next((r) => [...cmd({})(r), { pid: 900_003, ppid: r, group: 900_003, age: 5 }]).reason, 'build waits for a command it started 5 min ago');
  } finally {
    await q.b.close();
  }
});

test('busy: helpers and the sandbox are no commands', () => {
  const now = Date.now();
  const beside: P[] = [
    { pid: 20, ppid: 10, group: 20, age: 60, args: ['bwrap', '--', 'claude'] },
    { pid: 21, ppid: 20, group: 20, age: 60, args: ['bwrap', '--', 'claude'] },
    { pid: 22, ppid: 21, group: 20, age: 60, args: ['claude'] },
    { pid: 23, ppid: 22, group: 20, age: 60, args: ['node', '/x/src/cli/mcp.mjs'] },
    { pid: 24, ppid: 22, group: 20, age: 59.9, args: ['some-mcp-server'] },
    { pid: 25, ppid: 22, group: 25, age: 30, args: ['node', '/x/src/cli/mcp.mjs'] },
    // of someone else
    { pid: 40, ppid: 1, group: 40, age: 5 },
  ];
  const ages = (ps: P[], own: boolean) => commandsOf(table(now, [...beside, ...ps]), 20, own).map((c) => Math.round((now - c.started) / MIN));
  assert.deepEqual(ages([], true), []);
  assert.deepEqual(ages([], false), []);
  // a command with a child is one; so is one whose shell ended, which the sandbox takes over
  const commands: P[] = [
    { pid: 30, ppid: 22, group: 30, age: 20 },
    { pid: 31, ppid: 30, group: 30, age: 19 },
    { pid: 32, ppid: 21, group: 33, age: 7 },
  ];
  assert.deepEqual(ages(commands, true), [20, 7]);
  // a server Claude Code connects to again later shares its group; another agent may run commands that way
  const later: P[] = [{ pid: 35, ppid: 22, group: 20, age: 12 }];
  assert.deepEqual(ages(later, true), []);
  assert.deepEqual(ages(later, false), [12]);
  assert.deepEqual(commandsOf(table(now, beside), 99, true), []);
});

test('busy: processes are read only for an agent past its limit, and once for all', async () => {
  const q = await quiet();
  try {
    q.b.hub.stop();
    q.sec();
    q.clock.t += 9 * MIN;
    q.sec();
    assert.equal(q.seen.reads, 0);
    q.clock.t += 2 * MIN;
    for (let i = 0; i < 20; i++) q.sec();
    assert.equal(q.seen.reads, 1);
    q.clock.t += 9000;
    q.sec();
    assert.equal(q.seen.reads, 1);
    q.clock.t += 1000;
    q.sec();
    assert.equal(q.seen.reads, 2);
  } finally {
    await q.b.close();
  }
});

test('busy: where processes cannot be read, a quiet agent needs you', async () => {
  const q = await quiet({
    read: () => {
      throw new Error('no');
    },
  });
  try {
    q.clock.t += 11 * MIN;
    assert.deepEqual(q.sec(), { section: 'your_move', reason: 'build has gone quiet' });
    const card = q.b.hub.describe(q.b.e.mustItem(q.it.id)).attention;
    assert.deepEqual([card?.said, card?.why], [null, 'It is running but has not written anything for a while.']);
  } finally {
    await q.b.close();
  }
});

test('busy: a prompt needs you whatever runs', async () => {
  const q = await quiet({ script: 'echo "Do you want to proceed?"; sleep 60', read: (root) => [{ pid: 900_001, ppid: root, group: 900_001, age: 20 }] });
  try {
    q.clock.t += 11 * MIN;
    assert.equal(q.sec().section, 'your_move');
    assert.match(q.sec().reason, /^build waits for a permission/);
    assert.equal(q.seen.reads, 0);
  } finally {
    await q.b.close();
  }
});

test('busy: a real command is found, and is gone once it ends', async () => {
  // an "agent" that starts one command in a group of its own and one helper in its own group
  const js = `const {spawn}=require('child_process');spawn('sleep',['30'],{stdio:'ignore'});const c=spawn('sleep',['30'],{detached:true,stdio:'ignore'});process.on('SIGUSR2',()=>c.kill());console.log(c.pid);setInterval(()=>{},1000)`;
  const agent = spawn(process.execPath, ['-e', js], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await new Promise((r) => agent.stdout.once('data', r));
    const found = () => commandsOf(processTable()(), agent.pid as number, true);
    const [c, ...more] = found();
    assert.equal(more.length, 0);
    assert.ok(Math.abs(Date.now() - c.started) < 20_000, `started ${Date.now() - c.started} ms ago`);
    agent.kill('SIGUSR2');
    await until(() => !found().length, 5000, 'the command to be gone');
  } finally {
    process.kill(-(agent.pid as number), 'SIGKILL');
  }
});

test('busy: ps stands in where there is no /proc', () => {
  const read = psTable(
    () => `    1     0     1 Ss   10-00:00:00 /sbin/launchd
   20    10    20 Ss+     01:00:00 claude
   21    20    20 S+      01:00:00 /n/bin/node /x/src/cli/mcp.mjs
   22    20    22 Ss         20:30 /bin/zsh -c npm test
   23    20    23 Z          10:00 (sleep)
`,
  );
  const [c, ...more] = commandsOf(read(), 20, true);
  assert.equal(more.length, 0);
  assert.ok(Math.abs(Date.now() - c.started - 20.5 * MIN) < 5000);
  assert.deepEqual([c.output, c.terminal], [null, false]);
});

test('busy: the card of a quiet agent shows the last thing it said', async () => {
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'tcb-claude-cfg-'));
  const q = await quiet();
  try {
    const cwd = mkdtempSync(join(tmpdir(), 'tcb-quiet-ws-'));
    const file = claudeTranscript(cwd, 'conv-1');
    mkdirSync(dirname(file), { recursive: true });
    const last = 'The code is done.\n\nShould the export hold **all** columns, or only the visible ones?';
    const say = (id: string, content: object[]) => `${JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id, model: 'claude-x', content } })}\n`;
    writeFileSync(file, say('m1', [{ type: 'text', text: 'I read the code.' }]) + say('m2', [{ type: 'text', text: last }]) + say('m3', [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }]));
    const s = q.b.store.session(q.live.id);
    q.b.store.patchSession(q.live.id, { adapter: 'claude', agent_session: 'conv-1', flags: { ...s?.flags, cwd } });
    q.clock.t += 11 * MIN;
    const card = q.b.hub.describe(q.b.e.mustItem(q.it.id)).attention;
    assert.deepEqual([card?.kind, card?.what, card?.why, card?.said, card?.session, card?.reply], ['idle', 'build has gone quiet', null, last, q.live.id, true]);
  } finally {
    await q.b.close();
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
  }
});
