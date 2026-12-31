// What the page reads from the server, and the one socket it listens on.

import { readHash } from './address.ts';

export type Progress = { phase: string; state: 'done' | 'current' | 'todo'; gate: boolean };
export type Glyph = 'working' | 'needs_you' | 'idle' | 'done' | 'asleep' | 'crashed';
/** UI-31: something an item runs after; `url` is the page about a ticket without an item, `wrote` the ticket the item wrote */
export type After = { id: string; item: number | null; title: string | null; status: string | null; finished: boolean; label: string; url?: string; wrote?: After };
/** UI-51: a ticket that has no item yet, and why */
export type Ticket = { id: string; key: string | null; title: string; why: string };
export type Row = {
  /** only while the item waits for others */
  waits_for?: After[];
  id: number;
  key: string;
  ext_key: string | null;
  title: string;
  name: string;
  status: string;
  stage: string;
  stage_title: string | null;
  visit: number;
  max_visits: number | 'unbounded';
  entered_at: number;
  updated_at: number;
  created_at: number;
  section: string;
  section_since: number;
  reason: string;
  progress: Progress[];
  rev: number;
  old: boolean;
  repo: string | null;
  /** UI-27: the names of all of them, when the item has several */
  repos?: string[];
  autonomy: string;
};
export type SessionView = {
  id: string;
  role: string;
  name: string;
  state: string;
  glyph: Glyph;
  live: boolean;
  adapter: string | null;
  actor: string | null;
  permissions: string | null;
  /** SAF-7: runs in the sandbox */
  sandboxed?: boolean;
  interactive: boolean;
  step_run: number | null;
  started_at: number;
  ended_at: number | null;
  exit_code: number | null;
  usage: Usage | null;
  /** UI-58: only for an agent in Claude's cloud; `left`: Towercab no longer reads the session */
  cloud?: { url: string | null; heard_at: number; left: boolean };
  /** earlier cloud sessions of this agent that may still be at work */
  old_sessions?: string[];
};
/** ENG-57: a pull request for somebody else's project, before it is opened */
export type Post = {
  repo: string;
  fork: string;
  public: boolean;
  name: string;
  title: string;
  body: string;
  proposal?: { title: string; body: string };
  rules: { files: { path: string; url: string; text: string }[]; unreadable?: string };
};
export type Usage = { output: number; input: number; cached: number; turns: number; model?: string | null };
export type Attention = {
  kind: 'blocked' | 'prompt' | 'approval' | 'person' | 'proposal' | 'held' | 'question' | 'ask' | 'interview' | 'talk' | 'idle' | 'cloud' | 'other';
  what: string;
  who: string;
  why: string | null;
  session: string | null;
  decision: number | null;
  choices: { id: string; label: string; primary: boolean }[];
  comment_for: string[];
  reply: boolean;
  /** UI-57: the last thing a quiet agent said */
  said?: string | null;
  fields: { id: string; what: string; options: { id: string; label: string }[]; free: boolean }[];
  /** UI-58 */
  url?: string | null;
  posts?: Post[];
};
export type Activity = { id: number; ts: number; who: string; text: string; detail: string | null; tone: 'good' | 'bad' | 'you' | 'ask' | 'plain'; said?: boolean };
export type Link = { url: string; label: string };
export type ItemRepo = { name: string; pull_request: string | null; state: 'unchanged' | 'open' | 'merged' | null };
/** UI-54: a file a step made for you; `repo` is '' unless the item has several repositories */
export type Artifact = { id: string; name: string; repo: string; step: string; kind: 'image' | 'markdown' | 'text' | 'file'; size: string };
export type Artifacts = { artifacts: Artifact[]; left_out: { id: string; name: string; repo: string; step: string; why: string }[]; removed: boolean };
export type Message = { ts: number; kind: 'question' | 'relayed' | 'said'; from: string; to: string; text: string; session: string | null; open: boolean; answer: string | null };
export type StepView = {
  id: number;
  stage: string;
  stage_title: string;
  entry: number;
  visit: number;
  step: string;
  actor: string | null;
  kind: string | null;
  attempt: number;
  status: string;
  outcome: string | null;
  error: string | null;
  outputs: Record<string, unknown>;
  session: string | null;
  started_at: number;
  ended_at: number | null;
  meaning: string;
};
export type Detail = {
  waits_for?: After[];
  runs_after?: After[];
  waited_by?: { id: string; title: string }[];
  /** ENG-52: nobody has started it, so what it runs after can still be set */
  can_line_up?: boolean;
  id: string;
  key: string | null;
  title: string;
  name: string;
  status: string;
  autonomy: string;
  route_title: string;
  stage: string;
  stage_title: string;
  stage_description: string | null;
  visit: number;
  max_visits: number | 'unbounded';
  section: string;
  section_since: number;
  entered_at: number;
  created_at: number;
  reason: string;
  rev: number;
  blocked_reason: string | null;
  attention: Attention | null;
  commands: { mode: string | null; modes: Record<string, string>; allowed: string[] };
  messages: Message[];
  sessions: SessionView[];
  steps: StepView[];
  progress: Progress[];
  repo: string | null;
  /** UI-27: each repository of an item with several, in the order they merge */
  repos?: ItemRepo[];
  branch: string | null;
  /** UI-58: only when it works in your fork of somebody else's project */
  forks?: { original: string; fork: string }[];
  /** UI-54: only when the item has or had artifacts */
  artifacts?: { kept: number; removed: boolean };
  summary: string | null;
  links: Link[];
  activity: Activity[];
  description: string | null;
  acceptance: string | null;
  /** UI-29: the schedule that started the item */
  started_by: string | null;
  /** UI-53: how the item's ticket stands */
  ticket?: TicketState;
  coordinator: { configured: boolean; started: boolean };
  usage: Usage & { agent_ms: number; known: boolean };
};
export type TicketState = {
  on_cancel: 'closes' | 'stays_open' | 'closed_already';
  state: 'up_to_date' | 'open' | 'on_its_way' | 'failing' | 'refused' | 'differs' | null;
  text: string | null;
  reason: string | null;
  link: Link | null;
  retry: boolean;
};
export type Brief = {
  waits_for?: After[];
  id: string;
  title: string;
  key: string | null;
  status: string;
  section: string;
  section_since: number;
  reason: string;
  stage_title: string;
  progress: Progress[];
  repo: string | null;
  repos?: string[];
  summary: string | null;
  links: Link[];
  last: Activity | null;
  updated_at: number;
  agents: { id: string; name: string; glyph: Glyph }[];
};
export type State = {
  workflow: { name: string; version: number; levels: string[]; default_level: string; level_notes: Record<string, string> } | null;
  invalid: string[] | null;
  stale: string | null;
  /** UI-56: unexpected stops not dismissed yet, newest first; `text` is the period and what was due in it */
  off: { from: number; until: number; text: string }[];
  sections: { id: string; title: string; items: Row[] }[];
  your_move: number;
  counts: { working: number };
  inbox: Detail[];
  feed: (Activity & { item: string; title: string })[];
  running: Brief[];
  finished: Brief[];
  tickets?: Ticket[];
  system: {
    agents: number;
    max_agents: number;
    coordinators: number;
    queued: number;
    polls: { source: string; every: string; last_at: number | null; next_at: number | null; error: string | null; note?: string }[];
    schedules: Schedule[];
    repos: string[];
    sources: { id: string; kind: string; title: string; description: string | null; choose: string[] }[];
    routes: { id: string; title: string }[];
  };
};

