// How it's going (UI-30, specs/metrics.md): each flow's steps, approvals, levels and agents over
// time, under the names the owner gave them. The server writes every figure and sentence; this page
// only lays them out: what stands out first, then calm tables, a simple bar at most.

import { useEffect, useState } from 'preact/hooks';
import { ago, api, type FlowStats, type Stats, type StatCell, type StatTable } from './api.ts';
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
          {opts.compare === 'period' && (
            <label>
              Period{' '}
              <select value={opts.since} onChange={(e) => setOpts({ ...opts, since: (e.target as HTMLSelectElement).value })}>
                {PERIODS.map(([v, t]) => (
                  <option value={v}>{t}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {error && data && <div class="banner bad">{error}</div>}
      {f ? <Flow f={f} now={now} /> : data && <Empty title="Nothing to measure yet">Once tasks run, each step of your flow shows here under its own name. Nothing needs setting up.</Empty>}
    </div>
  );
}
