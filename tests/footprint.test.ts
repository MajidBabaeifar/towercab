// MET-49..MET-52, UI-36: what Towercab itself uses. Every process here is made up; nothing asserts what
// this computer really uses.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Meter, one } from '../src/engine/meter.ts';
import { averages, axisTicks, formatSelf, type SelfOptions, type SelfReport, selfReport } from '../src/footprint.ts';
import { type Group, isHelper, processReader, procReader, psReader, type Snapshot } from '../src/processes.ts';
import { Store } from '../src/store.ts';
import { boot, madeUpProcesses, tmpHome, wf } from './helpers.ts';
import { pretendLive, seeded } from './seed.ts';

const MB = 1024 * 1024;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** a Wednesday, 14:00 local time */
const NOW = new Date(2027, 0, 13, 14, 0).getTime();

// ------------------------------------------------------------ reading processes (MET-49)

interface Fake {
  pid: number;
  ppid: number;
  sid?: number;
  /** hundredths of a second: its own time, and that of children it collected */
  own: number;
  children?: number;
  args: string[];
  pss?: number;
  rss?: number;
}

/** A folder like /proc with these processes; memory in kB. */
function fakeProc(ps: Fake[]): string {
  const root = mkdtempSync(join(tmpdir(), 'tcb-proc-'));
  for (const p of ps) {
    const dir = join(root, String(p.pid));
    mkdirSync(dir);
    // the name may hold spaces and brackets
    writeFileSync(join(dir, 'stat'), `${p.pid} (a) (b c) S ${p.ppid} ${p.pid} ${p.sid ?? 1} 0 -1 0 0 0 0 0 ${p.own - 1} 1 ${p.children ?? 0} 0 20 0 1 0 77${p.pid} 0 0\n`);
    writeFileSync(join(dir, 'cmdline'), `${p.args.join('\0')}\0`);
    if (p.pss != null) writeFileSync(join(dir, 'smaps_rollup'), `00-ff ---p 0 00:00 0 [rollup]\nRss:  ${p.pss * 3} kB\nPss:       ${p.pss} kB\nPss_Dirty: 1 kB\n`);
    if (p.rss != null) writeFileSync(join(dir, 'status'), `Name:\ta\nVmRSS:\t   ${p.rss} kB\n`);
  }
  writeFileSync(join(root, 'uptime'), '1 1');
  return root;
}

const MACHINE: Fake[] = [
  { pid: 1, ppid: 0, own: 900, args: ['init'], pss: 9000 },
  { pid: 10, ppid: 1, own: 500, children: 4000, args: ['node', 'src/cli/tcb.ts', 'serve'], pss: 90_000 },
  // an agent in its sandbox, with its helper, a command, and one that left the tree but not the terminal
  { pid: 20, ppid: 10, sid: 20, own: 2, args: ['bwrap', '--', 'claude'], pss: 100 },
  { pid: 21, ppid: 20, sid: 20, own: 300, children: 700, args: ['claude', '-p', 'run src/cli/mcp.mjs'], pss: 300_000 },
  { pid: 22, ppid: 21, sid: 20, own: 10, args: ['/usr/bin/node', '--disable-warning=ExperimentalWarning', '/x/src/cli/mcp.mjs'], pss: 20_000 },
  { pid: 23, ppid: 21, sid: 23, own: 50, args: ['npm', 'test'], pss: 1000 },
  { pid: 24, ppid: 1, sid: 20, own: 5, args: ['watcher'], pss: 900 },
  // a script of the flow, and something else of the person's
  { pid: 30, ppid: 10, sid: 30, own: 8000, args: ['sh', '-c', 'check'], pss: 5000 },
  { pid: 40, ppid: 1, sid: 40, own: 8000, args: ['node', '/x/src/cli/mcp.mjs'], pss: 5000 },
];

const cpuOf = (g?: Group) => g?.procs.reduce((n, p) => n + p.cpu, 0);

