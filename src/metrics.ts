// MET-35..MET-48: how a flow is doing over time, read only from what Towercab records by itself.
// Nothing here knows a step by name: rows are the flows, steps, approvals, levels and agents the
// owner named. Each measure is one entry of MEASURES; the page and `tcb stats` show every entry in
// the table of its `per`.

import type { Workflow } from './config/types.ts';
import type { Store } from './store.ts';
import { parseDuration, plainDuration } from './util/duration.ts';
import { cleanTyped } from './util/typed.ts';

const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** MET-45: below this many tasks a figure is a count, without a percentage or a trend */
export const FEW = 5;
const FINALS = new Set(['done', 'dropped', 'cancelled']);
/** trail rows that record a cap, not an entry into the stage */
const CAP = /^(max_tries|visit cap) \d+ reached$/;
/** trail reasons of someone moving a task by hand (ENG-15) */
const MOVED = /^(goto |reopen: |reroute |repository set$)/;
/** decisions closed without the person (WF-16, ENG-17, ENG-15) */
const AUTO = /^(autonomy |remembered answer$|standing order$)/;
/** what the person answers that goes beyond an approval (MET-40) */
const HELP_KINDS = new Set(['person', 'question', 'held', 'talk', 'proposal']);

// ------------------------------------------------------------ facts (MET-35)

export interface ItemFact {
  id: number;
  key: string;
  flow: string;
  level: string;
  version: number;
  status: string;
  created: number;
  /** when it finished, was dropped or cancelled */
  ended: number | null;
  /** MET-40: someone did more than the approvals its level asks for */
  helped: boolean;
  /** MET-42: tokens written by its agents, when known */
  written: number | null;
}

/** One entry into a step (a trail row), and how it ended (MET-35). */
export interface Run {
  item: ItemFact;
  step: string;
  entry: number;
  start: number;
  end: number | null;
  /** yes, sent back, no, moved by someone, sent back by the person before the step ran; null while it runs */
  result: 'yes' | 'back' | 'no' | 'moved' | 'yours' | null;
  /** the step it went to */
  to: string | null;
  why: string | null;
  working: number;
  waiting: number;
}

export interface Approval {
  item: ItemFact;
  ref: string;
  stage: string;
  at: number;
  /** who closed it: the person, a level (or remembered answer), or nobody yet */
  by: 'you' | 'level' | null;
  waited: number;
  as_is: boolean;
}

export interface AgentRun {
  item: ItemFact;
  agent: string;
  at: number;
  failed: boolean;
}

export interface Use {
  item: ItemFact;
  agent: string;
  at: number;
  written: number;
  read: number;
  cached: number;
}

export interface Num {
  item: ItemFact;
  step: string;
  name: string;
  at: number;
  value: number;
}

interface VersionFact {
  id: number;
  created: number;
  kind: number;
  routes: Map<string, { title: string; stages: string[]; print: string }>;
  titles: Map<string, string>;
  agents: Set<string>;
  levels: string[];
}

/** One flow's records. */
export interface FlowFacts {
  flow: string;
  items: ItemFact[];
  runs: Run[];
  approvals: Approval[];
  agentRuns: AgentRun[];
  uses: Use[];
  numbers: Num[];
}

const versionCache = new WeakMap<Store, Map<number, VersionFact>>();

function versionFacts(store: Store): Map<number, VersionFact> {
  let cache = versionCache.get(store);
  if (!cache) versionCache.set(store, (cache = new Map()));
  const ids = store.db.prepare('SELECT id FROM versions').all() as { id: number }[];
  for (const { id } of ids) {
    if (cache.has(id)) continue;
    const v = store.db.prepare('SELECT id, created_at, json FROM versions WHERE id = ?').get(id) as { id: number; created_at: number; json: string };
    const wf = JSON.parse(v.json) as Workflow;
    const routes = new Map<string, { title: string; stages: string[]; print: string }>();
    for (const r of wf.workflows ?? []) {
      // MET-44: what this flow is made of: its steps, their agents and instructions
      const parts = r.stages.map((s) => {
        const st = wf.stages[s];
        const actors = (st?.steps ?? []).flatMap((x) => [x.actor, ...(x.actors ?? [])]).filter((a): a is string => !!a);
        return [st, actors.map((a) => wf.actors?.[a] ?? a)];
      });
      routes.set(r.id, { title: r.title || r.id, stages: r.stages, print: JSON.stringify(parts) });
    }
    cache.set(id, {
      id,
      created: v.created_at,
      kind: wf.version,
      routes,
      titles: new Map(Object.values(wf.stages ?? {}).map((s) => [s.id, s.title || s.id])),
      agents: new Set(Object.values(wf.actors ?? {}).filter((a) => a.kind === 'agent').map((a) => a.id)),
      levels: wf.autonomy?.levels ?? [],
    });
  }
  return cache;
}

type Row = Record<string, unknown>;
const num = (x: unknown) => Number(x ?? 0);
const json = <T>(s: unknown, d: T): T => {
  if (typeof s !== 'string') return d;
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};

/** Merged length of intervals, clipped to [from, to]. */
function covered(spans: [number, number][], from: number, to: number): number {
  const xs = spans.map(([a, b]) => [Math.max(a, from), Math.min(b, to)] as [number, number]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of xs) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
}

/** MET-43: `numbers: {name: number}` at the top of a run's outputs or inside one of them. */
export function numbersOf(outputs: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  const take = (o: unknown) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  };
  take(outputs.numbers);
  for (const v of Object.values(outputs)) if (v && typeof v === 'object' && !Array.isArray(v)) take((v as Record<string, unknown>).numbers);
  return out;
}