/** UI-29: a schedule with its next run in words */
export type Schedule = {
  source: string;
  schedule: string;
  next_at: number;
  next_words: string;
  paused: boolean;
  error: string | null;
  skipped: { at: number; item: string; text: string } | null;
};

/** The reason beside its stage names the stage only once (UI-34): `build running`, `waits for your approval (merge)`
 * and `talk to plan: …` lose the name; a step or gate called something else keeps it. */
export function besideStage(stage: string | null, reason: string): string {
  if (!stage) return reason;
  const [s, r] = [stage.toLowerCase(), reason.toLowerCase()];
  if (r.startsWith(`${s} `)) return reason.slice(s.length + 1);
  if (r.startsWith(`talk to ${s}: `)) return `talk${reason.slice(`talk to ${s}`.length)}`;
  if (r.endsWith(` (${s})`)) return reason.slice(0, -` (${s})`.length);
  return reason;
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => {
    throw new Error('Towercab does not answer. If this stays, run tcb start.');
  });
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data as T;
}

export type Msg = { t: string; session?: string; data?: string; ro?: boolean; live?: boolean; error?: string; view?: SessionView };
export const listeners = new Set<(m: Msg) => void>();
let socket: WebSocket | null = null;
const queue: string[] = [];
export const conn = { up: false };
export function connect() {
  socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  socket.onopen = () => {
    conn.up = true;
    for (const l of listeners) l({ t: 'conn' });
    while (queue.length) socket?.send(queue.shift() as string);
  };
  socket.onmessage = (e) => {
    const m = JSON.parse(e.data) as Msg;
    for (const l of listeners) l(m);
  };
  socket.onclose = () => {
    conn.up = false;
    for (const l of listeners) l({ t: 'conn' });
    setTimeout(connect, 1000);
  };
}
export function wsSend(m: unknown) {
  const s = JSON.stringify(m);
  if (socket?.readyState === 1) socket.send(s);
  else queue.push(s);
}