test('footprint: /proc is read into server, helpers and agents, with shared memory once', async () => {
  const s = await procReader(fakeProc(MACHINE))(10, new Map([['wi7-build-1', 20]]));
  // what the server's children used is not the server's
  assert.deepEqual([cpuOf(s.server), s.server.mem], [5000, 90_000 * 1024]);
  assert.deepEqual([cpuOf(s.helpers), s.helpers.mem], [100, 20_000 * 1024]);
  assert.deepEqual([...s.agents.keys()], ['wi7-build-1']);
  const a = s.agents.get('wi7-build-1');
  assert.equal(a?.procs.length, 4);
  assert.deepEqual([cpuOf(a), a?.mem], [(2 + 300 + 700 + 50 + 5) * 10, 302_000 * 1024]);
  assert.equal(s.memory, 'shared');

  const alone = await procReader(fakeProc(MACHINE))(10, new Map());
  assert.deepEqual([alone.server.mem, alone.helpers.procs.length, alone.agents.size], [90_000 * 1024, 0, 0]);
  await assert.rejects(procReader(fakeProc(MACHINE))(99, new Map()), /99\/stat cannot be read/);

  assert.ok(isHelper(['/n/bin/node', '/x/src/cli/tcb.ts', 'mcp']));
  assert.ok(isHelper(['/x/bin/tcb', 'mcp']));
  assert.ok(!isHelper(['/n/bin/node', '/x/src/cli/tcb.ts', 'serve']));
  assert.ok(!isHelper(['vim', '/x/src/cli/mcp.mjs']));
});

test('footprint: without Pss the whole memory counts and the reading says so', async () => {
  const s = await procReader(fakeProc([
    { ...MACHINE[1] },
    { pid: 20, ppid: 10, own: 5, args: ['claude'], rss: 400 },
    // it ended while it was read: no memory file is left
    { pid: 21, ppid: 20, own: 5, args: ['gone'] },
  ]))(10, new Map([['a', 20]]));
  assert.equal(s.agents.get('a')?.mem, 400 * 1024);
  assert.equal(s.agents.get('a')?.procs.length, 1);
  assert.equal(s.memory, 'whole');
});

test('footprint: ps stands in where there is no /proc', async () => {
  let calls = 0;
  const read = psReader(async () => {
    calls++;
    return `    1     0   1000   10:00.00 /sbin/launchd
   10     1  90000    1:02.50 node src/cli/tcb.ts serve
   20    10 400000 1-02:00:01 claude
   21    20  50000    0:00.25 /n/bin/node --disable-warning=ExperimentalWarning /x/src/cli/mcp.mjs
`;
  });
  const s = await read(10, new Map([['a', 20]]));
  assert.deepEqual([cpuOf(s.server), s.server.mem], [62_500, 90_000 * 1024]);
  assert.deepEqual([cpuOf(s.helpers), s.helpers.mem], [250, 50_000 * 1024]);
  assert.deepEqual([cpuOf(s.agents.get('a')), s.agents.get('a')?.mem], [(26 * 3600 + 1) * 1000, 400_000 * 1024]);
  assert.deepEqual([calls, s.ended, s.memory], [1, false, 'whole']);
  await assert.rejects(psReader(async () => '')(10, new Map()), /does not list the server/);
  if (process.platform === 'win32') await assert.rejects(processReader()(1, new Map()), /Windows/);
});

// ------------------------------------------------------------ taking readings

const group = (mem: number, ...procs: [string, number][]): Group => ({ mem: mem * MB, procs: procs.map(([key, cpu]) => ({ key, cpu })) });