/** MET-35: everything the measures read, one query per table. */
export function loadFacts(store: Store, now: number): { flows: Map<string, FlowFacts>; versions: Map<number, VersionFact> } {
  const db = store.db;
  const versions = versionFacts(store);
  const items = new Map<number, ItemFact>();
  for (const r of db.prepare('SELECT id, status, autonomy, route, version_id, created_at FROM items').all() as Row[])
    items.set(num(r.id), {
      id: num(r.id),
      key: `WI-${num(r.id)}`,
      flow: String(r.route ?? ''),
      level: String(r.autonomy ?? ''),
      version: num(r.version_id),
      status: String(r.status),
      created: num(r.created_at),
      ended: null,
      helped: false,
      written: null,
    });
  const byItem = <T>(rows: T[], id: (r: T) => number) => {
    const m = new Map<number, T[]>();
    for (const r of rows) {
      const k = id(r);
      const list = m.get(k);
      if (list) list.push(r);
      else m.set(k, [r]);
    }
    return m;
  };

  // events that tell how a run ended or that the person stepped in
  const events = (
    db
      .prepare(
        "SELECT item_id, ts, type, data FROM events WHERE type IN ('sent_back','blocked','asks_you','op','ask_answered') OR (type = 'relayed' AND data LIKE '%\"from\":\"you\"%') ORDER BY id",
      )
      .all() as Row[]
  ).map((e) => ({ item: num(e.item_id), ts: num(e.ts), type: String(e.type), data: json<Record<string, unknown>>(e.data, {}) }));
  const eventsOf = byItem(events, (e) => e.item);
  const ownerOp = (e: { type: string; data: Record<string, unknown> }) =>
    e.type === 'op' && String(e.data.by ?? '').startsWith('owner') && !['note', 'name', 'upgrade'].includes(String(e.data.action));

  const decisions = (db.prepare('SELECT item_id, kind, entry, ref, stage, choices, choice, comment, status, created_at, closed_at FROM decisions ORDER BY id').all() as Row[]).map((d) => ({
    item: num(d.item_id),
    kind: String(d.kind),
    entry: num(d.entry),
    ref: String(d.ref),
    stage: String(d.stage ?? ''),
    choices: json<string[]>(d.choices, []),
    choice: d.choice == null ? null : String(d.choice),
    comment: d.comment == null ? null : String(d.comment),
    open: d.status === 'open',
    created: num(d.created_at),
    closed: d.closed_at == null ? null : num(d.closed_at),
  }));
  const decisionsOf = byItem(decisions, (d) => d.entry);
  const approves = (d: { choices: string[]; choice: string | null }) => d.choice === (d.choices.includes('approve') ? 'approve' : d.choices[0]);

  // MET-40: who helped
  for (const d of decisions) {
    const it = items.get(d.item);
    if (!it || d.choice == null) continue;
    if (HELP_KINDS.has(d.kind) || (d.kind === 'wait' && d.comment !== 'settled by poll') || (d.kind === 'approval' && !approves(d))) it.helped = true;
  }
  for (const e of events) {
    const it = items.get(e.item);
    // AGT-14: a line that held only what a terminal sent by itself (a mouse move) is no help
    const typed = !['relayed', 'ask_answered'].includes(e.type) || !!cleanTyped(String(e.data.text ?? ''));
    if (it && typed && (['blocked', 'asks_you', 'ask_answered', 'relayed'].includes(e.type) || ownerOp(e))) it.helped = true;
  }
  for (const r of db.prepare('SELECT s.item_id AS item, o.text AS text FROM owner_prompts o JOIN sessions s ON s.id = o.session_id WHERE s.item_id IS NOT NULL').all() as Row[]) {
    const it = items.get(num(r.item));
    if (it && !it.helped && cleanTyped(String(r.text ?? ''))) it.helped = true;
  }

  // runs (MET-35..MET-38)
  const runs: Run[] = [];
  const trail = byItem(db.prepare('SELECT id, item_id, ts, stage, reason FROM trail ORDER BY item_id, id').all() as Row[], (r) => num(r.item_id));
  const notesOf = db.prepare('SELECT outputs FROM step_runs WHERE entry = ? AND status = ? ORDER BY id DESC LIMIT 1');
  for (const [id, all] of trail) {
    const it = items.get(id);
    if (!it) continue;
    const line = versions.get(it.version)?.routes.get(it.flow)?.stages ?? [];
    const rows = all.filter((r) => !CAP.test(String(r.reason)) || FINALS.has(String(r.stage)));
    const finals = rows.filter((r) => FINALS.has(String(r.stage)));
    if (FINALS.has(it.status) && finals.length) it.ended = num(finals.at(-1)?.ts);
    const evs = eventsOf.get(id) ?? [];
    // the person kept a blocked task waiting until they acted
    const blocks: [number, number][] = evs
      .filter((e) => e.type === 'blocked')
      .map((b) => [b.ts, evs.find((e) => e.ts >= b.ts && ownerOp(e))?.ts ?? Infinity]);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const step = String(r.stage);
      if (FINALS.has(step) || step.startsWith('@')) continue;
      const start = num(r.ts);
      // a cap row names the step the task was going to; it still says where the run sent it
      const next = all.find((x) => num(x.id) > num(r.id));
      const end = next ? num(next.ts) : null;
      let result: Run['result'] = null;
      let why: string | null = null;
      const to = next ? String(next.stage) : null;
      if (next && to) {
        const reason = String(next.reason);
        const at = line.indexOf(step);
        const there = line.indexOf(to);
        if (to === 'cancelled' || MOVED.test(reason)) result = 'moved';
        else if (to === 'done') result = 'yes';
        else if (to === 'dropped' || to.startsWith('@')) result = 'no';
        else if (at >= 0 && there >= 0) result = there > at ? 'yes' : 'back';
        else result = reason.startsWith(`${step}: pass`) ? 'yes' : 'back';
        if (result === 'back') {
          const sent = evs.find((e) => e.type === 'sent_back' && e.data.from === step && e.ts >= start && e.ts <= (end as number));
          if (sent?.data.by === 'you') result = 'yours';
          else if (sent) why = String(sent.data.why ?? '');
          else {
            // version 2: the outcome, with what the step's report said
            const word = reason.startsWith(`${step}: `) ? reason.slice(step.length + 2).split(' → ')[0] : reason;
            const o = json<Record<string, unknown>>((notesOf.get(num(r.id), 'passed') as Row | undefined)?.outputs, {});
            const v = o.verdict as { notes?: unknown } | undefined;
            const notes = typeof o.why === 'string' && o.why.trim() ? o.why.trim() : typeof v?.notes === 'string' ? v.notes.trim() : '';
            why = notes ? `${word}: ${notes}` : word;
          }
        }
      }
      const until = end ?? now;
      const asked: [number, number][] = (decisionsOf.get(num(r.id)) ?? []).filter((d) => d.item === id && d.kind !== 'wait').map((d) => [d.created, d.closed ?? until]);
      const waiting = covered([...asked, ...blocks], start, until);
      runs.push({ item: it, step, entry: num(r.id), start, end, result, to: result === 'moved' ? null : to, why, working: until - start - waiting, waiting });
    }
  }

  const approvals: Approval[] = decisions
    .filter((d) => d.kind === 'approval' && items.has(d.item))
    .map((d) => {
      const by = d.choice == null ? null : d.comment && AUTO.test(d.comment) ? 'level' : 'you';
      return { item: items.get(d.item) as ItemFact, ref: d.ref, stage: d.stage, at: d.created, by, waited: (d.closed ?? d.created) - d.created, as_is: approves(d) };
    });

  // agents (MET-42) and the steps' own numbers (MET-43)
  const agentRuns: AgentRun[] = [];
  const numbers: Num[] = [];
  for (const r of db
    .prepare("SELECT item_id, stage, actor, status, error, started_at, ended_at, CASE WHEN outputs LIKE '%\"numbers\"%' THEN outputs END AS outputs FROM step_runs ORDER BY id")
    .all() as Row[]) {
    const it = items.get(num(r.item_id));
    if (!it) continue;
    const actor = r.actor == null ? '' : String(r.actor);
    const done = r.status === 'passed' || r.status === 'failed';
    if (actor && done && versions.get(it.version)?.agents.has(actor))
      agentRuns.push({ item: it, agent: actor, at: num(r.started_at), failed: r.status === 'failed' && !/^(interrupted|cancelled)/.test(String(r.error ?? '')) });
    if (r.outputs && r.status === 'passed')
      for (const [name, value] of Object.entries(numbersOf(json(r.outputs, {}))))
        numbers.push({ item: it, step: String(r.stage), name, at: num(r.ended_at ?? r.started_at), value });
  }

  // a conversation continued by several runs keeps one running total: each session counts what it added
  const uses: Use[] = [];
  const totals = new Map<string, { written: number; read: number; cached: number }>();
  for (const s of db.prepare("SELECT item_id, role, name, actor, agent_session, flags, started_at FROM sessions WHERE item_id IS NOT NULL AND flags LIKE '%\"usage\"%' ORDER BY started_at").all() as Row[]) {
    const it = items.get(num(s.item_id));
    const u = json<{ usage?: { output?: number; input?: number; cached?: number } }>(s.flags, {}).usage;
    if (!it || !u) continue;
    const cur = { written: num(u.output), read: num(u.input), cached: num(u.cached) };
    const conv = s.agent_session ? `${it.id}:${String(s.agent_session)}` : null;
    const prev = (conv && totals.get(conv)) || { written: 0, read: 0, cached: 0 };
    if (conv) totals.set(conv, cur);
    const add = { written: Math.max(0, cur.written - prev.written), read: Math.max(0, cur.read - prev.read), cached: Math.max(0, cur.cached - prev.cached) };
    uses.push({ item: it, agent: String(s.actor ?? s.name ?? s.role), at: num(s.started_at), ...add });
    it.written = (it.written ?? 0) + add.written;
  }

  const flows = new Map<string, FlowFacts>();
  const of = (it: ItemFact) => {
    let f = flows.get(it.flow);
    if (!f) flows.set(it.flow, (f = { flow: it.flow, items: [], runs: [], approvals: [], agentRuns: [], uses: [], numbers: [] }));
    return f;
  };
  for (const it of items.values()) of(it).items.push(it);
  for (const r of runs) of(r.item).runs.push(r);
  for (const a of approvals) of(a.item).approvals.push(a);
  for (const a of agentRuns) of(a.item).agentRuns.push(a);
  for (const u of uses) of(u.item).uses.push(u);
  for (const n of numbers) of(n.item).numbers.push(n);
  return { flows, versions };
}

