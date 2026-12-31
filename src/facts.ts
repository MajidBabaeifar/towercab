// MET-35: everything the metrics are worked out from, read in one go from what Towercab records by
// itself, what GitHub said about its pull requests (ENG-41) and what the flow's plugins brought in
// (ENG-42). Nothing here knows a step by name: flows, steps, approvals, levels and agents are the
// owner's.

import type { StageDef, Workflow } from './config/types.ts';
import type { DeploymentRow, OutsideFact, PullRequestRow, Store } from './store.ts';
import { repoNames } from './repos.ts';
import { cleanTyped } from './util/typed.ts';

const FINALS = new Set(['done', 'dropped', 'cancelled']);
/** trail rows that record a cap, not an entry into the stage */
const CAP = /^(max_tries|visit cap) \d+ reached$/;
/** trail reasons of someone moving a task by hand (ENG-15), or of a moved base that only runs checks again (ENG-54) */
const MOVED = /^(goto |reopen: |reroute |repository set$|the base moved, so the checks run again$)/;
/** decisions closed without the person (WF-16, ENG-17, ENG-15) */
const AUTO = /^(autonomy |remembered answer$|standing order$)/;
/** what the person answers that goes beyond an approval (MET-40) */
const HELP_KINDS = new Set(['person', 'question', 'held', 'talk', 'proposal', 'cloud']);
/** a gap this short before a session starts is the start itself, not a queue */
const START_MS = 5000;

/** MET-63: where time goes: work, waiting for the person, for checks or another system, for a free slot. */
export interface Parts {
  work: number;
  you: number;
  system: number;
  queue: number;
}
export type Part = keyof Parts;

export interface ItemFact {
  id: number;
  key: string;
  title: string;
  flow: string;
  level: string;
  /** `owner/name`, a folder's name, or '' */
  /** more than one when it changes several (REPO-7), the main one first */
  repos: string[];
  source: string;
  version: number;
  status: string;
  created: number;
  /** when it started: when it was made, or when what it ran after was finished (ENG-32) */
  began: number;
  /** when it finished, was dropped or cancelled */
  ended: number | null;
  /** MET-40: someone did more than the approvals its level asks for */
  helped: boolean;
  /** MET-42: tokens written by its agents, when known */
  written: number | null;
  /** its whole time so far, split */
  parts: Parts;
  /** some of its queue time is worked out only roughly (MET-63) */
  rough: boolean;
  /** an open task: the step it is at, since when, and what it waits for or that it is worked on */
  at: { step: string; since: number; state: Part } | null;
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
  /** the checks that failed, when the step waited for checks */
  failed: string[];
  parts: Parts;
  /** the agents that worked in it */
  agents: string[];
  /** a try of it ended in a technical problem */
  problem: boolean;
}

export interface Approval {
  item: ItemFact;
  ref: string;
  stage: string;
  at: number;
  closed: number | null;
  /** who closed it: the person, a level (or remembered answer), or nobody yet */
  by: 'you' | 'level' | null;
  waited: number;
  as_is: boolean;
}

export interface AgentRun {
  item: ItemFact;
  agent: string;
  step: string;
  at: number;
  /** when it started to run, after any queue */
  from: number;
  /** when it stopped running; null while it runs */
  end: number | null;
  /** it ended with a result or a problem, not by being stopped */
  done: boolean;
  failed: boolean;
}

export interface Use {
  item: ItemFact;
  agent: string;
  at: number;
  written: number;
}

export interface Num {
  item: ItemFact;
  step: string;
  name: string;
  at: number;
  value: number;
}

export interface StageFact {
  id: string;
  title: string;
  agents: string[];
  /** it only waits: for checks, a poll, or a script that repeats */
  external: boolean;
  /** it waits for a pull request's checks */
  checks: boolean;
  /** it can say no to the work before it: an agent that gives a verdict, or a script or check */
  judge: 'agent' | 'system' | null;
}

export interface VersionFact {
  id: number;
  created: number;
  kind: number;
  routes: Map<string, { title: string; stages: string[]; steps: string; agents: Map<string, { instructions: string; settings: string }> }>;
  stages: Map<string, StageFact>;
  agents: Set<string>;
  levels: string[];
  /** repositories its schedules work on, by source */
  schedules: Map<string, string[]>;
  /** the kind and title of each source */
  sources: Map<string, { kind: string; title: string }>;
  /** WF-36: number name (or `step.name`) → the playbook metric it stands for */
  stands_for: Record<string, string>;
}

