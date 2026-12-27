// MET-51, MET-52, UI-36: what Towercab itself uses, from the readings kept (MET-50). Every figure and
// sentence is written here; the page and `tcb stats` lay out the same answer.

import { MINUTES_KEPT, type Reading, type Store, weightedMedian } from './store.ts';
import { periodWords } from './metrics.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MB = 1024 * 1024;
/** a reading older than this is not "now" */
const FRESH = 3 * MIN;

type What = 'cpu' | 'mem';

export interface Figures {
  /** null when not known; CPU as a share of one core, memory in bytes */
  now: number | null;
  usual: number | null;
  highest: number | null;
  /** the same as text, a dash when not known */
  text: { now: string; usual: string; highest: string };
}

export interface PartRow {
  key: string;
  title: string;
  /** what the row covers, in a sentence */
  text: string;
  /** the item of an agent */
  item: string | null;
  cpu: Figures;
  memory: Figures;
}

export interface LineChart {
  id: string;
  title: string;
  whose: 'own' | 'agents';
  /** lowest, highest and latest in words */
  text: string;
  /** the top of the axis; it starts at 0 */
  max: number;
  marks: { v: number; text: string }[];
  /** `v` null: nothing was read then */
  points: { ts: number; v: number | null; text: string }[];
}

export interface SelfReport {
  /** plain sentences: how it is doing (MET-52) */
  headline: string[];
  /** the time the figures cover */
  period: string;
  /** when the latest reading was, in words */
  read: string | null;
  rows: PartRow[];
  axis: { from: number; to: number; ticks: { ts: number; text: string }[] };
  charts: LineChart[];
  /** how it is measured and what is missed */
  notes: string[];
}

export interface RunningAgent {
  session: string;
  item: string | null;
  /** its step, or what it is */
  name: string;
  /** the item's title */
  title: string | null;
}

export interface SelfOptions {
  now: number;
  since: number;
  running: RunningAgent[];
  /** why the last reading failed (MET-49) */
  error: string | null;
  memory: 'shared' | 'whole';
}

// ------------------------------------------------------------ words

/** `0.4%`, `12%`, `250%` of one core. */
export function cpuText(v: number | null): string {
  if (v == null) return '–';
  const p = v * 100;
  if (p === 0) return '0%';
  if (p < 0.1) return 'under 0.1%';
  return `${p < 9.95 ? Number(p.toFixed(1)) : Math.round(p)}%`;
}

/** `85 MB`, `1.2 GB`. */
export function memText(v: number | null): string {
  if (v == null) return '–';
  const mb = v / MB;
  if (mb >= 1023.5) return `${Number((mb / 1024).toFixed(1))} GB`;
  return mb > 0 && mb < 1 ? 'under 1 MB' : `${Math.round(mb)} MB`;
}

const p2 = (n: number) => String(n).padStart(2, '0');
const time = (d: Date) => `${p2(d.getHours())}:${p2(d.getMinutes())}`;
const date = (d: Date) => `${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}`;
const when = (ts: number, now: number) => {
  const d = new Date(ts);
  return d.toDateString() === new Date(now).toDateString() ? `today ${time(d)}` : `${date(d)} ${time(d)}`;
};

// ------------------------------------------------------------ figures (MET-51)

function figures(rows: Reading[], now: Reading | undefined, what: What): Figures {
  const text = what === 'cpu' ? cpuText : memText;
  const at = now?.[`${what}_avg`] ?? null;
  const usual = weightedMedian(rows.flatMap((r) => (r[`${what}_mid`] == null ? [] : [{ v: r[`${what}_mid`] as number, n: r.n }])));
  const highest = rows.reduce<number | null>((m, r) => (r[`${what}_max`] == null ? m : Math.max(m ?? 0, r[`${what}_max`] as number)), null);
  return { now: at, usual, highest, text: { now: text(at), usual: text(usual), highest: text(highest) } };
}

// ------------------------------------------------------------ over time (UI-36)

const STRETCHES = [5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 4 * HOUR, 6 * HOUR, 12 * HOUR];

/** One average per stretch of time. For the agents, a stretch where the server read and no agent ran is
 * 0, and one without any reading of the server is a gap. */
export function averages(own: Reading[], agents: Reading[] | null, what: What, from: number, to: number, stretch: number): { ts: number; v: number | null }[] {
  const k = `${what}_avg` as const;
  const first = Math.floor(from / stretch);
  const n = Math.floor(to / stretch) - first + 1;
  const sums = Array.from({ length: n }, () => ({ sum: 0, n: 0 }));
  const at = (r: Reading) => sums[Math.floor(r.ts / stretch) - first];
  const read = new Set<number>();
  for (const r of own) {
    const s = at(r);
    if (!s || r[k] == null) continue;
    read.add(r.ts);
    s.n += r.n;
    if (!agents) s.sum += r[k] * r.n;
  }
  for (const r of agents ?? []) {
    const s = at(r);
    if (!s || !read.has(r.ts)) continue;
    // agents ran and their use could not be read: not known, so not zero either
    if (r[k] == null) s.n -= r.n;
    else s.sum += r[k] * r.n;
  }
  return sums.map((s, i) => ({ ts: Math.min(to, (first + i + 0.5) * stretch), v: s.n > 0 ? s.sum / s.n : null }));
}

