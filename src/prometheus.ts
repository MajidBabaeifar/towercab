// MET-80..MET-84: the figures of the Observability tab in the text format that Prometheus reads. Every
// metric comes from `METRICS`, so a new entry there is offered here too. Nothing runs until somebody
// reads the address (server.ts), and nothing is ever sent.

import { type Facts, loadFacts } from './facts.ts';
import { FRESH } from './footprint.ts';
import { DAY, type Label, type Metric, METRICS, type Sample, tasksOf, valueOf } from './metrics.ts';
import type { Store } from './store.ts';

/** MET-84: the most series offered, these figures about the figures included */
export const SERIES_LIMIT = 5000;
/** MET-83: readings this close together get the same answer */
export const SAME_ANSWER_MS = 30_000;
/** the time of the figures that cannot be added up */
const WINDOW = 30 * DAY;
const STATE = 'metrics_offered';
/** a name longer than this is cut: a step's report may call its numbers anything */
const LONGEST_NAME = 100;

type Labels = Record<string, string>;
interface Family {
  name: string;
  help: string;
  type: 'counter' | 'gauge';
  series: { labels: Labels; v: number }[];
}

/** What was offered last, kept so that a running total never goes down (MET-82). */
interface State {
  /** metrics that were known then: their new series start at 0 */
  metrics: string[];
  /** series were left out then, so a new one may be old */
  full: boolean;
  /** by series: the count worked out last, and the total offered */
  totals: Record<string, [number, number]>;
}

/** The label a row's key becomes. `found_by` is free text of a plugin and may name a person: not offered. */
const NAMES: Record<Label, string | null> = { step: 'step', part: 'part', to: 'to', approval: 'approval', agent: 'agent', source: 'source', number: 'number', at_once: 'at_once', found_by: null };

/** the labels in a series that say where an item belongs, which can change later */
const PLACE = /\b(?:flow|level|repository)="(?:[^"\\]|\\.)*",?/g;

const text = (s: string) => s.replaceAll('\\', '\\\\').replaceAll('\n', '\\n');
const seriesId = (name: string, labels: Labels): string => {
  const on = Object.entries(labels).filter(([, v]) => v !== '');
  return on.length ? `${name}{${on.map(([k, v]) => `${k}="${text(v).replaceAll('"', '\\"')}"`).join(',')}}` : name;
};

/** The row's own labels; `flow\0step` and `flow\0approval` keys leave their flow to the `flow` label. */
function rowLabels(m: Metric, row: string[]): Labels {
  const out: Labels = {};
  for (const [i, l] of m.by.entries()) {
    const name = NAMES[l];
    if (name) out[name] = (row[i].split('\0').at(-1) as string).slice(0, LONGEST_NAME);
  }
  return out;
}

function grouped<T>(xs: T[], labelsOf: (x: T) => Labels): { labels: Labels; xs: T[] }[] {
  const by = new Map<string, { labels: Labels; xs: T[] }>();
  for (const x of xs) {
    const labels = labelsOf(x);
    // of one metric, so every key has the same labels in the same order
    const k = Object.values(labels).join('\u0001');
    const g = by.get(k);
    if (g) g.xs.push(x);
    else by.set(k, { labels, xs: [x] });
  }
  return [...by.values()];
}

