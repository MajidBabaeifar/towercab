// MET-49: what the computer says about processes, read once per reading: `/proc` on Linux, one `ps`
// elsewhere. It says which processes belong to the server, the helpers and each agent, and how much
// CPU time and memory they have; src/engine/meter.ts turns two readings into a share of one core.
// AGT-16: the same places say which commands a quiet agent still has running (src/engine/busy.ts).

import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** One process: `key` stays the same as long as it is the same process, `cpu` is in milliseconds. */
export interface Proc {
  key: string;
  cpu: number;
}

/** The processes of the server, the helpers or one agent. */
export interface Group {
  procs: Proc[];
  /** bytes; null when it could not be read */
  mem: number | null;
}

export interface Snapshot {
  server: Group;
  helpers: Group;
  /** by session id */
  agents: Map<string, Group>;
  /** a process's CPU time includes that of its children that ended and were collected */
  ended: boolean;
  /** `shared`: shared memory counted once (Pss); `whole`: in full in each process (rss) */
  memory: 'shared' | 'whole';
}

/** `agents`: the first process of each running agent, by session id. */
export type ReadProcesses = (server: number, agents: Map<string, number>) => Promise<Snapshot>;

/** Where a process stands among the others. */
interface Place {
  pid: number;
  ppid: number;
  /** the terminal session: the pid of the process that opened it */
  sid: number;
}

interface Row extends Place {
  key: string;
  /** its own CPU time, and with the children it has collected */
  own: number;
  all: number;
}

const HELPER = /[\\/]cli[\\/]mcp\.mjs$/;
const TCB = /(^|[\\/])tcb(\.ts)?$/;
/** Whether these arguments run the MCP helper: `src/cli/mcp.mjs`, or `tcb mcp`. */
export function isHelper(args: string[]): boolean {
  const main = args.slice(0, 6);
  return /(^|[\\/])(node|tcb)[^\\/]*$/.test(args[0] ?? '') && main.some((a, i) => HELPER.test(a) || (TCB.test(a) && args[i + 1] === 'mcp'));
}

/** The agent each process belongs to: by its parents, else by the terminal session it stayed in. */
function owners(rows: Map<number, Place>, agents: Map<string, number>): Map<number, string> {
  const roots = new Map([...agents].map(([id, pid]) => [pid, id]));
  const out = new Map<number, string>();
  for (const r of rows.values()) {
    const seen = new Set<number>();
    let at: Place | undefined = r;
    let id: string | undefined;
    while (at && !seen.has(at.pid)) {
      id = roots.get(at.pid);
      if (id) break;
      seen.add(at.pid);
      at = rows.get(at.ppid);
    }
    id ??= roots.get(r.sid);
    if (id) out.set(r.pid, id);
  }
  return out;
}

const NONE = (): Group => ({ procs: [], mem: 0 });

function add(g: Group, p: Proc, mem: number | null) {
  g.procs.push(p);
  g.mem = g.mem == null || mem == null ? null : g.mem + mem;
}

// ------------------------------------------------------------ /proc

/** Linux reports CPU time to programs in hundredths of a second (USER_HZ). */
const TICK_MS = 10;

function parseStat(text: string): Row | null {
  // the name, in brackets, may itself hold spaces and brackets
  const pid = Number.parseInt(text, 10);
  const f = text.slice(text.lastIndexOf(')') + 2).split(' ');
  const [ppid, sid, u, s, cu, cs, start] = [1, 3, 11, 12, 13, 14, 19].map((i) => Number(f[i]));
  if (![pid, ppid, sid, u, s, cu, cs, start].every(Number.isFinite)) return null;
  return { pid, ppid, sid, key: `${pid}@${start}`, own: (u + s) * TICK_MS, all: (u + s + cu + cs) * TICK_MS };
}

const kb = (text: string, name: string) => {
  const m = new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(text);
  return m ? Number(m[1]) * 1024 : null;
};

