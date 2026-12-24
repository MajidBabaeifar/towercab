// ISO 8601 durations (WF-3): PnYnMnWnDTnHnMnS, with fractional seconds.

const RE = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;

export function parseDuration(s: string): number {
  const m = RE.exec(s);
  if (!m || s === 'P' || s.endsWith('T')) throw new Error(`'${s}' is not an ISO 8601 duration like PT30M or P2D`);
  const [, y, mo, w, d, h, mi, se] = m.map((x) => (x ? Number(x) : 0));
  return ((((y * 365 + mo * 30 + w * 7 + d) * 24 + h) * 60 + mi) * 60 + se) * 1000;
}

export function isDuration(s: unknown): boolean {
  if (typeof s !== 'string') return false;
  try {
    parseDuration(s);
    return true;
  } catch {
    return false;
  }
}

/** How long something has lasted, rounded down: "<1 min", "12 min", "3 h", "2 d" (CLI-9). */
export function formatAge(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return '<1 min';
  if (min < 60) return `${min} min`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h`;
  return `${Math.floor(min / (24 * 60))} d`;
}

/** WF-19: a plain duration (`30s`, `5m`, `1h`, `2d`, `1h30m`) as ISO 8601; undefined when it is not one. */
export function plainDuration(s: unknown): string | undefined {
  if (typeof s !== 'string') return undefined;
  const m = /^\s*(?:(\d+)\s*d)?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?\s*$/i.exec(s);
  if (!m || !s.trim() || m.slice(1).every((x) => x === undefined)) return undefined;
  const [d, h, mi, se] = m.slice(1).map((x) => (x ? Number(x) : 0));
  const time = `${h ? `${h}H` : ''}${mi ? `${mi}M` : ''}${se ? `${se}S` : ''}`;
  const iso = `P${d ? `${d}D` : ''}${time ? `T${time}` : ''}`;
  return iso === 'P' ? 'PT0S' : iso;
}
