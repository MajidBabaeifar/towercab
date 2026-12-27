// The Observability tab as data: every panel with its figures, sentences and tasks (specs/metrics.md).
// The page lays it out and `tcb stats` prints it, so both always say the same.

import type { Freshness } from './engine/facts-poller.ts';
import { type Facts, type Filters, type ItemFact, loadFacts, type Part, pick } from './facts.ts';
import { axisTicks } from './footprint.ts';
import { core, DAY, FEW, HOUR, type Kind, type Label, type Metric, METRICS, type PanelId, plural, reasonsOf, type Sample, say, span, type Stretch, tasksOf, type Unit, type Value, valueOf, was, WEEK } from './metrics.ts';
import { PLAYBOOK } from './playbook.ts';
import type { Store } from './store.ts';
import { parseDuration, plainDuration } from './util/duration.ts';
import { periodWords } from './util/span.ts';

export interface Point {
  from: number;
  to: number;
  /** null: nothing happened then */
  v: number | null;
  /** a share's yes and all, for charts that count them */
  n?: number;
  of?: number;
  text: string;
  items: number[];
  /** the tasks a share counts as yes */
  yes?: number[];
}

export interface Row {
  /** the labels, by the metric's `by` */
  keys: string[];
  title: string;
  value: Value | null;
  text: string;
  /** "was 40%", when both times have enough behind them */
  before: string | null;
  items: number[];
  yes?: number[];
  points: Point[];
}

export interface Figure {
  name: string;
  title: string;
  text: string;
  unit: Unit;
  kind: Kind;
  by: Label[];
  playbook: number[];
  value: Value | null;
  /** the value in words, or a dash */
  said: string;
  before: string | null;
  items: number[];
  yes?: number[];
  /** no figure: what is missing and how to supply it (`lacks`), or that nothing happened yet */
  missing: { lacks: boolean; text: string } | null;
  /** MET-45: too few to draw a trend */
  few: boolean;
  /** what else to know about it, such as since when it is recorded */
  notes: string[];
  points: Point[];
  rows: Row[];
}

export interface Panel {
  id: PanelId;
  title: string;
  question: string;
  /** one or two sentences: what stands out */
  says: string[];
  notes: string[];
  figures: Figure[];
}

export interface StuckStep {
  step: string;
  title: string;
  /** its open tasks, longest first */
  now: { item: number; since: number; text: string; over: boolean }[];
  usual: { ms: number; text: string } | null;
  back: { text: string; share: number | null; items: number[] } | null;
  bottleneck: boolean;
}

/** Panel A for one flow (MET-64). */
export interface StuckFlow {
  flow: string;
  title: string;
  steps: StuckStep[];
  backs: { from: string; to: string; n: number; items: number[] }[];
  sentence: string;
}

export interface ReasonRow {
  key: string;
  text: string;
  step: string;
  n: number;
  items: number[];
  /** the reasons in their own words, newest first */
  said: { item: number; ts: number; to: string | null; text: string }[];
}

export interface PlaybookView {
  n: number;
  name: string;
  panel: PanelId;
  metrics: string[];
  /** in words; null when nothing can be said yet */
  said: string | null;
  missing: string | null;
}

export interface TaskRef {
  key: string;
  title: string;
  flow: string;
  status: string;
}

export interface Report {
  now: number;
  /** `change` or a length of time in milliseconds */
  since: number | 'change';
  /** "in the last 30 days" */
  period: string;
  axis: { from: number; to: number; ticks: { ts: number; text: string }[] };
  filters: Filters;
  options: { flows: { id: string; title: string }[]; levels: string[]; repos: string[]; agents: string[] };
  /** every step of every flow as `flow\0step`, in the order of the flow as it is now */
  steps: string[];
  /** tasks that ran a step or ended in this time, and all there ever were */
  count: number;
  ever: number;
  notes: string[];
  marks: { ts: number; text: string }[];
  stuck: StuckFlow[];
  panels: Panel[];
  reasons: ReasonRow[];
  playbook: PlaybookView[];
  tasks: Record<string, TaskRef>;
}

export interface ReportOptions extends Filters {
  now: number;
  /** milliseconds, or `change`: since the flow last changed (30 days) */
  since?: number | 'change';
  /** when GitHub and the plugins last answered (MET-77) */
  github?: ({ name: string; unread?: boolean } & Freshness)[];
  plugins?: ({ name: string } & Freshness)[];
}

export const PANELS: { id: PanelId; title: string; question: string }[] = [
  { id: 'stuck', title: 'The flow now', question: 'Where is it stuck?' },
  { id: 'time', title: 'Time', question: 'Where does the time go?' },
  { id: 'piling', title: 'Work in progress', question: 'Is work piling up?' },
  { id: 'back', title: 'Work that comes back', question: 'Why does work come back?' },
  { id: 'you', title: 'Your approvals', question: 'Am I the bottleneck?' },
  { id: 'merge', title: 'After merge', question: 'What happened after merge?' },
];

export const PART_TITLES: Record<Part, string> = { work: 'Agents working', you: 'Waiting for you', system: 'Waiting for checks or other systems', queue: 'Waiting in a queue' };
const DOING: Record<Part, string> = { work: 'being worked on', you: 'waiting for you', system: 'waiting for checks or another system', queue: 'waiting for a free agent slot' };