/** MET-62: a flow or an agent of it changed. */
export interface Change {
  ts: number;
  version: number;
  flow: string;
  /** the agents with new instructions */
  told: string[];
  text: string;
}

export interface PrFact extends PullRequestRow {
  item: ItemFact;
}

export interface OutsideFactOf extends OutsideFact {
  /** the task it belongs to, when known */
  item: ItemFact | null;
  /** the task made for it, when known */
  made: ItemFact | null;
}

export interface LinkFact {
  from: ItemFact;
  to: ItemFact;
  path: string;
  changed_at: number | null;
}

export interface Facts {
  now: number;
  items: ItemFact[];
  runs: Run[];
  approvals: Approval[];
  agentRuns: AgentRun[];
  uses: Use[];
  numbers: Num[];
  prs: PrFact[];
  /** when each pull request of a task was opened */
  opened: { item: ItemFact; at: number; url: string }[];
  links: LinkFact[];
  deployments: DeploymentRow[];
  outside: OutsideFactOf[];
  /** commands Towercab refused to an agent */
  refused: { item: ItemFact; at: number }[];
  /** what the person did: answers, messages, operator actions */
  acts: { item: ItemFact; at: number }[];
  versions: Map<number, VersionFact>;
  changes: Change[];
  /** since when waits are recorded as they happen (ENG-40); null when never */
  waits_since: number | null;
}

// ------------------------------------------------------------ flow versions

const versionCache = new WeakMap<Store, Map<number, VersionFact>>();

function stageFact(wf: Workflow, st: StageDef): StageFact {
  const steps = st.steps ?? [];
  const agents = steps.flatMap((x) => [x.actor, ...(x.actors ?? [])]).filter((a): a is string => !!a && wf.actors?.[a]?.kind === 'agent');
  const checks = steps.some((x) => x.github?.action === 'wait_for_checks');
  const external = steps.length > 0 && steps.every((x) => x.github?.action === 'wait_for_checks' || (!!x.wait && x.wait.on !== 'person') || !!x.command?.repeat_every);
  const says = (st.gate ?? []).some((g) => g.kind === 'verdict' || g.kind === 'check') || steps.some((x) => x.kind !== 'human' && (x.outcomes ?? []).some((o) => o !== 'pass'));
  const judge = says && agents.length ? 'agent' : says || checks || steps.some((x) => x.kind === 'command') ? 'system' : null;
  return { id: st.id, title: st.title || st.id, agents: [...new Set(agents)], external, checks, judge };
}

export function versionFacts(store: Store): Map<number, VersionFact> {
  let cache = versionCache.get(store);
  if (!cache) versionCache.set(store, (cache = new Map()));
  const ids = store.db.prepare('SELECT id FROM versions ORDER BY id').all() as { id: number }[];
  for (const { id } of ids) {
    if (cache.has(id)) continue;
    const v = store.db.prepare('SELECT id, created_at, json FROM versions WHERE id = ?').get(id) as { id: number; created_at: number; json: string };
    const wf = JSON.parse(v.json) as Workflow;
    const routes: VersionFact['routes'] = new Map();
    for (const r of wf.workflows ?? []) {
      // MET-62: what this flow is made of: its steps, apart from its agents and their instructions
      const agents = new Map<string, { instructions: string; settings: string }>();
      const steps = r.stages.map((s) => {
        const st = wf.stages[s];
        for (const x of st?.steps ?? [])
          for (const a of [x.actor, ...(x.actors ?? [])]) {
            const actor = a ? wf.actors?.[a] : undefined;
            if (!a || actor?.kind !== 'agent') continue;
            const { instructions, ...settings } = actor;
            agents.set(a, { instructions: `${agents.get(a)?.instructions ?? ''}\0${x.prompt_text ?? instructions ?? x.prompt ?? ''}`, settings: JSON.stringify(settings) });
          }
        return st ? { ...st, steps: (st.steps ?? []).map((x) => ({ ...x, prompt_text: undefined })) } : s;
      });
      routes.set(r.id, { title: r.title || r.id, stages: r.stages, steps: JSON.stringify(steps), agents });
    }
    cache.set(id, {
      id,
      created: v.created_at,
      kind: wf.version,
      routes,
      stages: new Map(Object.values(wf.stages ?? {}).map((s) => [s.id, stageFact(wf, s)])),
      agents: new Set(Object.values(wf.actors ?? {}).filter((a) => a.kind === 'agent').map((a) => a.id)),
      levels: wf.autonomy?.levels ?? [],
      schedules: new Map(
        Object.values(wf.sources ?? {})
          .filter((s) => s.kind === 'schedule' && !s.schedule?.paused)
          .map((s) => [s.id, labels(repoNames(s.schedule?.item.repo ?? s.defaults?.repo))]),
      ),
      sources: new Map(Object.values(wf.sources ?? {}).map((s) => [s.id, { kind: s.kind, title: s.title ?? s.id }])),
      stands_for: wf.stands_for ?? {},
    });
  }
  return cache;
}