/** A meter over a store with one agent that runs, fed one made-up reading after another. */
function metered() {
  const s = seeded(0);
  pretendLive(s.e, 'wi4-build-1');
  const live = s.e.sessions.live.get('wi4-build-1');
  assert.ok(live);
  live.pid = 20;
  let next: Snapshot | Error;
  let mono = 0;
  const m = new Meter(s.e, async () => {
    if (next instanceof Error) throw next;
    return next;
  }, () => mono);
  const take = async (snap: Partial<Snapshot> | Error, seconds = 60, asleep = 0) => {
    next = snap instanceof Error ? snap : { server: group(90, ['s', 0]), helpers: group(0), agents: new Map(), ended: true, memory: 'shared', ...snap };
    mono += seconds * 1000;
    s.clock.t += (seconds + asleep) * 1000;
    await m.take();
  };
  const last = (part: string) => s.store.readings(part, 0).at(-1);
  return { ...s, m, live, take, last };
}

test('footprint: CPU is the time since the reading before, with commands that ended', async () => {
  const t = metered();
  try {
    assert.deepEqual([...t.m.agents()], [['wi4-build-1', 20]]);
    const agent = (g: Group) => new Map([['wi4-build-1', g]]);
    await t.take({ server: group(90, ['s', 5000]), helpers: group(20, ['h', 100]), agents: agent(group(300, ['a', 1000], ['npm', 7000])) });
    assert.equal(t.last('own')?.cpu_avg, null, 'no share of a core from one reading');
    assert.equal(t.last('own')?.mem_avg, 110 * MB);

    // npm ended: its parent collected its 9 s, of which 2 s are new; the agent itself used 1 s
    await t.take({ server: group(90, ['s', 5600]), helpers: group(20, ['h', 160]), agents: agent(group(310, ['a', 11_000])) });
    assert.equal(t.last('server')?.cpu_avg, 0.01);
    assert.equal(t.last('helpers')?.cpu_avg, 0.001);
    assert.equal(t.last('own')?.cpu_avg, 0.011);
    assert.equal(t.last('agent:wi4-build-1')?.cpu_avg, 0.05);
    assert.equal(t.last('agents')?.mem_avg, 310 * MB);

    // a night asleep between two readings is not time the processes had
    await t.take({ server: group(90, ['s', 6200]), agents: agent(group(310, ['a', 14_000])) }, 60, 8 * 3600);
    assert.equal(t.last('server')?.cpu_avg, 0.01);
    assert.equal(t.store.readings('helpers', 0).length, 2, 'no helper ran, so nothing was read of one');

    // with ps, what an ended process used is gone: only those still there compare
    await t.take({ server: group(90, ['s', 6200]), agents: agent(group(310, ['a', 14_000], ['b', 60_000])), ended: false });
    await t.take({ server: group(90, ['s', 6200]), agents: agent(group(310, ['a', 20_000])), ended: false });
    assert.equal(t.last('agents')?.cpu_avg, 0.1);
    assert.equal(t.last('server')?.cpu_avg, 0);

    // started again, it is a new process: all its time is new
    t.live.pid = 21;
    await t.take({ server: group(90, ['s', 6200]), agents: agent(group(310, ['c', 3000])) });
    assert.equal(t.last('agents')?.cpu_avg, 0.05);
  } finally {
    t.close();
  }
});

test('footprint: a failed reading leaves a gap and disturbs nothing', async () => {
  const t = metered();
  const said: unknown[] = [];
  const { error } = console;
  console.error = (x: unknown) => void said.push(x);
  try {
    await t.take({ server: group(90, ['s', 0]) });
    await t.take(new Error('no such file'));
    await t.take(new Error('no such file'));
    assert.equal(t.m.error, 'no such file');
    assert.deepEqual(said, ['tcb: could not read CPU and memory use: no such file']);
    assert.equal(t.store.readings('own', 0).length, 1);
    await t.take({ server: group(90, ['s', 1800]) });
    assert.equal(t.m.error, null);
    assert.equal(t.last('own')?.cpu_avg, 0.01, 'over the three minutes since the last one that worked');
    // nothing is written once the server stops, when the store may be closed
    t.e.stopping = true;
    await t.take({});
    assert.equal(t.store.readings('own', 0).length, 2);
  } finally {
    console.error = error;
    t.close();
  }
});

