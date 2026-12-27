// Lengths of time in plain words.

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/** "<1 min", "12 min", "3 h 5 min", "2 d 4 h". */
export function span(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return '<1 min';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 && h < 10 ? `${h} h ${min % 60} min` : `${h} h`;
  return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`;
}

/** "30 days", "1 day", "12 hours". */
export function periodWords(ms: number): string {
  const d = Math.round(ms / DAY);
  if (d >= 1) return d === 1 ? 'day' : `${d} days`;
  const h = Math.max(1, Math.round(ms / HOUR));
  return h === 1 ? 'hour' : `${h} hours`;
}
