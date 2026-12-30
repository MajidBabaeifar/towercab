// AGT-16: whether an agent that wrote nothing for a while still waits for a command it started.

import { commandsOf, processTable, type ReadTable, type Table } from '../processes.ts';
import type { Live } from '../sessions.ts';
import type { Engine } from './engine.ts';

/** Processes are read at most this often, once for all quiet agents together. */
export const LOOK_EVERY_MS = 10_000;
/** A command that wrote nothing for this long counts as hanging. */
export const SILENT_AFTER = 'PT2H';

export interface Busy {
  /** when the command started */
  since: number;
  /** it wrote nothing for longer than SILENT_AFTER */
  silent: boolean;
}

export class BusyAgents {
  private e: Engine;
  private read: ReadTable;
  private seen: { at: number; table: Table | null } | null = null;
  private found = new Map<string, Busy | null>();

  constructor(e: Engine, read: ReadTable = processTable()) {
    this.e = e;
    this.read = read;
  }

  /** The command a quiet agent waits for: the last one it started, and one that hangs only when there is
   * no other. Null without one, or when processes cannot be read. Ask only about an agent that has been
   * quiet for longer than its limit: this is what reads the processes. */
  of(live: Live, adapter: string | null): Busy | null {
    const now = this.e.now();
    if (!this.seen || now - this.seen.at >= LOOK_EVERY_MS) {
      this.found.clear();
      this.seen = { at: now, table: this.look() };
    }
    const { table } = this.seen;
    if (!table || live.pid <= 0) return null;
    const known = this.found.get(live.id);
    if (known !== undefined) return known;
    const limit = this.e.clock.ms(SILENT_AFTER);
    const all = commandsOf(table, live.pid, adapter === 'claude')
      .map((c) => ({ since: c.started, silent: now - Math.max(c.started, c.output ?? 0, c.terminal ? live.lastOutputAt : 0) > limit }))
      .sort((a, b) => b.since - a.since);
    const busy = all.find((c) => !c.silent) ?? all[0] ?? null;
    this.found.set(live.id, busy);
    return busy;
  }

  private look(): Table | null {
    try {
      return this.read();
    } catch {
      return null;
    }
  }
}
