// The Observability tab (UI-40..UI-49, specs/metrics.md): seven panels from "where is it stuck" to
// "why". The server works out every figure and sentence; this page lays them out.

import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { SelfReport } from '../../src/footprint.ts';
import type { Figure, Panel, Report, Row, StuckFlow } from '../../src/observe.ts';
import { span } from '../../src/util/span.ts';
import { type View, viewHash, viewQuery } from './address.ts';
import { ago, api, clock, go, plain } from './api.ts';
import { Chart, Legend, Numbers, type Pick, type Picked, RowBars, SelfChart, SplitBars, Spread, TimeChart, useWidth } from './charts.tsx';
import { Md } from './md.tsx';
import { Empty, Hint, Modal, useMore } from './parts.tsx';
import { boxes, lanes, type Series, stepSeries } from './plot.ts';

type Data = Report & { self: SelfReport };

const RANGES = [
  ['7d', 'Last 7 days'],
  ['30d', 'Last 30 days'],
  ['90d', 'Last 90 days'],
  ['change', 'Since the flow last changed'],
];
/** the parts of a task's time, each with its color */
const PARTS: [string, number][] = [['work', 1], ['you', 2], ['system', 3], ['queue', 4]];

const fig = (p: Panel, name: string) => p.figures.find((f) => f.name === name);
const has = (f: Figure | undefined): f is Figure => !!f && !f.missing;

// ------------------------------------------------------------ the filters (UI-41)