// ------------------------------------------------------------ slices (MET-44)

/** The tasks and times one column of the comparison covers. */
export interface Slice {
  label: string;
  from: number;
  to: number;
  /** by change: the flow versions this side covers */
  versions?: Set<number>;
  weeks: number;
}

export const inSlice = (s: Slice, it: ItemFact, ts: number) => ts >= s.from && ts < s.to && (!s.versions || s.versions.has(it.version));

// ------------------------------------------------------------ values

export type Value =
  | { kind: 'count'; n: number }
  | { kind: 'rate'; n: number; of: number; split?: Record<string, number>; notes?: Note[] }
  | { kind: 'time'; count: number; median: number; slowest: number; slowest_item: string | null }
  | { kind: 'amount'; count: number; median: number; total: number; latest: number | null; unit?: 'tokens' }
  | { kind: 'per_week'; n: number; weeks: number };

export interface Note {
  ts: number;
  item: string;
  to: string | null;
  text: string;
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function time(xs: { ms: number; item: string }[]): Value {
  const top = xs.reduce<{ ms: number; item: string } | null>((a, x) => (!a || x.ms > a.ms ? x : a), null);
  return { kind: 'time', count: xs.length, median: median(xs.map((x) => x.ms)), slowest: top?.ms ?? 0, slowest_item: top?.item ?? null };
}

function amount(xs: { v: number; at: number }[], unit?: 'tokens'): Value {
  const latest = xs.reduce<{ v: number; at: number } | null>((a, x) => (!a || x.at >= a.at ? x : a), null);
  return { kind: 'amount', count: xs.length, median: median(xs.map((x) => x.v)), total: xs.reduce((n, x) => n + x.v, 0), latest: latest?.v ?? null, ...(unit ? { unit } : {}) };
}

function group<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    const list = m.get(k);
    if (list) list.push(x);
    else m.set(k, [x]);
  }
  return m;
}

