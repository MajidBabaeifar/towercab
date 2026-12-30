// UI-56: when the server was last alive and whether a person stopped it, so that a start after an
// unexpected stop can say since when Towercab was off and which schedules were due in that time.

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from '../store.ts';
import { localDate, plainWhen } from '../util/schedule.ts';
import type { Engine } from './engine.ts';

const BEAT_MS = 15_000;
const KEPT = 5;

/** `meant`: a person stopped it */
interface Beat {
  pid: number;
  at: number;
  meant: boolean;
}

export interface Off {
  from: number;
  until: number;
  due: { source: string; at: number }[];
}

const stopFile = (runDir: string) => join(runDir, 'stop');

/** `tcb stop` and `tcb restart` say here that they stop this server; a signal alone could come from anywhere. */
export function meanToStop(runDir: string, pid: number) {
  writeFileSync(stopFile(runDir), String(pid));
}

function meantToStop(runDir: string, pid: number): boolean {
  try {
    return readFileSync(stopFile(runDir), 'utf8').trim() === String(pid);
  } catch {
    return false;
  }
}

export class Uptime {
  private e: Engine;
  private pid: number;
  private timer?: NodeJS.Timeout;

  constructor(e: Engine, pid = process.pid) {
    this.e = e;
    this.pid = pid;
  }

  /** Call before the scheduler starts: it catches up on what was due. */
  start() {
    const { store, runDir } = this.e;
    const last = JSON.parse(store.meta('alive') ?? 'null') as Beat | null;
    if (last && !last.meant && !meantToStop(runDir, last.pid)) {
      const until = this.e.now();
      const off: Off = { from: last.at, until, due: this.e.scheduler.dueBetween(last.at, until) };
      store.setMeta('off', JSON.stringify([...stops(store), off].slice(-KEPT)));
    }
    rmSync(stopFile(runDir), { force: true });
    this.beat(false);
    this.timer = setInterval(() => this.beat(false), BEAT_MS);
    this.timer.unref();
  }

  /** `byPerson`: Ctrl+C in the server's own terminal. */
  stop(byPerson = false) {
    clearInterval(this.timer);
    this.beat(byPerson || meantToStop(this.e.runDir, this.pid));
  }

  private beat(meant: boolean) {
    this.e.store.setMeta('alive', JSON.stringify({ pid: this.pid, at: this.e.now(), meant } satisfies Beat));
  }
}

const stops = (store: Store) => JSON.parse(store.meta('off') ?? '[]') as Off[];

/** The unexpected stops nobody has dismissed, newest first, each with its period in words. */
export function offView(store: Store, now: number): (Off & { text: string })[] {
  return stops(store)
    .map((o) => ({ ...o, text: offText(o, now) }))
    .reverse();
}

export function dismissOff(store: Store) {
  store.setMeta('off', '[]');
}

/** `today 04:26 until 13:20. Due then: signals (09:00).`; the page and `tcb status` say what it is about. */
export function offText(o: Off, now: number): string {
  // the day is said once, and again only where it is another one
  const when = (t: number) => {
    const words = plainWhen(t, now).replace(/^Today/, 'today');
    return t !== o.from && localDate(t) === localDate(o.from) ? words.slice(-5) : words;
  };
  const due = o.due.map((d) => `${d.source} (${when(d.at)})`).join(', ');
  return `${when(o.from)} until ${when(o.until)}.${due ? ` Due then: ${due}.` : ''}`;
}

/** For `tcb status`, as Today says it: one stop is one sentence, several share the opening. */
export function offLines(periods: string[]): string[] {
  if (periods.length === 1) return [`Towercab was off unexpectedly from ${periods[0]}`];
  return periods.length ? ['Towercab was off unexpectedly:', ...periods.map((p) => `  ${p}`)] : [];
}