function Filters({ view, data }: { view: View; data: Data | null }) {
  const set = (k: keyof View, v: string) => go(viewHash({ ...view, [k]: v || undefined }));
  const choose = (k: keyof View, title: string, all: string, options: { id: string; title: string }[]) => {
    // a single choice is no choice, unless the address already has one
    if (options.length < 2 && !view[k]) return null;
    const known = !view[k] || options.some((o) => o.id === view[k]);
    return (
      <label>
        {title}{' '}
        <select value={view[k] ?? ''} onChange={(e) => set(k, (e.target as HTMLSelectElement).value)}>
          <option value="">{all}</option>
          {(known ? options : [...options, { id: view[k] as string, title: view[k] as string }]).map((o) => (
            <option value={o.id}>{o.title}</option>
          ))}
        </select>
      </label>
    );
  };
  const plain = (xs: string[]) => xs.map((x) => ({ id: x, title: x }));
  const o = data?.options;
  const since = view.since ?? '30d';
  return (
    <div class="stat-controls" role="group" aria-label="Time range and filters">
      <label>
        Time{' '}
        <select value={since} onChange={(e) => set('since', (e.target as HTMLSelectElement).value.replace(/^30d$/, ''))}>
          {!RANGES.some(([v]) => v === since) && <option value={since}>Last {since}</option>}
          {RANGES.map(([v, t]) => (
            <option value={v}>{t}</option>
          ))}
        </select>
      </label>
      {o && choose('flow', 'Flow', 'All flows', o.flows)}
      {o && choose('level', 'Level', 'All levels', plain(o.levels))}
      {o && choose('repo', 'Repository', 'All repositories', plain(o.repos))}
      {o && choose('agent', 'Agent', 'All agents', plain(o.agents))}
      {(view.flow || view.level || view.repo || view.agent) && (
        <button class="ghost" onClick={() => go(viewHash({ since: view.since }))}>
          Clear filters
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------ A. the flow (UI-42)

const LANE = 24;

function Flow({ f, title, onPick }: { f: StuckFlow; title: boolean; onPick: Pick }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const at = width ? boxes(f.steps.length, width) : null;
  const place = (id: string) => f.steps.findIndex((s) => s.step === id);
  const name = (id: string) => f.steps[place(id)]?.title ?? id;
  const arrows = lanes(f.backs.map((b) => ({ from: place(b.from), to: place(b.to) })));
  const most = Math.max(1, ...f.backs.map((b) => b.n));
  const deep = Math.max(-1, ...arrows.map((a) => a.lane)) + 1;
  const times = (n: number) => (n === 1 ? 'once' : `${n} times`);
  return (
    <div class="flow-now" ref={ref}>
      {title && <h3>{f.title}</h3>}
      <p class="says">{f.sentence}</p>
      <ol class={`flow-steps ${at ? 'wide' : 'tall'}`}>
        {f.steps.map((s, i) => (
          <li class={s.bottleneck ? 'worst' : ''} style={at ? { width: `${at[i].w}px` } : undefined}>
            <button
              class="box"
              disabled={!s.now.length}
              onClick={() => onPick({ title: `In ${s.title} now`, items: s.now.map((n) => n.item), notes: Object.fromEntries(s.now.map((n) => [n.item, `${n.text}${n.over ? ', longer than usual' : ''}`])) })}
            >
              {s.bottleneck && <span class="worst-tag">Bottleneck</span>}
              <b class="name">{s.title}</b>
              <span class={`now ${s.now.length ? '' : 'none'}`}>
                {s.now.length ? `${s.now.length} ${s.now.length === 1 ? 'item' : 'items'} now` : 'no item now'}
              </span>
              <span class="muted">{s.usual ? `usually ${s.usual.text}` : 'usual time not known'}</span>
            </button>
            {s.back && s.back.items.length > 0 ? (
              <button class="link" onClick={() => onPick({ title: `Sent back by ${s.title}: ${s.back?.text}`, items: s.back?.items ?? [] })}>
                sent back {s.back.text}
              </button>
            ) : (
              <span class="muted small">{s.back ? 'sent nothing back' : 'no answer yet'}</span>
            )}
            {!at &&
              f.backs
                .filter((b) => b.from === s.step)
                .map((b) => (
                  <button class="link" onClick={() => onPick({ title: `${s.title} back to ${name(b.to)}`, items: b.items })}>
                    ↩ {times(b.n)} back to {name(b.to)}
                  </button>
                ))}
          </li>
        ))}
      </ol>
      {at && deep > 0 && (
        <div class="flow-backs" style={{ height: `${deep * LANE + 20}px` }}>
          <svg width={width} height={deep * LANE + 20} aria-hidden="true">
            {arrows.map((a, i) => {
              // leaves a little right of the middle and arrives a little left of it, so two never touch
              const x1 = at[a.from].x + at[a.from].w * 0.62;
              const x2 = at[a.to].x + at[a.to].w * 0.38;
              const y = 14 + a.lane * LANE;
              const w = 1.5 + (2 * f.backs[i].n) / most;
              return (
                <g>
                  <path d={`M${x1} 0V${y - 6}Q${x1} ${y} ${x1 - 6} ${y}H${x2 + 6}Q${x2} ${y} ${x2} ${y - 6}V7`} stroke-width={w} />
                  <path class="head" d={`M${x2 - 5} 8L${x2} 0L${x2 + 5} 8Z`} />
                </g>
              );
            })}
          </svg>
          {arrows.map((a, i) => {
            const b = f.backs[i];
            const x = (at[a.from].x + at[a.from].w * 0.62 + at[a.to].x + at[a.to].w * 0.38) / 2;
            return (
              <button class="back-n" style={{ left: `${x}px`, top: `${14 + a.lane * LANE}px` }} aria-label={`${name(b.from)} back to ${name(b.to)}: ${times(b.n)}`} onClick={() => onPick({ title: `${name(b.from)} back to ${name(b.to)}`, items: b.items })}>
                ↩ {b.n}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------ figures without a chart of their own

/** what a figure means, and its name in the playbook */
const about = (f: Figure, book: string[]) => [f.text, ...(book.length ? [`In the playbook: ${book.join('; ')}.`] : [])].join(' ');

/** One figure as a tile: its value, what it was, and a small line when enough is behind it. */
function Tile({ f, book, onPick }: { f: Figure; book: string[]; onPick: Pick }) {
  const max = Math.max(...f.points.map((p) => p.v ?? 0));
  const line = f.few || !(max > 0) ? '' : f.points.map((p, i) => (p.v === null ? '' : `${f.points[i - 1]?.v == null ? 'M' : 'L'}${((100 * i) / Math.max(1, f.points.length - 1)).toFixed(1)} ${(26 - (24 * p.v) / max).toFixed(1)}`)).join('');
  return (
    <div class="tile">
      <span class="t">
        <Hint text={about(f, book)}>{f.title}</Hint>
      </span>
      {f.items.length > 0 ? (
        <button class="v" aria-label={`${f.title}: ${f.said}. Show the items`} onClick={() => onPick({ title: `${f.title}: ${f.said}`, items: f.items, yes: f.yes })}>
          {f.said}
        </button>
      ) : (
        <span class="v">{f.said}</span>
      )}
      {f.before && <span class="stat-was">{f.before}</span>}
      {line && (
        <svg viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
          <path d={line} />
        </svg>
      )}
      {f.notes.map((n) => (
        <span class="stat-was">{n}</span>
      ))}
    </div>
  );
}

/** `names` in a sentence as code */
const coded = (text: string) => text.split('`').map((t, i) => (i % 2 ? <code>{t}</code> : t));

function Shell({ p, data, own, children, onPick }: { p: Panel; data: Data; own: string[]; children?: ComponentChildren; onPick: Pick }) {
  const book = (f: Figure) => f.playbook.map((n) => data.playbook[n - 1].name);
  const rest = p.figures.filter((f) => !f.missing && !own.includes(f.name));
  const gaps = p.figures.filter((f) => f.missing);
  const never = data.playbook.filter((x) => x.panel === p.id && !x.metrics.length);
  return (
    <section class="obs-panel" id={`panel-${p.id}`} aria-label={p.question}>
      <h2>{p.question}</h2>
      {p.id !== 'stuck' && p.says.length > 0 && <p class="says">{p.says.join(' ')}</p>}
      {p.notes.map((n) => (
        <p class="stat-scope">{n}</p>
      ))}
      {children}
      {rest.some((f) => f.rows.length > 0) && (
        <div class="charts">
          {rest
            .filter((f) => f.rows.length)
            .map((f) => (
              <Chart title={f.title} text={f.text}>
                <RowBars rows={f.rows} title={f.title} onPick={onPick} />
              </Chart>
            ))}
        </div>
      )}
      {rest.some((f) => !f.rows.length) && (
        <div class="tiles">
          {rest
            .filter((f) => !f.rows.length)
            .map((f) => (
              <Tile f={f} book={book(f)} onPick={onPick} />
            ))}
        </div>
      )}
      {gaps.length + never.length > 0 && (
        <details class="gaps">
          <summary>
            Not measured yet ({gaps.length + never.length})
          </summary>
          <dl>
            {[...Map.groupBy(gaps, (f) => f.missing?.text ?? '')].map(([text, fs]) => (
              <div>
                <dt>
                  {fs.map((f, i) => (
                    <>
                      {i > 0 && ', '}
                      <Hint text={about(f, book(f))}>{f.title}</Hint>
                    </>
                  ))}
                </dt>
                <dd>{coded(text)}</dd>
              </div>
            ))}
            {never.map((x) => (
              <div>
                <dt>{x.name}</dt>
                <dd>{coded(x.missing ?? '')}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  );
}

// ------------------------------------------------------------ B to F

const over = (data: Data) => ({ axis: data.axis, marks: data.marks });
/** a chart's points as a table: a row per stretch of time, a column per series */
const asTable = (series: Series[], say?: (s: Series, i: number) => string) => (
  <Numbers
    head={['Time', ...series.map((s) => s.title)]}
    rows={(series[0]?.points ?? []).map((p, i) => [p.text.slice(0, p.text.indexOf(': ')), ...series.map((s) => say?.(s, i) ?? s.points[i].text.slice(s.points[i].text.indexOf(': ') + 2))])}
  />
);
const Few = ({ n }: { n: string }) => <p class="stat-scope">{n}: too few to draw over time.</p>;

function Time({ p, data, onPick }: { p: Panel; data: Data; onPick: Pick }) {
  const whole = fig(p, 'task_time_split');
  const step = fig(p, 'step_time_split');
  const series = PARTS.flatMap(([part, color]): Series[] => {
    const r = whole?.rows.find((x) => x.keys[0] === part);
    return r ? [{ title: r.title, color, points: r.points }] : [];
  });
  const names = PARTS.map(([part, color]) => ({ color, title: (whole?.rows.find((r) => r.keys[0] === part) ?? step?.rows.find((r) => r.keys[1] === part))?.title.split(': ').at(-1) ?? part }));
  const steps = Map.groupBy(step?.rows ?? [], (r) => r.keys[0]);
  return (
    <>
      {(has(whole) || has(step)) && <Legend series={names} />}
      <div class="charts">
        {has(whole) && (
          <Chart title="An average finished item, start to finish" text={whole.text}>
            {whole.few ? (
              <SplitBars rows={[{ title: 'All finished items', items: whole.items, ...summed(whole.rows) }]} onPick={onPick} />
            ) : (
              <>
                <TimeChart title="Finished items" kind="bars" unit="ms" series={series} {...over(data)} onPick={onPick} />
                {asTable(series)}
              </>
            )}
          </Chart>
        )}
        {has(step) && (
          <Chart title="An average run of each step" text={step.text}>
            <SplitBars rows={[...steps.values()].map((rows) => ({ title: rows[0].title.replace(/: [^:]*$/, ''), items: rows[0].items, ...summed(rows) }))} onPick={onPick} />
            <Numbers head={['Step', ...names.map((n) => n.title)]} rows={[...steps.values()].map((rows) => [rows[0].title.replace(/: [^:]*$/, ''), ...PARTS.map(([part]) => rows.find((r) => r.keys[1] === part)?.text ?? '–')])} />
          </Chart>
        )}
      </div>
    </>
  );
}

/** the parts of one bar and their sum in words */
function summed(rows: Row[]) {
  const parts = PARTS.flatMap(([part, color]) => {
    const r = rows.find((x) => x.keys.at(-1) === part);
    return r?.value?.kind === 'average' ? [{ title: r.title.split(': ').at(-1) as string, color, ms: r.value.mean, text: r.text }] : [];
  });
  return { parts, total: span(parts.reduce((n, p) => n + p.ms, 0)) };
}

function Piling({ p, data, onPick }: { p: Panel; data: Data; onPick: Pick }) {
  const inStep = fig(p, 'tasks_in_step');
  const agents = fig(p, 'agents_at_once');
  const flows = [...Map.groupBy(inStep?.rows ?? [], (r) => r.keys[0].split('\0')[0])];
  const plain = (s: Series, i: number) => String(s.points[i].v ?? 0);
  return (
    <div class="charts">
      {has(inStep) &&
        flows.map(([flow, rows]) => {
          const order = data.steps.filter((s) => s.startsWith(`${flow}\0`));
          const title = data.options.flows.find((f) => f.id === flow)?.title ?? flow;
          const series = stepSeries(rows, order).map((s) => (flows.length > 1 ? { ...s, title: s.title.replaceAll(` (${title})`, '') } : s));
          return (
            <Chart title={flows.length > 1 ? `Items in each step of ${title}` : 'Items in each step'} text={inStep.text}>
              <TimeChart title="Items in each step" kind="area" unit={inStep.unit} series={series} {...over(data)} onPick={onPick} say={plain} />
              <Legend series={series} />
              {asTable(series, plain)}
            </Chart>
          );
        })}
      {has(agents) && (
        <Chart title="Agents at once" text={agents.text}>
          <TimeChart title="Agents at once" kind="line" unit="agents" series={[{ title: 'Agents', color: 1, points: agents.points }]} {...over(data)} onPick={onPick} />
          {asTable([{ title: 'Agents', color: 1, points: agents.points }])}
        </Chart>
      )}
    </div>
  );
}

function Back({ p, data, onPick }: { p: Panel; data: Data; onPick: Pick }) {
  const sent = fig(p, 'step_sent_back');
  const some = (sent?.rows ?? []).filter((r) => r.value?.kind === 'share' && r.value.n > 0);
  const never = (sent?.rows ?? []).filter((r) => !some.includes(r));
  return (
    <>
      {has(sent) && some.length > 0 && (
        <Chart title="Share of items each step sent back" text={sent.text}>
          {sent.few ? (
            <RowBars rows={some} title="Sent back" onPick={onPick} />
          ) : (
            <div class="multiples">
              {some.map((r) => (
                <div>
                  <h4>
                    {r.title}{' '}
                    <span class="muted">
                      {r.text}
                      {r.before && `, ${r.before}`}
                    </span>
                  </h4>
                  <TimeChart small title={`Sent back by ${r.title}`} kind="line" unit="share" series={[{ title: r.title, color: 1, points: r.points }]} {...over(data)} onPick={onPick} />
                </div>
              ))}
            </div>
          )}
          {never.length > 0 && <p class="stat-scope">Sent nothing back: {never.map((r) => r.title).join(', ')}.</p>}
          {!sent.few && asTable(some.map((r) => ({ title: r.title, color: 1, points: r.points })))}
        </Chart>
      )}
      {data.reasons.length > 0 && (
        <Chart title="Why, alike reasons counted together">
          <Reasons data={data} onPick={onPick} />
        </Chart>
      )}
    </>
  );
}

function Reasons({ data, onPick }: { data: Data; onPick: Pick }) {
  const { shown, more } = useMore(data.reasons, 8);
  return (
    <>
      <ul class="reasons">
        {shown.map((r) => (
          <li key={r.key}>
            <button class="count" aria-label={`Show the items sent back for this reason, ${r.n === 1 ? 'once' : `${r.n} times`}`} onClick={() => onPick({ title: `Sent back ${r.n === 1 ? 'once' : `${r.n} times`}: ${plain(r.text).slice(0, 120)}`, items: r.items })}>
              {r.n}×
            </button>
            <details>
              <summary>
                <span class="why">{plain(r.text)}</span> <span class="muted">{r.step}</span>
              </summary>
              <Said said={r.said} data={data} />
            </details>
          </li>
        ))}
      </ul>
      {more}
    </>
  );
}

/** the originals of one reason */
function Said({ said, data }: { said: Report['reasons'][number]['said']; data: Data }) {
  const { shown, more } = useMore(said, 8);
  return (
    <>
      <ul>
        {shown.map((x) => (
          <li class="go">
            <div class="facts">
              <a href={`#/${data.tasks[x.item]?.key}`}>{data.tasks[x.item]?.key}</a>
              <span class="muted">{x.to ? `to ${x.to}, ${ago(x.ts, data.now)}` : ago(x.ts, data.now)}</span>
            </div>
            <Md text={x.text} />
          </li>
        ))}
      </ul>
      {more}
    </>
  );
}

function You({ p, onPick }: { p: Panel; onPick: Pick }) {
  const wait = fig(p, 'approval_wait');
  return has(wait) ? (
    <Chart title="How long each approval waits for you" text={wait.text}>
      <Spread rows={wait.rows} title="Waited for you" onPick={onPick} />
      <p class="stat-scope">The bar is the middle half of the waits, the line in it the median.</p>
    </Chart>
  ) : null;
}

function Merge({ p, data, onPick }: { p: Panel; data: Data; onPick: Pick }) {
  const merged = fig(p, 'pull_requests_merged');
  const back = fig(p, 'changes_reverted');
  if (!has(merged)) return null;
  // the same pull requests counted three ways, so that the parts add up to those that ended
  const points = (n: (i: number) => { v: number; items: number[] }) => merged.points.map((x, i) => ({ ...x, ...n(i), yes: undefined }));
  const at = (i: number) => {
    const r = has(back) ? back.points[i] : undefined;
    return { of: r?.of ?? 0, n: r?.n ?? 0, items: r?.items ?? [], yes: r?.yes ?? [] };
  };
  const series: Series[] = [
    { title: 'Merged and kept', color: 1, points: points((i) => ({ v: at(i).of - at(i).n, items: at(i).items.filter((x) => !at(i).yes.includes(x)) })) },
    { title: 'Merged, then reverted', color: 2, points: points((i) => ({ v: at(i).n, items: at(i).yes })) },
    { title: 'Closed without a merge', color: 5, points: points((i) => ({ v: (merged.points[i].of ?? 0) - (merged.points[i].n ?? 0), items: merged.points[i].items.filter((x) => !merged.points[i].yes?.includes(x)) })) },
  ];
  const plain = (s: Series, i: number) => String(s.points[i].v ?? 0);
  return (
    <Chart title="Pull requests that ended" text={merged.text}>
      {merged.few ? (
        <Few n={`${merged.said} merged`} />
      ) : (
        <>
          <Legend series={series} />
          <TimeChart title="Pull requests that ended" kind="bars" unit="pull requests" series={series} {...over(data)} onPick={onPick} say={plain} />
          {asTable(series, plain)}
        </>
      )}
    </Chart>
  );
}

// ------------------------------------------------------------ G. Towercab itself (UI-49)

function Self({ s, filtered }: { s: SelfReport; filtered: boolean }) {
  return (
    <section class="obs-panel self" aria-label="Towercab itself">
      <h2>
        Towercab itself <span class="muted">{s.period}</span>
      </h2>
      {s.headline.map((x) => (
        <p>{x}</p>
      ))}
      {filtered && <p class="stat-scope">This panel follows only the time range: Towercab's own use is not divided by flow, level, repository or agent.</p>}
      {s.read && (
        <>
          <div class="line-charts">
            {s.charts.map((c) => (
              <SelfChart c={c} axis={s.axis} />
            ))}
          </div>
          <details class="numbers">
            <summary>Now, usual and highest, and each running agent</summary>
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
                      <th scope="row">{r.item ? <a href={`#/${r.item}`}>{r.title}</a> : <Hint text={r.text}>{r.title}</Hint>}</th>
                      {[r.cpu.text, r.memory.text].flatMap((t) => [t.now, t.usual, t.highest]).map((t) => (
                        <td class="stat-v">{t}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
      {s.read && (
        <p class="self-notes">
          <Hint text={s.notes.join(' ')}>Last read {s.read}</Hint>
        </p>
      )}
    </section>
  );
}

// ------------------------------------------------------------ the tasks behind a figure (UI-44)

function Behind({ ids, notes, data }: { ids: number[]; notes?: Picked['notes']; data: Data }) {
  const { shown, more } = useMore(ids.filter((id) => data.tasks[id]).toSorted((a, b) => b - a), 20);
  return (
    <>
      <ul class="behind">
        {shown.map((id) => {
          const t = data.tasks[id];
          return (
            <li class="go">
              <a href={`#/${t.key}`}>
                <span class="key">{t.key}</span> {t.title}
              </a>
              <span class="muted">{notes?.[id] ?? { done: 'finished', dropped: 'dropped', cancelled: 'cancelled', blocked: 'blocked' }[t.status] ?? 'in progress'}</span>
            </li>
          );
        })}
      </ul>
      {more}
    </>
  );
}

function Items({ p, data, onClose }: { p: Picked; data: Data; onClose: () => void }) {
  const list = (ids: number[]) => <Behind ids={ids} notes={p.notes} data={data} />;
  const others = p.yes ? p.items.filter((x) => !p.yes?.includes(x)) : [];
  return (
    <Modal title={p.title} onClose={onClose}>
      {p.yes && p.yes.length > 0 && others.length > 0 ? (
        <>
          <h3>Counted in the share</h3>
          {list(p.yes)}
          <h3>The others</h3>
          {list(others)}
        </>
      ) : p.items.length ? (
        list(p.items)
      ) : (
        <p class="muted">No item is known behind this figure.</p>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------ the page

/** the figures that have a chart of their own in their panel */
const OWN: Record<string, string[]> = {
  stuck: ['step_time'],
  time: ['task_time_split', 'step_time_split'],
  piling: ['tasks_in_step', 'agents_at_once'],
  back: ['step_sent_back'],
  you: ['approval_wait'],
  merge: ['pull_requests_merged'],
};

export function Observability({ view }: { view: View }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [again, setAgain] = useState(0);
  const [picked, setPicked] = useState<Picked | null>(null);
  const query = viewQuery(view);
  useEffect(() => {
    // UI-48: an old link keeps working, under the tab's own address
    if (/^#\/stats/.test(location.hash)) history.replaceState(null, '', `#${viewHash(view)}`);
    let live = true;
    setPicked(null);
    api<Data>('GET', `/api/stats?${query}`)
      .then((d) => live && (setData(d), setError('')))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [query, again]);

  const none = data && data.ever === 0;
  const changes = data?.marks.flatMap((m) => m.text.split('\n')) ?? [];
  const panel = (p: Panel) => {
    if (!data) return null;
    switch (p.id) {
      case 'stuck':
        return data.stuck.map((f) => <Flow f={f} title={data.stuck.length > 1} onPick={setPicked} />);
      case 'time':
        return <Time p={p} data={data} onPick={setPicked} />;
      case 'piling':
        return <Piling p={p} data={data} onPick={setPicked} />;
      case 'back':
        return <Back p={p} data={data} onPick={setPicked} />;
      case 'you':
        return <You p={p} onPick={setPicked} />;
      case 'merge':
        return <Merge p={p} data={data} onPick={setPicked} />;
    }
  };
  return (
    <div class="page wide obs">
      <header class="page-h">
        <h1>Observability</h1>
        <p class="lede">
          {!data ? error || 'Loading…' : none ? '' : `${data.count} ${data.count === 1 ? 'item' : 'items'} ${data.period}.`}
        </p>
        {data && (
          <p class="muted small">
            Read at {clock(data.now)}.{' '}
            <button class="link" onClick={() => setAgain(again + 1)}>
              Read again
            </button>
          </p>
        )}
      </header>
      <Filters view={view} data={data} />
      {error && data && <div class="banner bad">{error}</div>}
      {data?.notes.map((n) => <p class="stat-scope">{n}</p>)}
      {changes.length > 0 && (
        <details class="changes">
          <summary>
            <i class="change-key" /> {changes.length === 1 ? 'The flow changed once in this time' : `The flow changed ${changes.length} times in this time`}
          </summary>
          <ul>
            {changes.map((t) => (
              <li>{t}</li>
            ))}
          </ul>
        </details>
      )}
      {none && <Empty title="Nothing to measure yet">Once items run, this page shows where they get stuck and why.</Empty>}
      {data &&
        !none &&
        data.panels.map((p) => (
          <Shell p={p} data={data} own={OWN[p.id]} onPick={setPicked}>
            {panel(p)}
          </Shell>
        ))}
      {data && <Self s={data.self} filtered={!!(view.flow || view.level || view.repo || view.agent)} />}
      {picked && data && <Items key={picked.title} p={picked} data={data} onClose={() => setPicked(null)} />}
    </div>
  );
}
