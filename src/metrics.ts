// How a flow is doing (specs/metrics.md): `METRICS`, one entry per metric. The page's Observability
// tab and `tcb stats` both read them through observe.ts, so a figure means the same everywhere.
// Nothing here knows a step by name: flows, steps, approvals, levels and agents are the owner's.

import { DAY, HOUR, span } from './util/span.ts';
import type { Facts, ItemFact, Run, StageFact } from './facts.ts';
import { reasons, type Reason } from './reasons.ts';

export { span };

/** MET-45: under this many tasks a share is a count and a trend says nothing. */
export const FEW = 5;
const WEEK = 7 * DAY;

// ------------------------------------------------------------ the model (MET-60)

/** The panels of the page, from where to why. */
export type PanelId = 'stuck' | 'time' | 'piling' | 'back' | 'you' | 'merge';

/** What a row of a metric is: `step` rows are `flow\0step`, `approval` rows `flow\0approval`. */
export type Label = 'step' | 'part' | 'to' | 'approval' | 'agent' | 'source' | 'number' | 'at_once' | 'found_by';

/** One thing that happened: when, how much, and which task it belongs to. */
export interface Sample {
  ts: number;
  v: number;
  item: ItemFact | null;
  /** the row's labels, in the order of `by` */
  row: string[];
  agents?: string[];
  /** the repository it happened in, when that is known apart from its item */
  repo?: string | null;
}

/** For a metric that is a state, not an event: one stretch in which a task or agent was there. */
export interface Stretch {
  from: number;
  /** null: still there */
  to: number | null;
  item: ItemFact;
  row: string[];
}

/** How samples become a figure: a count (of tasks, with `distinct`), a share of yes, the median time,
 * the average, the median amount, a count per week, or how many at a moment. */
export type Kind = 'count' | 'share' | 'time' | 'average' | 'amount' | 'per_week' | 'level';
export type Unit = 'tasks' | 'runs' | 'ms' | 'tokens' | 'number' | 'agents' | 'pull requests' | 'deployments' | 'incidents' | 'findings' | 'approvals' | 'repositories' | 'actions' | 'commands' | 'times';
/** Where the facts come from: Towercab's records, GitHub, a plugin of the flow, or a step's report. */
export type From = 'records' | 'github' | 'outside' | 'reported';

export interface Metric {
  /** stable: never renamed once shipped */
  name: string;
  title: string;
  /** what it means, in a sentence */
  text: string;
  unit: Unit;
  kind: Kind;
  by: Label[];
  panel: PanelId;
  from: From;
  /** the playbook metrics it stands for (MET-74) */
  playbook?: number[];
  /** a task counts once: for a share, it is a yes when any of its samples is */
  distinct?: boolean;
  /** its samples name their agents, so the agent filter applies */
  agent?: boolean;
  /** recorded only from the first start that knows ENG-40: the figure says from when */
  recorded?: boolean;
  /** what is so now, not something that happened: it has no series and no running total */
  state?: boolean;
  /** said when its facts are there but nothing of this kind happened */
  none: string;
  /** what else must be there before it can be measured, when it is not; null when it can be */
  lacks?(f: Facts): string | null;
  /** `all`: the facts before any filter */
  of?(f: Facts, all: Facts): Sample[];
  stretches?(f: Facts, all: Facts): Stretch[];
}

// ------------------------------------------------------------ helpers over the facts

const isBack = (r: Run) => r.result === 'back';
const at = (r: Run) => `${r.item.flow}\0${r.step}`;
export const done = (f: Facts) => f.items.filter((i) => i.status === 'done' && i.ended !== null);
const stage = (f: Facts, r: { item: ItemFact; step: string }): StageFact | undefined => f.versions.get(r.item.version)?.stages.get(r.step);

/** One value per facts object, so metrics that share a reading do it once. */
function once<T>(make: (f: Facts) => T): (f: Facts) => T {
  const seen = new WeakMap<Facts, T>();
  return (f) => {
    let v = seen.get(f);
    if (v === undefined) seen.set(f, (v = make(f)));
    return v;
  };
}

export const reasonsOf = once((f: Facts): Reason[] => reasons(f.runs));

const byItem = <T extends { item: ItemFact }>(xs: T[]): Map<number, T[]> => {
  const m = new Map<number, T[]>();
  for (const x of xs) {
    const l = m.get(x.item.id);
    if (l) l.push(x);
    else m.set(x.item.id, [x]);
  }
  return m;
};
const runsOf = once((f: Facts) => byItem(f.runs));
const actsOf = once((f: Facts) => byItem(f.acts));
const prsOf = once((f: Facts) => byItem(f.prs));
const backs = once((f: Facts) => {
  const n = new Map<number, number>();
  for (const r of f.runs) if (isBack(r)) n.set(r.item.id, (n.get(r.item.id) ?? 0) + 1);
  return n;
});
const openedOf = once((f: Facts) => byItem(f.opened));
const merges = (all: Facts, i: ItemFact): number[] => (prsOf(all).get(i.id) ?? []).flatMap((p) => (p.merged_at === null ? [] : [p.merged_at]));
/** MET-71: when the whole task was merged: its last merge, and null while one of its pull requests is
 * open or GitHub has not said yet. Takes the facts before any filter, so that none of them is missed. */
const mergedAt = (all: Facts, i: ItemFact): number | null => {
  const prs = prsOf(all).get(i.id) ?? [];
  const told = new Set(prs.map((p) => p.url));
  if (prs.some((p) => p.state === 'OPEN') || (openedOf(all).get(i.id) ?? []).some((o) => !told.has(o.url))) return null;
  const ts = merges(all, i);
  return ts.length ? Math.max(...ts) : null;
};

/** The first run of each step by each task that said yes or sent back (MET-36). */
const firstRuns = once((f: Facts) => {
  const first = new Map<string, Run>();
  for (const r of f.runs) {
    if (!r.result || r.result === 'moved' || r.result === 'yours') continue;
    const k = `${r.item.id}\0${r.step}`;
    if (!first.has(k)) first.set(k, r);
  }
  return [...first.values()];
});