const mapValues = <T>(m: Map<string, T[]>, f: (xs: T[]) => Value) => new Map([...m].map(([k, xs]) => [k, f(xs)]));
const levelName = (l: string) => l || 'no level';
const finished = (f: FlowFacts, s: Slice) => f.items.filter((i) => i.status === 'done' && i.ended != null && inSlice(s, i, i.ended));

// ------------------------------------------------------------ the measures (MET-36..MET-43, MET-47)

export type Per = 'step' | 'approval' | 'flow' | 'level' | 'agent' | 'number';

export interface Measure {
  id: string;
  title: string;
  per: Per;
  /** what it means, in a sentence */
  text: string;
  /** the value for each row (a step, an approval, …) of one flow in one slice */
  of(f: FlowFacts, s: Slice): Map<string, Value>;
  /** how the value reads, when not the default of its kind */
  format?(v: Value): string;
}

const runsIn = (f: FlowFacts, s: Slice) => f.runs.filter((r) => inSlice(s, r.item, r.start));

export const MEASURES: Measure[] = [
  {
    id: 'tasks',
    title: 'Tasks',
    per: 'step',
    text: 'Tasks that ran the step.',
    of: (f, s) => mapValues(group(runsIn(f, s), (r) => r.step), (rs) => ({ kind: 'count', n: new Set(rs.map((r) => r.item.id)).size })),
  },
  {
    id: 'right_first_time',
    title: 'Right first time',
    per: 'step',
    text: 'Tasks whose first run of the step said yes. From the first-pass success rate.',
    of: (f, s) => {
      const first = new Map<string, Run>();
      for (const r of f.runs) {
        if (!r.result || r.result === 'moved' || r.result === 'yours') continue;
        const k = `${r.step}\0${r.item.id}`;
        if (!first.has(k)) first.set(k, r);
      }
      const rs = [...first.values()].filter((r) => inSlice(s, r.item, r.start));
      return mapValues(group(rs, (r) => r.step), (xs) => ({ kind: 'rate', n: xs.filter((r) => r.result === 'yes').length, of: xs.length }));
    },
  },
  {
    id: 'sent_back',
    title: 'Sent back',
    per: 'step',
    text: 'Tasks the step sent back at least once, where to, and why. From the rework cycles per change.',
    of: (f, s) =>
      mapValues(group(runsIn(f, s), (r) => r.step), (rs) => {
        const back = rs.filter((r) => r.result === 'back');
        const split: Record<string, number> = {};
        for (const r of back) split[r.to ?? ''] = (split[r.to ?? ''] ?? 0) + 1;
        const notes = back
          .sort((a, b) => (b.end ?? 0) - (a.end ?? 0))
          .slice(0, 5)
          .map((r) => ({ ts: r.end ?? r.start, item: r.item.key, to: r.to, text: r.why || 'it gave no reason' }));
        return { kind: 'rate', n: new Set(back.map((r) => r.item.id)).size, of: new Set(rs.map((r) => r.item.id)).size, split, notes };
      }),
    format: (v) => (v.kind === 'rate' ? `${rate(v)}${Object.keys(v.split ?? {}).length ? ` · ${Object.entries(v.split ?? {}).map(([k, n]) => `to ${k} ${n}`).join(', ')}` : ''}` : text(v)),
  },
  {
    id: 'working',
    title: 'Working',
    per: 'step',
    text: 'How long one run of the step worked, apart from waiting for you: the median and the slowest.',
    of: (f, s) => mapValues(group(runsIn(f, s).filter((r) => r.end != null), (r) => r.step), (rs) => time(rs.map((r) => ({ ms: r.working, item: r.item.key })))),
  },
  {
    id: 'waiting',
    title: 'Waiting for you',
    per: 'step',
    text: 'How long one run of the step waited for you (an approval, a question, a block): the median and the slowest.',
    of: (f, s) => mapValues(group(runsIn(f, s).filter((r) => r.end != null), (r) => r.step), (rs) => time(rs.map((r) => ({ ms: r.waiting, item: r.item.key })))),
  },
  {
    id: 'asked',
    title: 'Asked',
    per: 'approval',
    text: 'How often a task reached the approval.',
    of: (f, s) => mapValues(group(f.approvals.filter((a) => inSlice(s, a.item, a.at)), (a) => a.ref), (as) => ({ kind: 'count', n: as.length })),
  },
  {
    id: 'passed',
    title: 'Passed without you',
    per: 'approval',
    text: 'Approvals a level, a remembered answer or a standing order decided without asking you.',
    of: (f, s) => mapValues(group(f.approvals.filter((a) => inSlice(s, a.item, a.at)), (a) => a.ref), (as) => ({ kind: 'count', n: as.filter((a) => a.by === 'level').length })),
  },
  {
    id: 'answer_wait',
    title: 'Waiting for you',
    per: 'approval',
    text: 'From the question to your answer: the median and the slowest. From the wait time per gate.',
    of: (f, s) => mapValues(group(f.approvals.filter((a) => a.by === 'you' && inSlice(s, a.item, a.at)), (a) => a.ref), (as) => time(as.map((a) => ({ ms: a.waited, item: a.item.key })))),
  },
  {
    id: 'approved_as_is',
    title: 'Approved as it was',
    per: 'approval',
    text: 'Of the approvals you answered, those you approved without sending the work back. Always yes is a sign a level could stop asking here.',
    of: (f, s) =>
      mapValues(group(f.approvals.filter((a) => a.by === 'you' && inSlice(s, a.item, a.at)), (a) => a.ref), (as) => ({ kind: 'rate', n: as.filter((a) => a.as_is).length, of: as.length })),
  },
  {
    id: 'finished',
    title: 'Finished, of those that ended',
    per: 'flow',
    text: 'Tasks that ended: finished, dropped or cancelled. From the survival rate.',
    of: (f, s) => {
      const ended = f.items.filter((i) => i.ended != null && FINALS.has(i.status) && inSlice(s, i, i.ended));
      const split: Record<string, number> = {};
      for (const i of ended) if (i.status !== 'done') split[i.status] = (split[i.status] ?? 0) + 1;
      return new Map([[f.flow, { kind: 'rate', n: ended.filter((i) => i.status === 'done').length, of: ended.length, split }]]);
    },
    format: (v) => (v.kind === 'rate' ? `${rate(v)}${Object.entries(v.split ?? {}).map(([k, n]) => ` · ${n} ${k}`).join('')}` : text(v)),
  },
  {
    id: 'per_week',
    title: 'Finished per week',
    per: 'flow',
    text: 'Finished tasks per week. Read it beside the next line: speed alone misleads. From throughput.',
    of: (f, s) => new Map([[f.flow, { kind: 'per_week', n: finished(f, s).length, weeks: s.weeks }]]),
  },
  {
    id: 'finished_sent_back',
    title: 'Sent back at least once',
    per: 'flow',
    text: 'Finished tasks that some step sent back at least once on the way.',
    of: (f, s) => {
      const done = finished(f, s);
      const back = new Set(f.runs.filter((r) => r.result === 'back').map((r) => r.item.id));
      return new Map([[f.flow, { kind: 'rate', n: done.filter((i) => back.has(i.id)).length, of: done.length }]]);
    },
  },
  {
    id: 'without_help',
    title: 'Without your help',
    per: 'flow',
    text: 'Finished tasks where nobody did more than the approvals their level asks for. From the share resolved without a human.',
    of: (f, s) => {
      const done = finished(f, s);
      return new Map([[f.flow, { kind: 'rate', n: done.filter((i) => !i.helped).length, of: done.length }]]);
    },
  },
  {
    id: 'tokens_per_task',
    title: 'Tokens per finished task',
    per: 'flow',
    text: 'Tokens the agents wrote for one finished task: the median. Tokens, never money.',
    of: (f, s) => new Map([[f.flow, amount(finished(f, s).filter((i) => i.written != null).map((i) => ({ v: i.written as number, at: i.ended as number })), 'tokens')]]),
    format: (v) => (v.kind === 'amount' ? (v.count ? `${tokens(v.median)} a task` : 'not known') : text(v)),
  },
  {
    id: 'level_finished',
    title: 'Finished',
    per: 'level',
    text: 'Tasks at this level that finished.',
    of: (f, s) => mapValues(group(finished(f, s), (i) => levelName(i.level)), (is) => ({ kind: 'count', n: is.length })),
  },
  {
    id: 'level_without_help',
    title: 'Without your help',
    per: 'level',
    text: 'Finished tasks at this level where nobody did more than the approvals the level asks for.',
    of: (f, s) => mapValues(group(finished(f, s), (i) => levelName(i.level)), (is) => ({ kind: 'rate', n: is.filter((i) => !i.helped).length, of: is.length })),
  },
  {
    id: 'level_approved_as_is',
    title: 'Approved as it was',
    per: 'level',
    text: 'Of the approvals you answered for tasks at this level, those you approved without sending the work back.',
    of: (f, s) =>
      mapValues(group(f.approvals.filter((a) => a.by === 'you' && inSlice(s, a.item, a.at)), (a) => levelName(a.item.level)), (as) => ({ kind: 'rate', n: as.filter((a) => a.as_is).length, of: as.length })),
  },
  {
    id: 'agent_runs',
    title: 'Runs',
    per: 'agent',
    text: 'Times the agent ran a step.',
    of: (f, s) => mapValues(group(f.agentRuns.filter((a) => inSlice(s, a.item, a.at)), (a) => a.agent), (as) => ({ kind: 'count', n: as.length })),
  },
  {
    id: 'agent_problems',
    title: 'Technical problems',
    per: 'agent',
    text: 'Runs that ended in a technical problem (it stopped, timed out or gave no valid report), not a "no".',
    of: (f, s) => mapValues(group(f.agentRuns.filter((a) => inSlice(s, a.item, a.at)), (a) => a.agent), (as) => ({ kind: 'rate', n: as.filter((a) => a.failed).length, of: as.length })),
  },
  {
    id: 'agent_tokens',
    title: 'Tokens written',
    per: 'agent',
    text: 'Tokens the agent wrote: the median per run and all of them. Tokens, never money.',
    of: (f, s) => mapValues(group(f.uses.filter((u) => inSlice(s, u.item, u.at)), (u) => u.agent), (us) => amount(us.map((u) => ({ v: u.written, at: u.at })), 'tokens')),
    format: (v) => (v.kind === 'amount' ? `${tokens(v.median)} a run · ${tokens(v.total)} in all` : text(v)),
  },
  {
    id: 'number',
    title: 'Reported',
    per: 'number',
    text: 'Numbers a step reports about its own work (`numbers` in its report): the median and the latest.',
    of: (f, s) => mapValues(group(f.numbers.filter((n) => inSlice(s, n.item, n.at)), (n) => `${n.step}\0${n.name}`), (ns) => amount(ns.map((n) => ({ v: n.value, at: n.at })))),
    format: (v) => (v.kind === 'amount' ? `median ${round(v.median)} · latest ${round(v.latest ?? 0)} · ${v.count} ${v.count === 1 ? 'report' : 'reports'}` : text(v)),
  },
];

