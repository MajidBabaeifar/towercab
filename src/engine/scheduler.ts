// Schedule sources (WF-18, ENG-23, WF-30, ENG-31): one item per due time; what was done is kept in
// `meta`, so a restart neither repeats a run nor catches up more than the latest one it missed.

import type { SourceDef } from '../config/types.ts';
import type { Item } from '../store.ts';
import { formatLocal, latestOf, localDate, nextOf, parseLocal, plainWhen, type Times, WEEKDAYS } from '../util/schedule.ts';
import type { Engine } from './engine.ts';

/** Stored per source: the first time tcb saw it, when this definition took effect, the last due time done. */
interface Saved {
  anchor: number;
  since: number;
  sig: string;
  last: number | null;
  /** ENG-31: the last due time left out because the item before it was unfinished */
  skipped?: { due: number; item: number } | null;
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
  /** version 3 only (WF-30, UI-29): stopped, the next run in words, and the last run left out */
  paused?: boolean;
  next_words?: string;
  skipped?: { at: number; item: string; text: string } | null;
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
      if (s.schedule?.paused) continue;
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
      const next = due === null || s.schedule?.paused ? nextOf(this.times(s, st), now) : (lv.retry_at ?? due);
      const v: ScheduleView = { source: s.id, schedule: describe(s), last_at: st.last, next_at: next, next: formatLocal(next), error: lv.error };
      if (!s.schedule?.plain) return v;
      const sk = st.skipped;
      const skipped = sk ? { at: sk.due, item: `WI-${sk.item}`, text: `Skipped ${plainWhen(sk.due, now)}: WI-${sk.item} was not finished yet` } : null;
      return { ...v, paused: !!s.schedule.paused, next_words: plainWhen(next, now), skipped };
    });
  }

  /** UI-56: the schedules that were due after `from` and up to `to` and have not run for it, each with its latest such time. */
  dueBetween(from: number, to: number): { source: string; at: number }[] {
    if (!this.e.latest) return [];
    return this.sources().flatMap((s) => {
      const at = s.schedule?.paused ? null : this.pending(s, this.saved(s, to), to);
      return at !== null && at > from ? [{ source: s.id, at }] : [];
    });
  }

  /** ENG-31: Start now: the schedule's task at once, outside its times, also when it is paused. */
  startNow(id: string): Item {
    const s = this.e.global().sources[id];
    if (s?.kind !== 'schedule' || !s.schedule) throw new Error(`there is no schedule called '${id}'`);
    const now = this.e.now();
    const ref = `now:${new Date(now).toISOString()}`;
    const it = this.make(s, now, ref);
    this.e.event(null, 'scheduled', { source: s.id, due: ref, created: it.name, now: true });
    return it;
  }

  private sources(): SourceDef[] {
    return Object.values(this.e.global().sources).filter((s) => s.kind === 'schedule' && s.schedule);
  }

  private liveOf(id: string): Live {
    let lv = this.live.get(id);
    if (!lv) this.live.set(id, (lv = { error: null, retry_at: null }));
    return lv;
  }

  private times(s: SourceDef, st: Saved): Times[] {
    const sc = s.schedule!;
    const weekly = (days: string[], at: string): Times => {
      const [hour, minute] = at.split(':').map(Number);
      return { days: days.map((d) => WEEKDAYS.indexOf(d)), hour, minute };
    };
    if (sc.plain) return sc.plain.map((t) => ('every' in t ? { anchor: st.anchor, step: this.e.clock.ms(t.every) } : weekly(t.days, t.at)));
    if (sc.every) return [{ anchor: sc.start ? parseLocal(sc.start) : st.anchor, step: this.e.clock.ms(sc.every) }];
    return [weekly(sc.days ?? [], sc.at as string)];
  }

  private saved(s: SourceDef, now: number): Saved {
    const key = `schedule:${s.id}`;
    const { every, start, days, at, plain, paused } = s.schedule!;
    // a version 2 schedule keeps the signature it always had; resuming a paused one counts from then
    const sig = JSON.stringify({ every, start, days, at, plain: plain?.map((t) => t.text), paused: paused || undefined });
    const before = JSON.parse(this.e.store.meta(key) ?? 'null') as Saved | null;
    if (before && before.sig === sig) return before;
    // a new or changed schedule counts from now: nothing due before it is caught up
    const st: Saved = { anchor: before?.anchor ?? now, since: now, sig, last: before?.last ?? null, skipped: before?.skipped };
    this.e.store.setMeta(key, JSON.stringify(st));
    return st;
  }

  /** The due time still waiting for its item: the latest one up to now, if it is not done and not before `since`. */
  private pending(s: SourceDef, st: Saved, now: number): number | null {
    const d = latestOf(this.times(s, st), now);
    return d !== null && d >= st.since && (st.last === null || d > st.last) ? d : null;
  }

  private run(s: SourceDef, st: Saved, due: number, lv: Live, now: number) {
    const ref = new Date(due).toISOString();
    try {
      // the due time is the ticket: an item for it already (even a finished one) is never made again
      if (!this.e.store.itemForRef(s.id, ref)) {
        // ENG-31: in version 3 a due time starts no second item while the schedule's last one is unfinished
        const open = s.schedule!.plain ? this.e.store.openItemOfSource(s.id) : undefined;
        if (open) {
          this.e.event(open.id, 'schedule_skipped', { source: s.id, due: ref });
          st.skipped = { due, item: open.id };
        } else {
          const created = this.make(s, due, ref);
          this.e.event(null, 'scheduled', { source: s.id, due: ref, created: created.name });
          st.skipped = null;
        }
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

  /** The schedule's item for a due time, as `tcb create` would make it; `{date}` is the due time's local date. */
  private make(s: SourceDef, due: number, ref: string): Item {
    const it = s.schedule!.item;
    const date = (v: unknown) => (typeof v === 'string' ? v.replaceAll('{date}', localDate(due)) : v);
    return this.e.create({
      title: date(it.title) as string,
      source: s.id,
      source_ref: ref,
      repo: it.repo,
      base_branch: it.base_branch,
      labels: it.labels,
      autonomy: it.autonomy,
      fields: { ...(s.schedule!.plain ? Object.fromEntries(Object.entries(it.fields).map(([k, v]) => [k, date(v)])) : it.fields), scheduled_for: new Date(due).toISOString() },
    });
  }
}

/** `every P7D`, `mon, thu at 09:00`, or version 3's own words: `monday 09:00, 6h`. */
function describe(s: SourceDef): string {
  const sc = s.schedule!;
  if (sc.plain) return sc.plain.map((t) => t.text).join(', ');
  if (sc.every) return `every ${sc.every}${sc.start ? ` from ${sc.start}` : ''}`;
  return `${(sc.days ?? []).join(', ')} at ${sc.at}`;
}