/** Runs that hit trouble, and whether the step passed later without the person doing anything. */
function solved(f: Facts, trouble: (r: Run) => boolean): Sample[] {
  return f.runs.filter(trouble).flatMap((r) => {
    if (r.end === null) return [];
    const later = r.result === 'yes' ? r : (runsOf(f).get(r.item.id) ?? []).find((x) => x.start >= (r.end as number) && x.step === r.step && x.result === 'yes');
    // still being fixed: not known yet
    if (!later && r.item.ended === null) return [];
    const until = later?.end ?? (r.item.ended as number);
    const helped = (actsOf(f).get(r.item.id) ?? []).some((a) => a.at >= r.start && a.at <= until);
    return [{ ts: r.end, v: later && !helped ? 1 : 0, item: r.item, row: [], agents: r.agents }];
  });
}

/** How many agents ran at a moment, of all flows. */
const atOnce = once((f: Facts) => {
  const from = f.agentRuns.map((a) => a.from).sort((a, b) => a - b);
  const to = f.agentRuns.map((a) => a.end ?? Infinity).sort((a, b) => a - b);
  const until = (xs: number[], t: number) => {
    let lo = 0;
    let hi = xs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return (t: number) => until(from, t) - until(to, t);
});

/** WF-36: the numbers steps report that stand for one playbook metric. */
const reported = (metric: string) => (f: Facts): Sample[] => {
  const latest = [...f.versions.values()].at(-1)?.stands_for ?? {};
  return f.numbers.filter((n) => (latest[`${n.step}.${n.name}`] ?? latest[n.name]) === metric).map((n) => ({ ts: n.at, v: n.value, item: n.item, row: [] }));
};
const lacksNumber = (metric: string, what: string) => (f: Facts) =>
  Object.values([...f.versions.values()].at(-1)?.stands_for ?? {}).includes(metric)
    ? null
    : `No step reports ${what}. Let a step report it as a number (\`numbers\` in its report) and name that number in the flow's settings: \`numbers: { <number>: ${metric} }\`.`;

const kinds = (f: Facts, kind: string) => f.outside.filter((x) => x.kind === kind);
/** environments that serve people: those named production, or all when none is */
const production = once((f: Facts) => {
  const named = new Set(f.deployments.filter((d) => /^prod/i.test(d.environment)).map((d) => d.repo));
  return f.deployments.filter((d) => !named.has(d.repo) || /^prod/i.test(d.environment));
});
/** INACTIVE: it worked, and a newer one took its place */
const worked = (state: string) => ['SUCCESS', 'ACTIVE', 'INACTIVE'].includes(state);

const lacksPlugin = (what: string) => (f: Facts) =>
  f.outside.length ? null : `Nothing brings in ${what}. Add a plugin under \`facts\` in the flow's settings that says what happened (docs/observability.md in Towercab's repository shows one).`;
const lacksLink = (f: Facts) =>
  f.links.length ? null : 'No item is known to build on the result of another. Towercab sees it when the pull request of one item adds a file and the ticket of a later item points to that file.';

const PARTS = ['work', 'you', 'system', 'queue'] as const;

// ------------------------------------------------------------ the metrics

/** Adding a metric is one entry here; the page and the command show it. */
export const METRICS: Metric[] = [
  // A. Where is it stuck?
  {
    name: 'step_time',
    title: 'Usual time in the step',
    text: 'How long an item stays in the step each time, everything included: the median, the usual range and the slowest.',
    unit: 'ms',
    kind: 'time',
    by: ['step'],
    panel: 'stuck',
    from: 'records',
    agent: true,
    none: 'No item went through a step in this time.',
    of: (f) => f.runs.filter((r) => r.end !== null && r.result !== 'yours').map((r) => ({ ts: r.end as number, v: (r.end as number) - r.start, item: r.item, row: [at(r)], agents: r.agents })),
  },

  // B. Where does the time go?
  {
    name: 'task_time',
    title: 'Start to finish',
    text: 'How long finished items took from start to finish: the median, the usual range and the slowest.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'time',
    from: 'records',
    none: 'No item finished in this time.',
    of: (f) => done(f).map((i) => ({ ts: i.ended as number, v: (i.ended as number) - i.began, item: i, row: [] })),
  },
  {
    name: 'task_time_split',
    title: 'Where the time of a finished item went',
    text: 'The average finished item from start to finish: agents working, waiting for you, waiting for checks or another system, waiting for a free agent slot.',
    unit: 'ms',
    kind: 'average',
    by: ['part'],
    panel: 'time',
    from: 'records',
    none: 'No item finished in this time.',
    of: (f) => done(f).flatMap((i) => PARTS.map((p) => ({ ts: i.ended as number, v: i.parts[p], item: i, row: [p] }))),
  },
  {
    name: 'step_time_split',
    title: 'Where the time goes in each step',
    text: 'The average run of each step, split the same way.',
    unit: 'ms',
    kind: 'average',
    by: ['step', 'part'],
    panel: 'time',
    from: 'records',
    agent: true,
    none: 'No item went through a step in this time.',
    of: (f) => f.runs.filter((r) => r.end !== null && r.result !== 'yours').flatMap((r) => PARTS.map((p) => ({ ts: r.end as number, v: r.parts[p], item: r.item, row: [at(r), p], agents: r.agents }))),
  },
  {
    name: 'time_to_merge',
    title: 'Item start to merged pull request',
    text: 'From the start of an item to the merge of its pull request, or of the last one when it has several.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'time',
    from: 'github',
    playbook: [1],
    none: 'No pull request of an item was merged in this time.',
    of: (f, all) => f.items.flatMap((i) => {
      const m = mergedAt(all, i);
      return m === null ? [] : [{ ts: m, v: m - i.began, item: i, row: [] }];
    }),
  },
  {
    name: 'linked_result_time',
    title: 'From one result to the next',
    text: 'From the merge of one item’s pull request to the merge of the item that builds on it.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'time',
    from: 'github',
    playbook: [4],
    lacks: lacksLink,
    none: 'No item that builds on another was merged in this time.',
    of: (f, all) => f.links.flatMap((l) => {
      const [a, b] = [mergedAt(all, l.from), mergedAt(all, l.to)];
      return a === null || b === null || b < a ? [] : [{ ts: b, v: b - a, item: l.to, row: [] }];
    }),
  },
  {
    name: 'approval_to_end',
    title: 'First approval to finished',
    text: 'From the first approval of an item to its end, for finished items.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'time',
    from: 'records',
    playbook: [7],
    none: 'No item with an approval finished in this time.',
    of: (f) => {
      const first = new Map<number, number>();
      for (const a of f.approvals) if (a.closed !== null && a.by && a.as_is) first.set(a.item.id, Math.min(first.get(a.item.id) ?? Infinity, a.closed));
      return done(f).flatMap((i) => (first.has(i.id) ? [{ ts: i.ended as number, v: Math.max(0, (i.ended as number) - (first.get(i.id) as number)), item: i, row: [] }] : []));
    },
  },
  {
    name: 'review_time_agents',
    title: 'Review time, by agents',
    text: 'How long an agent worked on each review: a step in which an agent says yes or no to the work.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'time',
    from: 'records',
    playbook: [18],
    agent: true,
    none: 'No agent reviewed work in this time.',
    of: (f) => f.runs.filter((r) => r.end !== null && r.agents.length > 0 && stage(f, r)?.judge === 'agent').map((r) => ({ ts: r.end as number, v: r.parts.work, item: r.item, row: [], agents: r.agents })),
  },
  {
    name: 'review_time_people',
    title: 'Review time, by people',
    text: 'From opening a pull request to the first review a person gave it on GitHub.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'time',
    from: 'github',
    playbook: [18],
    none: 'No person reviewed a pull request on GitHub in this time.',
    of: (f) => f.prs.filter((p) => p.reviewed_at !== null && p.opened_at !== null).map((p) => ({ ts: p.reviewed_at as number, v: (p.reviewed_at as number) - (p.opened_at as number), item: p.item, row: [] })),
  },
  {
    name: 'time_to_first_review',
    title: 'Work ready to first answer',
    text: 'From the moment the work was ready to the first answer of the next step that judges it, once per item.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'time',
    from: 'records',
    playbook: [23],
    none: 'No step judged work in this time.',
    of: (f) =>
      [...runsOf(f).values()].flatMap((rs) => {
        const r = rs.find((x) => x.end !== null && !!stage(f, x)?.judge && (x.result === 'yes' || x.result === 'back'));
        return r ? [{ ts: r.end as number, v: (r.end as number) - r.start, item: r.item, row: [] }] : [];
      }),
  },
  {
    name: 'time_to_pull_request',
    title: 'Item start to pull request',
    text: 'From the start of an item to its pull request, ready for review.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'time',
    from: 'records',
    playbook: [34],
    none: 'No item opened a pull request in this time.',
    of: (f) => f.opened.map((o) => ({ ts: o.at, v: Math.max(0, o.at - o.item.began), item: o.item, row: [] })),
  },

  // C. Is work piling up?
  {
    name: 'tasks_in_step',
    title: 'Items in each step',
    text: 'How many items were in each step at that moment. A band that grows wider is work piling up.',
    unit: 'tasks',
    kind: 'level',
    by: ['step'],
    panel: 'piling',
    from: 'records',
    none: 'No item was in the flow in this time.',
    stretches: (f) => f.runs.map((r) => ({ from: r.start, to: r.end, item: r.item, row: [at(r)] })),
  },
  {
    name: 'agents_at_once',
    title: 'Agents at once',
    text: 'The most agents that ran at the same moment, in all flows.',
    unit: 'agents',
    kind: 'level',
    by: [],
    panel: 'piling',
    from: 'records',
    playbook: [14],
    none: 'No agent ran in this time.',
    stretches: (_, all) => all.agentRuns.map((a) => ({ from: a.from, to: a.end, item: a.item, row: [] })),
  },
  {
    name: 'sent_back_by_agents_at_once',
    title: 'Sent back, by agents at once',
    text: 'How often a step sent work back, by how many agents ran when it started. A share that rises with the agents is quality that does not hold.',
    unit: 'runs',
    kind: 'share',
    by: ['at_once'],
    panel: 'piling',
    from: 'records',
    playbook: [14],
    none: 'No step answered in this time.',
    of: (f, all) => {
      const n = atOnce(all);
      return f.runs
        .filter((r) => r.end !== null && r.agents.length > 0 && (r.result === 'yes' || isBack(r)))
        // a moment after the start, when its own agent runs too
        .map((r) => ({ ts: r.end as number, v: isBack(r) ? 1 : 0, item: r.item, row: [((k) => (k >= 4 ? '4 or more' : String(Math.max(1, k))))(n(Math.min(r.start + 1000, r.end as number - 1)))] }));
    },
  },
  {
    name: 'finished_per_week',
    title: 'Finished per week',
    text: 'Finished items per week. Read it beside the share sent back: speed alone misleads.',
    unit: 'tasks',
    kind: 'per_week',
    by: [],
    panel: 'piling',
    from: 'records',
    playbook: [16],
    none: 'No item finished in this time.',
    of: (f) => done(f).map((i) => ({ ts: i.ended as number, v: 1, item: i, row: [] })),
  },
  {
    name: 'finished_sent_back',
    title: 'Finished items sent back on the way',
    text: 'Finished items that some step sent back at least once.',
    unit: 'tasks',
    kind: 'share',
    by: [],
    panel: 'piling',
    from: 'records',
    playbook: [16],
    none: 'No item finished in this time.',
    of: (f) => done(f).map((i) => ({ ts: i.ended as number, v: backs(f).has(i.id) ? 1 : 0, item: i, row: [] })),
  },

  // D. Why does work come back?
  {
    name: 'step_sent_back',
    title: 'Sent back by each step',
    text: 'Items the step sent back at least once, of the items it answered.',
    unit: 'tasks',
    kind: 'share',
    by: ['step'],
    panel: 'back',
    from: 'records',
    distinct: true,
    agent: true,
    none: 'No step answered in this time.',
    of: (f) => f.runs.filter((r) => r.end !== null && r.result !== 'yours' && r.result !== 'moved').map((r) => ({ ts: r.end as number, v: isBack(r) ? 1 : 0, item: r.item, row: [at(r)], agents: r.agents })),
  },
  {
    name: 'sent_back_to',
    title: 'From where to where',
    text: 'How many times each step sent work back, and to which step.',
    unit: 'times',
    kind: 'count',
    by: ['step', 'to'],
    panel: 'back',
    from: 'records',
    agent: true,
    none: 'No step sent work back in this time.',
    of: (f) => f.runs.filter(isBack).map((r) => ({ ts: r.end as number, v: 1, item: r.item, row: [at(r), `${r.item.flow}\0${r.to ?? ''}`], agents: r.agents })),
  },
  {
    name: 'step_right_first_time',
    title: 'Right first time',
    text: 'Items whose first run of the step said yes.',
    unit: 'tasks',
    kind: 'share',
    by: ['step'],
    panel: 'back',
    from: 'records',
    agent: true,
    none: 'No step answered in this time.',
    of: (f) => firstRuns(f).map((r) => ({ ts: r.end as number, v: r.result === 'yes' ? 1 : 0, item: r.item, row: [at(r)], agents: r.agents })),
  },
  {
    name: 'finished_first_pass',
    title: 'Finished in one pass',
    text: 'Finished items that no step sent back.',
    unit: 'tasks',
    kind: 'share',
    by: [],
    panel: 'back',
    from: 'records',
    playbook: [6],
    none: 'No item finished in this time.',
    of: (f) => done(f).map((i) => ({ ts: i.ended as number, v: backs(f).has(i.id) ? 0 : 1, item: i, row: [] })),
  },
  {
    name: 'sent_back_per_task',
    title: 'Times sent back per item',
    text: 'How many times a finished item was sent back on the way, on average.',
    unit: 'number',
    kind: 'average',
    by: [],
    panel: 'back',
    from: 'records',
    playbook: [8],
    none: 'No item finished in this time.',
    of: (f) => done(f).map((i) => ({ ts: i.ended as number, v: backs(f).get(i.id) ?? 0, item: i, row: [] })),
  },
  {
    name: 'checks_right_first_time',
    title: 'Checks right first time',
    text: 'Items whose first wait for the checks of a pull request ended in yes.',
    unit: 'tasks',
    kind: 'share',
    by: [],
    panel: 'back',
    from: 'records',
    playbook: [17],
    lacks: (f) => ([...f.versions.values()].some((v) => [...v.stages.values()].some((s) => s.checks)) ? null : 'No step of the flow waits for the checks of a pull request. A step with `github: wait_for_checks` fills this.'),
    none: 'No pull request finished its checks in this time.',
    of: (f) => firstRuns(f).filter((r) => stage(f, r)?.checks).map((r) => ({ ts: r.end as number, v: r.result === 'yes' ? 1 : 0, item: r.item, row: [] })),
  },
  {
    name: 'repeated_reasons',
    title: 'Sent back for a reason seen before',
    text: 'Of the times work was sent back, those for a reason alike to one another item had before.',
    unit: 'times',
    kind: 'share',
    by: [],
    panel: 'back',
    from: 'records',
    playbook: [10],
    agent: true,
    none: 'No step sent work back in this time.',
    of: (f) => reasonsOf(f).flatMap((g) => g.runs.map((r, i) => ({ ts: r.end as number, v: g.runs.slice(0, i).some((x) => x.item.id !== r.item.id) ? 1 : 0, item: r.item, row: [], agents: r.agents }))),
  },
  {
    name: 'reason_to_new_instructions',
    title: 'Repeated reason to new instructions',
    text: 'From the second item sent back for one reason to the next change of the instructions of the agent the work went back to.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'back',
    from: 'records',
    playbook: [12],
    none: 'No repeated reason was followed by new instructions for the agent concerned. Instructions kept outside the flow are not seen here.',
    of: (f) =>
      reasonsOf(f).flatMap((g) => {
        const second = g.runs.find((r, i) => g.runs.slice(0, i).some((x) => x.item.id !== r.item.id));
        if (!second?.to) return [];
        const agents = stage(f, { item: second.item, step: second.to })?.agents ?? [];
        const c = f.changes.find((x) => x.flow === g.flow && x.ts >= (second.end as number) && x.told.some((a) => agents.includes(a)));
        return c ? [{ ts: c.ts, v: c.ts - (second.end as number), item: second.item, row: [] }] : [];
      }),
  },
  {
    name: 'result_changed_later',
    title: 'Result changed after others built on it',
    text: 'Results another item was built on that were changed on the main branch after that item began.',
    unit: 'tasks',
    kind: 'share',
    by: [],
    panel: 'back',
    from: 'github',
    playbook: [3, 5],
    distinct: true,
    lacks: lacksLink,
    none: 'No item that builds on another began in this time.',
    of: (f) => f.links.map((l) => ({ ts: l.to.created, v: l.changed_at === null ? 0 : 1, item: l.from, row: [] })),
  },
  {
    name: 'policy_findings',
    title: 'Findings that name a rule',
    text: 'The number a review step reports for its findings that cite one of your rules.',
    unit: 'number',
    kind: 'amount',
    by: [],
    panel: 'back',
    from: 'reported',
    playbook: [13],
    lacks: lacksNumber('policy_findings', 'how many of its findings cite a rule'),
    none: 'No step reported it in this time.',
    of: reported('policy_findings'),
  },
  {
    name: 'eval_pass_rate',
    title: 'Evals passed',
    text: 'The number a step reports for the evals that passed.',
    unit: 'number',
    kind: 'amount',
    by: [],
    panel: 'back',
    from: 'reported',
    playbook: [20],
    lacks: lacksNumber('eval_pass_rate', 'how many evals passed'),
    none: 'No step reported it in this time.',
    of: reported('eval_pass_rate'),
  },
  {
    name: 'fixed_without_you',
    title: 'Sent back, then fixed without you',
    text: 'Of the times work was sent back, those the agents fixed without your help. One that is still being fixed is not counted.',
    unit: 'times',
    kind: 'share',
    by: [],
    panel: 'back',
    from: 'records',
    playbook: [24],
    agent: true,
    none: 'No step sent work back in this time.',
    of: (f) => solved(f, isBack),
  },
  {
    name: 'failures_without_you',
    title: 'Failures handled without you',
    text: 'Failed checks and technical problems that were solved without asking you.',
    unit: 'times',
    kind: 'share',
    by: [],
    panel: 'back',
    from: 'records',
    playbook: [28],
    agent: true,
    none: 'No check failed and no technical problem came up in this time.',
    of: (f) => solved(f, (r) => r.problem || (isBack(r) && !!stage(f, r)?.checks)),
  },
  {
    name: 'agent_problems',
    title: 'Technical problems, by agent',
    text: 'Runs of the agent that ended in a technical problem (it stopped, timed out or gave no valid report), not in a "no".',
    unit: 'runs',
    kind: 'share',
    by: ['agent'],
    panel: 'back',
    from: 'records',
    agent: true,
    none: 'No agent finished a run in this time.',
    of: (f) => f.agentRuns.filter((a) => a.done).map((a) => ({ ts: a.end ?? a.at, v: a.failed ? 1 : 0, item: a.item, row: [a.agent], agents: [a.agent] })),
  },
  {
    name: 'agent_tokens',
    title: 'Tokens written, by agent',
    text: 'Tokens the agent wrote in one run: the median. Tokens, never money. A jump often comes with work that goes round in circles.',
    unit: 'tokens',
    kind: 'amount',
    by: ['agent'],
    panel: 'back',
    from: 'records',
    agent: true,
    none: 'No agent said how many tokens it wrote in this time.',
    of: (f) => f.uses.map((u) => ({ ts: u.at, v: u.written, item: u.item, row: [u.agent], agents: [u.agent] })),
  },
  {
    name: 'tokens_per_task',
    title: 'Tokens per finished item',
    text: 'Tokens the agents wrote for one finished item: the median. Tokens, never money.',
    unit: 'tokens',
    kind: 'amount',
    by: [],
    panel: 'back',
    from: 'records',
    none: 'No finished item has known tokens in this time.',
    of: (f) => done(f).filter((i) => i.written !== null).map((i) => ({ ts: i.ended as number, v: i.written as number, item: i, row: [] })),
  },
  {
    name: 'reported_number',
    title: 'Numbers the steps report',
    text: 'Numbers a step reports about its own work (`numbers` in its report): the median and the latest.',
    unit: 'number',
    kind: 'amount',
    by: ['step', 'number'],
    panel: 'back',
    from: 'reported',
    none: 'No step reported a number in this time.',
    of: (f) => f.numbers.map((n) => ({ ts: n.at, v: n.value, item: n.item, row: [`${n.item.flow}\0${n.step}`, n.name] })),
  },

  // E. Am I the bottleneck?
  {
    name: 'approval_wait',
    title: 'Wait for your answer',
    text: 'From the question to your answer at each approval: the median, the usual range and the slowest.',
    unit: 'ms',
    kind: 'time',
    by: ['approval'],
    panel: 'you',
    from: 'records',
    playbook: [26],
    none: 'You answered no approval in this time.',
    of: (f) => f.approvals.filter((a) => a.by === 'you').map((a) => ({ ts: a.closed as number, v: a.waited, item: a.item, row: [`${a.item.flow}\0${a.ref}`] })),
  },
  {
    name: 'approved_as_is',
    title: 'Approved as it was',
    text: 'Of the approvals you answered, those you approved without sending the work back. Always yes is a sign a level could stop asking here.',
    unit: 'approvals',
    kind: 'share',
    by: ['approval'],
    panel: 'you',
    from: 'records',
    none: 'You answered no approval in this time.',
    of: (f) => f.approvals.filter((a) => a.by === 'you').map((a) => ({ ts: a.closed as number, v: a.as_is ? 1 : 0, item: a.item, row: [`${a.item.flow}\0${a.ref}`] })),
  },
  {
    name: 'passed_without_you',
    title: 'Passed without you',
    text: 'Approvals a level, a remembered answer or a standing order decided without asking you.',
    unit: 'approvals',
    kind: 'share',
    by: ['approval'],
    panel: 'you',
    from: 'records',
    none: 'No item reached an approval in this time.',
    of: (f) => f.approvals.filter((a) => a.by !== null).map((a) => ({ ts: a.closed as number, v: a.by === 'level' ? 1 : 0, item: a.item, row: [`${a.item.flow}\0${a.ref}`] })),
  },
  {
    name: 'your_actions',
    title: 'What you did',
    text: 'Your answers, messages and actions on items. How long you read before is not known.',
    unit: 'actions',
    kind: 'count',
    by: [],
    panel: 'you',
    from: 'records',
    playbook: [15],
    none: 'You did nothing on an item in this time.',
    of: (f) => f.acts.map((a) => ({ ts: a.at, v: 1, item: a.item, row: [] })),
  },
  {
    name: 'waited_for_you',
    title: 'Waited for you per finished item',
    text: 'How long a finished item waited for you in all: the median, the usual range and the slowest.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'you',
    from: 'records',
    playbook: [15],
    none: 'No item finished in this time.',
    of: (f) => done(f).map((i) => ({ ts: i.ended as number, v: i.parts.you, item: i, row: [] })),
  },
  {
    name: 'finished_without_help',
    title: 'Finished without your help',
    text: 'Finished items where nobody did more than the approvals their level asks for.',
    unit: 'tasks',
    kind: 'share',
    by: [],
    panel: 'you',
    from: 'records',
    none: 'No item finished in this time.',
    of: (f) => done(f).map((i) => ({ ts: i.ended as number, v: i.helped ? 0 : 1, item: i, row: [] })),
  },

  // F. What happened after merge?
  {
    name: 'finished',
    title: 'Finished, of the items that ended',
    text: 'Items that finished; the others were dropped or cancelled.',
    unit: 'tasks',
    kind: 'share',
    by: [],
    panel: 'merge',
    from: 'records',
    none: 'No item ended in this time.',
    of: (f) => f.items.filter((i) => i.ended !== null).map((i) => ({ ts: i.ended as number, v: i.status === 'done' ? 1 : 0, item: i, row: [] })),
  },
  {
    name: 'pull_requests_merged',
    title: 'Pull requests merged',
    text: 'Pull requests that were merged; the others were closed without a merge.',
    unit: 'pull requests',
    kind: 'share',
    by: [],
    panel: 'merge',
    from: 'github',
    playbook: [2],
    none: 'No pull request was merged or closed in this time.',
    of: (f) => f.prs.filter((p) => p.state !== 'OPEN').map((p) => ({ ts: p.merged_at ?? p.closed_at ?? f.now, v: p.state === 'MERGED' ? 1 : 0, item: p.item, row: [], repo: p.repo })),
  },
  {
    name: 'changes_reverted',
    title: 'Merged, then reverted',
    text: 'Merged pull requests that were taken back on the main branch later.',
    unit: 'pull requests',
    kind: 'share',
    by: [],
    panel: 'merge',
    from: 'github',
    none: 'No pull request was merged in this time.',
    of: (f) => f.prs.filter((p) => p.merged_at !== null).map((p) => ({ ts: p.merged_at as number, v: p.reverted_at === null ? 0 : 1, item: p.item, row: [], repo: p.repo })),
  },
  {
    name: 'change_failures',
    title: 'Changes that failed',
    text: 'Merged items that were reverted later or had an incident.',
    unit: 'tasks',
    kind: 'share',
    by: [],
    panel: 'merge',
    from: 'github',
    playbook: [19, 29],
    none: 'No pull request of an item was merged in this time.',
    of: (f, all) => {
      const hit = new Set(kinds(f, 'incident').flatMap((x) => (x.item ? [x.item.id] : [])));
      return f.items.flatMap((i) => {
        const m = mergedAt(all, i);
        const reverted = (prsOf(all).get(i.id) ?? []).some((p) => p.reverted_at !== null);
        return m === null ? [] : [{ ts: m, v: reverted || hit.has(i.id) ? 1 : 0, item: i, row: [] }];
      });
    },
  },
  {
    name: 'deployments_per_week',
    title: 'Deployments per week',
    text: 'Deployments GitHub knows of that worked, to production where an environment has that name.',
    unit: 'deployments',
    kind: 'per_week',
    by: [],
    panel: 'merge',
    from: 'github',
    playbook: [29],
    lacks: (f) => (f.deployments.length || !f.prs.length ? null : 'GitHub knows no deployments of these repositories. A deploy that creates a GitHub Deployment fills this.'),
    none: 'Nothing was deployed in this time.',
    of: (f) => production(f).filter((d) => worked(d.state)).map((d) => ({ ts: d.created_at, v: 1, item: f.prs.find((p) => p.merge_sha === d.sha)?.item ?? null, row: [], repo: d.repo })),
  },
  {
    name: 'merge_to_deployment',
    title: 'Merge to deployment',
    text: 'From the merge of a pull request to the first deployment of its repository after it that worked.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'merge',
    from: 'github',
    playbook: [29],
    lacks: (f) => (f.deployments.length || !f.prs.length ? null : 'GitHub knows no deployments of these repositories. A deploy that creates a GitHub Deployment fills this.'),
    none: 'No merged work was deployed in this time.',
    of: (f) => {
      const good = production(f).filter((d) => worked(d.state));
      return f.prs.flatMap((p) => {
        if (p.merged_at === null) return [];
        const d = good.find((x) => x.repo === p.repo && x.sha === p.merge_sha) ?? good.find((x) => x.repo === p.repo && x.created_at >= (p.merged_at as number));
        return d ? [{ ts: d.created_at, v: Math.max(0, d.created_at - p.merged_at), item: p.item, row: [] }] : [];
      });
    },
  },
  {
    name: 'recovery_time',
    title: 'Time to recover',
    text: 'From an incident to its end.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'merge',
    from: 'outside',
    playbook: [29],
    lacks: lacksPlugin('incidents'),
    none: 'No incident ended in this time.',
    of: (f) => kinds(f, 'incident').filter((x) => x.resolved_at !== null).map((x) => ({ ts: x.resolved_at as number, v: Math.max(0, (x.resolved_at as number) - x.ts), item: x.item ?? x.made, row: [] })),
  },
  {
    name: 'plan_match',
    title: 'Change matches its plan',
    text: 'The number a reviewing step reports for how well the change matches its plan.',
    unit: 'number',
    kind: 'amount',
    by: [],
    panel: 'merge',
    from: 'reported',
    playbook: [9],
    lacks: lacksNumber('plan_match', 'whether the change matches its plan'),
    none: 'No step reported it in this time.',
    of: reported('plan_match'),
  },
  {
    name: 'incident_to_fix',
    title: 'Incident to a finished guard against it',
    text: 'From an incident to the end of the item made to guard against it.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'merge',
    from: 'outside',
    playbook: [21],
    lacks: lacksPlugin('incidents'),
    none: 'No item made for an incident finished in this time.',
    of: (f) => kinds(f, 'incident').flatMap((x) => (x.made?.status === 'done' && x.made.ended !== null ? [{ ts: x.made.ended, v: x.made.ended - x.ts, item: x.made, row: [] }] : [])),
  },
  {
    name: 'caught_before_merge',
    title: 'Caught before merge',
    text: 'Problems a step caught by sending work back, of all problems; the others got out as an incident or a finding on a merged item.',
    unit: 'times',
    kind: 'share',
    by: [],
    panel: 'merge',
    from: 'outside',
    playbook: [22, 25],
    lacks: lacksPlugin('incidents or findings, so only what was caught is known, not what got out'),
    none: 'No problem was caught or got out in this time.',
    // it got out as soon as one of the task's repositories had it
    of: (f, all) => [
      ...f.runs.filter((r) => isBack(r) && !!stage(f, r)?.judge).map((r) => ({ ts: r.end as number, v: 1, item: r.item, row: [] })),
      ...f.outside.filter((x) => x.item && x.ts >= Math.min(...merges(all, x.item), x.item.ended ?? Infinity)).map((x) => ({ ts: x.ts, v: 0, item: x.item, row: [], repo: x.repo })),
    ],
  },
  {
    name: 'incidents_past_approval',
    title: 'Incidents that passed an approval',
    text: 'Incidents of items that had an approval, so the approval did not stop them.',
    unit: 'incidents',
    kind: 'count',
    by: [],
    panel: 'merge',
    from: 'outside',
    playbook: [27],
    lacks: lacksPlugin('incidents'),
    none: 'No incident came from an item with an approval in this time.',
    of: (f) => {
      const ok = new Set(f.approvals.filter((a) => a.by && a.as_is).map((a) => a.item.id));
      return kinds(f, 'incident').filter((x) => x.item && ok.has(x.item.id)).map((x) => ({ ts: x.ts, v: 1, item: x.item, row: [], repo: x.repo }));
    },
  },
  {
    name: 'commands_refused',
    title: 'Commands refused',
    text: 'Commands an agent tried and Towercab did not let through.',
    unit: 'commands',
    kind: 'count',
    by: [],
    panel: 'merge',
    from: 'records',
    playbook: [27],
    recorded: true,
    none: 'Towercab refused no command in this time.',
    of: (f) => f.refused.map((r) => ({ ts: r.at, v: 1, item: r.item, row: [] })),
  },
  {
    name: 'incident_to_task',
    title: 'Alert to the item made for it',
    text: 'From an incident to the start of the item made for it.',
    unit: 'ms',
    kind: 'time',
    by: [],
    panel: 'merge',
    from: 'outside',
    playbook: [30],
    lacks: lacksPlugin('incidents'),
    none: 'No item was made for an incident in this time.',
    of: (f) => kinds(f, 'incident').flatMap((x) => (x.made ? [{ ts: x.made.created, v: x.made.created - x.ts, item: x.made, row: [] }] : [])),
  },
  {
    name: 'source_finished',
    title: 'Finished, by where the item came from',
    text: 'Items of each source that finished, of those that ended.',
    unit: 'tasks',
    kind: 'share',
    by: ['source'],
    panel: 'merge',
    from: 'records',
    playbook: [31],
    none: 'No item ended in this time.',
    of: (f) => f.items.filter((i) => i.ended !== null).map((i) => ({ ts: i.ended as number, v: i.status === 'done' ? 1 : 0, item: i, row: [i.source] })),
  },
  {
    name: 'repeat_incidents',
    title: 'Incidents seen before',
    text: 'Incidents of a type that had already happened.',
    unit: 'incidents',
    kind: 'share',
    by: [],
    panel: 'merge',
    from: 'outside',
    playbook: [32],
    lacks: (f) => lacksPlugin('incidents')(f) ?? (kinds(f, 'incident').some((x) => x.type) || !kinds(f, 'incident').length ? null : 'The plugin names no type for its incidents, so repeats cannot be told. Let it give each a `type`.'),
    none: 'No incident happened in this time.',
    of: (f) => {
      const seen = new Set<string>();
      return kinds(f, 'incident').filter((x) => x.type).map((x) => {
        const again = seen.has(x.type as string);
        seen.add(x.type as string);
        return { ts: x.ts, v: again ? 1 : 0, item: x.item ?? x.made, row: [], repo: x.repo };
      });
    },
  },
  {
    name: 'repositories_scheduled',
    title: 'Repositories on a schedule',
    text: 'Repositories that a schedule of the flow works on now, of those your items work on.',
    unit: 'repositories',
    kind: 'share',
    by: [],
    panel: 'merge',
    from: 'records',
    playbook: [33],
    state: true,
    none: 'No item works on a repository yet.',
    of: (f) => {
      const on = new Set([...([...f.versions.values()].at(-1)?.schedules.values() ?? [])].flat());
      const repos = new Set([...f.items.flatMap((i) => i.repos), ...on].filter(Boolean));
      return [...repos].map((r) => ({ ts: f.now, v: on.has(r) ? 1 : 0, item: null, row: [] }));
    },
  },
  {
    name: 'findings_by_origin',
    title: 'Findings, by who found them',
    text: 'Findings by what found them: a scan, a person, a customer.',
    unit: 'findings',
    kind: 'count',
    by: ['found_by'],
    panel: 'merge',
    from: 'outside',
    playbook: [35],
    lacks: lacksPlugin('findings'),
    none: 'No finding came in in this time.',
    of: (f) => kinds(f, 'finding').map((x) => ({ ts: x.ts, v: 1, item: x.item ?? x.made, row: [x.found_by ?? 'not said'], repo: x.repo })),
  },
  {
    name: 'findings_per_scan',
    title: 'Findings per scan',
    text: 'The number a scheduled step reports for what it found.',
    unit: 'number',
    kind: 'amount',
    by: [],
    panel: 'merge',
    from: 'reported',
    playbook: [36],
    lacks: lacksNumber('findings_per_scan', 'how much a scan found'),
    none: 'No step reported it in this time.',
    of: reported('findings_per_scan'),
  },
];

// ------------------------------------------------------------ values (MET-45, MET-60)

export type Value =
  | { kind: 'count'; n: number }
  /** `tasks`: how many different tasks (or things without one) are behind it */
  | { kind: 'share'; n: number; of: number; tasks: number }
  /** the median, the middle half (`low` to `high`), and the slowest with its task */
  | { kind: 'time'; median: number; low: number; high: number; slowest: number; slowest_item: string | null; count: number }
  | { kind: 'average'; mean: number; count: number }
  | { kind: 'amount'; median: number; latest: number; total: number; count: number }
  | { kind: 'per_week'; n: number; weeks: number }
  | { kind: 'level'; n: number; most: number };

/** the value at a share of the way through sorted numbers */
function quantile(xs: number[], q: number): number {
  const i = (xs.length - 1) * q;
  const a = Math.floor(i);
  return xs[a] + (xs[Math.ceil(i)] - xs[a]) * (i - a);
}

/** How many different tasks are behind samples; one without a task counts by itself. */
export const tasksOf = (xs: Sample[]): number => new Set(xs.map((x, i) => x.item?.id ?? -1 - i)).size;

/** A figure from its samples; null when there is nothing to say. */
export function valueOf(m: Metric, xs: Sample[], weeks: number): Value | null {
  if (!xs.length) return null;
  switch (m.kind) {
    case 'count':
      return { kind: 'count', n: m.distinct ? new Set(xs.map((x) => x.item?.id)).size : xs.length };
    case 'share':
      if (m.distinct) {
        const yes = new Set(xs.filter((x) => x.v).map((x) => x.item?.id));
        return { kind: 'share', n: yes.size, of: tasksOf(xs), tasks: tasksOf(xs) };
      }
      return { kind: 'share', n: xs.filter((x) => x.v).length, of: xs.length, tasks: tasksOf(xs) };
    case 'time': {
      const vs = xs.map((x) => x.v).sort((a, b) => a - b);
      const slow = xs.reduce((a, b) => (b.v > a.v ? b : a));
      return { kind: 'time', median: quantile(vs, 0.5), low: quantile(vs, 0.25), high: quantile(vs, 0.75), slowest: slow.v, slowest_item: slow.item?.key ?? null, count: xs.length };
    }
    case 'average':
      return { kind: 'average', mean: xs.reduce((n, x) => n + x.v, 0) / xs.length, count: xs.length };
    case 'amount': {
      const vs = xs.map((x) => x.v).sort((a, b) => a - b);
      return { kind: 'amount', median: quantile(vs, 0.5), latest: xs.reduce((a, b) => (b.ts >= a.ts ? b : a)).v, total: vs.reduce((a, b) => a + b, 0), count: xs.length };
    }
    case 'per_week':
      return { kind: 'per_week', n: xs.length, weeks };
    case 'level':
      return null;
  }
}

/** The one number a chart draws and a trend compares. */
export function core(v: Value): number {
  switch (v.kind) {
    case 'share':
      return v.of ? v.n / v.of : 0;
    case 'time':
    case 'amount':
      return v.median;
    case 'average':
      return v.mean;
    case 'per_week':
      return v.n / v.weeks;
    default:
      return v.n;
  }
}

/** How many things are behind a value. */
const behind = (v: Value): number => (v.kind === 'share' ? v.tasks : 'count' in v ? v.count : v.n);

const round = (x: number) => (Math.abs(x) >= 100 ? Math.round(x) : Math.round(x * 10) / 10).toLocaleString('en');

export function tokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

const pct = (n: number, of: number) => Math.round((100 * n) / of);
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const inUnit = (n: number, unit: Unit) => (unit === 'ms' ? span(n) : unit === 'tokens' ? tokens(n) : round(n));

/** MET-45: a share of fewer than five is a count. */
export function say(v: Value, unit: Unit): string {
  switch (v.kind) {
    case 'count':
      return round(v.n);
    case 'share':
      return v.tasks < FEW ? `${v.n} of ${v.of}` : `${pct(v.n, v.of)}% (${v.n} of ${v.of})`;
    case 'time':
      return span(v.slowest) === span(v.median) ? span(v.median) : `${span(v.median)}, slowest ${span(v.slowest)}${v.slowest_item ? ` (${v.slowest_item})` : ''}`;
    case 'average':
      return inUnit(v.mean, unit);
    case 'amount':
      return unit === 'tokens' ? `${tokens(v.median)}, ${tokens(v.total)} in all` : v.count === 1 ? round(v.median) : `${round(v.median)}, latest ${round(v.latest)}`;
    case 'per_week':
      // a week has not passed yet: a count, not a rate
      return v.weeks < 1 || v.n < FEW ? `${v.n} in all` : round(v.n / v.weeks);
    case 'level':
      return v.most > v.n ? `${v.n} now, ${v.most} at most` : `${v.n} now`;
  }
}

/** One number of a chart in words. */
const sayCore = (v: number, m: { kind: Kind; unit: Unit }): string => (m.kind === 'share' ? `${Math.round(v * 100)}%` : inUnit(v, m.unit));

/** MET-44, MET-45: what it was before, only when both sides have enough behind them and it differs.
 * `equal`: both windows are equally long and recorded throughout. */
export function was(v: Value | null, b: Value | null, m: Metric, equal: boolean): string | null {
  if (!v || !b || v.kind === 'level' || behind(v) < FEW || behind(b) < FEW) return null;
  // a total says nothing beside one of a longer or shorter time, nor a rate worked out from days
  if (v.kind === 'count' && !equal) return null;
  if (v.kind === 'per_week' && (v.weeks < 1 || b.kind !== 'per_week' || b.weeks < 1)) return null;
  const [x, y] = [sayCore(core(v), m), sayCore(core(b), m)];
  return x === y ? null : `was ${y}`;
}

export { DAY, HOUR, WEEK };