// ------------------------------------------------------------ reading values (MET-45)

const round = (x: number) => (Math.abs(x) >= 100 ? Math.round(x) : Math.round(x * 10) / 10).toLocaleString('en');

export function tokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** A length of time in plain words: "<1 min", "12 min", "3 h 5 min", "2 d 4 h". */
export function span(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return '<1 min';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 && h < 10 ? `${h} h ${min % 60} min` : `${h} h`;
  return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`;
}

const pct = (n: number, of: number) => Math.round((100 * n) / of);

/** MET-45: a share of fewer than five is a count. */
export function rate(v: { n: number; of: number }): string {
  if (!v.of) return '–';
  return v.of < FEW ? `${v.n} of ${v.of}` : `${pct(v.n, v.of)}% (${v.n} of ${v.of})`;
}

/** How many tasks are behind a value, for MET-45. */
function sample(v: Value): number {
  switch (v.kind) {
    case 'rate':
      return v.of;
    case 'time':
    case 'amount':
      return v.count;
    default:
      return v.n;
  }
}

export function text(v: Value): string {
  switch (v.kind) {
    case 'count':
      return String(v.n);
    case 'rate':
      return rate(v);
    case 'time':
      if (!v.count) return '–';
      if (!v.slowest) return 'none';
      return span(v.slowest) === span(v.median) ? span(v.median) : `${span(v.median)} · slowest ${span(v.slowest)}${v.slowest_item ? ` (${v.slowest_item})` : ''}`;
    case 'amount':
      return v.count ? (v.unit === 'tokens' ? tokens(v.median) : round(v.median)) : '–';
    case 'per_week':
      return round(v.n / Math.max(1, v.weeks));
  }
}

/** The figure a trend compares: a share, a median, a count. */
function core(v: Value): string {
  switch (v.kind) {
    case 'rate':
      return `${pct(v.n, v.of)}%`;
    case 'time':
      return span(v.median);
    case 'amount':
      return v.unit === 'tokens' ? tokens(v.median) : round(v.median);
    case 'per_week':
      return round(v.n / Math.max(1, v.weeks));
    case 'count':
      return String(v.n);
  }
}

/** MET-44, MET-45: what the value was before, only when both sides have enough tasks and it differs. */
function was(v: Value, b: Value | undefined): string | null {
  if (!b || b.kind !== v.kind || sample(v) < FEW || sample(b) < FEW) return null;
  return core(b) === core(v) ? null : `was ${core(b)}`;
}

// ------------------------------------------------------------ the report (MET-44, MET-46)

export interface Cell {
  value: Value | null;
  text: string;
  /** the same measure before ("was 40%"), when both sides have enough tasks */
  before: string | null;
  /** a share from 0 to 1 for a simple bar, when there are enough tasks */
  bar: number | null;
}

export interface Table {
  per: Per;
  title: string;
  text: string;
  columns: { id: string; title: string; text: string }[];
  rows: { key: string; title: string; cells: Record<string, Cell> }[];
  /** reasons and other lists that belong under a row, newest first */
  notes: { key: string; title: string; items: Note[] }[];
}

export interface FlowReport {
  flow: string;
  title: string;
  now: { label: string; tasks: number };
  before: { label: string; tasks: number } | null;
  /** why there is nothing to compare with, when there is not */
  note: string | null;
  headline: string[];
  tables: Table[];
}

export interface Report {
  compare: 'period' | 'change';
  since: number;
  flows: FlowReport[];
  /** every flow with tasks, for choosing one */
  all: { flow: string; title: string }[];
}

export interface StatsOptions {
  now: number;
  /** MET-44: the length of a period (30 days) */
  since?: number;
  flow?: string;
  compare?: 'period' | 'change';
}

const TABLES: Record<Per, { title: string; text: string }> = {
  step: { title: 'Steps', text: 'Each step of the flow, under its own name. A run is one time a task went through the step.' },
  approval: { title: 'Approvals', text: 'Each place where a task waits for your approval.' },
  flow: { title: 'Tasks', text: 'Tasks of this flow that ended.' },
  level: { title: 'Levels', text: 'Finished tasks by the level they ran at.' },
  agent: { title: 'Agents', text: 'Each agent, by the work it did in this flow.' },
  number: { title: 'Numbers the steps report', text: 'What steps say about their own work, by the same rules.' },
};

/** CLI-15: `--since 30d` (or ISO 8601) as milliseconds; 30 days when not given. */
export function parseSince(s: string | null | undefined): number {
  if (!s) return 30 * DAY;
  let ms = Number.NaN;
  try {
    ms = parseDuration(plainDuration(s) ?? s);
  } catch {
    /* said below */
  }
  if (!(ms > 0)) throw new Error(`'${s}' is not a length of time; write it like 30d, 7d or 12h`);
  return ms;
}

/** "30 days", "1 day", "12 hours". */
export function periodWords(ms: number): string {
  const d = Math.round(ms / DAY);
  if (d >= 1) return d === 1 ? 'day' : `${d} days`;
  const h = Math.max(1, Math.round(ms / 3_600_000));
  return h === 1 ? 'hour' : `${h} hours`;
}

const isoDay = (ts: number) => new Date(ts).toISOString().slice(0, 10);

function slices(f: FlowFacts, versions: Map<number, VersionFact>, o: Required<Pick<StatsOptions, 'now' | 'since' | 'compare'>>): { now: Slice; before: Slice | null; note: string | null } {
  const { now, since } = o;
  if (o.compare === 'period') {
    const words = periodWords(since);
    return {
      now: { label: `in the last ${words}`, from: now - since, to: Infinity, weeks: since / WEEK },
      before: { label: `in the ${words} before`, from: now - 2 * since, to: now - since, weeks: since / WEEK },
      note: null,
    };
  }
  // MET-44: the last version that changed this flow's steps, agents or instructions
  const vs = [...versions.values()].filter((v) => v.routes.has(f.flow)).sort((a, b) => a.id - b.id);
  let change: VersionFact | null = null;
  for (let i = 1; i < vs.length; i++) if (vs[i].routes.get(f.flow)?.print !== vs[i - 1].routes.get(f.flow)?.print) change = vs[i];
  const all = new Set(f.items.map((i) => i.version));
  if (!change) {
    const first = Math.min(...f.items.map((i) => i.created), now);
    return { now: { label: 'since its first task', from: -Infinity, to: Infinity, versions: all, weeks: Math.max(1, (now - first) / WEEK) }, before: null, note: 'The flow has not changed since its first task, so there is nothing before to compare with.' };
  }
  const at = change;
  const after = new Set([...all].filter((v) => v >= at.id));
  const prior = new Set([...all].filter((v) => v < at.id));
  const first = Math.min(...f.items.filter((i) => prior.has(i.version)).map((i) => i.created), at.created);
  return {
    now: { label: `since the flow changed on ${isoDay(at.created)} (version ${at.id})`, from: -Infinity, to: Infinity, versions: after, weeks: Math.max(1, (now - at.created) / WEEK) },
    before: { label: 'before that change', from: -Infinity, to: Infinity, versions: prior, weeks: Math.max(1, (at.created - first) / WEEK) },
    note: null,
  };
}

/** Steps in the order of the flow as it is now; names it no longer has follow, as they first ran. */
function rowOrder(per: Per, keys: string[], f: FlowFacts, latest: VersionFact | undefined): string[] {
  const line = latest?.routes.get(f.flow)?.stages ?? [];
  const firstRun = new Map<string, number>();
  for (const r of f.runs) if (!firstRun.has(r.step)) firstRun.set(r.step, r.start);
  const stepRank = (s: string) => {
    const i = line.indexOf(s);
    return i >= 0 ? i : line.length + (firstRun.get(s) ?? Infinity) / 1e15;
  };
  const by = (rank: (k: string) => number) => [...keys].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  switch (per) {
    case 'step':
      return by(stepRank);
    case 'approval': {
      const stage = new Map(f.approvals.map((a) => [a.ref, a.stage]));
      return by((k) => stepRank(stage.get(k) ?? k));
    }
    case 'number':
      return by((k) => stepRank(k.split('\0')[0]));
    case 'level': {
      const levels = latest?.levels ?? [];
      return by((k) => (levels.includes(k) ? levels.indexOf(k) : levels.length));
    }
    default:
      return [...keys].sort((a, b) => a.localeCompare(b));
  }
}

/** Compute every measure for the flows asked for (MET-44..MET-47). */
export function stats(store: Store, opts: StatsOptions): Report {
  const o = { now: opts.now, since: opts.since ?? 30 * DAY, compare: opts.compare ?? 'period' } as const;
  const { flows, versions } = loadFacts(store, o.now);
  const latest = [...versions.values()].sort((a, b) => b.id - a.id);
  const titleOf = (flow: string) => latest.find((v) => v.routes.has(flow))?.routes.get(flow)?.title ?? flow;
  const order = (flow: string) => {
    const i = [...(latest[0]?.routes.keys() ?? [])].indexOf(flow);
    return i >= 0 ? i : Infinity;
  };
  const all = [...flows.keys()].sort((a, b) => order(a) - order(b) || a.localeCompare(b)).map((flow) => ({ flow, title: titleOf(flow) }));
  const out: FlowReport[] = [];
  for (const { flow, title } of all) {
    if (opts.flow && opts.flow !== flow && opts.flow !== title) continue;
    const f = flows.get(flow) as FlowFacts;
    const lv = latest.find((v) => v.routes.has(flow));
    const sl = slices(f, versions, o);
    const stepTitle = (s: string) => latest.find((v) => v.titles.has(s))?.titles.get(s) ?? s;
    const kind = lv?.kind ?? 2;
    const rowTitle = (per: Per, key: string) => {
      if (per === 'step') return stepTitle(key);
      if (per === 'number') {
        const [s, n] = key.split('\0');
        return `${stepTitle(s)} · ${n}`;
      }
      if (per === 'approval') {
        const stage = f.approvals.find((a) => a.ref === key)?.stage ?? key;
        return kind === 3 || stage === key ? `Before ${stepTitle(key)}` : `${key} (in ${stepTitle(stage)})`;
      }
      return key;
    };
    const tables: Table[] = [];
    for (const per of Object.keys(TABLES) as Per[]) {
      const ms = MEASURES.filter((m) => m.per === per);
      const now = ms.map((m) => m.of(f, sl.now));
      const before = ms.map((m) => (sl.before ? m.of(f, sl.before) : new Map<string, Value>()));
      const keys = new Set([...now, ...before].flatMap((m) => [...m.keys()]));
      if (!keys.size) continue;
      const rows = rowOrder(per, [...keys], f, lv).map((key) => {
        const cells: Record<string, Cell> = {};
        ms.forEach((m, i) => {
          const v = now[i].get(key) ?? null;
          const b = before[i].get(key);
          cells[m.id] = {
            value: v,
            text: v ? (m.format ?? text)(v) : '–',
            before: v ? was(v, b) : null,
            bar: v?.kind === 'rate' && v.of >= FEW ? v.n / v.of : null,
          };
        });
        return { key, title: per === 'flow' ? title : rowTitle(per, key), cells };
      });
      const notes = rows.flatMap((r) => Object.values(r.cells).flatMap((c) => (c.value?.kind === 'rate' && c.value.notes?.length ? [{ key: r.key, title: r.title, items: c.value.notes }] : [])));
      tables.push({ per, ...TABLES[per], columns: ms.map((m) => ({ id: m.id, title: m.title, text: m.text })), rows, notes });
    }
    const tasks = (s: Slice) => {
      const ran = new Set(runsIn(f, s).map((r) => r.item.id));
      return f.items.filter((i) => ran.has(i.id) || inSlice(s, i, i.created)).length;
    };
    const report: FlowReport = {
      flow,
      title,
      now: { label: sl.now.label, tasks: tasks(sl.now) },
      before: sl.before ? { label: sl.before.label, tasks: tasks(sl.before) } : null,
      note: sl.note,
      headline: [],
      tables,
    };
    report.headline = headline(report);
    out.push(report);
  }
  return { compare: o.compare, since: o.since, flows: out, all };
}

const quote = (s: string) => `"${s}"`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** MET-46: one or two sentences that say what stands out. */
export function headline(r: FlowReport): string[] {
  const t = (per: Per) => r.tables.find((x) => x.per === per);
  const steps = t('step')?.rows ?? [];
  const said: string[] = [];
  const ran = steps.some((row) => row.cells.tasks?.value);
  if (!ran) return [`No task ran a step of this flow ${r.now.label}.`];
  const backs = steps
    .map((row) => ({ row, v: row.cells.sent_back?.value }))
    .filter((x): x is { row: (typeof steps)[number]; v: Extract<Value, { kind: 'rate' }> } => x.v?.kind === 'rate' && x.v.n > 0)
    .sort((a, b) => b.v.n - a.v.n || b.v.n / b.v.of - a.v.n / a.v.of);
  if (backs[0]) said.push(`${quote(backs[0].row.title)} sends work back most: ${backs[0].v.n} of ${plural(backs[0].v.of, 'task')}.`);
  const always = (t('approval')?.rows ?? [])
    .map((row) => ({ row, v: row.cells.approved_as_is?.value }))
    .find((x) => x.v?.kind === 'rate' && x.v.of >= FEW && x.v.n === x.v.of);
  if (always && always.v?.kind === 'rate') {
    const where = always.row.title.startsWith('Before ') ? `before ${quote(always.row.title.slice(7))}` : `at ${quote(always.row.title)}`;
    said.push(`You approved all ${always.v.of} approvals ${where} as they were, so a level could stop asking there.`);
  }
  const slow = steps
    .map((row) => ({ row, v: row.cells.waiting?.value }))
    .filter((x) => x.v?.kind === 'time' && x.v.median > 0)
    .sort((a, b) => ((b.v as { median: number }).median ?? 0) - ((a.v as { median: number }).median ?? 0))[0];
  if (slow && slow.v?.kind === 'time') said.push(`Tasks wait for you longest at ${quote(slow.row.title)}: ${span(slow.v.median)} in the middle case.`);
  const fin = t('flow')?.rows[0]?.cells;
  const done = fin?.finished?.value;
  if (done?.kind === 'rate') said.push(done.n ? `${plural(done.n, 'task')} finished ${r.now.label}, ${fin?.per_week?.text ?? ''} a week.` : `No task finished ${r.now.label}.`);
  return said.slice(0, 2);
}

// ------------------------------------------------------------ as text (CLI-15)

const ago = (ts: number, now: number) => `${span(now - ts).replace('<1 min', 'just now')}${now - ts >= 60_000 ? ' ago' : ''}`;

/** The report as plain text: per flow, the sentences first, then each table. */
export function formatReport(r: Report, now: number): string {
  if (!r.flows.length) return r.all.length ? `No flow by that name has tasks. Flows with tasks: ${r.all.map((f) => f.title).join(', ')}.` : 'No tasks yet, so there is nothing to measure.';
  const out: string[] = [];
  for (const f of r.flows) {
    const vs = f.before ? `; ${f.before.tasks} ${f.before.label}` : '';
    out.push(`${f.title}: ${plural(f.now.tasks, 'task')} ${f.now.label}${vs}`, '', ...f.headline, ...(f.note ? [f.note] : []), '');
    for (const t of f.tables) {
      const head = [t.title, ...t.columns.map((c) => c.title)];
      const body = t.rows.map((row) => [row.title, ...t.columns.map((c) => {
        const cell = row.cells[c.id];
        return cell.before ? `${cell.text} (${cell.before})` : cell.text;
      })]);
      const width = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
      const line = (cols: string[]) => cols.map((x, i) => (i === cols.length - 1 ? x : x.padEnd(width[i]))).join('   ').trimEnd();
      out.push(line(head), ...body.map(line));
      for (const n of t.notes) {
        out.push(`  Why ${n.title} sent work back, newest first:`);
        for (const x of n.items) out.push(`    ${x.item}${x.to ? ` to ${x.to}` : ''}, ${ago(x.ts, now)}: ${x.text.replace(/\s+/g, ' ').slice(0, 160)}`);
      }
      out.push('');
    }
  }
  return out.join('\n').trimEnd();
}