/** Local times for the axis: hours up to two days, days beyond, at most seven of them. */
export function axisTicks(from: number, to: number): { ts: number; text: string }[] {
  const span = to - from;
  const out: { ts: number; text: string }[] = [];
  const d = new Date(from);
  d.setHours(0, 0, 0, 0);
  if (span <= 2 * DAY) {
    const step = [10, 15, 30, 60, 120, 180, 360].find((m) => span / (m * MIN) <= 6) ?? 720;
    for (; d.getTime() <= to; d.setDate(d.getDate() + 1))
      // by the clock on the wall; an hour a clock change skips does not come twice
      for (let m = 0; m < 1440; m += step) {
        const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, m);
        const ts = t.getTime();
        if (ts >= from && ts <= to && ts > (out.at(-1)?.ts ?? 0)) out.push({ ts, text: m ? time(t) : date(t) });
      }
    return out;
  }
  const step = [1, 2, 5, 7, 14].find((n) => span / (n * DAY) <= 6) ?? Math.ceil(span / DAY / 6);
  for (d.setDate(d.getDate() + 1); d.getTime() <= to; d.setDate(d.getDate() + step)) out.push({ ts: d.getTime(), text: date(d) });
  return out;
}

/** A round number at or above the highest value, for the top of the axis. */
function top(max: number, what: What): number {
  const unit = what === 'cpu' ? 0.01 : max >= 1000 * MB ? 1024 * MB : MB;
  const x = Math.max(max / unit, what === 'cpu' || unit > MB ? 1 : 10);
  const ten = 10 ** Math.floor(Math.log10(x));
  return ([1, 2, 4, 6, 8, 10].find((m) => m * ten >= x - 1e-9) ?? 10) * ten * unit;
}

function chart(id: string, whose: LineChart['whose'], what: What, points: { ts: number; v: number | null }[], now: number): LineChart {
  const say = what === 'cpu' ? cpuText : memText;
  const known = points.filter((p): p is { ts: number; v: number } => p.v != null);
  const by = [...known].sort((a, b) => a.v - b.v);
  const [low, high, last] = [by[0], by.at(-1), known.at(-1)];
  const max = top(high?.v ?? 0, what);
  return {
    id,
    title: `${what === 'cpu' ? 'CPU' : 'Memory'}, ${whose === 'own' ? 'Towercab itself' : 'all agents together'}`,
    whose,
    text: low && high && last ? `lowest ${say(low.v)}, highest ${say(high.v)} (${when(high.ts, now)}), latest ${say(last.v)}` : 'nothing read yet',
    max,
    marks: [0, max / 2, max].map((v) => ({ v, text: v ? say(v) : '0' })),
    points: points.map((p) => ({ ...p, text: p.v == null ? `nothing read · ${when(p.ts, now)}` : `${say(p.v)} · ${when(p.ts, now)}` })),
  };
}

// ------------------------------------------------------------ sentences (MET-52)

function headline(own: { cpu: Figures; memory: Figures }, agents: { cpu: Figures; memory: Figures }, count: number, readAt: number | null, o: SelfOptions): string[] {
  const failed = o.error ? `Its CPU and memory cannot be measured now: ${o.error.replace(/\.$/, '')}.` : null;
  if (readAt == null) return failed ? [failed.replace('Its CPU and memory cannot be measured now', 'CPU and memory cannot be measured on this computer')] : ['Nothing has been read yet. While Towercab runs it reads its CPU and memory about once a minute, so the first figures come within a few minutes.'];
  const pair = (c: number | null, m: number | null, of: string) => [c == null ? null : `${cpuText(c)}${of}`, m == null ? null : `${memText(m)}${of && ' of memory'}`].filter(Boolean).join(' and ');
  const { cpu, memory } = own;
  const usual = pair(cpu.usual, memory.usual, '');
  const out: string[] = [];
  if (o.now - readAt >= FRESH) out.push(`The last reading of Towercab itself is from ${when(readAt, o.now)}${usual ? `; it usually uses ${pair(cpu.usual, memory.usual, ' of one core')}` : ''}.`);
  else {
    const more = (cpu.now != null && cpu.usual != null && cpu.now > 2 * cpu.usual && cpu.now > cpu.usual + 0.05) || (memory.now != null && memory.usual != null && memory.now > 1.5 * memory.usual);
    const light = (cpu.now ?? 0) <= 0.05 && (memory.now ?? 0) <= 300 * MB;
    const now = pair(cpu.now, memory.now, ' of one core');
    if (now) out.push(`Towercab itself ${more ? 'uses more than usual' : light ? 'is light' : 'is working as usual'}: ${now} now${usual ? `, usually ${usual}` : ''}.`);
    if (count) {
      const theirs = pair(agents.cpu.now, agents.memory.now, ' of one core');
      out.push(`${count === 1 ? 'The agent running now uses' : `The ${count} agents running now use`} ${theirs || 'an amount that could not be read'}${count > 1 && theirs ? ' together' : ''}: that is the agents' own work, not Towercab's.`);
    } else out.push("No agent was running at the last reading. What agents use is their own work and is shown apart from Towercab's.");
  }
  if (failed) out.push(failed);
  return out;
}