/** Reads a folder like `/proc`. Files of a process that ended meanwhile are left out. */
export function procReader(root = '/proc'): ReadProcesses {
  const stat = (pid: number | string) => {
    try {
      return parseStat(readFileSync(join(root, String(pid), 'stat'), 'utf8'));
    } catch {
      return null;
    }
  };
  const file = (pid: number, name: string) => readFile(join(root, String(pid), name), 'utf8').catch(() => null);
  return async (server, agents) => {
    const me = stat(server);
    if (!me) throw new Error(`${root}/${server}/stat cannot be read`);
    const rows = new Map<number, Row>([[server, me]]);
    if (agents.size)
      for (const [i, name] of readdirSync(root).filter((n) => /^\d+$/.test(n)).entries()) {
        // a computer may run many hundreds of processes: let the server do other work in between
        if (i % 100 === 99) await new Promise((r) => setImmediate(r));
        const r = stat(name);
        if (r) rows.set(r.pid, r);
      }
    let memory: Snapshot['memory'] = 'shared';
    const memoryOf = async (pid: number): Promise<number | null> => {
      const pss = kb((await file(pid, 'smaps_rollup')) ?? '', 'Pss');
      if (pss != null) return pss;
      const status = await file(pid, 'status');
      if (status == null) return null;
      const rss = kb(status, 'VmRSS');
      if (rss) memory = 'whole';
      // a process that has ended but was not collected yet has no memory and no such line
      return rss ?? 0;
    };
    const out: Snapshot = { server: NONE(), helpers: NONE(), agents: new Map(), ended: true, memory };
    // the server's children are agents and scripts, so only its own time counts
    add(out.server, { key: me.key, cpu: me.own }, await memoryOf(server));
    for (const [pid, id] of owners(rows, agents)) {
      const r = rows.get(pid) as Row;
      const args = ((await file(pid, 'cmdline')) ?? '').split('\0');
      const mem = await memoryOf(pid);
      // it ended since its `stat` was read
      if (mem == null) continue;
      let g = out.helpers;
      if (!isHelper(args)) {
        g = out.agents.get(id) ?? NONE();
        out.agents.set(id, g);
      }
      add(g, { key: r.key, cpu: r.all }, mem);
    }
    return { ...out, memory };
  };
}

// ------------------------------------------------------------ ps

/** `[[days-]hours:]minutes:seconds[.hundredths]` in milliseconds. */
function psTime(s: string): number {
  const [clock, days] = s.split('-').reverse();
  return Math.round((clock.split(':').reduce((n, x) => n * 60 + Number(x), 0) + Number(days ?? 0) * 86_400) * 1000);
}

const runPs = () =>
  new Promise<string>((ok, fail) => {
    execFile('ps', ['-axo', 'pid=,ppid=,rss=,time=,command='], { encoding: 'utf8', timeout: 10_000, maxBuffer: 16 << 20, env: { ...process.env, LC_ALL: 'C' } }, (err, out) => (err ? fail(err) : ok(out)));
  });

/** Reads what one `ps` prints. It does not say what ended children used. */
export function psReader(ps: () => Promise<string> = runPs): ReadProcesses {
  return async (server, agents) => {
    const rows = new Map<number, Row & { mem: number; args: string[] }>();
    for (const line of (await ps()).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d:.-]+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const cpu = psTime(m[4]);
      if (!Number.isFinite(cpu)) continue;
      const pid = Number(m[1]);
      rows.set(pid, { pid, ppid: Number(m[2]), sid: 0, key: String(pid), own: cpu, all: cpu, mem: Number(m[3]) * 1024, args: m[5].split(/\s+/) });
    }
    const me = rows.get(server);
    if (!me) throw new Error('ps does not list the server');
    const out: Snapshot = { server: NONE(), helpers: NONE(), agents: new Map(), ended: false, memory: 'whole' };
    add(out.server, { key: me.key, cpu: me.own }, me.mem);
    for (const [pid, id] of owners(rows, agents)) {
      const r = rows.get(pid);
      if (!r) continue;
      let g = out.helpers;
      if (!isHelper(r.args)) {
        g = out.agents.get(id) ?? NONE();
        out.agents.set(id, g);
      }
      add(g, { key: r.key, cpu: r.own }, r.mem);
    }
    return out;
  };
}

/** The way to read processes on this computer. */
export function processReader(platform: string = process.platform): ReadProcesses {
  if (existsSync('/proc/self/stat')) return procReader();
  if (platform === 'win32') return () => Promise.reject(new Error('Towercab cannot read processes on Windows yet'));
  return psReader();
}

// ------------------------------------------------------------ commands of an agent (AGT-16)

/** A command an agent started that is still running, with everything below it. */
export interface Command {
  started: number;
  /** when it last wrote to a file its output goes to; null when that cannot be seen */
  output: number | null;
  /** its output goes straight to a terminal, the agent's own */
  terminal: boolean;
}

/** One process of the table that commands are found in. */
export interface Task extends Place {
  /** the process group: a command an agent starts on its own leads a new one */
  group: number;
  started: number;
  ended: boolean;
}

/** All processes at one moment, with what is looked up only for those of an agent. */
export interface Table {
  tasks: Map<number, Task>;
  args(pid: number): string[];
  output(pid: number): Pick<Command, 'output' | 'terminal'>;
}

