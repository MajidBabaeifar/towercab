// MET-49: what the computer says about processes, read once per reading: `/proc` on Linux, one `ps`
// elsewhere. It says which processes belong to the server, the helpers and each agent, and how much
// CPU time and memory they have; src/engine/meter.ts turns two readings into a share of one core.

import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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

interface Row {
  pid: number;
  ppid: number;
  /** the terminal session: the pid of the process that opened it */
  sid: number;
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
function owners(rows: Map<number, Row>, agents: Map<string, number>): Map<number, string> {
  const roots = new Map([...agents].map(([id, pid]) => [pid, id]));
  const out = new Map<number, string>();
  for (const r of rows.values()) {
    const seen = new Set<number>();
    let at: Row | undefined = r;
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