// ------------------------------------------------------------ keeping them (MET-50)

test('footprint: old readings fold into hours and then go', () => {
  const store = new Store(':memory:');
  const hour = Math.floor(NOW / HOUR) * HOUR;
  const old = hour - 50 * HOUR;
  for (const [i, cpu] of [0.1, 0.2, 0.9].entries()) store.addReading(one('own', old + (i + 1) * MIN, cpu, (i + 1) * MB));
  store.addReading(one('server', old + MIN, null, 5));
  store.addReading(one('own', hour - 47 * HOUR, 0.5, MB));
  store.addReading(one('own', NOW - 91 * DAY, 0.5, MB));
  store.foldReadings(NOW);
  store.foldReadings(NOW);
  const rows = store.readings('own', 0).map((r) => ({ ...r }));
  assert.equal(rows.length, 2);
  assert.ok(Math.abs((rows[0].cpu_avg ?? 0) - 0.4) < 1e-9);
  assert.deepEqual({ ...rows[0], cpu_avg: 0 }, { part: 'own', ts: old, n: 3, cpu_avg: 0, cpu_mid: 0.2, cpu_max: 0.9, mem_avg: 2 * MB, mem_mid: 2 * MB, mem_max: 3 * MB });
  assert.equal(rows[1].n, 1);
  assert.deepEqual({ ...store.readings('server', 0)[0] }, { part: 'server', ts: old, n: 1, cpu_avg: null, cpu_mid: null, cpu_max: null, mem_avg: 5, mem_mid: 5, mem_max: 5 });
});

// ------------------------------------------------------------ the report (MET-51, MET-52, UI-36)

const opts = (o: Partial<SelfOptions> = {}): SelfOptions => ({ now: NOW, since: 7 * DAY, running: [], error: null, memory: 'shared', ...o });

/** Readings of Towercab's own part, a minute apart, the last one just now. */
function read(store: Store, own: [number, number][], agent: [number, number][] = [], end = NOW) {
  own.forEach(([cpu, mem], i) => {
    const ts = end - (own.length - 1 - i) * MIN;
    store.addReading(one('server', ts, cpu, mem * MB));
    store.addReading(one('own', ts, cpu, mem * MB));
  });
  agent.forEach(([cpu, mem], i) => {
    const ts = end - (agent.length - 1 - i) * MIN;
    store.addReading(one('agents', ts, cpu, mem * MB));
    store.addReading(one('agent:s1', ts, cpu, mem * MB));
  });
}

const texts = (r: SelfReport, key: string) => {
  const x = r.rows.find((y) => y.key === key);
  return x && [x.title, ...Object.values(x.cpu.text), ...Object.values(x.memory.text)];
};
const AGENT = { session: 's1', item: 'WI-7', name: 'build', title: 'Sell plums' };

test('footprint: now, usual and highest over the period', () => {
  const store = new Store(':memory:');
  read(store, [[0.004, 90], [0.3, 95], [0.0004, 100]], [[0.5, 2048], [1.5, 1000]]);
  store.addReading(one('server', NOW - 8 * DAY, 9, 9000 * MB));
  const r = selfReport(store, opts({ running: [AGENT, { session: 's2', item: 'WI-8', name: 'plan', title: null }] }));
  assert.deepEqual(texts(r, 'server'), ['Server', 'under 0.1%', '0.4%', '30%', '100 MB', '95 MB', '100 MB']);
  assert.deepEqual(texts(r, 'helpers'), ['Helpers beside agents', 'none running', '–', '–', 'none running', '–', '–']);
  assert.deepEqual(texts(r, 'agent:s1'), ['WI-7 · build', '150%', '100%', '150%', '1000 MB', '1.5 GB', '2 GB']);
  assert.deepEqual(texts(r, 'agent:s2'), ['WI-8 · plan', 'not read yet', '–', '–', 'not read yet', '–', '–']);
  assert.equal(r.period, 'in the last 7 days; there are readings since today 13:58');
  assert.equal(r.read, 'today 14:00');
  // an hour counts with the readings in it
  store.addReading({ part: 'server', ts: NOW - 3 * DAY, n: 60, cpu_avg: 0.02, cpu_mid: 0.01, cpu_max: 0.8, mem_avg: 80 * MB, mem_mid: 80 * MB, mem_max: 200 * MB });
  assert.deepEqual(texts(selfReport(store, opts()), 'server'), ['Server', 'under 0.1%', '1%', '80%', '100 MB', '80 MB', '200 MB']);
  assert.match(selfReport(store, opts({ memory: 'whole' })).notes.join(' '), /counted for each of them/);
});