export const parseHash = () => readHash(location.hash);
export const go = (h: string) => {
  location.hash = h;
};

/** UI-35: the item filter is in the address before the #, so it stays while you move between items. */
export const readFilter = () => new URLSearchParams(location.search).get('filter') ?? '';
export function writeFilter(text: string) {
  const u = new URL(location.href);
  if (text) u.searchParams.set('filter', text);
  else u.searchParams.delete('filter');
  if (u.href !== location.href) history.replaceState(null, '', u);
}

export function age(ts: number, now: number): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}
export function ago(ts: number, now: number): string {
  const a = age(ts, now);
  return a === 'now' ? 'just now' : `${a} ago`;
}
export function clock(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
export function day(ts: number, now: number): string {
  const d = new Date(ts);
  const n = new Date(now);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, n)) return 'Today';
  if (same(d, new Date(now - 86400000))) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
}
export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}
export function span(ms: number): string {
  const m = Math.round(ms / 60000);
  if (m < 1) return 'under a minute';
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
/** Text for a one-line list: web addresses shortened to what they point at. */
export function plain(text: string): string {
  return text.replace(/https?:\/\/github\.com\/[^/\s]+\/([^/\s]+)\/pull\/(\d+)\S*/g, '$1 #$2').replace(/https?:\/\/(\S+?)[.,;:]?(?=\s|$)/g, '$1');
}
/** The repositories of a row, by short name. */
export const repoNames = (r: { repo: string | null; repos?: string[] }): string[] => (r.repos ?? [r.repo]).flatMap((x) => repoName(x) ?? []);
export const repoName = (r: string | null) => (r ? (r.replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).at(-1) ?? r) : null);
/** UI-32: the items whose title or number has every word; an item whose number is what you typed comes first. */
export function findItems<T extends { id: number; key: string; ext_key: string | null; title: string }>(rows: T[], typed: string): T[] {
  const q = typed.trim().toLowerCase();
  const parts = q.split(/\s+/);
  const exact = (r: T) => [String(r.id), r.key.toLowerCase(), r.ext_key?.toLowerCase()].includes(q);
  const found = rows.filter((r) => parts.every((w) => `${r.key} ${r.ext_key ?? ''} ${r.title}`.toLowerCase().includes(w)));
  return [...found.filter(exact), ...found.filter((r) => !exact(r))];
}
