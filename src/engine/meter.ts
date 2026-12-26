// MET-49: about once a minute, what the server, the helpers and the agents use, written to the store.

import { type Group, processReader, type Proc, type ReadProcesses, type Snapshot } from '../processes.ts';
import type { Reading, SessionRow } from '../store.ts';
import type { Engine } from './engine.ts';

export const READ_EVERY_MS = 60_000;
/** the sessions that are agents; the others run a flow's scripts and checks */
const AGENTS: SessionRow['role'][] = ['step', 'coordinator', 'helper', 'global'];

const cpuOf = (ps: Proc[]) => ps.reduce((n, p) => n + p.cpu, 0);

/** CPU time a group used since the reading before; all of it when the group is new. */
export function usedSince(now: Group, before: Group | undefined, ended: boolean): number {
  const total = cpuOf(now.procs);
  if (!before) return total;
  // a child that ended has moved its time to its parent, so the totals compare
  const used = total - cpuOf(before.procs);
  if (ended && used >= 0) return used;
  // time of ended processes is gone (ps), or a process left the group: compare those still there
  const had = new Map(before.procs.map((p) => [p.key, p.cpu]));
  return now.procs.reduce((n, p) => n + Math.max(0, p.cpu - (had.get(p.key) ?? 0)), 0);
}

export class Meter {
  /** why the last reading failed, when it did */
  error: string | null = null;
  /** how the last reading counted memory (MET-49) */
  memory: Snapshot['memory'] = 'shared';
  private e: Engine;
  private read: ReadProcesses;
  private mono: () => number;
  private timer?: NodeJS.Timeout;
  private busy = false;
  private before: { at: number; roots: Map<string, number>; snap: Snapshot } | null = null;
  private folded = 0;

  /** `mono`: a clock that only goes forward and stands still while the computer sleeps */
  constructor(e: Engine, read: ReadProcesses = processReader(), mono: () => number = () => performance.now()) {
    this.e = e;
    this.read = read;
    this.mono = mono;
  }

  start() {
    void this.take();
    this.timer = setInterval(() => void this.take(), READ_EVERY_MS);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  /** The running agents, by session id, with their first process. */
  agents(): Map<string, number> {
    const out = new Map<string, number>();
    for (const [id, live] of this.e.sessions.live) {
      const row = this.e.store.session(id);
      if (row && AGENTS.includes(row.role) && live.pid > 0) out.set(id, live.pid);
    }
    return out;
  }

  /** One reading. It never throws: a failed one is left out (MET-49). */
  async take(): Promise<void> {
    if (this.busy || this.e.stopping) return;
    this.busy = true;
    try {
      const roots = this.agents();
      const snap = await this.read(process.pid, roots);
      // the store closes after a shutdown
      if (this.e.stopping) return;
      this.write(snap, roots);
      this.error = null;
    } catch (err) {
      const why = (err as Error).message;
      if (why !== this.error && !this.e.stopping) console.error(`tcb: could not read CPU and memory use: ${why}`);
      this.error = why;
    } finally {
      this.busy = false;
    }
  }

  private write(snap: Snapshot, roots: Map<string, number>) {
    const at = this.mono();
    const was = this.before;
    this.before = { at, roots, snap };
    this.memory = snap.memory;
    /** a share of one core; null for the first reading since the server started */
    const cpu = (now: Group, before: Group | undefined) => (was && at > was.at ? usedSince(now, before, snap.ended) / (at - was.at) : null);
    const sum = (xs: (number | null)[]) => (xs.some((x) => x == null) ? null : xs.reduce<number>((n, x) => n + (x as number), 0));

    const server = { cpu: cpu(snap.server, was?.snap.server), mem: snap.server.mem };
    // a helper that ended took its time along: only those still running compare
    const helpers = {
      cpu: was && at > was.at ? usedSince(snap.helpers, was.snap.helpers, false) / (at - was.at) : null,
      mem: snap.helpers.mem,
    };
    const parts: [string, { cpu: number | null; mem: number | null }][] = [
      ['server', server],
      ['own', { cpu: sum([server.cpu, helpers.cpu]), mem: sum([server.mem, helpers.mem]) }],
    ];
    if (snap.helpers.procs.length) parts.push(['helpers', helpers]);
    const agents = [...snap.agents].map(([id, g]): [string, { cpu: number | null; mem: number | null }] => {
      // a session that was started again is a new process with new time
      const same = was?.roots.get(id) === roots.get(id);
      const before = same ? was?.snap.agents.get(id) : undefined;
      // it ran at the reading before, which missed it: since when its time counts is not known
      return [`agent:${id}`, { cpu: same && !before ? null : cpu(g, before), mem: g.mem }];
    });
    if (agents.length) parts.push(['agents', { cpu: sum(agents.map(([, a]) => a.cpu)), mem: sum(agents.map(([, a]) => a.mem)) }], ...agents);

    const ts = this.e.now();
    const hour = Math.floor(ts / 3_600_000);
    this.e.store.tx(() => {
      for (const [part, v] of parts) this.e.store.addReading(one(part, ts, v.cpu, v.mem));
      if (hour !== this.folded) this.e.store.foldReadings(ts);
    });
    this.folded = hour;
  }
}

/** One reading as a row: average, usual and highest are the same. */
export const one = (part: string, ts: number, cpu: number | null, mem: number | null): Reading => ({ part, ts, n: 1, cpu_avg: cpu, cpu_mid: cpu, cpu_max: cpu, mem_avg: mem, mem_mid: mem, mem_max: mem });