/** MET-62: every change of a flow's steps, its agents or their instructions, oldest first. */
export function changesOf(versions: Map<number, VersionFact>): Change[] {
  const out: Change[] = [];
  const last = new Map<string, VersionFact>();
  for (const v of [...versions.values()].sort((a, b) => a.id - b.id))
    for (const [flow, r] of v.routes) {
      const was = last.get(flow)?.routes.get(flow);
      last.set(flow, v);
      if (!was) continue;
      const told: string[] = [];
      const set: string[] = [];
      for (const [a, p] of r.agents) {
        const b = was.agents.get(a);
        if (b && b.instructions !== p.instructions) told.push(a);
        else if (b && b.settings !== p.settings) set.push(a);
      }
      const says = [
        ...(was.steps !== r.steps ? ['its steps changed'] : []),
        ...(told.length ? [`new instructions for ${told.join(', ')}`] : []),
        ...(set.length ? [`new settings for ${set.join(', ')}`] : []),
      ];
      if (says.length) out.push({ ts: v.created, version: v.id, flow, told, text: `${r.title}: ${says.join('; ')}` });
    }
  return out;
}

// ------------------------------------------------------------ small readers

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

const labels = (repos: unknown[]): string[] => [...new Set(repos.map((r) => repoLabel(r == null ? null : String(r))).filter(Boolean))];

/** The same repository: a local folder has only its own name. */
function same(a: string, b: string): boolean {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  return x === y || (!(x.includes('/') && y.includes('/')) && x.split('/').at(-1) === y.split('/').at(-1));
}

/** A repository as people name it: `owner/name` for GitHub, the folder's name for a local one. */
export function repoLabel(repo: string | null): string {
  if (!repo) return '';
  const hosted = /(?:^github:|\/repos\/github\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(repo);
  if (hosted) return hosted[1];
  // a plugin may write owner/name as it is
  if (/^[\w.-]+\/[\w.-]+$/.test(repo)) return repo;
  return repo.replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).at(-1) ?? repo;
}

type Span = [number, number];

/** Merged length of intervals, clipped to [from, to]. */
export function covered(spans: Span[], from: number, to: number): number {
  const xs = spans.map(([a, b]) => [Math.max(a, from), Math.min(b, to)] as Span).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of xs) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
}

/** MET-63: every moment counts once: waiting for the person first, then a queue, then another system;
 * the rest is work. */
