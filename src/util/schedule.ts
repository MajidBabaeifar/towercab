// Due times of a schedule source (WF-18, WF-30), in the server's local time.

import { parseDuration, plainDuration } from './duration.ts';

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** WF-30: the forms `every` takes, for the error that shows them */
export const EVERY_FORMS = '30m, 6h, day 09:00, weekday 09:00, monday 09:00, or a list of these';

/** WF-30: one `every` as a person writes it: an interval, or days of the week at a time of day. */
export type PlainTime = { text: string; every: string } | { text: string; days: string[]; at: string };

/** `30m`, `6h`, `day 09:00`, `weekday 9:00`, `monday 09:00` (or `mon`); undefined when it is none of these. */
export function readEvery(v: unknown): PlainTime | undefined {
  if (typeof v !== 'string') return undefined;
  const text = v.trim().replace(/\s+/g, ' ');
  const every = plainDuration(text);
  if (every) return parseDuration(every) > 0 ? { text, every } : undefined;
  const m = /^(\w+) (\d{1,2}):(\d{2})$/.exec(text.toLowerCase());
  if (!m || Number(m[2]) > 23 || Number(m[3]) > 59) return undefined;
  const w = m[1];
  const days =
    w === 'day'
      ? WEEKDAYS
      : w === 'weekday'
        ? WEEKDAYS.slice(1, 6)
        : WEEKDAYS.includes(w) || DAY_NAMES.includes(w)
          ? [WEEKDAYS[Math.max(WEEKDAYS.indexOf(w), DAY_NAMES.indexOf(w))]]
          : undefined;
  return days && { text, days, at: `${m[2].padStart(2, '0')}:${m[3]}` };
}

/** The due times of several schedules together: the latest of their latest, the soonest of their next. */
export function latestOf(ts: Times[], now: number): number | null {
  return ts.reduce<number | null>((best, t) => {
    const d = latestDue(t, now);
    return d !== null && (best === null || d > best) ? d : best;
  }, null);
}

export function nextOf(ts: Times[], now: number): number {
  return Math.min(...ts.map((t) => nextDue(t, now)));
}

/** `every` from an anchor, or weekdays at a time of day. */
export type Times = { anchor: number; step: number } | { days: number[]; hour: number; minute: number };

/** `YYYY-MM-DD[THH:MM[:SS]]` as a local time; NaN when it is not a real date. */
export function parseLocal(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (!m) return Number.NaN;
  const [y, mo, d, h, mi, se] = m.slice(1).map((x) => (x ? Number(x) : 0));
  const t = new Date(y, mo - 1, d, h, mi, se);
  return t.getFullYear() === y && t.getMonth() === mo - 1 && t.getDate() === d && t.getHours() === h ? t.getTime() : Number.NaN;
}

/** The weekday `off` days from `now`'s date, at the given time. */
function dayAt(now: number, off: number, hour: number, minute: number): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + off);
  d.setHours(hour, minute, 0, 0);
  return d;
}

/** The last due time at or before `now`, or null when there is none yet. */
export function latestDue(t: Times, now: number): number | null {
  if ('anchor' in t) return now < t.anchor ? null : t.anchor + Math.floor((now - t.anchor) / t.step) * t.step;
  for (let off = 0; off >= -7; off--) {
    const d = dayAt(now, off, t.hour, t.minute);
    if (t.days.includes(d.getDay()) && d.getTime() <= now) return d.getTime();
  }
  return null;
}

/** The first due time after `now`. */
export function nextDue(t: Times, now: number): number {
  if ('anchor' in t) return now < t.anchor ? t.anchor : (latestDue(t, now) as number) + t.step;
  for (let off = 0; off <= 7; off++) {
    const d = dayAt(now, off, t.hour, t.minute);
    if (t.days.includes(d.getDay()) && d.getTime() > now) return d.getTime();
  }
  throw new Error('a weekly schedule has no weekdays');
}

/** `2026-12-28 09:00 mon`: a local time for `tcb status`. */
export function formatLocal(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${localDate(ms)} ${p(d.getHours())}:${p(d.getMinutes())} ${WEEKDAYS[d.getDay()]}`;
}

/** UI-29: a local time in words, from `now`: `Today 14:30`, `Tomorrow 09:00`, `Monday 09:00`, `Monday 4 January 09:00`. */
export function plainWhen(ms: number, now: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`;
  const start = (t: number) => {
    const x = new Date(t);
    x.setHours(0, 0, 0, 0);
    return x.getTime();
  };
  // whole days between the two dates, right through a clock change
  const days = Math.round((start(ms) - start(now)) / 86_400_000);
  const name = DAY_NAMES[d.getDay()].replace(/^./, (c) => c.toUpperCase());
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days > 1 && days < 7) return `${name} ${time}`;
  return `${name} ${d.getDate()} ${d.toLocaleString('en-GB', { month: 'long' })} ${time}`;
}

/** `2026-12-28`, the local date that fills `{date}` in a scheduled item's title. */
export function localDate(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