/** MET-82: one metric of the tab as Prometheus families. */
function familiesOf(m: Metric, all: Facts): Family[] {
  const name = `towercab_${m.name}`;
  // each thing is in one series only, so that adding series up is right: an item that changes several
  // repositories counts under its main one
  const place = (x: Pick<Sample, 'item' | 'row' | 'repo'>): Labels => ({ flow: x.item?.flow ?? '', level: x.item?.level ?? '', repository: x.repo ?? x.item?.repos[0] ?? '', ...rowLabels(m, x.row) });
  const family = (suffix: string, type: Family['type'], help: string, series: Family['series']): Family => ({ name: name + suffix, type, help, series });

  if (m.stretches) {
    const open = m.stretches(all, all).filter((x) => x.to === null && x.from <= all.now);
    const series = grouped(open, place).map((g) => ({ labels: g.labels, v: g.xs.length }));
    // a 0 that is known is not a gap: every step of the flow as it is now, or the one figure there is
    const none: Labels[] = m.by.includes('step') ? [...([...all.versions.values()].at(-1)?.routes ?? [])].flatMap(([flow, r]) => r.stages.map((step) => ({ flow, step }))) : [{}];
    return [family('', 'gauge', `${m.title}, now.`, [...none.map((labels) => ({ labels, v: 0 })), ...series])];
  }

  const samples = m.of?.(all, all) ?? [];
  if (m.kind === 'count' || m.kind === 'per_week' || m.kind === 'share') {
    const groups = grouped(samples, place);
    const count = (xs: Sample[]) => (m.distinct ? tasksOf(xs) : xs.length);
    const [end, type, kind] = m.state ? ['', 'gauge' as const, 'As it is now.'] : ['_total', 'counter' as const, 'Running total.'];
    if (m.kind !== 'share') return [family(end, type, `${m.title}. ${m.text} ${kind}`, groups.map((g) => ({ labels: g.labels, v: count(g.xs) })))];
    return [
      family(end, type, `${m.title}. ${m.text} ${kind} The share is this divided by ${name}_of${end}.`, groups.map((g) => ({ labels: g.labels, v: count(g.xs.filter((x) => x.v)) }))),
      family(`_of${end}`, type, `${m.title}: all of them, the ones that do not count too. ${kind}`, groups.map((g) => ({ labels: g.labels, v: count(g.xs) }))),
    ];
  }

  // usual times, averages and medians cannot be added up: the tab's figures, ready-made for each flow
  const seconds = m.unit === 'ms' ? 1000 : 1;
  const recent = samples.filter((s) => s.ts >= all.now - WINDOW && s.ts <= all.now);
  const series = grouped(recent, (s) => ({ flow: s.item?.flow ?? '', ...rowLabels(m, s.row) })).flatMap((g) => {
    const v = valueOf(m, g.xs, 1);
    const stats: Record<string, number> =
      v?.kind === 'time' ? { median: v.median, low: v.low, high: v.high, slowest: v.slowest } : v?.kind === 'average' ? { average: v.mean } : v?.kind === 'amount' ? { median: v.median, latest: v.latest } : {};
    return Object.entries(stats).map(([stat, x]) => ({ labels: { ...g.labels, stat }, v: x / seconds }));
  });
  const out = [family(`_30d${m.unit === 'ms' ? '_seconds' : ''}`, 'gauge', `${m.title}, in the last 30 days. ${m.text}`, series)];
  if (m.unit === 'tokens') out.push(family('_total', 'counter', `${m.title}: all tokens. Running total.`, grouped(samples, place).map((g) => ({ labels: g.labels, v: g.xs.reduce((n, s) => n + s.v, 0) }))));
  return out;
}

/** Panel G: the latest reading, when it is not old (MET-51). All agents are one part. */
function selfFamilies(store: Store, now: number): Family[] {
  const read = store.readings('own', now - FRESH).at(-1);
  const cpu: Family = { name: 'towercab_self_cpu_cores', type: 'gauge', help: 'CPU that Towercab (server, helpers) and all its agents together use now, in cores.', series: [] };
  const memory: Family = { name: 'towercab_self_memory_bytes', type: 'gauge', help: 'Memory that Towercab (server, helpers) and all its agents together use now.', series: [] };
  if (read)
    for (const part of ['server', 'helpers', 'agents']) {
      const r = store.readings(part, read.ts).find((x) => x.ts === read.ts);
      // no row in a reading that was taken: nothing of it ran. A null could not be read: no figure
      const [c, b] = r ? [r.cpu_avg, r.mem_avg] : [0, 0];
      if (c != null) cpu.series.push({ labels: { part }, v: c });
      if (b != null) memory.series.push({ labels: { part }, v: b });
    }
  return [cpu, memory];
}

/** The answer of the address, worked out only when `read` is called. */
export class OfferedMetrics {
  private store: Store;
  private limit: number;
  private last: { at: number; text: string } | null = null;
  /** the series of the last answer: they keep their place when the limit is reached */
  private before = new Set<string>();

  constructor(store: Store, limit = SERIES_LIMIT) {
    this.store = store;
    this.limit = limit;
  }

  read(now: number): string {
    if (this.last && now >= this.last.at && now - this.last.at < SAME_ANSWER_MS) return this.last.text;
    this.last = { at: now, text: this.work(now) };
    return this.last.text;
  }