test('footprint: a gap while the server was off is a gap, not zero', () => {
  const store = new Store(':memory:');
  // on a stretch's edge in every time zone
  const now = Math.floor(NOW / HOUR) * HOUR;
  read(store, [[0.01, 90], [0.03, 90]], [], now - 3 * HOUR);
  read(store, [[0.02, 90], [0.02, 90]], [[0.5, 1000]], now);
  const from = now - 4 * HOUR;
  const own = averages(store.readings('own', from), null, 'cpu', from, now, HOUR);
  const agents = averages(store.readings('own', from), store.readings('agents', from), 'cpu', from, now, HOUR);
  const at = Math.floor(from / HOUR);
  assert.equal(own.length, now / HOUR - at + 1);
  assert.deepEqual(own.map((p) => p.v), [0.01, 0.03, null, 0.02, 0.02]);
  // the server ran and no agent did: a true zero
  assert.deepEqual(agents.map((p) => p.v), [0, 0, null, 0, 0.5]);
  // agents ran and could not be read: not known
  store.addReading(one('agents', now, null, null));
  assert.equal(averages(store.readings('own', from), store.readings('agents', from), 'mem', from, now, HOUR).at(-1)?.v, null);

  // the server has been off since: nothing is "now"
  const later = selfReport(store, opts({ now: now + HOUR }));
  assert.equal(texts(later, 'server')?.[1], '–');
  assert.match(later.headline[0], /^The last reading of Towercab itself is from today \d\d:\d\d; it usually uses 2% of one core and 90 MB of memory\.$/);
});

test('footprint: the charts have hours or days on the axis and one point per stretch', () => {
  const store = new Store(':memory:');
  read(store, [[0.013, 90], [0.013, 1100]]);
  const hours = selfReport(store, opts({ since: 6 * HOUR }));
  assert.equal(hours.axis.to - hours.axis.from, HOUR, 'a young database shows its last hour');
  assert.deepEqual(axisTicks(NOW - 20 * HOUR, NOW).map((t) => t.text), ['18:00', '13 Jan', '06:00', '12:00']);
  store.addReading(one('own', NOW - 6 * DAY, 0.001, 50 * MB));
  const days = selfReport(store, opts());
  assert.deepEqual(days.axis.ticks.map((t) => t.text), ['8 Jan', '9 Jan', '10 Jan', '11 Jan', '12 Jan', '13 Jan']);
  assert.deepEqual(days.charts.map((c) => c.id), ['own_cpu', 'own_memory', 'agents_cpu', 'agents_memory']);
  assert.ok(days.charts.every((c) => c.points.length > 100 && c.points.length <= 201));
  assert.deepEqual(days.charts[0].marks.map((m) => m.text), ['0', '1%', '2%']);
  assert.ok(days.charts[0].points[0].v != null && days.charts[0].points.at(-1)?.v != null && days.charts[0].points[50].v == null);
  assert.match(days.charts[0].text, /^lowest 0\.1%, highest 1\.3% \(.*\), latest 1\.3%$/);
  for (const since of [HOUR, DAY, 2 * DAY, 30 * DAY, 90 * DAY]) assert.ok(axisTicks(NOW - since, NOW).length <= 7);
});