export function split(you: Span[], queue: Span[], system: Span[], from: number, to: number): Parts {
  const a = you.length ? covered(you, from, to) : 0;
  const b = queue.length ? covered([...you, ...queue], from, to) : a;
  const c = system.length ? covered([...you, ...queue, ...system], from, to) : b;
  return { work: Math.max(0, to - from) - c, you: a, system: c - b, queue: b - a };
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

// ------------------------------------------------------------ reading the records (MET-35, MET-48)

/** Everything the metrics read, one query per table. */
export function loadFacts(store: Store, now: number): Facts {
  const db = store.db;
  const versions = versionFacts(store);
  const since = store.meta('waits_since');
  const waits_since = since ? Number(since) : null;
  const items = new Map<number, ItemFact>();
  /** how a plugin may name a task: WI-<n>, its key, its ticket, its address, its pull request */
  const named = new Map<string, ItemFact>();
  for (const r of db.prepare("SELECT id, key, title, status, autonomy, route, version_id, created_at, repo, repos, source, source_ref, json_extract(fields, '$.url') AS url FROM items ORDER BY id").all() as Row[]) {
    const it: ItemFact = {
      id: num(r.id),
      key: `WI-${num(r.id)}`,
      title: String(r.title ?? ''),
      flow: String(r.route ?? ''),
      level: String(r.autonomy ?? ''),
      repos: labels([r.repo, ...json<{ repo?: string }[]>(r.repos, []).map((x) => x.repo)]),
      source: String(r.source ?? ''),
      version: num(r.version_id),
      status: String(r.status),
      created: num(r.created_at),
      began: num(r.created_at),
      ended: null,
      helped: false,
      written: null,
      parts: { work: 0, you: 0, system: 0, queue: 0 },
      rough: false,
      at: null,
    };
    items.set(it.id, it);
    for (const n of [it.key, r.key, r.source_ref, r.url]) if (typeof n === 'string' && n) named.set(n, it);
  }
  const byKey = <T>(rows: T[], id: (r: T) => number) => {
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
        "SELECT item_id, ts, type, data FROM events WHERE type IN ('sent_back','blocked','asks_you','op','ask_answered','refused','waits') OR (type = 'relayed' AND data LIKE '%\"from\":\"you\"%') ORDER BY id",
      )
      .all() as Row[]
  ).map((e) => ({ item: num(e.item_id), ts: num(e.ts), type: String(e.type), data: json<Record<string, unknown>>(e.data, {}) }));
  const eventsOf = byKey(events, (e) => e.item);
  // ENG-34, ENG-45: when a task starts, or its ticket, is no help with its work
  const ORDERING = ['run_after', 'start_now', 'update_ticket'];
  const reorders = (e: { type: string; data: Record<string, unknown> }) => e.type === 'op' && String(e.data.by ?? '').startsWith('owner') && ORDERING.includes(String(e.data.action));
  const ownerOp = (e: { type: string; data: Record<string, unknown> }) =>
    e.type === 'op' && String(e.data.by ?? '').startsWith('owner') && !['note', 'name', 'upgrade', ...ORDERING].includes(String(e.data.action));

  const decisions = (db.prepare("SELECT item_id, kind, ref, stage, choices, choice, comment, created_at, closed_at, CASE WHEN kind = 'wait' THEN data END AS data FROM decisions ORDER BY id").all() as Row[]).map((d) => ({
    item: num(d.item_id),
    kind: String(d.kind),
    ref: String(d.ref),
    stage: String(d.stage ?? ''),
    choices: json<string[]>(d.choices, []),
    choice: d.choice == null ? null : String(d.choice),
    comment: d.comment == null ? null : String(d.comment),
    /** false for a wait step that polls a system, and for a closed ticket (ENG-47), beside which work goes on */
    person: (d.kind !== 'wait' && d.kind !== 'ticket') || json<{ on?: string }>(d.data, {}).on === 'person',
    created: num(d.created_at),
    closed: d.closed_at == null ? null : num(d.closed_at),
  }));
  const decisionsOf = byKey(decisions, (d) => d.item);
  // ENG-56: sending back is no approval, also when it was the first thing the card offered
  const approves = (d: { choices: string[]; choice: string | null }) => d.choice !== 'send_back' && d.choice === (d.choices.includes('approve') ? 'approve' : d.choices[0]);

  // MET-40: who helped; MET-78: what the person did
  const acts: Facts['acts'] = [];
  for (const d of decisions) {
    const it = items.get(d.item);
    if (!it || d.choice == null) continue;
    const yours = d.kind === 'wait' ? d.comment !== 'settled by poll' : !(d.comment && AUTO.test(d.comment));
    if (yours) acts.push({ item: it, at: d.closed ?? d.created });
    if (HELP_KINDS.has(d.kind) || (d.kind === 'wait' && yours) || (d.kind === 'approval' && !approves(d))) it.helped = true;
  }
  const refused: Facts['refused'] = [];
  for (const e of events) {
    const it = items.get(e.item);
    if (!it) continue;
    if (e.type === 'refused') {
      refused.push({ item: it, at: e.ts });
      continue;
    }
    // AGT-14: a line that held only what a terminal sent by itself (a mouse move) is no help
    const typed = !['relayed', 'ask_answered'].includes(e.type) || !!cleanTyped(String(e.data.text ?? ''));
    if (typed && (['blocked', 'asks_you', 'ask_answered', 'relayed'].includes(e.type) || ownerOp(e))) it.helped = true;
    if (typed && (['ask_answered', 'relayed'].includes(e.type) || ownerOp(e) || reorders(e))) acts.push({ item: it, at: e.ts });
  }
  for (const r of db.prepare('SELECT s.item_id AS item, o.text AS text FROM owner_prompts o JOIN sessions s ON s.id = o.session_id WHERE s.item_id IS NOT NULL').all() as Row[]) {
    const it = items.get(num(r.item));
    if (it && !it.helped && cleanTyped(String(r.text ?? ''))) it.helped = true;
  }

  // agents' runs, what they waited for, and the steps' own numbers (MET-42, MET-43, MET-63)
  const sessions = db.prepare("SELECT id, item_id, role, name, actor, agent_session, CASE WHEN flags LIKE '%\"usage\"%' THEN flags END AS flags, started_at FROM sessions WHERE item_id IS NOT NULL ORDER BY started_at").all() as Row[];
  const sessionStart = new Map(sessions.filter((s) => s.role === 'step').map((s) => [String(s.id), num(s.started_at)]));
  const waits = store.waits();
  const waitsOfRun = byKey(waits, (w) => num(w.step_run));
  const spans = { you: new Map<number, Span[]>(), queue: new Map<number, Span[]>(), system: new Map<number, Span[]>() };
  const push = (part: keyof typeof spans, item: number, s: Span) => {
    const list = spans[part].get(item);
    if (list) list.push(s);
    else spans[part].set(item, [s]);
  };
  for (const w of waits) push(w.kind === 'queue' ? 'queue' : 'you', w.item_id, [w.started_at, w.ended_at ?? Infinity]);
  const agentRuns: AgentRun[] = [];
  const numbers: Num[] = [];
  const entries = new Map<number, { agents: Set<string>; problem: boolean; failed: string[]; report: string }>();
  for (const r of db
    .prepare(
      `SELECT id, item_id, entry, stage, actor, status, error, session_id, started_at, ended_at,
        CASE WHEN outputs LIKE '%"numbers"%' OR outputs LIKE '%"failed"%' OR outputs LIKE '%"why"%' OR outputs LIKE '%"notes"%' THEN outputs END AS outputs
       FROM step_runs WHERE status != 'skipped' ORDER BY id`,
    )
    .all() as Row[]) {
    const it = items.get(num(r.item_id));
    if (!it) continue;
    const v = versions.get(it.version);
    const start = num(r.started_at);
    const end = r.ended_at == null ? null : num(r.ended_at);
    const technical = r.status === 'failed' && !/^(interrupted|cancelled)/.test(String(r.error ?? ''));
    let en = entries.get(num(r.entry));
    if (!en) entries.set(num(r.entry), (en = { agents: new Set(), problem: false, failed: [], report: '' }));
    if (technical) en.problem = true;
    if (v?.stages.get(String(r.stage))?.external) push('system', it.id, [start, end ?? Infinity]);
    if (r.outputs && r.status === 'passed') {
      const o = json<Record<string, unknown>>(r.outputs, {});
      if (Array.isArray(o.failed)) en.failed = o.failed.map(String);
      const notes = (o.verdict as { notes?: unknown } | undefined)?.notes;
      en.report = typeof o.why === 'string' && o.why.trim() ? o.why.trim() : typeof notes === 'string' ? notes.trim() : '';
      for (const [name, value] of Object.entries(numbersOf(o))) numbers.push({ item: it, step: String(r.stage), name, at: end ?? start, value });
    }
    for (const actor of r.actor == null ? [] : String(r.actor).split(',')) {
      if (!v?.agents.has(actor)) continue;
      en.agents.add(actor);
      let from = start;
      const queued = (waitsOfRun.get(num(r.id)) ?? []).filter((w) => w.kind === 'queue');
      for (const w of queued) from = Math.max(from, w.ended_at ?? now);
      if (!queued.length && (waits_since == null || start < waits_since)) {
        // before waits were recorded: from the run's start to its session's, which a resumed agent overwrote
        const began = sessionStart.get(String(r.session_id));
        if (began !== undefined && began - start > START_MS && began <= (end ?? now)) {
          from = began;
          push('queue', it.id, [start, began]);
          it.rough = true;
        }
      }
      agentRuns.push({ item: it, agent: actor, step: String(r.stage), at: start, from, end: end ?? (FINALS.has(it.status) ? start : null), done: r.status === 'passed' || r.status === 'failed', failed: technical });
    }
  }

  // runs (MET-35..MET-38, MET-63)
  const runs: Run[] = [];
  const trail = byKey(db.prepare('SELECT id, item_id, ts, stage, reason FROM trail ORDER BY item_id, id').all() as Row[], (r) => num(r.item_id));
  for (const [id, all] of trail) {
    const it = items.get(id);
    if (!it) continue;
    const line = versions.get(it.version)?.routes.get(it.flow)?.stages ?? [];
    if (FINALS.has(it.status)) it.ended = num(all.findLast((r) => FINALS.has(String(r.stage)))?.ts) || null;
    const evs = eventsOf.get(id) ?? [];
    // waiting for other tasks is time before this one, not work on it
    if (evs.some((e) => e.type === 'waits')) it.began = num((all.find((r) => !FINALS.has(String(r.stage))) ?? all[0]).ts);
    const you = spans.you.get(id) ?? [];
    const queue = spans.queue.get(id) ?? [];
    const system = spans.system.get(id) ?? [];
    // the person kept a blocked task waiting until they acted, or it went on
    for (const b of evs)
      if (b.type === 'blocked') you.push([b.ts, Math.min(evs.find((e) => e.ts >= b.ts && ownerOp(e))?.ts ?? Infinity, num(all.find((x) => num(x.ts) > b.ts)?.ts ?? Infinity))]);
    for (const d of decisionsOf.get(id) ?? []) if (d.person) you.push([d.created, d.closed ?? Infinity]);
    // the form and "Your call" wait for the person
    all.forEach((r, i) => {
      if (String(r.stage).startsWith('@')) you.push([num(r.ts), all[i + 1] ? num(all[i + 1].ts) : Infinity]);
    });
    all.forEach((r, i) => {
      const step = String(r.stage);
      // a cap row names the step the task was going to; it still says where the run before it sent it
      if (FINALS.has(step) || step.startsWith('@') || CAP.test(String(r.reason))) return;
      const start = num(r.ts);
      const next = all[i + 1];
      const end = next ? num(next.ts) : null;
      const to = next ? String(next.stage) : null;
      const en = entries.get(num(r.id));
      let result: Run['result'] = null;
      let why: string | null = null;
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
            why = en?.report ? `${word}: ${en.report}` : word;
          }
        }
      }
      runs.push({
        item: it,
        step,
        entry: num(r.id),
        start,
        end,
        result,
        to: result === 'moved' ? null : to,
        why,
        failed: en?.failed ?? [],
        agents: [...(en?.agents ?? [])],
        problem: !!en?.problem,
        parts: split(you, queue, system, start, end ?? now),
      });
    });
    it.parts = split(you, queue, system, it.began, it.ended ?? now);
    const last = all.findLast((r) => !CAP.test(String(r.reason)));
    if (!FINALS.has(it.status) && last) {
      const stage = String(last.stage);
      const stuck = stage === '@ask' ? evs.findLast((e) => e.type === 'asks_you')?.data.stage : null;
      const waits = (xs: Span[]) => xs.some(([a, b]) => a <= now && b > now);
      it.at = {
        step: typeof stuck === 'string' ? stuck : stage.startsWith('@') ? (line[0] ?? '') : stage,
        since: num(last.ts),
        state: it.status === 'blocked' || waits(you) ? 'you' : waits(queue) ? 'queue' : waits(system) ? 'system' : 'work',
      };
    }
  }

  const approvals: Approval[] = decisions
    .filter((d) => d.kind === 'approval' && items.has(d.item))
    .map((d) => {
      const by = d.choice == null ? null : d.comment && AUTO.test(d.comment) ? 'level' : 'you';
      return { item: items.get(d.item) as ItemFact, ref: d.ref, stage: d.stage, at: d.created, closed: d.closed, by, waited: (d.closed ?? now) - d.created, as_is: approves(d) };
    });

  // a conversation continued by several runs keeps one running total: each session counts what it added
  const uses: Use[] = [];
  const totals = new Map<string, number>();
  for (const s of sessions) {
    const it = items.get(num(s.item_id));
    const u = s.flags ? json<{ usage?: { output?: number } }>(s.flags, {}).usage : undefined;
    if (!it || !u) continue;
    const conv = s.agent_session ? `${it.id}:${String(s.agent_session)}` : null;
    const written = Math.max(0, num(u.output) - ((conv && totals.get(conv)) || 0));
    if (conv) totals.set(conv, num(u.output));
    uses.push({ item: it, agent: String(s.actor ?? s.name ?? s.role), at: num(s.started_at), written });
    it.written = (it.written ?? 0) + written;
  }

  // GitHub and the flow's plugins
  const prs = store.pullRequests().flatMap((p) => {
    const it = items.get(p.item_id);
    if (it) named.set(p.url, it);
    return it ? [{ ...p, item: it }] : [];
  });
  const opened = store.openedPullRequests().flatMap((o) => {
    const it = items.get(o.item_id);
    return it ? [{ item: it, at: o.at, url: o.url }] : [];
  });
  const links = store.links().flatMap((l) => {
    const [from, to] = [items.get(l.from_item), items.get(l.to_item)];
    return from && to ? [{ from, to, path: l.path, changed_at: l.changed_at }] : [];
  });
  const outside = store.outsideFacts().map((f): OutsideFactOf => {
    const task = f.task ? (named.get(f.task) ?? null) : null;
    // the task made for it: named by the plugin, or one whose ticket is the fact itself
    const made = [f.fixed_by, f.ref, f.url].map((n) => (n ? named.get(n) : undefined)).find((x) => x && x !== task && x.created >= f.ts);
    return { ...f, repo: f.repo ? repoLabel(f.repo) : (task?.repos[0] ?? null), item: task, made: made ?? null };
  });
  return { now, items: [...items.values()], runs, approvals, agentRuns, uses, numbers, prs, opened, links, deployments: store.deployments(), outside, refused, acts, versions, changes: changesOf(versions), waits_since };
}

