// Schedule sources (WF-18, ENG-23): one item per due time; what was done is kept in `meta`, so a
// restart neither repeats a run nor catches up more than the latest one it missed.

import type { SourceDef } from '../config/types.ts';
import { formatLocal, latestDue, localDate, nextDue, parseLocal, type Times, WEEKDAYS } from '../util/schedule.ts';
import type { Engine } from './engine.ts';

/** Stored per source: the first time tcb saw it, when this definition took effect, the last due time done. */
interface Saved {
  anchor: number;
  since: number;
  sig: string;
  last: number | null;
}

interface Live {
  error: string | null;
  retry_at: number | null;
}

export interface ScheduleView {
  source: string;
  schedule: string;
  last_at: number | null;
  next_at: number;
  /** next_at in the server's local time */
  next: string;
  error: string | null;
}

export class Scheduler {
  private timer?: NodeJS.Timeout;
  private live = new Map<string, Live>();
  private e: Engine;

  constructor(e: Engine) {
    this.e = e;
  }

  start() {
    this.tick();
    this.timer = setInterval(() => this.tick(), Math.max(10, Math.round(1000 / this.e.clock.scale)));
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  /** Create the items that are due; schedules follow the latest valid flow, so a reload adds or drops them. */
  tick() {
    if (!this.e.latest || this.e.stopping) return;
    const now = this.e.now();
    for (const s of this.sources()) {
      const st = this.saved(s, now);
      const due = this.pending(s, st, now);
      const lv = this.liveOf(s.id);
      if (due === null || (lv.retry_at !== null && now < lv.retry_at)) continue;
      this.run(s, st, due, lv, now);
    }
  }

  view(): ScheduleView[] {
    if (!this.e.latest) return [];
    const now = this.e.now();
    return this.sources().map((s) => {
      const st = this.saved(s, now);
      const due = this.pending(s, st, now);
      const lv = this.liveOf(s.id);
      const next = due === null ? nextDue(this.times(s, st), now) : (lv.retry_at ?? due);
      return { source: s.id, schedule: describe(s), last_at: st.last, next_at: next, next: formatLocal(next), error: lv.error };
    });
  }

  private sources(): SourceDef[] {
    return Object.values(this.e.global().sources).filter((s) => s.kind === 'schedule' && s.schedule);
  }

  private liveOf(id: string): Live {
    let lv = this.live.get(id);
    if (!lv) this.live.set(id, (lv = { error: null, retry_at: null }));
    return lv;
  }

  private times(s: SourceDef, st: Saved): Times {
    const sc = s.schedule!;
    if (sc.every) return { anchor: sc.start ? parseLocal(sc.start) : st.anchor, step: this.e.clock.ms(sc.every) };
    const [hour, minute] = (sc.at as string).split(':').map(Number);
    return { days: (sc.days ?? []).map((d) => WEEKDAYS.indexOf(d)), hour, minute };
  }

  private saved(s: SourceDef, now: number): Saved {
    const key = `schedule:${s.id}`;
    const { every, start, days, at } = s.schedule!;
    const sig = JSON.stringify({ every, start, days, at });
    const before = JSON.parse(this.e.store.meta(key) ?? 'null') as Saved | null;
    if (before && before.sig === sig) return before;
    // a new or changed schedule counts from now: nothing due before it is caught up
    const st: Saved = { anchor: before?.anchor ?? now, since: now, sig, last: before?.last ?? null };
    this.e.store.setMeta(key, JSON.stringify(st));
    return st;
  }

  /** The due time still waiting for its item: the latest one up to now, if it is not done and not before `since`. */
  private pending(s: SourceDef, st: Saved, now: number): number | null {
    const d = latestDue(this.times(s, st), now);
    return d !== null && d >= st.since && (st.last === null || d > st.last) ? d : null;
  }

  private run(s: SourceDef, st: Saved, due: number, lv: Live, now: number) {
    const ref = new Date(due).toISOString();
    const it = s.schedule!.item;
    try {
      // the due time is the ticket: an item for it already (even a finished one) is never made again
      if (!this.e.store.itemForRef(s.id, ref)) {
        const created = this.e.create({
          title: it.title.replaceAll('{date}', localDate(due)),
          source: s.id,
          source_ref: ref,
          repo: it.repo,
          base_branch: it.base_branch,
          labels: it.labels,
          autonomy: it.autonomy,
          fields: { ...it.fields, scheduled_for: ref },
        });
        this.e.event(null, 'scheduled', { source: s.id, due: ref, created: created.name });
      }
      st.last = due;
      this.e.store.setMeta(`schedule:${s.id}`, JSON.stringify(st));
      if (lv.error) this.e.changed();
      lv.error = null;
      lv.retry_at = null;
    } catch (err) {
      const msg = (err as Error).message.replace(/^refused: /, '');
      console.error(`tcb: schedule ${s.id} failed: ${msg}`);
      if (msg !== lv.error) this.e.event(null, 'schedule_failed', { source: s.id, due: ref, error: msg });
      lv.error = msg;
      lv.retry_at = now + this.e.clock.ms('PT1M');
    }
  }
}

/** `every P7D` or `mon, thu at 09:00`. */
function describe(s: SourceDef): string {
  const sc = s.schedule!;
  if (sc.every) return `every ${sc.every}${sc.start ? ` from ${sc.start}` : ''}`;
  return `${(sc.days ?? []).join(', ')} at ${sc.at}`;
}
