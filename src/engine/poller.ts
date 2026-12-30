// Sources that check by themselves (ENG-21): every source with `poll` loads on that schedule.

import type { Engine } from './engine.ts';
import { loadSource } from './sources.ts';

interface PollState {
  every: string;
  next: number;
  last: number | null;
  running: boolean;
  error: string | null;
  note: string | null;
}

export interface PollView {
  source: string;
  every: string;
  last_at: number | null;
  next_at: number;
  error: string | null;
  /** something odd in what the source gave that stops nothing (ENG-50) */
  note?: string;
}

export class Poller {
  private timer?: NodeJS.Timeout;
  private state = new Map<string, PollState>();
  private running = new Set<Promise<void>>();
  private e: Engine;

  constructor(e: Engine) {
    this.e = e;
  }

  start() {
    this.tick();
    // a scaled second (serve --time-scale), so tests see PT1M polls quickly
    this.timer = setInterval(() => this.tick(), Math.max(10, Math.round(1000 / this.e.clock.scale)));
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    await Promise.allSettled([...this.running]);
  }

  /** Start the polls that are due; sources follow the latest valid flow, so a reload adds or drops them. */
  tick() {
    if (!this.e.latest || this.e.stopping) return;
    const sources = Object.values(this.e.global().sources).filter((s) => s.poll);
    for (const id of this.state.keys()) if (!sources.some((s) => s.id === id)) this.state.delete(id);
    const now = this.e.now();
    for (const s of sources) {
      let st = this.state.get(s.id);
      if (!st) {
        st = { every: s.poll as string, next: now, last: null, running: false, error: null, note: null };
        this.state.set(s.id, st);
      }
      if (st.every !== s.poll) {
        st.next = (st.last ?? now) + this.e.clock.ms(s.poll as string);
        st.every = s.poll as string;
      }
      if (st.running || now < st.next) continue;
      st.running = true;
      const p = this.poll(s.id, st).finally(() => this.running.delete(p));
      this.running.add(p);
    }
  }

  /** The next tick checks this source, when it has an interval. */
  soon(id: string) {
    const st = this.state.get(id);
    if (st) st.next = this.e.now();
  }

  private async poll(id: string, st: PollState) {
    try {
      const r = await loadSource(this.e, id, { poll: true });
      // a refusal is noted once: the first time, or when its reason changes
      const key = `poll_refused:${id}`;
      const before = JSON.parse(this.e.store.meta(key) ?? '{}') as Record<string, string>;
      const fresh = r.refused.filter((x) => before[x.ref] !== x.reason);
      this.e.store.setMeta(key, JSON.stringify(Object.fromEntries(r.refused.map((x) => [x.ref, x.reason]))));
      if (r.created.length || fresh.length) this.e.event(null, 'polled', { source: id, created: r.created.map((c) => c.name), refused: fresh });
      const note = r.note ?? null;
      if (st.error || note !== st.note) this.e.changed();
      if (note && note !== st.note) console.error(`tcb: ${id}: ${note}`);
      st.note = note;
      st.error = null;
    } catch (err) {
      if (this.e.stopping) return;
      const msg = (err as Error).message;
      console.error(`tcb: polling ${id} failed: ${msg}`);
      if (msg !== st.error) this.e.event(null, 'poll_failed', { source: id, error: msg });
      st.error = msg;
    } finally {
      st.running = false;
      st.last = this.e.now();
      st.next = st.last + this.e.clock.ms(st.every);
    }
  }

  view(): PollView[] {
    return [...this.state.entries()].map(([source, s]) => ({ source, every: s.every, last_at: s.last, next_at: s.next, error: s.error, ...(s.note ? { note: s.note } : {}) }));
  }
}