test('footprint: the first sentence says how it is doing and keeps agents apart', () => {
  const say = (own: [number, number][], agent: [number, number][] = []) => {
    const store = new Store(':memory:');
    read(store, own, agent);
    return selfReport(store, opts({ running: agent.length ? [AGENT] : [] })).headline;
  };
  assert.deepEqual(say([[0.004, 90], [0.004, 90], [0.005, 95]], [[0.5, 1536]]), [
    'Towercab itself is light: 0.5% of one core and 95 MB of memory now, usually 0.4% and 90 MB.',
    "The agent running now uses 50% of one core and 1.5 GB of memory: that is the agents' own work, not Towercab's.",
  ]);
  assert.match(say([[0.01, 90], [0.01, 90], [0.4, 90]])[0], /^Towercab itself uses more than usual: 40% /);
  assert.match(say([[0.4, 90], [0.4, 90]])[0], /^Towercab itself is working as usual: 40% /);
  assert.match(say([[0.01, 90]])[1], /^No agent was running at the last reading\./);
});

test('footprint: with no readings yet, or no way to read, it says so', () => {
  const store = new Store(':memory:');
  const r = selfReport(store, opts());
  assert.match(r.headline[0], /^Nothing has been read yet\. .* about once a minute/);
  assert.equal(r.read, null);
  assert.deepEqual(texts(r, 'server'), ['Server', '–', '–', '–', '–', '–', '–']);
  assert.ok(r.charts.every((c) => c.points.every((p) => p.v == null)));
  const never = selfReport(store, opts({ error: 'Towercab cannot read processes on Windows yet' }));
  assert.deepEqual(never.headline, ['CPU and memory cannot be measured on this computer: Towercab cannot read processes on Windows yet.']);
  read(store, [[0.01, 90]]);
  assert.equal(selfReport(store, opts({ error: 'ps failed.' })).headline.at(-1), 'Its CPU and memory cannot be measured now: ps failed.');
});

test('footprint: the section comes with no tasks and no readings, from the server and in tcb stats', async () => {
  const home = tmpHome(wf('actors:\n  agent: { adapter: mock }\nstages:\n  - { id: a, steps: [{ id: s, actor: agent, prompt: prompts/p.md }] }\n'));
  let reads = 0;
  const b = await boot(home, { engine: { readProcesses: async (...a) => (++reads === 1 ? Promise.reject(new Error('busy')) : madeUpProcesses(...a)) } });
  try {
    const get = async () => (await (await fetch(`http://127.0.0.1:${b.srv.port}/api/stats?since=7d`, { headers: { authorization: `Bearer ${b.srv.token}` } })).json()) as { flows: unknown[]; self: SelfReport };
    const empty = await get();
    assert.deepEqual([empty.flows.length, empty.self.read], [0, null]);
    assert.match(empty.self.headline[0], /cannot be measured on this computer: busy/);
    await b.e.meter.take();
    const r = await get();
    await get();
    assert.equal(reads, 2, 'asking for the figures reads nothing');
    assert.match(r.self.headline[0], /^Towercab itself is light: 90 MB of memory now/);
    const out = await new Promise<string>((ok) => {
      const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/cli/tcb.ts', '--home', home, 'stats', '--since', '7d']);
      let s = '';
      p.stdout.on('data', (d) => {
        s += d;
      });
      p.on('close', () => ok(s));
    });
    assert.match(out, /^No tasks yet, so there is nothing to measure\.\n\nTowercab itself, in the last 7 days; there are readings since today \d\d:\d\d; last read today/);
    assert.match(out, /\nTowercab itself +CPU now +usual +highest +Memory now +usual +highest\nServer +– +– +– +90 MB +90 MB +90 MB\n/);
    assert.match(out, /\n {2}Memory, Towercab itself: lowest 90 MB, highest 90 MB/);
    assert.ok(out.includes(formatSelf(r.self).split('\n').at(-1) as string));
  } finally {
    await b.close();
  }
});