// ------------------------------------------------------------ the report

export function selfReport(store: Store, o: SelfOptions): SelfReport {
  const start = o.now - o.since;
  const own = store.readings('own', start);
  const agents = store.readings('agents', start);
  const last = own.at(-1);
  const current = last && o.now - last.ts < FRESH ? last.ts : null;
  const part = (rows: Reading[]) => {
    const now = current == null ? undefined : rows.findLast((r) => r.ts === current);
    return { now, cpu: figures(rows, now, 'cpu'), memory: figures(rows, now, 'mem') };
  };
  const row = (key: string, title: string, text: string, rows: Reading[], none: string, item: string | null = null): PartRow => {
    const { now, cpu, memory } = part(rows);
    if (current != null && !now) cpu.text.now = memory.text.now = none;
    return { key, title, text, item, cpu, memory };
  };
  const together = part(agents);
  const rows = [
    row('server', 'Server', 'Towercab\'s own process, which runs your flows and this page.', store.readings('server', start), '–'),
    row('helpers', 'Helpers beside agents', 'The small program beside each agent that gives it Towercab\'s tools.', store.readings('helpers', start), 'none running'),
    row('agents', 'All agents together', 'The agents and everything they started. This is their own work, not Towercab\'s.', agents, 'none running'),
    ...o.running.map((a) => row(`agent:${a.session}`, a.item ? `${a.item} · ${a.name}` : a.name, a.title ?? 'An agent running now.', store.readings(`agent:${a.session}`, start), 'not read yet', a.item)),
  ];
  const count = current == null ? 0 : o.running.filter((a) => store.readings(`agent:${a.session}`, current).length).length;

  // the axis starts at the first reading when the period reaches further back
  const from = Math.max(start, Math.min(own[0]?.ts ?? o.now, o.now - HOUR));
  const wide = o.now - from;
  const stretch = STRETCHES.find((s) => wide / s <= 200 && (s >= HOUR || from >= o.now - MINUTES_KEPT)) ?? DAY;
  const line = (id: string, whose: LineChart['whose'], what: What) => chart(id, whose, what, averages(own, whose === 'own' ? null : agents, what, from, o.now, stretch), o.now);
  const short = own.length > 0 && own[0].ts - start > HOUR && own[0].ts - start > o.since / 50;
  return {
    headline: headline(part(own), together, count || (together.now ? 1 : 0), last?.ts ?? null, o),
    period: `in the last ${periodWords(o.since)}${short ? `; there are readings since ${when(own[0].ts, o.now)}` : ''}`,
    read: last ? when(last.ts, o.now) : null,
    rows,
    axis: { from, to: o.now, ticks: axisTicks(from, o.now) },
    charts: [line('own_cpu', 'own', 'cpu'), line('own_memory', 'own', 'mem'), line('agents_cpu', 'agents', 'cpu'), line('agents_memory', 'agents', 'mem')],
    notes: [
      'CPU is a share of one core, so 200% is two cores busy. Usual is the middle value of the readings, highest the highest one.',
      o.memory === 'shared'
        ? 'Memory that several programs share is counted once.'
        : 'Memory that several programs share is counted for each of them, because this computer does not say more, so the real figure is lower.',
      'Towercab reads about once a minute, so an agent that ran for less than a minute, and what an agent did just before it ended, can be missing. Scripts of your flow are not counted.',
    ],
  };
}

// ------------------------------------------------------------ as text (CLI-15)

export function formatSelf(r: SelfReport): string {
  const head = ['Towercab itself', 'CPU now', 'usual', 'highest', 'Memory now', 'usual', 'highest'];
  const body = r.rows.map((x) => [x.title, ...[x.cpu, x.memory].flatMap((f) => [f.text.now, f.text.usual, f.text.highest])]);
  const width = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cols: string[]) => cols.map((c, i) => c.padEnd(width[i])).join('   ').trimEnd();
  return [
    `Towercab itself, ${r.period}${r.read ? `; last read ${r.read}` : ''}`,
    '',
    ...r.headline,
    '',
    ...(r.read ? [line(head), ...body.map(line), '', 'Over time:', ...r.charts.map((c) => `  ${c.title}: ${c.text}`), ''] : []),
    ...r.notes,
  ].join('\n');
}