/** Throws when the processes cannot be read. */
export type ReadTable = () => Table;

/** Helpers that run beside an agent start with it, within this time. */
const BESIDE_MS = 60_000;

/** The commands below an agent whose first process is `root`. The agent's own processes, its sandbox and
 * the helpers that start with it share its process group; Claude Code gives each command (and nothing
 * else) a group of its own (`ownGroups`). For other agents, what started later counts as well. */
export function commandsOf(t: Table, root: number, ownGroups: boolean): Command[] {
  const agent = t.tasks.get(root);
  if (!agent) return [];
  const mine = owners(t.tasks, new Map([['agent', root]]));
  const started = new Map<number, Task>();
  for (const pid of mine.keys()) {
    const p = t.tasks.get(pid) as Task;
    if (p === agent || p.ended) continue;
    if (p.group === agent.group && (ownGroups || p.started - agent.started < BESIDE_MS)) continue;
    started.set(pid, p);
  }
  for (const pid of [...started.keys()]) if (isHelper(t.args(pid))) started.delete(pid);
  const out = new Map<number, Command>();
  for (const p of started.values()) {
    let top = p;
    for (let up = started.get(top.ppid); up && up !== p; up = started.get(top.ppid)) top = up;
    const c = out.get(top.pid) ?? { started: top.started, output: null, terminal: false };
    const o = t.output(p.pid);
    if (o.output != null) c.output = Math.max(c.output ?? 0, o.output);
    c.terminal ||= o.terminal;
    out.set(top.pid, c);
  }
  return [...out.values()];
}

/** The table from a folder like `/proc`. */
export function procTable(root = '/proc'): ReadTable {
  return () => {
    const up = Number(readFileSync(join(root, 'uptime'), 'utf8').split(' ')[0]) * 1000;
    if (!Number.isFinite(up)) throw new Error(`${root}/uptime cannot be read`);
    const boot = Date.now() - up;
    const tasks = new Map<number, Task>();
    for (const name of readdirSync(root)) {
      if (!/^\d+$/.test(name)) continue;
      let text: string;
      try {
        text = readFileSync(join(root, name, 'stat'), 'utf8');
      } catch {
        continue; // it ended meanwhile
      }
      const f = text.slice(text.lastIndexOf(')') + 2).split(' ');
      const pid = Number(name);
      tasks.set(pid, { pid, ppid: Number(f[1]), group: Number(f[2]), sid: Number(f[3]), started: boot + Number(f[19]) * TICK_MS, ended: 'ZX'.includes(f[0]) });
    }
    return {
      tasks,
      args: (pid) => {
        try {
          return readFileSync(join(root, String(pid), 'cmdline'), 'utf8').split('\0');
        } catch {
          return [];
        }
      },
      output: (pid) => {
        const o: ReturnType<Table['output']> = { output: null, terminal: false };
        for (const fd of ['1', '2']) {
          const file = join(root, String(pid), 'fd', fd);
          try {
            const st = statSync(file);
            if (st.isFile()) o.output = Math.max(o.output ?? 0, st.mtimeMs);
            else if (/^\/dev\/(pts\/|tty)/.test(readlinkSync(file))) o.terminal = true;
          } catch {
            // closed, or not ours to look at
          }
        }
        return o;
      },
    };
  };
}

const PS_TABLE = ['-axo', 'pid=,ppid=,pgid=,stat=,etime=,command='];

/** The table from what one `ps` prints. It does not say where output goes. */
export function psTable(ps: () => string = () => execFileSync('ps', PS_TABLE, { encoding: 'utf8', timeout: 5000, maxBuffer: 16 << 20, env: { ...process.env, LC_ALL: 'C' } })): ReadTable {
  return () => {
    const now = Date.now();
    const tasks = new Map<number, Task>();
    const args = new Map<number, string[]>();
    for (const line of ps().split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([\d:.-]+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const pid = Number(m[1]);
      tasks.set(pid, { pid, ppid: Number(m[2]), group: Number(m[3]), sid: 0, started: now - psTime(m[5]), ended: m[4].startsWith('Z') });
      args.set(pid, m[6].split(/\s+/));
    }
    return { tasks, args: (pid) => args.get(pid) ?? [], output: () => ({ output: null, terminal: false }) };
  };
}

/** The way to read the table on this computer. */
export function processTable(platform: string = process.platform): ReadTable {
  if (existsSync('/proc/self/stat')) return procTable();
  if (platform === 'win32')
    return () => {
      throw new Error('Towercab cannot read processes on Windows yet');
    };
  return psTable();
}
