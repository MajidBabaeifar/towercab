// What the page reads from the server, and the one socket it listens on.

export type Progress = { phase: string; state: 'done' | 'current' | 'todo'; gate: boolean };
export type Glyph = 'working' | 'needs_you' | 'idle' | 'done' | 'asleep' | 'crashed';
/** UI-31: something an item runs after; `label` starts with `id` */
export type After = { id: string; item: number | null; title: string | null; status: string | null; finished: boolean; label: string };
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
};
export type Usage = { output: number; input: number; cached: number; turns: number; model?: string | null };
export type Attention = {
  kind: 'blocked' | 'prompt' | 'approval' | 'person' | 'proposal' | 'held' | 'question' | 'ask' | 'interview' | 'talk' | 'idle' | 'other';
  what: string;
  who: string;
  why: string | null;
  session: string | null;
  decision: number | null;
  choices: { id: string; label: string; primary: boolean }[];
  comment_for: string[];
  reply: boolean;
  fields: { id: string; what: string; options: { id: string; label: string }[]; free: boolean }[];
};
export type Activity = { id: number; ts: number; who: string; text: string; detail: string | null; tone: 'good' | 'bad' | 'you' | 'ask' | 'plain'; said?: boolean };
export type Link = { url: string; label: string };
export type ItemRepo = { name: string; pull_request: string | null; state: 'unchanged' | 'open' | 'merged' | null };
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
  summary: string | null;
  links: Link[];
  activity: Activity[];
  description: string | null;
  acceptance: string | null;
  /** UI-29: the schedule that started the item */
  started_by: string | null;
  coordinator: { configured: boolean; started: boolean };
  usage: Usage & { agent_ms: number; known: boolean };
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
  sections: { id: string; title: string; items: Row[] }[];
  your_move: number;
  counts: { working: number };
  inbox: Detail[];
  feed: (Activity & { item: string; title: string })[];
  running: Brief[];
  finished: Brief[];
  system: {
    agents: number;
    max_agents: number;
    coordinators: number;
    queued: number;
    polls: { source: string; every: string; last_at: number | null; next_at: number | null; error: string | null }[];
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

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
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

/** #/<item>, #/<item>/<tab>, #/<item>/agents/<session> (UI-7). */
export function parseHash(): { item?: string; tab?: string; session?: string; page?: 'stats' } {
  const [, a, b, c] = location.hash.split('/');
  if (!a) return {};
  // UI-30: item keys are WI-<n>, so a page's name never clashes with one
  if (a === 'stats') return { page: 'stats' };
  const item = decodeURIComponent(a);
  const TABS = ['overview', 'changes', 'agents', 'history'];
  if (!b) return { item };
  if (b === 'outputs') return { item, tab: 'overview' };
  if (TABS.includes(b)) return { item, tab: b, session: c ? decodeURIComponent(c) : undefined };
  // an older link straight to a session
  return { item, tab: 'agents', session: decodeURIComponent(b) };
}
export const go = (h: string) => {
  location.hash = h;
};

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
export const repoName = (r: string | null) => (r ? (r.split(/[/:]/).at(-1) ?? r) : null);

// MET-44, UI-30: how each flow is doing (GET /api/stats); the server writes every text
export type StatCell = { text: string; before: string | null; bar: number | null };
export type StatNote = { ts: number; item: string; to: string | null; text: string };
export type StatTable = {
  per: 'step' | 'approval' | 'flow' | 'level' | 'agent' | 'number';
  title: string;
  text: string;
  columns: { id: string; title: string; text: string }[];
  rows: { key: string; title: string; cells: Record<string, StatCell> }[];
  notes: { key: string; title: string; items: StatNote[] }[];
};
export type FlowStats = {
  flow: string;
  title: string;
  now: { label: string; tasks: number };
  before: { label: string; tasks: number } | null;
  note: string | null;
  headline: string[];
  tables: StatTable[];
};
export type Stats = { compare: 'period' | 'change'; since: number; flows: FlowStats[]; all: { flow: string; title: string }[]; self: SelfStats };
// MET-51, UI-36: what Towercab itself uses, in the same answer
export type SelfFigures = { text: { now: string; usual: string; highest: string } };
export type SelfChart = {
  id: string;
  title: string;
  whose: 'own' | 'agents';
  text: string;
  max: number;
  marks: { v: number; text: string }[];
  points: { ts: number; v: number | null; text: string }[];
};
export type SelfStats = {
  headline: string[];
  period: string;
  read: string | null;
  rows: { key: string; title: string; text: string; item: string | null; cpu: SelfFigures; memory: SelfFigures }[];
  axis: { from: number; to: number; ticks: { ts: number; text: string }[] };
  charts: SelfChart[];
  notes: string[];
};
