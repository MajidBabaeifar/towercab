// Due times of a schedule source (WF-18), in the server's local time.

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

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

/** `2026-12-28`, the local date that fills `{date}` in a scheduled item's title. */
export function localDate(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