  /** MET-82: an item whose level, repository or flow changes takes its past from one series to another:
   * one goes down and another up at the same reading. Says how much of each rise is such a move. */
  private moves(xs: { id: string; v: number }[], old: State['totals']): Map<string, number> {
    const out = new Map<string, number>();
    // a thing without a place yet has no labels at all, and so no braces
    for (const group of Map.groupBy(xs, (x) => x.id.replace(PLACE, '').replace(/\{\}$/, '')).values()) {
      const change = group.map((x) => ({ id: x.id, by: x.v - (old[x.id]?.[0] ?? 0) }));
      let left = change.reduce((n, x) => n + Math.max(0, -x.by), 0);
      for (const x of change.filter((c) => c.by > 0).sort((a, b) => b.by - a.by)) {
        if (!left) break;
        const n = Math.min(left, x.by);
        out.set(x.id, n);
        left -= n;
      }
    }
    return out;
  }

  private work(now: number): string {
    const all = loadFacts(this.store, now);
    const saved = this.store.meta(STATE);
    const old: State = saved ? JSON.parse(saved) : { metrics: [], full: false, totals: {} };
    const metrics = METRICS.map((m) => m.name);
    const totals: State['totals'] = {};
    const lines = new Map<Family, string[]>();
    const kept = Map.groupBy(Object.keys(old.totals), (id) => id.split('{', 1)[0]);

    // the figures about Towercab and about the figures come first, and what steps call their numbers last
    const ordered = [...METRICS].sort((a, b) => Number(a.by.includes('number')) - Number(b.by.includes('number')));
    const found = [...selfFamilies(this.store, now).map((f) => ({ f, metric: '' })), ...ordered.flatMap((m) => familiesOf(m, all).map((f) => ({ f, metric: m.name })))].flatMap(({ f, metric }) => {
      lines.set(f, []);
      const here = new Map(f.series.map((s) => [seriesId(f.name, s.labels), s.v]));
      // a total whose items are now counted elsewhere stays as it was
      if (f.type === 'counter') for (const id of kept.get(f.name) ?? []) if (!here.has(id)) here.set(id, 0);
      return [...here].map(([id, v]) => ({ f, metric, id, v }));
    });
    const known = (id: string) => this.before.has(id) || id in old.totals;
    const room = Math.max(0, this.limit - 2);
    const offered = [...found.filter((x) => known(x.id)), ...found.filter((x) => !known(x.id))].slice(0, room);
    const left = found.length - offered.length;

    const moved = this.moves(offered.filter((x) => x.f.type === 'counter'), old.totals);
    for (const { f, metric, id, v } of offered) {
      let value = v;
      if (f.type === 'counter') {
        const was = old.totals[id];
        // what moved here is in the total of the series it came from
        const here = moved.get(id) ?? 0;
        // MET-82: a counter that goes down looks like a restart to Prometheus, which then counts it all
        // again; and one that is born above 0 hides its first events
        if (was) totals[id] = [v, was[1] + Math.max(0, v - was[0] - here)];
        else totals[id] = old.metrics.includes(metric) && !old.full ? [here, 0] : [v, v - here];
        value = totals[id][1];
      }
      (lines.get(f) as string[]).push(`${id} ${value}`);
    }
    this.before = new Set(offered.map((x) => x.id));
    const state = JSON.stringify({ metrics, full: left > 0, totals } satisfies State);
    if (state !== saved) this.store.setMeta(STATE, state);

    const block = (f: Pick<Family, 'name' | 'help' | 'type'>, body: string[]) => (body.length ? [`# HELP ${f.name} ${text(f.help)}`, `# TYPE ${f.name} ${f.type}`, ...body] : []);
    const about = (name: string, help: string, v: number) => block({ name, help, type: 'gauge' }, [`${name} ${v}`]);
    return `${[
      ...about('towercab_series_limit', 'The most series Towercab offers.', this.limit),
      ...about('towercab_series_left_out', 'Series that Towercab left out because the limit is reached. Above 0, the figures are not complete.', left),
      ...[...lines].flatMap(([f, body]) => block(f, body)),
    ].join('\n')}\n`;
  }
}