// ------------------------------------------------------------ filters (MET-61)

export interface Filters {
  flow?: string;
  level?: string;
  repo?: string;
  agent?: string;
}

/** The facts of the tasks a filter leaves. The agent is a label of single runs, so the metrics that
 * have it filter by it themselves (MET-61). */
export function pick(f: Facts, by: Filters): Facts {
  if (by.flow === undefined && by.level === undefined && by.repo === undefined) return f;
  const ok = (i: ItemFact) => (by.flow === undefined || i.flow === by.flow) && (by.level === undefined || i.level === by.level) && (by.repo === undefined || i.repos.includes(by.repo));
  const mine = <T extends { item: ItemFact }>(xs: T[]) => xs.filter((x) => ok(x.item));
  const items = f.items.filter(ok);
  // of a task that changes several repositories, only the pull requests of the one asked for
  const elsewhere = (repo: string, i: ItemFact) => by.repo !== undefined && !same(repo, by.repo) && i.repos.some((r) => same(repo, r));
  const prs = mine(f.prs).filter((p) => !elsewhere(p.repo, p.item));
  // a deployment, or a fact without a task, has only a repository to go by
  const repos = new Set([...(by.repo === undefined ? items.flatMap((i) => i.repos) : [by.repo]), ...prs.map((p) => p.repo)]);
  return {
    ...f,
    items,
    runs: mine(f.runs),
    approvals: mine(f.approvals),
    agentRuns: mine(f.agentRuns),
    uses: mine(f.uses),
    numbers: mine(f.numbers),
    prs,
    opened: mine(f.opened),
    refused: mine(f.refused),
    acts: mine(f.acts),
    links: f.links.filter((l) => ok(l.from) || ok(l.to)),
    deployments: f.deployments.filter((d) => repos.has(d.repo)),
    outside: f.outside.filter((x) => (x.item ? ok(x.item) : !!x.repo && repos.has(x.repo))),
    changes: f.changes.filter((c) => by.flow === undefined || c.flow === by.flow),
  };
}
