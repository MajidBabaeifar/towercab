// How it's going (UI-30, specs/metrics.md): each flow's steps, approvals, levels and agents over
// time, under the names the owner gave them. The server writes every figure and sentence; this page
// only lays them out: what stands out first, then calm tables, a simple bar at most. The last section,
// Towercab itself (UI-36), has the only charts.

import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { ago, api, type FlowStats, type Stats, type SelfChart, type SelfStats, type StatCell, type StatTable } from './api.ts';
import { Empty } from './parts.tsx';

const PERIODS = [
  ['7d', '7 days'],
  ['30d', '30 days'],
  ['90d', '90 days'],
];
const KEY = 'tcb.stats';

function remembered(): { flow?: string; since: string; compare: 'period' | 'change' } {
  try {
    return { since: '30d', compare: 'period', ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { since: '30d', compare: 'period' };
  }
}

function Cell({ c }: { c: StatCell | undefined }) {
  if (!c) return <td class="muted">–</td>;
  return (
    <td>
      <div class="stat-v">{c.text}</div>
      {c.bar != null && (
        <div class="stat-bar" aria-hidden="true">
          <span style={{ width: `${Math.round(c.bar * 100)}%` }} />
        </div>
      )}
      {c.before && <div class="stat-was">{c.before}</div>}
    </td>
  );
}

function Table({ t, now }: { t: StatTable; now: number }) {
  // the flow's own figures are one row: read down, not across
  if (t.per === 'flow') {
    const row = t.rows[0];
    return (
      <section class="block">
        <h2>{t.title}</h2>
        <table class="stats">
          <tbody>
            {t.columns.map((c) => (
              <tr>
                <th scope="row" title={c.text}>
                  {c.title}
                </th>
                <Cell c={row?.cells[c.id]} />
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  }
  return (
    <section class="block">
      <h2>
        {t.title} <span class="muted">{t.text}</span>
      </h2>
      <div class="stats-scroll">
        <table class="stats">
          <thead>
            <tr>
              <th />
              {t.columns.map((c) => (
                <th scope="col" title={c.text}>
                  {c.title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r) => (
              <tr>
                <th scope="row">{r.title}</th>
                {t.columns.map((c) => (
                  <Cell c={r.cells[c.id]} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {t.notes.map((n) => (
        <div class="stat-notes">
          <h3>Why {n.title} sent work back, newest first</h3>
          <ul>
            {n.items.map((x) => (
              <li>
                <a href={`#/${x.item}`}>{x.item}</a>
                <span class="muted">
                  {x.to ? ` · to ${x.to}` : ''} · {ago(x.ts, now)}
                </span>
                <div>{x.text}</div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function Flow({ f, now }: { f: FlowStats; now: number }) {
  return (
    <>
      <p class="stat-scope">
        {f.now.tasks} {f.now.tasks === 1 ? 'task' : 'tasks'} {f.now.label}
        {f.before ? ` · ${f.before.tasks} ${f.before.label}` : ''}. Figures from fewer than five tasks are counts, without a percentage or a trend.
      </p>
      {f.note && <p class="stat-scope">{f.note}</p>}
      {f.tables.map((t) => (
        <Table t={t} now={now} />
      ))}
    </>
  );
}

/** One line over time. The labels are text beside the drawing, so they keep their size in a narrow window. */
function LineChart({ c, axis }: { c: SelfChart; axis: SelfStats['axis'] }) {
  const [at, setAt] = useState<number | null>(null);
  const x = (ts: number) => (100 * Math.min(1, Math.max(0, (ts - axis.from) / (axis.to - axis.from)))).toFixed(2);
  const y = (v: number) => (100 - (100 * v) / c.max).toFixed(2);
  // a stretch without readings breaks the line; one alone is a dot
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

/** UI-36: what Towercab itself uses, apart from its agents. */
function Self({ s, period }: { s: SelfStats; period: ComponentChildren }) {
  return (
    <section class="block self">
      <h2>
        Towercab itself <span class="muted">{s.period}</span>
      </h2>
      {s.headline.map((x) => (
        <p>{x}</p>
      ))}
      {period && <div class="stat-controls">{period}</div>}
      {s.read && (
        <>
          <div class="stats-scroll">
            <table class="stats">
              <thead>
                <tr>
                  <th />
                  {['CPU now', 'Usual', 'Highest', 'Memory now', 'Usual', 'Highest'].map((t) => (
                    <th scope="col">{t}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {s.rows.map((r) => (
                  <tr>
                    <th scope="row" title={r.text}>
                      {r.item ? <a href={`#/${r.item}`}>{r.title}</a> : r.title}
                    </th>
                    {[r.cpu.text, r.memory.text].flatMap((t) => [t.now, t.usual, t.highest]).map((t) => (
                      <td class="stat-v">{t}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div class="line-charts">
            {s.charts.map((c) => (
              <LineChart c={c} axis={s.axis} />
            ))}
          </div>
        </>
      )}
      <p class="self-notes">
        {s.read && `Last read ${s.read}. `}
        {s.notes.join(' ')}
      </p>
    </section>
  );
}

export function StatsPage({ now }: { now: number }) {
  const [opts, setOpts] = useState(remembered);
  const [data, setData] = useState<Stats | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(opts));
    } catch {
      /* the choice is only a convenience */
    }
    let live = true;
    api<Stats>('GET', `/api/stats?since=${opts.since}&compare=${opts.compare}`)
      .then((d) => live && (setData(d), setError('')))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [opts.since, opts.compare]);

  const f = data?.flows.find((x) => x.flow === opts.flow) ?? data?.flows[0];
  const period = (
    <label>
      Period{' '}
      <select value={opts.since} onChange={(e) => setOpts({ ...opts, since: (e.target as HTMLSelectElement).value })}>
        {PERIODS.map(([v, t]) => (
          <option value={v}>{t}</option>
        ))}
      </select>
    </label>
  );
  return (
    <div class="page wide stats-page">
      <header class="page-h">
        <a href="#/" class="muted back">
          ← Today
        </a>
        <h1>How it's going</h1>
        <p class="lede">{f ? f.headline.join(' ') : data ? 'No tasks yet, so there is nothing to measure. Each flow and step is measured from its first run.' : error || 'Loading…'}</p>
      </header>
      {data && data.flows.length > 0 && (
        <div class="stat-controls">
          {data.flows.length > 1 && (
            <label>
              Flow{' '}
              <select value={f?.flow} onChange={(e) => setOpts({ ...opts, flow: (e.target as HTMLSelectElement).value })}>
                {data.flows.map((x) => (
                  <option value={x.flow}>{x.title}</option>
                ))}
              </select>
            </label>
          )}
          <div class="seg" role="group" aria-label="Compare with">
            <button class={opts.compare === 'period' ? 'sel' : ''} aria-pressed={opts.compare === 'period'} onClick={() => setOpts({ ...opts, compare: 'period' })}>
              Against the period before
            </button>
            <button class={opts.compare === 'change' ? 'sel' : ''} aria-pressed={opts.compare === 'change'} onClick={() => setOpts({ ...opts, compare: 'change' })}>
              Before and after the flow last changed
            </button>
          </div>
          {opts.compare === 'period' && period}
        </div>
      )}
      {error && data && <div class="banner bad">{error}</div>}
      {f ? <Flow f={f} now={now} /> : data && <Empty title="Nothing to measure yet">Once tasks run, each step of your flow shows here under its own name. Nothing needs setting up.</Empty>}
      {data?.self && <Self s={data.self} period={f && opts.compare === 'period' ? null : period} />}
    </div>
  );
}
