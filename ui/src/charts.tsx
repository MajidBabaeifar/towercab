// The charts of the Observability tab (UI-43..UI-46). Labels are text beside the drawing, so they keep
// their size in a narrow window; every stretch of time is a button that opens the tasks behind it.

import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { SelfReport } from '../../src/footprint.ts';
import type { Report, Row } from '../../src/observe.ts';
import { Hint, useMore } from './parts.tsx';
import { highest, scale, type Series, stack } from './plot.ts';

/** What was clicked, and the tasks behind it. */
export interface Picked {
  title: string;
  items: number[];
  /** for a share: the tasks it counts */
  yes?: number[];
  /** a line per task, such as what it waits for */
  notes?: Record<number, string>;
}
export type Pick = (p: Picked) => void;

/** The width there is, followed as the window changes. */
export function useWidth<T extends HTMLElement>(): [{ current: T | null }, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setWidth(el.clientWidth);
    read();
    const o = new ResizeObserver(read);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return [ref, width];
}

export function Legend({ series }: { series: { title: string; color: number }[] }) {
  return (
    <ul class="legend">
      {series.map((s) => (
        <li>
          <i class={`swatch c${s.color}`} />
          {s.title}
        </li>
      ))}
    </ul>
  );
}

/** Every chart has its numbers as a table (UI-43). */
export function Numbers({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <details class="numbers">
      <summary>Show the numbers</summary>
      <div class="stats-scroll">
        <table class="stats">
          <thead>
            <tr>
              {head.map((h) => (
                <th scope="col">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([first, ...rest]) => (
              <tr>
                <th scope="row">{first}</th>
                {rest.map((c) => (
                  <td>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

const after = (text: string) => text.slice(text.indexOf(': ') + 2);
const before = (text: string) => text.slice(0, text.indexOf(': '));

/** Figures over time: stacked bars or areas, or lines, with the changes of the flow marked. */
export function TimeChart({
  title,
  series,
  unit,
  kind,
  axis,
  marks,
  onPick,
  small,
  say,
}: {
  title: string;
  series: Series[];
  unit: string;
  kind: 'bars' | 'area' | 'line';
  axis: Report['axis'];
  marks: Report['marks'];
  onPick: Pick;
  small?: boolean;
  /** a point's value in words, when not its own text */
  say?: (s: Series, i: number) => string;
}) {
  const [at, setAt] = useState<number | null>(null);
  const [area, width] = useWidth<HTMLDivElement>();
  const points = series[0]?.points ?? [];
  const stacked = kind !== 'line';
  const { top, marks: ys } = scale(highest(series, stacked), unit);
  const x = (ts: number) => (100 * (ts - axis.from)) / (axis.to - axis.from);
  const y = (v: number) => 100 - (100 * v) / top;
  const mid = (i: number) => (x(points[i].from) + x(points[i].to)) / 2;
  const edges = stack(series);
  const words = (s: Series, i: number) => say?.(s, i) ?? after(s.points[i].text);
  // as many dates as fit beside each other
  const every = Math.max(1, Math.ceil((axis.ticks.length * 64) / Math.max(1, width)));
  const shown = at === null ? null : points[at];
  const pick = (i: number) => {
    const items = [...new Set(series.flatMap((s) => s.points[i].items))];
    const yes = series.length === 1 ? series[0].points[i].yes : undefined;
    if (items.length) onPick({ title: `${title}, ${before(points[i].text)}`, items, yes });
  };
  const keys = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (e.target as HTMLElement)[step > 0 ? 'nextElementSibling' : 'previousElementSibling'] as HTMLElement | null;
    if (next?.matches('.hit')) next.focus();
  };
  return (
    <div class={`time-chart ${small ? 'small' : ''}`} role="group" aria-label={title}>
      <div class="line-plot">
        {ys.map((m) => (
          <span class="line-y" style={{ top: `${y(m.v)}%` }}>
            {m.text}
          </span>
        ))}
        <div class="line-area" ref={area} onPointerLeave={() => setAt(null)} onKeyDown={keys}>
          {ys.map((m) => (
            <span class="line-grid" style={{ top: `${y(m.v)}%` }} />
          ))}
          {kind === 'bars' &&
            points.map((_, i) => (
              <span class="stack" style={{ left: `${mid(i)}%`, width: `min(24px, ${(0.7 * (x(points[i].to) - x(points[i].from))).toFixed(2)}%)` }}>
                {series.map((s, k) => {
                  const e = edges[k][i];
                  return e.to > e.from ? <i class={`c${s.color}`} style={{ bottom: `${(100 * e.from) / top}%`, height: `${(100 * (e.to - e.from)) / top}%` }} /> : null;
                })}
              </span>
            ))}
          {kind !== 'bars' && (
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              {series.map((s, k) => {
                if (kind === 'area') {
                  const e = edges[k];
                  if (!e.length) return null;
                  // level over each stretch: whole tasks, so no slopes between two counts
                  const edge = (side: 'from' | 'to') => e.flatMap((p, i) => [points[i].from, points[i].to].map((ts) => `${x(ts).toFixed(2)} ${y(p[side]).toFixed(2)}`));
                  const [upper, lower] = [edge('to'), edge('from').reverse()];
                  return <path class={`band c${s.color}`} d={`M${[...upper, ...lower].join('L')}Z`} />;
                }
                // a stretch in which nothing happened breaks the line; one alone is a dot
                let d = '';
                let dots = '';
                s.points.forEach((p, i) => {
                  if (p.v === null) return;
                  const starts = s.points[i - 1]?.v == null;
                  if (starts && s.points[i + 1]?.v == null) dots += `M${mid(i).toFixed(2)} ${y(p.v).toFixed(2)}h0.01`;
                  else d += `${starts ? 'M' : 'L'}${mid(i).toFixed(2)} ${y(p.v).toFixed(2)}`;
                });
                return (
                  <>
                    <path class={`c${s.color}`} d={d} />
                    <path class={`alone c${s.color}`} d={dots} />
                  </>
                );
              })}
            </svg>
          )}
          {marks.map((m) => (
            <span class="change" style={{ left: `${x(m.ts)}%` }} title={m.text} />
          ))}
          {shown && at !== null && <span class="line-at" style={{ left: `${mid(at)}%` }} />}
          {points.map((p, i) => (
            <button
              class="hit"
              style={{ left: `${x(p.from)}%`, width: `${x(p.to) - x(p.from)}%` }}
              tabIndex={i === points.length - 1 ? 0 : -1}
              aria-label={`${before(p.text)}: ${series.map((s) => `${series.length > 1 ? `${s.title} ` : ''}${words(s, i)}`).join(', ')}`}
              onPointerEnter={() => setAt(i)}
              onFocus={() => setAt(i)}
              onBlur={() => setAt(null)}
              onClick={() => pick(i)}
            />
          ))}
          {axis.ticks.filter((_, i) => i % every === 0).map((t) => (
            <span class="line-x" style={{ left: `${x(t.ts)}%` }}>
              {t.text}
            </span>
          ))}
          {shown && at !== null && (
            <div class={`tip ${mid(at) > 50 ? 'left' : ''}`} style={mid(at) > 50 ? { right: `${100 - mid(at)}%` } : { left: `${mid(at)}%` }}>
              <b>{before(shown.text)}</b>
              {series.map((s, k) =>
                (s.points[at].v ?? 0) > 0 || series.length < 5 ? (
                  <span key={k}>
                    {series.length > 1 && <i class={`swatch c${s.color}`} />}
                    {series.length > 1 && `${s.title}: `}
                    {words(s, at)}
                  </span>
                ) : null,
              )}
              {marks
                .filter((m) => m.ts >= shown.from && m.ts <= shown.to)
                .map((m) => (
                  <span class="tip-mark">{m.text}</span>
                ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Rows with a bar: a share, or a part of the highest. */
export function RowBars({ rows, title, onPick }: { rows: Row[]; title: string; onPick: Pick }) {
  const max = Math.max(1, ...rows.map((r) => (r.value?.kind === 'count' ? r.value.n : 0)));
  const width = (r: Row) => (r.value?.kind === 'share' ? (r.value.of ? r.value.n / r.value.of : 0) : r.value?.kind === 'count' ? r.value.n / max : null);
  const { shown, more } = useMore(rows, 12);
  return (
    <>
      <ul class="row-bars">
        {shown.map((r) => {
          const w = width(r);
          return (
            <li>
              <button onClick={() => onPick({ title: `${title}: ${r.title}, ${r.text}`, items: r.items, yes: r.yes })}>
                <span class="t">{r.title}</span>
                {w !== null && (
                  <span class="gauge" aria-hidden="true">
                    <i style={{ width: `${100 * w}%` }} />
                  </span>
                )}
                <span class="v">
                  {r.text}
                  {r.before && <span class="stat-was">, {r.before}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {more}
    </>
  );
}

/** One bar per step, split into its parts. */
export function SplitBars({ rows, onPick }: { rows: { title: string; items: number[]; total: string; parts: { title: string; color: number; ms: number; text: string }[] }[]; onPick: Pick }) {
  const max = Math.max(1, ...rows.map((r) => r.parts.reduce((n, p) => n + p.ms, 0)));
  const { shown, more } = useMore(rows, 12);
  return (
    <>
      <ul class="row-bars split">
        {shown.map((r) => (
          <li>
            <button title={r.parts.filter((p) => p.ms > 0).map((p) => `${p.title}: ${p.text}`).join('\n')} onClick={() => onPick({ title: `${r.title}: ${r.total} on average`, items: r.items })}>
              <span class="t">{r.title}</span>
              <span class="gauge" role="img" aria-label={r.parts.map((p) => `${p.title}: ${p.text}`).join(', ')}>
                {r.parts.map((p) => (p.ms > 0 ? <i class={`c${p.color}`} style={{ width: `${(100 * p.ms) / max}%` }} /> : null))}
              </span>
              <span class="v">{r.total}</span>
            </button>
          </li>
        ))}
      </ul>
      {more}
    </>
  );
}

/** The middle half of the waits as a bar, the median as a line, and the slowest in words. */
export function Spread({ rows, title, onPick }: { rows: Row[]; title: string; onPick: Pick }) {
  const times = rows.flatMap((r) => (r.value?.kind === 'time' ? [{ r, v: r.value }] : []));
  const max = Math.max(1, ...times.map(({ v }) => v.high)) * 1.05;
  const { shown, more } = useMore(times, 12);
  return (
    <>
      <ul class="row-bars">
        {shown.map(({ r, v }) => (
          <li>
            <button onClick={() => onPick({ title: `${title}: ${r.title}`, items: r.items })}>
              <span class="t">{r.title}</span>
              <span class="gauge spread" aria-hidden="true">
                <i style={{ left: `${(100 * v.low) / max}%`, width: `max(4px, ${(100 * (v.high - v.low)) / max}%)` }} />
                <b style={{ left: `${(100 * v.median) / max}%` }} />
              </span>
              <span class="v">
                {r.text}
                {r.before && <span class="stat-was">, {r.before}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {more}
    </>
  );
}

/** One line over time of what Towercab itself uses (UI-49). */
export function SelfChart({ c, axis }: { c: SelfReport['charts'][number]; axis: SelfReport['axis'] }) {
  const [at, setAt] = useState<number | null>(null);
  const x = (ts: number) => (100 * Math.min(1, Math.max(0, (ts - axis.from) / (axis.to - axis.from)))).toFixed(2);
  const y = (v: number) => (100 - (100 * v) / c.max).toFixed(2);
  let line = '';
  let alone = '';
  c.points.forEach((p, i) => {
    if (p.v == null) return;
    const starts = c.points[i - 1]?.v == null;
    if (starts && c.points[i + 1]?.v == null) alone += `M${x(p.ts)} ${y(p.v)}h0.01`;
    else line += `${starts ? 'M' : 'L'}${x(p.ts)} ${y(p.v)}`;
  });
  const near = (e: PointerEvent) => {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const ts = axis.from + ((e.clientX - box.left) / box.width) * (axis.to - axis.from);
    let best = 0;
    c.points.forEach((p, i) => {
      if (Math.abs(p.ts - ts) < Math.abs(c.points[best].ts - ts)) best = i;
    });
    setAt(best);
  };
  const p = at == null ? undefined : c.points[at];
  return (
    <figure class={`line-chart whose-${c.whose}`} aria-label={`${c.title}: ${c.text}`} role="img">
      <figcaption>
        {c.title} <span class="muted">{p?.text}</span>
      </figcaption>
      <div class="line-plot">
        {c.marks.map((m) => (
          <span class="line-y" style={{ top: `${y(m.v)}%` }}>
            {m.text}
          </span>
        ))}
        <div class="line-area" onPointerMove={near} onPointerDown={near} onPointerLeave={() => setAt(null)}>
          {c.marks.map((m) => (
            <span class="line-grid" style={{ top: `${y(m.v)}%` }} />
          ))}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path d={line} />
            <path class="alone" d={alone} />
          </svg>
          {!line && !alone && <span class="line-none muted">Nothing read yet</span>}
          {p && <span class="line-at" style={{ left: `${x(p.ts)}%` }} />}
          {p?.v != null && <span class="line-dot" style={{ left: `${x(p.ts)}%`, top: `${y(p.v)}%` }} />}
          {axis.ticks.map((t) => (
            <span class="line-x" style={{ left: `${x(t.ts)}%` }}>
              {t.text}
            </span>
          ))}
        </div>
      </div>
    </figure>
  );
}

export function Chart({ title, text, children }: { title: string; text?: string; children: ComponentChildren }) {
  return (
    <div class="chart">
      <h3>{text ? <Hint text={text}>{title}</Hint> : title}</h3>
      {children}
    </div>
  );
}
