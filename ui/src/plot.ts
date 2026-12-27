// The shapes of the charts (UI-43), worked out without a browser or a chart library.

import type { Point, Row } from '../../src/observe.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const TIMES = [1, 2, 5, 10, 20, 30, 60, 120, 240, 360, 720].map((m) => m * MIN).concat([1, 2, 4, 6, 10, 14, 20, 30, 60, 100, 200, 400].map((d) => d * DAY));

/** The top of an axis that starts at 0, with its middle and top in words. */
export function scale(max: number, unit: string): { top: number; marks: { v: number; text: string }[] } {
  if (unit === 'share') return { top: 1, marks: [0, 0.5, 1].map((v) => ({ v, text: `${v * 100}%` })) };
  if (unit === 'ms') {
    const top = TIMES.find((t) => t >= max) ?? max;
    return { top, marks: [0, top / 2, top].map((v) => ({ v, text: v ? time(v) : '0' })) };
  }
  // whole things: an even top, so its middle is a whole number too
  const ten = 10 ** Math.floor(Math.log10(Math.max(2, max)));
  const top = [1, 2, 4, 6, 8, 10].map((m) => m * ten).find((t) => t >= max && t % 2 === 0) ?? 10 * ten;
  return { top, marks: [0, top / 2, top].map((v) => ({ v, text: v.toLocaleString('en') })) };
}

function time(ms: number): string {
  if (ms < HOUR) return ms < MIN ? `${ms / 1000} s` : `${ms / MIN} min`;
  return ms < DAY ? `${ms / HOUR} h` : `${ms / DAY} d`;
}

export interface Series {
  title: string;
  /** the slot of its color, 1 to 8; 0: gray */
  color: number;
  points: Point[];
}

/** Steps beyond the seventh share one color and one band: more colors cannot be told apart. */
export const STEP_COLORS = 7;

/** UI-43: one series per step, in the order of the flow; its color is its place in it. */
export function stepSeries(rows: Row[], order: string[]): Series[] {
  const out: Series[] = [];
  const rest: Row[] = [];
  for (const r of rows) {
    const i = order.indexOf(r.keys[0]);
    if (i >= 0 && i < STEP_COLORS) out.push({ title: r.title, color: i + 1, points: r.points });
    else rest.push(r);
  }
  if (rest.length)
    out.push({
      title: rest.length === 1 ? rest[0].title : `Other steps (${rest.map((r) => r.title).join(', ')})`,
      color: 8,
      points: rest[0].points.map((p, i) => {
        const at = rest.map((r) => r.points[i]);
        const v = at.reduce((n, x) => n + (x?.v ?? 0), 0);
        return { ...p, v, text: String(v), items: [...new Set(at.flatMap((x) => x?.items ?? []))] };
      }),
    });
  return out;
}

/** Each series' lower and upper edge per point, stacked in order. */
export function stack(series: Series[]): { from: number; to: number }[][] {
  const base = (series[0]?.points ?? []).map(() => 0);
  return series.map((s) =>
    s.points.map((p, i) => {
      const from = base[i];
      base[i] += p.v ?? 0;
      return { from, to: base[i] };
    }),
  );
}

export const highest = (series: Series[], stacked: boolean): number =>
  stacked ? Math.max(0, ...(stack(series).at(-1) ?? []).map((x) => x.to)) : Math.max(0, ...series.flatMap((s) => s.points.map((p) => p.v ?? 0)));

export interface Box {
  x: number;
  w: number;
}

/** UI-42: the boxes of the steps side by side, or null when they do not fit and stand below each other. */
export function boxes(n: number, width: number, gap = 26, least = 118, most = 190): Box[] | null {
  const w = Math.min(most, (width - gap * (n - 1)) / n);
  if (w < least) return null;
  return Array.from({ length: n }, (_, i) => ({ x: i * (w + gap), w }));
}

export interface Arrow {
  from: number;
  to: number;
  /** 0 is nearest to the boxes */
  lane: number;
}

/** Arrows back below the boxes, each in the nearest lane where it crosses no other. */
export function lanes(backs: { from: number; to: number }[]): Arrow[] {
  const taken: [number, number][][] = [];
  return backs
    .map((b, i) => ({ ...b, i }))
    .sort((a, b) => Math.abs(a.from - a.to) - Math.abs(b.from - b.to))
    .map((b) => {
      const [lo, hi] = [Math.min(b.from, b.to), Math.max(b.from, b.to)];
      let lane = taken.findIndex((l) => l.every(([x, y]) => hi < x || lo > y));
      if (lane < 0) lane = taken.push([]) - 1;
      taken[lane].push([lo, hi]);
      return { from: b.from, to: b.to, lane, i: b.i };
    })
    .sort((a, b) => a.i - b.i)
    .map(({ i: _, ...a }) => a);
}