/** CLI-18: `--since 30d` (or ISO 8601), or `change`; 30 days when not given. */
export function parseSince(s: string | null | undefined): number | 'change' {
  if (!s) return 30 * DAY;
  if (s === 'change') return s;
  let ms = Number.NaN;
  try {
    ms = parseDuration(plainDuration(s) ?? s);
  } catch {
    /* said below */
  }
  if (!(ms > 0)) throw new Error(`'${s}' is not a length of time; write it like 30d, 7d or 12h, or \`change\` for since the flow last changed`);
  return ms;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');
const date = (ts: number) => `${new Date(ts).getDate()} ${MONTHS[new Date(ts).getMonth()]}`;
const clock = (ts: number) => `${p2(new Date(ts).getHours())}:${p2(new Date(ts).getMinutes())}`;
const ago = (ts: number, now: number) => (now - ts < 60_000 ? 'just now' : `${span(now - ts)} ago`);
const quote = (s: string) => `"${s}"`;

// ------------------------------------------------------------ time (MET-44, MET-61)

interface Slice {
  from: number;
  to: number;
  weeks: number;
  /** the time before: as long as the time shown, with records from its start */
  equal?: boolean;
  has(item: ItemFact | null, ts: number): boolean;
}

const SIZES = [1, 3, 6, 12, 24, 72, 168, 336, 720, 2160].map((h) => h * HOUR);

/** Equal stretches that end now, at most `most` of them. */
function buckets(from: number, to: number, most: number): { from: number; to: number }[] {
  const size = SIZES.find((s) => (to - from) / s <= most) ?? Math.ceil((to - from) / most);
  const out: { from: number; to: number }[] = [];
  for (let end = to; end > from; end -= size) out.unshift({ from: Math.max(from, end - size), to: end });
  return out;
}

const when = (b: { from: number; to: number }) => (b.to - b.from < DAY ? `${date(b.from)} ${clock(b.from)} to ${clock(b.to)}` : b.to - b.from <= DAY ? date(b.from) : `${date(b.from)} to ${date(b.to)}`);

// ------------------------------------------------------------ the report

export function observe(store: Store, o: ReportOptions): Report {
  return observeFacts(loadFacts(store, o.now), o);
}

export function observeFacts(all: Facts, o: ReportOptions): Report {
  const { now } = o;
  const since = o.since ?? 30 * DAY;
  const newest = [...all.versions.values()].reverse();
  const flowTitle = (flow: string) => newest.find((v) => v.routes.has(flow))?.routes.get(flow)?.title ?? flow;
  // a flow may be asked for by its title
  const known = new Set([...all.items.map((i) => i.flow), ...(newest[0]?.routes.keys() ?? [])]);
  const flow = o.flow === undefined || known.has(o.flow) ? o.flow : ([...known].find((f) => flowTitle(f) === o.flow) ?? o.flow);
  const filters: Filters = { flow, level: o.level, repo: o.repo, agent: o.agent };
  const f = pick(all, filters);

  // the time asked for, no further back than the first task
  const first = Math.min(...all.items.map((i) => i.created), now);
  const change = since === 'change' ? f.changes.at(-1) : undefined;
  const notes: string[] = [];
  let slice: Slice;
  let before: Slice | null = null;
  let period: string;
  const inside = (from: number, to: number) => (_: ItemFact | null, ts: number) => ts >= from && ts <= to;
  if (since === 'change') {
    if (change) {
      // MET-44: a task keeps the version it began with, so its version tells which side it is on
      period = `since the flow changed on ${date(change.ts)}`;
      slice = { from: change.ts, to: now, weeks: (now - change.ts) / WEEK, has: (i, ts) => (i ? i.version >= change.version : ts >= change.ts) };
      before = { from: first, to: change.ts, weeks: Math.max(HOUR, change.ts - first) / WEEK, has: (i, ts) => (i ? i.version < change.version : ts < change.ts) };
      notes.push(`Compared with the tasks before that change: ${change.text}.`);
    } else {
      period = 'since the first task';
      slice = { from: first, to: now, weeks: (now - first) / WEEK, has: () => true };
      notes.push('The flow has not changed since its first task, so there is nothing before to compare with.');
    }
  } else {
    const words = periodWords(since);
    period = `in the last ${words}`;
    const from = Math.max(now - since, Math.min(first, now - Math.min(since, DAY)));
    slice = { from, to: now, weeks: (now - from) / WEEK, has: inside(now - since, now) };
    const was0 = Math.max(now - 2 * since, first);
    if (was0 < now - since) before = { from: was0, to: now - since, weeks: (now - since - was0) / WEEK, equal: first <= now - 2 * since, has: (_, ts) => ts >= now - 2 * since && ts < now - since };
    if (from > now - since + (since / 10) && all.items.length) notes.push(`Towercab has records since ${date(first)}.`);
  }
  if (slice.to - slice.from < HOUR) slice.from = slice.to - HOUR;

  const manyFlows = new Set(f.items.map((i) => i.flow)).size > 1;
  const stageTitle = (at: string) => {
    const [fl, s] = at.split('\0');
    const title = newest.find((v) => v.routes.get(fl)?.stages.includes(s))?.stages.get(s)?.title ?? s;
    return s ? title : 'an earlier step';
  };
  const withFlow = (title: string, at: string) => (manyFlows ? `${title} (${flowTitle(at.split('\0')[0])})` : title);
  const approvalStage = new Map(all.approvals.map((a) => [`${a.item.flow}\0${a.ref}`, a.stage]));
  const titleOf = (label: Label, key: string): string => {
    switch (label) {
      case 'step':
        return withFlow(stageTitle(key), key);
      case 'to':
        return stageTitle(key);
      case 'part':
        return PART_TITLES[key as Part];
      case 'approval': {
        const [fl, ref] = key.split('\0');
        const at = approvalStage.get(key) ?? ref;
        const v = newest.find((x) => x.routes.has(fl));
        return withFlow(v?.kind === 3 || at === ref ? `Before ${stageTitle(`${fl}\0${ref}`)}` : `${ref} (in ${stageTitle(`${fl}\0${at}`)})`, key);
      }
      case 'at_once':
        return key === '1' ? '1 agent' : `${key} agents`;
      case 'source':
        return newest.find((v) => v.sources.has(key))?.sources.get(key)?.title ?? (key || 'Not said');
      default:
        return key;
    }
  };
  // steps in the order of the flow as it is now; names it no longer has follow
  const flowOrder = [...new Set([...(newest[0]?.routes.keys() ?? []), ...f.items.map((i) => i.flow)])];
  const lines = new Map(flowOrder.map((fl) => [fl, newest.find((v) => v.routes.has(fl))?.routes.get(fl)?.stages ?? []]));
  const stepRank = (at: string) => {
    const [fl, s] = at.split('\0');
    const i = (lines.get(fl) ?? []).indexOf(s);
    return flowOrder.indexOf(fl) * 1000 + (i < 0 ? 999 : i);
  };
  const rank = (label: Label, key: string, n: number): number => {
    if (label === 'step' || label === 'to') return stepRank(key);
    if (label === 'approval') return stepRank(`${key.split('\0')[0]}\0${approvalStage.get(key) ?? ''}`);
    if (label === 'part') return ['work', 'you', 'system', 'queue'].indexOf(key);
    return label === 'at_once' ? Number.parseInt(key, 10) : -n;
  };

  const tasks: Report['tasks'] = {};
  const ids = (xs: { item: ItemFact | null }[]): number[] => {
    const out = new Set<number>();
    for (const x of xs)
      if (x.item) {
        out.add(x.item.id);
        tasks[x.item.id] ??= { key: x.item.key, title: x.item.title, flow: flowTitle(x.item.flow), status: x.item.status };
      }
    return [...out];
  };

  const yesOf = (m: Metric, xs: Sample[]): { yes?: number[] } => (m.kind === 'share' ? { yes: ids(xs.filter((x) => x.v)) } : {});

  const read = new Map(METRICS.map((m) => [m, m.of?.(f, all) ?? []]));
  const samplesOf = (m: Metric, agent = filters.agent): Sample[] => (read.get(m) ?? []).filter((s) => !m.agent || agent === undefined || !!s.agents?.includes(agent));

  // MET-60: GitHub and plugins may know of things from before the first task; the charts start there
  const start = [...read.values()].flat().reduce((t, s) => (s.ts < t && slice.has(s.item, s.ts) ? s.ts : t), slice.from);
  const bars = buckets(start, slice.to, 14);
  const fine = buckets(start, slice.to, 45);
  // for the same reason a rate is over the time its own samples cover, when that is longer
  const weeksOf = (s: Slice, xs: Sample[]) => xs.reduce((n, x) => Math.max(n, (s.to - x.ts) / WEEK), s.weeks);

  const series = (m: Metric, xs: Sample[]): Point[] => {
    const sorted = [...xs].sort((a, b) => a.ts - b.ts);
    let i = 0;
    return bars.map((b, n) => {
      const mine: Sample[] = [];
      while (i < sorted.length && (sorted[i].ts < b.to || n === bars.length - 1)) mine.push(sorted[i++]);
      const v = m.kind === 'per_week' || m.kind === 'count' ? { kind: 'count' as const, n: mine.length } : valueOf(m, mine, 1);
      return { ...b, v: v ? core(v) : null, ...(v?.kind === 'share' ? { n: v.n, of: v.of, ...yesOf(m, mine) } : {}), text: `${when(b)}: ${v ? say(v, m.unit) : 'nothing'}`, items: ids(mine) };
    });
  };

  /** how many stretches were open: at the end of each bucket, or for agents the most during it */
  const levels = (m: Metric, xs: Stretch[]): Point[] => {
    const peak = m.unit === 'agents';
    return fine.map((b) => {
      const open = xs.filter((x) => (peak ? x.from < b.to : x.from <= b.to) && (x.to === null || (peak ? x.to > b.from : x.to > b.to)));
      const n = peak ? most(open, b.from) : open.length;
      return { ...b, v: n, text: `${date(b.to)} ${clock(b.to)}: ${plural(n, m.unit === 'agents' ? 'agent' : 'task')}`, items: ids(open) };
    });
  };

  const rowsOf = <T extends { row: string[] }>(m: Metric, xs: T[]): { keys: string[]; xs: T[] }[] => {
    const by = new Map<string, T[]>();
    for (const x of xs) {
      const k = x.row.join('\u0001');
      const l = by.get(k);
      if (l) l.push(x);
      else by.set(k, [x]);
    }
    return [...by.values()]
      .map((g) => ({ keys: g[0].row, xs: g }))
      .sort((a, b) => m.by.reduce((n, l, i) => n || rank(l, a.keys[i], a.xs.length) - rank(l, b.keys[i], b.xs.length), 0) || a.keys.join().localeCompare(b.keys.join()));
  };

  const figure = (m: Metric): Figure => {
    const base = { name: m.name, title: m.title, text: m.text, unit: m.unit, kind: m.kind, by: m.by, playbook: m.playbook ?? [] };
    const notes: string[] = [];
    if (filters.agent !== undefined && !m.agent) notes.push('For every agent: this figure does not follow the agent filter.');
    if (m.recorded && all.waits_since !== null && all.waits_since > slice.from) notes.push(`Recorded since ${date(all.waits_since)}.`);
    const lacks = m.from === 'github' ? (githubLacks(all, o.github ?? []) ?? m.lacks?.(all) ?? null) : (m.lacks?.(all) ?? null);
    const none = (): Figure => ({ ...base, value: null, said: '–', before: null, items: [], missing: { lacks: lacks !== null, text: lacks ?? m.none }, few: true, notes, points: [], rows: [] });
    if (lacks !== null) return none();
    const split = (keys: string[]) => m.by.map((l, i) => titleOf(l, keys[i])).join(m.by.includes('to') ? ' → ' : ' · ');

    if (m.stretches) {
      const xs = m.stretches(f, all).filter((x) => (since === 'change' ? slice.has(x.item, x.from) : true) && (x.to === null || x.to > slice.from) && x.from <= slice.to);
      if (!xs.length) return none();
      const level = (ss: Stretch[]): Value => ({ kind: 'level', n: ss.filter((x) => x.to === null || x.to > slice.to).length, most: most(ss, slice.from) });
      const row = (keys: string[], ss: Stretch[]): Row => {
        const value = level(ss);
        return { keys, title: split(keys), value, text: say(value, m.unit), before: null, items: ids(ss), points: levels(m, ss) };
      };
      const value = level(xs);
      return { ...base, value, said: say(value, m.unit), before: null, items: ids(xs), missing: null, few: false, notes, points: m.by.length ? [] : levels(m, xs), rows: m.by.length ? rowsOf(m, xs).map((g) => row(g.keys, g.xs)) : [] };
    }

    const every = samplesOf(m);
    const mine = every.filter((s) => slice.has(s.item, s.ts));
    if (!mine.length) return none();
    // what was not recorded yet cannot be compared with
    const prior = m.recorded && before && all.waits_since !== null && before.from < all.waits_since ? null : before;
    const earlier = prior ? every.filter((s) => prior.has(s.item, s.ts)) : [];
    const weeks = weeksOf(slice, mine);
    const priorWeeks = prior ? weeksOf(prior, earlier) : 0;
    const value = valueOf(m, mine, weeks) as Value;
    const past = rowsOf(m, earlier);
    return {
      ...base,
      value,
      said: say(value, m.unit),
      before: was(value, prior ? valueOf(m, earlier, priorWeeks) : null, m, !!prior?.equal),
      items: ids(mine),
      ...yesOf(m, mine),
      missing: null,
      few: tasksOf(mine) < FEW,
      notes,
      points: m.name === 'repositories_scheduled' ? [] : series(m, mine),
      rows: m.by.length
        ? rowsOf(m, mine).map((g) => {
            const v = valueOf(m, g.xs, weeks) as Value;
            const p = past.find((x) => x.keys.join('\u0001') === g.keys.join('\u0001'));
            return { keys: g.keys, title: split(g.keys), value: v, text: say(v, m.unit), before: was(v, p && prior ? valueOf(m, p.xs, priorWeeks) : null, m, !!prior?.equal), items: ids(g.xs), ...yesOf(m, g.xs), points: series(m, g.xs) };
          })
        : [],
    };
  };

  const figures = METRICS.map((m) => ({ m, fig: figure(m) }));
  const fig = (name: string) => figures.find((x) => x.m.name === name)?.fig as Figure;

  // A follows no agent: a task is at a step whoever works there
  const metric = (name: string) => METRICS.find((m) => m.name === name) as Metric;
  const whole = (name: string) => (filters.agent === undefined ? fig(name) : { ...fig(name), rows: rowsOf(metric(name), samplesOf(metric(name), undefined).filter((s) => slice.has(s.item, s.ts))).map((g) => {
    const v = valueOf(metric(name), g.xs, slice.weeks) as Value;
    return { keys: g.keys, title: '', value: v, text: say(v, metric(name).unit), before: null, items: ids(g.xs), points: [] };
  }) });
  const stuck = stuckFlows(f, { now, lines, flowTitle, stageTitle, ids, period, times: whole('step_time'), sent: whole('step_sent_back'), to: whole('sent_back_to'), split: whole('step_time_split') });

  // MET-68: alike reasons of this time, most frequent first
  const reasonRows: ReasonRow[] = reasonsOf(f)
    .map((g) => ({ g, runs: g.runs.filter((r) => slice.has(r.item, r.end as number) && (filters.agent === undefined || r.agents.includes(filters.agent))) }))
    .filter((x) => x.runs.length)
    .sort((a, b) => b.runs.length - a.runs.length || (b.runs.at(-1)?.end ?? 0) - (a.runs.at(-1)?.end ?? 0))
    .slice(0, 20)
    .map(({ g, runs }) => ({
      key: g.key,
      text: g.text,
      step: withFlow(stageTitle(`${g.flow}\0${g.step}`), g.flow),
      n: runs.length,
      items: ids(runs),
      said: runs.toReversed().slice(0, 10).map((r) => ({ item: r.item.id, ts: r.end as number, to: r.to ? stageTitle(`${g.flow}\0${r.to}`) : null, text: r.why || 'It gave no reason.' })),
    }));

  const panels: Panel[] = PANELS.map((p) => {
    const figs = figures.filter((x) => x.m.panel === p.id).map((x) => x.fig);
    const notes: string[] = [];
    if (filters.agent !== undefined) {
      const follows = figures.some((x) => x.m.panel === p.id && x.m.agent) && p.id !== 'stuck';
      if (!follows) {
        notes.push('This panel does not follow the agent filter: it is about tasks, whoever worked on them.');
        for (const x of figs) x.notes = x.notes.filter((n) => !n.startsWith('For every agent'));
      }
    }
    if (p.id === 'time') {
      const rough = f.items.some((i) => i.rough && ((i.ended ?? now) >= slice.from));
      if (rough) notes.push(`Queue time ${all.waits_since === null ? '' : `before ${date(all.waits_since)} `}is a rough figure: Towercab did not record it then, so it is worked out from when the agent started.`);
    }
    // MET-77: wherever figures from GitHub are shown; what the plugins bring in is all in F
    if (p.id === 'merge') notes.push(...freshness(o, now));
    else if (figures.some((x) => x.m.panel === p.id && x.m.from === 'github' && !x.fig.missing)) notes.push(...freshness({ github: o.github?.map((g) => ({ ...g, unread: false })) }, now));
    return { ...p, says: [], notes, figures: figs };
  });
  const panel = (id: PanelId) => panels.find((p) => p.id === id) as Panel;
  panel('stuck').says = stuck.map((s) => (stuck.length > 1 ? `${s.title}: ${s.sentence}` : s.sentence));
  panel('time').says = saysTime(fig('task_time_split'));
  panel('back').says = saysBack(fig('step_sent_back'), reasonRows);
  panel('you').says = saysYou(fig('approval_wait'), fig('approved_as_is'));
  panel('merge').says = saysMerge(fig('changes_reverted'), fig('change_failures'));

  // MET-74, MET-75
  const playbook = PLAYBOOK.map((r): PlaybookView => {
    const mine = figures.filter((x) => x.m.playbook?.includes(r.n));
    const said = mine.filter((x) => !x.fig.missing).map((x) => `${x.fig.title}: ${x.fig.said}`);
    return { n: r.n, name: r.name, panel: mine[0]?.m.panel ?? 'merge', metrics: mine.map((x) => x.m.name), said: said.length ? said.join('; ') : null, missing: r.never ?? (said.length ? null : [...new Set(mine.map((x) => x.fig.missing?.text))].join(' ')) };
  });

  const active = new Set<number>();
  for (const r of f.runs) if (slice.has(r.item, r.start)) active.add(r.item.id);
  for (const i of f.items) if (i.ended !== null && slice.has(i, i.ended)) active.add(i.id);
  return {
    now,
    since,
    period,
    axis: { from: start, to: slice.to, ticks: axisTicks(start, slice.to) },
    filters,
    options: {
      flows: [...new Set([...flowOrder.filter((x) => known.has(x)), ...known])].map((id) => ({ id, title: flowTitle(id) })),
      levels: [...new Set([...(newest[0]?.levels ?? []), ...all.items.map((i) => i.level)])].filter(Boolean),
      repos: [...new Set(all.items.map((i) => i.repo))].filter(Boolean).sort(),
      agents: [...new Set(all.agentRuns.map((a) => a.agent))].sort(),
    },
    steps: [...lines].flatMap(([fl, line]) => line.map((s) => `${fl}\0${s}`)),
    count: active.size,
    ever: all.items.length,
    notes,
    marks: marks(f, start, slice.to),
    stuck,
    panels,
    reasons: reasonRows,
    playbook,
    tasks,
  };
}

/** The most stretches open at one moment at or after `from`. */
function most(xs: { from: number; to: number | null }[], from: number): number {
  // at the same moment an end comes before a start, so one task moving on is not two
  const edges = xs.flatMap((x) => [[Math.max(x.from, from), 1], ...(x.to === null ? [] : [[x.to, -1]])] as [number, number][]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let n = 0;
  let top = 0;
  for (const [, d] of edges) top = Math.max(top, (n += d));
  return top;
}

/** MET-62: changes in the time shown; those close together share a mark. */
function marks(f: Facts, from: number, to: number): Report['marks'] {
  const out: Report['marks'] = [];
  const close = (to - from) / 60;
  for (const c of f.changes) {
    if (c.ts < from || c.ts > to) continue;
    const last = out.at(-1);
    const text = `${date(c.ts)} ${clock(c.ts)} · ${c.text}`;
    if (last && c.ts - last.ts < close) last.text += `\n${text}`;
    else out.push({ ts: c.ts, text });
  }
  return out;
}

function githubLacks(f: Facts, github: ({ name: string } & Freshness)[]): string | null {
  if (f.prs.length) return null;
  if (!f.opened.length) return 'Towercab has opened no pull request for these tasks. A flow whose step opens it (`github: open_pull_request`) fills this.';
  const error = github.find((g) => g.error)?.error;
  return error ? `GitHub has not answered yet: ${error}` : 'GitHub has not been asked yet. Towercab asks a minute after it starts, and then about every 15 minutes.';
}

/** MET-77: how old the figures from elsewhere are. */
function freshness(o: Pick<ReportOptions, 'github' | 'plugins'>, now: number): string[] {
  return [...(o.github ?? []).map((x) => ({ ...x, who: `GitHub (${x.name})`, unread: x.unread })), ...(o.plugins ?? []).map((x) => ({ ...x, who: quote(x.name), unread: false }))].flatMap((x) => {
    const why = x.error?.replace(/\.$/, '');
    if (x.at === null) return why ? [`${x.who} has not answered yet: ${why}.`] : [];
    const more = x.unread ? [`${x.who}: older commits of the main branch are still being read, so a revert among them can be missing.`] : [];
    return [why && !why.includes(' left out: ') ? `${x.who} last answered ${ago(x.at, now)}, so its figures are that old. The last try failed: ${why}.` : `${x.who} last answered ${ago(x.at, now)}${why ? `, with ${why}` : ''}.`, ...more];
  });
}

// ------------------------------------------------------------ A. where is it stuck (MET-64)

interface StuckInput {
  now: number;
  lines: Map<string, string[]>;
  flowTitle(f: string): string;
  stageTitle(at: string): string;
  ids(xs: { item: ItemFact | null }[]): number[];
  period: string;
  times: { rows: Row[] };
  sent: { rows: Row[] };
  to: { rows: Row[] };
  split: { rows: Row[] };
}

function stuckFlows(f: Facts, x: StuckInput): StuckFlow[] {
  const out: StuckFlow[] = [];
  const row = (rows: Row[], at: string) => rows.find((r) => r.keys[0] === at);
  for (const [flow, line] of x.lines) {
    const items = f.items.filter((i) => i.flow === flow);
    const open = items.filter((i) => i.at !== null);
    const ran = x.times.rows.some((r) => r.keys[0].startsWith(`${flow}\0`));
    if (!open.length && !ran) continue;
    // a step the flow no longer has is shown while a task is still in it
    const steps = [...line, ...new Set(open.map((i) => i.at?.step as string).filter((s) => s && !line.includes(s)))];
    const over = new Map<string, number>();
    const nodes = steps.map((step): StuckStep => {
      const at = `${flow}\0${step}`;
      const usual = usualTime(f, x.times.rows, at);
      const here = open.filter((i) => i.at?.step === step).sort((a, b) => (a.at?.since ?? 0) - (b.at?.since ?? 0));
      const late = (i: ItemFact) => usual !== null && x.now - (i.at?.since ?? x.now) > Math.max(1.5 * usual, usual + 5 * 60_000);
      over.set(step, here.filter(late).reduce((n, i) => n + (x.now - (i.at?.since ?? x.now)) - (usual ?? 0), 0));
      x.ids(here.map((item) => ({ item })));
      const back = row(x.sent.rows, at);
      return {
        step,
        title: x.stageTitle(at),
        now: here.map((i) => ({ item: i.id, since: i.at?.since ?? x.now, text: `${DOING[i.at?.state ?? 'work']}, here for ${span(x.now - (i.at?.since ?? x.now))}`, over: late(i) })),
        usual: usual === null ? null : { ms: usual, text: span(usual) },
        back: back?.value?.kind === 'share' ? { text: back.text, share: back.value.tasks >= FEW ? back.value.n / back.value.of : null, items: [...new Set(x.to.rows.filter((r) => r.keys[0] === at).flatMap((r) => r.items))] } : null,
        bottleneck: false,
      };
    });
    // MET-64: no run of the step ever ended, so nobody can say whether a task is late there
    const unknown = nodes.filter((n) => !n.usual).flatMap((n) => n.now.map((t) => ({ ...t, node: n }))).sort((a, b) => a.since - b.since);
    const known = nodes.reduce((n, s) => n + s.now.length, 0) - unknown.length;
    const lone = unknown.length === 1;
    const doing = DOING[open.find((i) => i.id === unknown[0]?.item)?.at?.state ?? 'work'];
    const uncompared = !unknown.length
      ? ''
      : `${lone ? 'One task has' : `${unknown.length} tasks are in a step that no task has finished yet. The longest has`} been in ${quote(unknown[0].node.title)} for ${span(x.now - unknown[0].since)}, ${doing}. There is nothing to compare ${lone ? 'that' : 'them'} with yet${lone ? ', because no task has finished this step' : ''}.`;
    const worst = [...nodes].sort((a, b) => (over.get(b.step) ?? 0) - (over.get(a.step) ?? 0))[0];
    let sentence: string;
    if (worst && (over.get(worst.step) ?? 0) > 0) {
      worst.bottleneck = true;
      const late = worst.now.filter((n) => n.over);
      const states = new Map<Part, number>();
      for (const n of late) {
        const s = open.find((i) => i.id === n.item)?.at?.state ?? 'work';
        states.set(s, (states.get(s) ?? 0) + 1);
      }
      const [state, n] = [...states].sort((a, b) => b[1] - a[1])[0];
      const longest = span(x.now - late[0].since);
      const all = late.length === 1 ? 'It is' : n === late.length ? 'They are' : `${n} of them ${n === 1 ? 'is' : 'are'}`;
      sentence =
        late.length === 1
          ? `${quote(worst.title)} is the bottleneck: a task has been there for ${longest}, and ${worst.usual?.text} is usual. ${all} ${DOING[state]}.`
          : `${quote(worst.title)} is the bottleneck: ${late.length} tasks are there longer than usual, the longest for ${longest}, and ${worst.usual?.text} is usual. ${all} ${DOING[state]}.`;
      if (uncompared) sentence += ` ${uncompared}`;
    } else {
      // nothing is late: where the time went says where to look
      const calm = uncompared
        ? `${uncompared}${known ? ` The other ${known === 1 ? 'open task is' : `${known} open tasks are`} within the usual time of ${known === 1 ? 'its' : 'their'} step.` : ''}`
        : known
          ? `Nothing is stuck: ${known === 1 ? 'the open task is' : `all ${known} open tasks are`} within the usual time of ${known === 1 ? 'its' : 'their'} step.`
          : 'No task is in the flow now.';
      const total = new Map<string, { sum: number; by: [Part, number][] }>();
      for (const r of x.split.rows) {
        const [fl, s] = r.keys[0].split('\0');
        if (fl !== flow || r.value?.kind !== 'average') continue;
        const t = total.get(s) ?? { sum: 0, by: [] };
        t.sum += r.value.mean * r.value.count;
        t.by.push([r.keys[1] as Part, r.value.mean * r.value.count]);
        total.set(s, t);
      }
      const [step, t] = [...total].sort((a, b) => b[1].sum - a[1].sum)[0] ?? [];
      const node = nodes.find((n) => n.step === step);
      if (unknown.length && x.now - unknown[0].since > Math.max(DAY, ...nodes.map((n) => n.usual?.ms ?? 0))) {
        // over a day, and longer than any step usually takes: the sentence is about this one
        unknown[0].node.bottleneck = true;
        sentence = calm;
      } else if (node && t && t.sum > 0) {
        node.bottleneck = true;
        const top = t.by.sort((a, b) => b[1] - a[1])[0][0];
        sentence = `${calm} Most time ${x.period} went to ${quote(node.title)}, mainly ${{ work: 'agents working', you: 'waiting for you', system: 'waiting for checks or another system', queue: 'waiting for a free agent slot' }[top]}.`;
      } else sentence = calm;
    }
    out.push({
      flow,
      title: x.flowTitle(flow),
      steps: nodes,
      backs: x.to.rows
        .filter((r) => r.keys[0].startsWith(`${flow}\0`))
        .map((r) => ({ from: r.keys[0].split('\0')[1], to: r.keys[1].split('\0')[1], n: r.value?.kind === 'count' ? r.value.n : 0, items: r.items }))
        .filter((b) => steps.includes(b.from) && steps.includes(b.to)),
      sentence,
    });
  }
  return out;
}

/** The usual time in a step: of the time shown, or of all time when no run ended in it. */
function usualTime(f: Facts, rows: Row[], at: string): number | null {
  const v = rows.find((r) => r.keys[0] === at)?.value;
  if (v?.kind === 'time') return v.median;
  const ms = f.runs.filter((r) => r.end !== null && `${r.item.flow}\0${r.step}` === at).map((r) => (r.end as number) - r.start).sort((a, b) => a - b);
  return ms.length ? ms[Math.floor(ms.length / 2)] : null;
}

// ------------------------------------------------------------ what stands out (MET-46)

function saysTime(split: Figure): string[] {
  const parts = split.rows.flatMap((r) => (r.value?.kind === 'average' ? [{ part: r.keys[0] as Part, ms: r.value.mean, n: r.value.count }] : []));
  const sum = parts.reduce((n, p) => n + p.ms, 0);
  if (!sum) return [];
  const top = parts.reduce((a, b) => (b.ms > a.ms ? b : a));
  const what = { work: 'agents working', you: 'waiting for you', system: 'waiting for checks or other systems', queue: 'waiting for a free agent slot' }[top.part];
  return [`A finished task took ${span(sum)} on average; ${span(top.ms)} of it went to ${what}.`];
}

function saysBack(sent: Figure, reasons: ReasonRow[]): string[] {
  const said: string[] = [];
  const top = sent.rows.flatMap((r) => (r.value?.kind === 'share' && r.value.n ? [{ r, v: r.value }] : [])).sort((a, b) => b.v.n - a.v.n || b.v.n / b.v.of - a.v.n / a.v.of)[0];
  if (top) said.push(`${quote(top.r.title)} sends work back most: ${top.v.n} of ${plural(top.v.of, 'task')}.`);
  else if (!sent.missing) said.push('No step sent work back in this time.');
  if (reasons[0]?.n > 1) said.push(`The most frequent reason, ${reasons[0].n} times: ${quote(reasons[0].text.length > 140 ? `${reasons[0].text.slice(0, 139)}…` : reasons[0].text.replace(/\.$/, ''))}.`);
  return said;
}

function saysYou(wait: Figure, as: Figure): string[] {
  const said: string[] = [];
  const place = (t: string) => (t.startsWith('Before ') ? `before ${quote(t.slice(7))}` : `at ${quote(t)}`);
  const slow = wait.rows.flatMap((r) => (r.value?.kind === 'time' ? [{ r, v: r.value }] : [])).sort((a, b) => b.v.median - a.v.median)[0];
  if (slow) said.push(`Tasks wait longest for you ${place(slow.r.title)}: ${span(slow.v.median)} in the middle case.`);
  const always = as.rows.find((r) => r.value?.kind === 'share' && r.value.tasks >= FEW && r.value.n === r.value.of);
  if (always?.value?.kind === 'share') said.push(`You approved all ${always.value.of} approvals ${place(always.title)} as they were, so a level could stop asking there.`);
  return said;
}

function saysMerge(reverted: Figure, failed: Figure): string[] {
  if (reverted.value?.kind !== 'share') return [];
  const { n, of } = reverted.value;
  const more = failed.value?.kind === 'share' ? failed.value.n - n : 0;
  return [`${n ? `${n} of ${plural(of, 'merged pull request')} ${n === 1 ? 'was' : 'were'} reverted` : `None of ${plural(of, 'merged pull request')} was reverted`}${more > 0 ? `, and ${plural(more, 'more merged task')} had an incident` : ''}.`];
}

// ------------------------------------------------------------ as text (CLI-18)

/** The report as plain text: per panel the sentences first, then every figure. */
export function formatReport(r: Report): string {
  const out: string[] = [];
  const on = [r.filters.flow && `flow ${r.options.flows.find((x) => x.id === r.filters.flow)?.title ?? r.filters.flow}`, r.filters.level && `level ${r.filters.level}`, r.filters.repo && `repository ${r.filters.repo}`, r.filters.agent && `agent ${r.filters.agent}`].filter(Boolean);
  if (!r.ever) return 'No tasks yet, so there is nothing to measure.';
  if (!r.count && on.length) return `No task matches ${on.join(', ')} ${r.period}.`;
  out.push(`${plural(r.count, 'task')} ${r.period}${on.length ? ` (${on.join(', ')})` : ''}`, ...r.notes, '');
  if (r.marks.length) out.push('Changes in this time:', ...r.marks.flatMap((m) => m.text.split('\n').map((t) => `  ${t}`)), '');
  const table = (head: string[], body: string[][]) => {
    const width = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
    return [head, ...body].map((cols) => `  ${cols.map((x, i) => (i === cols.length - 1 ? x : x.padEnd(width[i]))).join('   ')}`.trimEnd());
  };
  const withWas = (text: string, before: string | null) => (before ? `${text} (${before})` : text);
  for (const [i, p] of r.panels.entries()) {
    out.push(`${String.fromCharCode(65 + i)}. ${p.question}`, ...p.says, ...p.notes);
    if (p.id === 'stuck')
      for (const s of r.stuck) out.push(...table([s.title, 'Now', 'Usual time', 'Sent back'], s.steps.map((n) => [`${n.bottleneck ? '▶ ' : '  '}${n.title}`, String(n.now.length), n.usual?.text ?? '–', n.back?.text ?? '–'])));
    const have = p.figures.filter((f) => !f.missing);
    const single = have.filter((f) => !f.rows.length);
    if (single.length) out.push(...table(['Figure', 'Value'], single.map((f) => [f.title, withWas(f.said, f.before)])));
    for (const f of have.filter((x) => x.rows.length && x.name !== 'step_time_split')) out.push(...table([f.title, ''], f.rows.map((x) => [x.title, withWas(x.text, x.before)])));
    const split = have.find((x) => x.name === 'step_time_split');
    if (split) {
      const steps = [...new Set(split.rows.map((x) => x.keys[0]))];
      const cell = (step: string, part: string) => split.rows.find((x) => x.keys[0] === step && x.keys[1] === part)?.text ?? '–';
      out.push(...table([split.title, ...Object.values(PART_TITLES)], steps.map((s) => [split.rows.find((x) => x.keys[0] === s)?.title.split(' · ')[0] ?? s, ...Object.keys(PART_TITLES).map((q) => cell(s, q))])));
    }
    if (p.id === 'back' && r.reasons.length) out.push(...table(['Why', 'Times', 'Step'], r.reasons.slice(0, 8).map((x) => [x.text.length > 100 ? `${x.text.slice(0, 99)}…` : x.text, String(x.n), x.step])));
    const gaps = p.figures.filter((f) => f.missing);
    // one line per reason, with every figure that lacks the same
    const why = Map.groupBy(gaps, (f) => f.missing?.text ?? '');
    if (gaps.length) out.push('  Not measured:', ...[...why].map(([text, fs]) => `    ${fs.map((f) => f.title).join(', ')}: ${text}`));
    out.push(...r.playbook.filter((x) => x.panel === p.id && !x.metrics.length).map((x) => `    ${x.name}: ${x.missing}`), '');
  }
  return out.join('\n').trimEnd();
}
