// SQLite state under <home>/run/tcb.db (ENG-13).

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { Rules } from './engine/forks.ts';

export type ItemStatus = 'active' | 'blocked' | 'done' | 'dropped' | 'cancelled';
export const FINAL: ItemStatus[] = ['done', 'dropped', 'cancelled'];

/** ENG-32: one thing an item runs after: an item, or a ticket that may not have an item yet, of the
 * item's own source (WF-34) or of the one it names (ENG-43). */
export type RunAfter = { item: number } | { ref: string; source?: string };

/** ENG-44: the ticket that came out of an item. `seen`: its source has listed it, under this `ref`. */
export type OwnTicket = { source: string; ref: string; seen?: true };

/** REPO-7, REPO-8: one of the repositories of an item that changes several, in the order they merge. */
export interface ItemRepo {
  /** the repository as the item named it; its `repos` entry in the flow, when there is one */
  named: string;
  /** what `Item.repo` is for one repository: a name first, the folder or tcb's clone once it is there */
  repo: string;
  base_branch: string;
  /** the folder of its checkout inside the workspace, and what the page calls it; '' until it is made */
  name: string;
  workspace: string | null;
  stage_base: string | null;
  /** its checkout is made and its setup ran (REPO-6) */
  ready: boolean;
}

/** REPO-11: where Towercab works on a project that isn't the person's. */
export interface Fork {
  /** owner/name of the original project, and of the fork */
  original: string;
  fork: string;
  /** anyone can read the fork */
  public: boolean;
  /** ENG-57: the project's rules for contributions when the item started */
  rules?: Rules;
}

export interface Item {
  id: number;
  key: string | null;
  source: string;
  source_ref: string | null;
  title: string;
  name: string;
  status: ItemStatus;
  autonomy: string;
  route: string;
  stage: string;
  step_idx: number;
  gate_idx: number;
  /** id of the trail row of the current stage entry; runs and decisions belong to one entry */
  entry: number;
  version_id: number;
  /** the item's repository; with several, the main one */
  repo: string | null;
  /** REPO-7: every repository of an item that has more than one, the main one first; else empty */
  repos: ItemRepo[];
  base_branch: string;
  branch: string | null;
  workspace: string | null;
  stage_base: string | null;
  fields: Record<string, unknown>;
  labels: string[];
  carried: Record<string, unknown>;
  blocked_reason: string | null;
  standing_orders: Record<string, { choice: string; if: 'verdict_pass' | 'always' }>;
  ask: string | null;
  escalate: number;
  held: string | null;
  /** ENG-18: the command mode chosen for this item and the commands the person allowed on it */
  commands: { mode?: string; allowed?: string[] };
  /** ENG-32: what the item runs after */
  run_after: RunAfter[];
  /** ENG-32: 1 until the item starts, when it was made with an order; kept when it is cancelled before that */
  waits: number;
  /** ENG-44: the ticket that came out of it */
  ticket?: OwnTicket | null;
  /** WF-46: the agents the person moved to this computer */
  here?: string[];
  /** SAF-10: 1 while its workspace has the branch and its history, but none of the project's files */
  bare?: number;
  /** REPO-11: the repositories of this item that are somebody else's, by their name on GitHub */
  forks?: Record<string, Fork> | null;
  rev: number;
  created_at: number;
  updated_at: number;
}

export interface StepRun {
  id: number;
  item_id: number;
  stage: string;
  visit: number;
  entry: number;
  step: string;
  actor: string | null;
  attempt: number;
  status: 'queued' | 'running' | 'passed' | 'failed' | 'skipped' | 'cancelled' | 'waiting';
  outcome: string | null;
  outputs: Record<string, unknown>;
  session_id: string | null;
  agent_session: string | null;
  error: string | null;
  nudges: number;
  started_at: number;
  ended_at: number | null;
}

export interface Decision {
  id: number;
  item_id: number;
  kind: 'approval' | 'person' | 'held' | 'talk' | 'proposal' | 'question' | 'complete' | 'wait' | 'ticket' | 'cloud';
  stage: string | null;
  visit: number | null;
  entry: number | null;
  ref: string;
  prompt: string | null;
  choices: string[];
  data: Record<string, unknown>;
  status: 'open' | 'closed';
  choice: string | null;
  comment: string | null;
  created_at: number;
  closed_at: number | null;
  due_at: number | null;
}

/** AGT-17..AGT-19: an agent's session in Claude's cloud. */
export interface CloudRow {
  id: number;
  item_id: number;
  /** counts the item's sessions, so no branch name is used twice */
  n: number;
  step: string;
  agent: string;
  /** the stage entry and the run it works for now */
  entry: number;
  run_id: number;
  /** its row in `sessions`, for the page */
  sid: string;
  /** Claude's id of the session and its page; null until it started */
  session: string | null;
  url: string | null;
  /** owner/name it works in: the repository, or the person's fork */
  repo: string;
  /** Towercab's clone that its branches are fetched into, and where from */
  cache: string;
  remote: string;
  /** its code branch; the report branch is that name with `-report` */
  code: string;
  /** what its report has to name: item, step and round */
  task: string;
  /** the item's commit it was given for this round */
  given: string;
  /** preparing: no session was asked for yet. starting: Claude Code was asked. left: Towercab no longer reads it */
  state: 'preparing' | 'starting' | 'working' | 'asks' | 'done' | 'left';
  /** why it needs the person, with the words for the card; null while it does not */
  trouble: string | null;
  trouble_text: string | null;
  /** the report commit that was handled last, and the newest commits seen */
  handled: string | null;
  code_tip: string | null;
  report_tip: string | null;
  /** when it was last heard from, and since when its silence counts */
  heard_at: number;
  quiet_since: number;
  /** a message it has yet to get */
  outbox: string | null;
  /** reports of this round that were sent back as not valid */
  nudges: number;
  /** its branches on GitHub are gone */
  cleaned: number;
}

export interface SessionRow {
  id: string;
  item_id: number | null;
  role: 'coordinator' | 'global' | 'step' | 'helper' | 'script' | 'check' | 'wait';
  name: string;
  step_run: number | null;
  actor: string | null;
  adapter: string | null;
  state: 'starting' | 'running' | 'idle' | 'hibernated' | 'ended' | 'queued' | 'crashed';
  agent_session: string | null;
  log: string;
  interactive: number;
  flags: Record<string, unknown>;
  started_at: number;
  ended_at: number | null;
  last_output_at: number | null;
  last_input_at: number | null;
  exit_code: number | null;
}

/** MET-50: what one part of Towercab, or its agents, used at one minute (`n` 1) or over one hour.
 * CPU as a share of one core, memory in bytes; null when not known. */
export interface Reading {
  part: string;
  ts: number;
  n: number;
  cpu_avg: number | null;
  cpu_mid: number | null;
  cpu_max: number | null;
  mem_avg: number | null;
  mem_mid: number | null;
  mem_max: number | null;
}

/** ENG-40: a stretch in which a run could not go on: for a free agent slot, or at a permission prompt.
 * `ended_at` null: it still waits. */
export interface Wait {
  id: number;
  item_id: number;
  step_run: number | null;
  kind: 'queue' | 'prompt';
  started_at: number;
  ended_at: number | null;
}

/** ENG-41: what GitHub last said about a pull request Towercab opened. */
export interface PullRequestRow {
  url: string;
  /** owner/name */
  repo: string;
  number: number;
  item_id: number;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  opened_at: number | null;
  merged_at: number | null;
  closed_at: number | null;
  /** the first review by a person */
  reviewed_at: number | null;
  /** the merge commit on the main branch */
  merge_sha: string | null;
  /** the files it added, for recognising a task built from its result (MET-72) */
  added: string[];
  reverted_at: number | null;
}

/** MET-72: `to_item` was made from a file that `from_item`'s pull request added. */
export interface TaskLink {
  from_item: number;
  to_item: number;
  path: string;
  /** when that file was first changed on the main branch after `to_item` was made */
  changed_at: number | null;
}

export interface DeploymentRow {
  repo: string;
  id: string;
  environment: string;
  sha: string;
  created_at: number;
  /** GitHub's word: SUCCESS, FAILURE, ERROR, INACTIVE (it worked and a newer one replaced it), … */
  state: string;
}

/** WF-36: a fact a plugin of the flow brought in. */
export interface OutsideFact {
  source: string;
  ref: string;
  kind: string;
  ts: number;
  repo: string | null;
  /** the task it belongs to, and the task made for it, as the plugin names them */
  task: string | null;
  fixed_by: string | null;
  title: string | null;
  url: string | null;
  /** what sort of incident or finding it is, so repeats can be told */
  type: string | null;
  found_by: string | null;
  resolved_at: number | null;
}

/** ENG-48: a file a step made for the person. Its copy is run/artifacts/WI-<item>/<id>. */
export interface ArtifactRow {
  id: string;
  item_id: number;
  step: string;
  /** the checkout it comes from, when the item has several repositories; else '' */
  repo: string;
  /** below the workspace, or below that checkout */
  path: string;
  size: number;
  kind: 'image' | 'markdown' | 'text' | 'file';
  /** `kept`; why it was not; or `removed` when its copy is gone */
  state: 'kept' | 'too_big' | 'item_full' | 'unreadable' | 'removed';
  created_at: number;
}

/** WF-41: how a closed ticket ended, as its source says. */
export type Ended = 'finished' | 'dropped' | 'unknown';

/** ENG-47: a ticket as its source gave it the last time it was read. */
export interface TicketRow {
  source: string;
  ref: string;
  ticket: Record<string, unknown>;
  /** null while it is open */
  closed: Ended | null;
  /** what the ticket and its item both changed, so neither was overwritten */
  differs: string[];
  /** ENG-47: how Towercab's own last change left it, so that never comes back as news */
  told: Ended | 'open' | null;
  /** ENG-45: the order its item had before Start now, which the ticket keeps */
  kept_order: RunAfter[] | null;
}

/** ENG-45: the newest change to send for one part of a ticket (how it ended, that work goes on, level, order). */
export interface TicketChange {
  /** stays the same on every try */
  id: string;
  source: string;
  ref: string;
  part: 'end' | 'work' | 'level' | 'order';
  item_id: number;
  what: string;
  reason: string;
  at: number;
  state: 'waiting' | 'on_its_way' | 'done' | 'conflict' | 'refused';
  link: string | null;
  /** why it was refused, or what went wrong at the last try */
  why: string | null;
  tries: number;
  next_at: number;
  /** how often the person asked to try it again */
  again: number;
}

const HOUR = 3_600_000;
/** MET-50: readings by the minute this long, then by the hour, then gone */
export const MINUTES_KEPT = 48 * HOUR;
export const HOURS_KEPT = 90 * 24 * HOUR;

/** The middle value, each counted with its weight; null without values. */
export function weightedMedian(xs: { v: number; n: number }[]): number | null {
  const s = [...xs].sort((a, b) => a.v - b.v);
  const half = s.reduce((n, x) => n + x.n, 0) / 2;
  let seen = 0;
  for (const [i, x] of s.entries()) {
    seen += x.n;
    if (seen === half) return (x.v + s[i + 1].v) / 2;
    if (seen > half) return x.v;
  }
  return null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS versions (id INTEGER PRIMARY KEY, created_at INTEGER, source TEXT, json TEXT);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY, key TEXT, source TEXT, source_ref TEXT, title TEXT, name TEXT, status TEXT,
  autonomy TEXT, route TEXT, stage TEXT, step_idx INTEGER DEFAULT 0, gate_idx INTEGER DEFAULT 0, entry INTEGER DEFAULT 0,
  version_id INTEGER, repo TEXT, base_branch TEXT, branch TEXT, workspace TEXT, stage_base TEXT,
  fields TEXT, labels TEXT, carried TEXT DEFAULT '{}', blocked_reason TEXT, standing_orders TEXT DEFAULT '{}',
  ask TEXT, escalate INTEGER DEFAULT 0, held TEXT, commands TEXT DEFAULT '{}', run_after TEXT DEFAULT '[]', waits INTEGER DEFAULT 0, repos TEXT DEFAULT '[]', ticket TEXT, here TEXT DEFAULT '[]', bare INTEGER DEFAULT 0, forks TEXT, rev INTEGER DEFAULT 1, created_at INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS visits (item_id INTEGER, stage TEXT, count INTEGER, PRIMARY KEY (item_id, stage));
CREATE TABLE IF NOT EXISTS trail (id INTEGER PRIMARY KEY, item_id INTEGER, ts INTEGER, stage TEXT, visit INTEGER, reason TEXT);
CREATE TABLE IF NOT EXISTS step_runs (
  id INTEGER PRIMARY KEY, item_id INTEGER, stage TEXT, visit INTEGER, entry INTEGER, step TEXT, actor TEXT, attempt INTEGER,
  status TEXT, outcome TEXT, outputs TEXT DEFAULT '{}', session_id TEXT, agent_session TEXT, error TEXT,
  nudges INTEGER DEFAULT 0, started_at INTEGER, ended_at INTEGER);
CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY, item_id INTEGER, kind TEXT, stage TEXT, visit INTEGER, entry INTEGER, ref TEXT, prompt TEXT,
  choices TEXT DEFAULT '[]', data TEXT DEFAULT '{}', status TEXT, choice TEXT, comment TEXT,
  created_at INTEGER, closed_at INTEGER, due_at INTEGER);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, item_id INTEGER, role TEXT, name TEXT, step_run INTEGER, actor TEXT, adapter TEXT,
  state TEXT, agent_session TEXT, log TEXT, interactive INTEGER, flags TEXT DEFAULT '{}', started_at INTEGER,
  ended_at INTEGER, last_output_at INTEGER, last_input_at INTEGER, exit_code INTEGER);
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, item_id INTEGER, ts INTEGER, type TEXT, data TEXT);
CREATE TABLE IF NOT EXISTS standing_orders (stage TEXT PRIMARY KEY, choice TEXT, cond TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS owner_prompts (id INTEGER PRIMARY KEY, session_id TEXT, ts INTEGER, text TEXT);
CREATE TABLE IF NOT EXISTS agent_actions (id INTEGER PRIMARY KEY, session_id TEXT, item_id INTEGER, ts INTEGER, action TEXT);
CREATE TABLE IF NOT EXISTS item_sections (item_id INTEGER PRIMARY KEY, section TEXT, since INTEGER);
CREATE TABLE IF NOT EXISTS readings (
  part TEXT, ts INTEGER, n INTEGER, cpu_avg REAL, cpu_mid REAL, cpu_max REAL, mem_avg REAL, mem_mid REAL, mem_max REAL,
  PRIMARY KEY (part, ts)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS waits (id INTEGER PRIMARY KEY, item_id INTEGER, step_run INTEGER, kind TEXT, started_at INTEGER, ended_at INTEGER);
CREATE TABLE IF NOT EXISTS pull_requests (
  url TEXT PRIMARY KEY, repo TEXT, number INTEGER, item_id INTEGER, state TEXT, opened_at INTEGER, merged_at INTEGER, closed_at INTEGER,
  reviewed_at INTEGER, merge_sha TEXT, added TEXT DEFAULT '[]', reverted_at INTEGER);
CREATE TABLE IF NOT EXISTS task_links (from_item INTEGER, to_item INTEGER, path TEXT, changed_at INTEGER, PRIMARY KEY (from_item, to_item));
CREATE TABLE IF NOT EXISTS deployments (repo TEXT, id TEXT, environment TEXT, sha TEXT, created_at INTEGER, state TEXT, PRIMARY KEY (repo, id));
CREATE TABLE IF NOT EXISTS outside_facts (
  source TEXT, ref TEXT, kind TEXT, ts INTEGER, repo TEXT, task TEXT, fixed_by TEXT, title TEXT, url TEXT, type TEXT, found_by TEXT,
  resolved_at INTEGER, PRIMARY KEY (source, ref));
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY, item_id INTEGER, step TEXT, repo TEXT, path TEXT, size INTEGER, kind TEXT, state TEXT, created_at INTEGER);
CREATE INDEX IF NOT EXISTS artifacts_item ON artifacts (item_id);
CREATE TABLE IF NOT EXISTS tickets (source TEXT, ref TEXT, ticket TEXT, closed TEXT, differs TEXT DEFAULT '[]', told TEXT, kept_order TEXT, PRIMARY KEY (source, ref));
CREATE TABLE IF NOT EXISTS ticket_changes (
  id TEXT, source TEXT, ref TEXT, part TEXT, item_id INTEGER, what TEXT, reason TEXT, at INTEGER, state TEXT, link TEXT, why TEXT,
  tries INTEGER DEFAULT 0, next_at INTEGER DEFAULT 0, again INTEGER DEFAULT 0, PRIMARY KEY (source, ref, part));
CREATE TABLE IF NOT EXISTS cloud_sessions (
  id INTEGER PRIMARY KEY, item_id INTEGER, n INTEGER, step TEXT, agent TEXT, entry INTEGER, run_id INTEGER, sid TEXT, session TEXT, url TEXT,
  repo TEXT, cache TEXT, remote TEXT, code TEXT, task TEXT, given TEXT, state TEXT, trouble TEXT, trouble_text TEXT, handled TEXT, code_tip TEXT,
  report_tip TEXT, heard_at INTEGER, quiet_since INTEGER, outbox TEXT, nudges INTEGER DEFAULT 0, cleaned INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS cloud_sessions_item ON cloud_sessions (item_id);
CREATE INDEX IF NOT EXISTS waits_open ON waits (ended_at) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS items_status ON items (status);
CREATE INDEX IF NOT EXISTS items_ref ON items (source, source_ref);
CREATE INDEX IF NOT EXISTS trail_item ON trail (item_id);
CREATE INDEX IF NOT EXISTS step_runs_item ON step_runs (item_id);
CREATE INDEX IF NOT EXISTS decisions_item ON decisions (item_id);
CREATE INDEX IF NOT EXISTS decisions_status ON decisions (status);
CREATE INDEX IF NOT EXISTS sessions_item ON sessions (item_id);
CREATE INDEX IF NOT EXISTS events_item ON events (item_id);
`;

const JSON_COLS: Record<string, string[]> = {
  items: ['fields', 'labels', 'carried', 'standing_orders', 'commands', 'run_after', 'repos', 'ticket', 'here', 'forks'],
  step_runs: ['outputs'],
  decisions: ['choices', 'data'],
  sessions: ['flags'],
  pull_requests: ['added'],
  tickets: ['ticket', 'differs'],
};

const LISTS = ['labels', 'choices', 'run_after', 'repos', 'added', 'differs', 'here'];
const NULLABLE = ['ticket', 'forks'];

function decode<T>(table: string, row: Record<string, unknown> | undefined): T | undefined {
  if (!row) return undefined;
  const out: Record<string, unknown> = { ...row };
  for (const c of JSON_COLS[table] ?? []) out[c] = out[c] == null ? (NULLABLE.includes(c) ? null : LISTS.includes(c) ? [] : {}) : JSON.parse(String(out[c]));
  return out as T;
}

type Param = string | number | null | bigint | Uint8Array;

export class Store {
  db: DatabaseSync;
  private statements = new Map<string, StatementSync>();
  private kept = new Map<number, Map<string, unknown>>();
  private inTx = false;
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    // columns added after a database was made
    const cols = (this.db.prepare('PRAGMA table_info(items)').all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes('commands')) this.db.exec("ALTER TABLE items ADD COLUMN commands TEXT DEFAULT '{}'");
    if (!cols.includes('run_after')) this.db.exec("ALTER TABLE items ADD COLUMN run_after TEXT DEFAULT '[]'");
    if (!cols.includes('waits')) this.db.exec('ALTER TABLE items ADD COLUMN waits INTEGER DEFAULT 0');
    this.db.exec('CREATE INDEX IF NOT EXISTS items_waits ON items (waits)');
    if (!cols.includes('repos')) this.db.exec("ALTER TABLE items ADD COLUMN repos TEXT DEFAULT '[]'");
    if (!cols.includes('ticket')) this.db.exec('ALTER TABLE items ADD COLUMN ticket TEXT');
    if (!cols.includes('here')) this.db.exec("ALTER TABLE items ADD COLUMN here TEXT DEFAULT '[]'");
    if (!cols.includes('bare')) this.db.exec('ALTER TABLE items ADD COLUMN bare INTEGER DEFAULT 0');
    if (!cols.includes('forks')) this.db.exec('ALTER TABLE items ADD COLUMN forks TEXT');
  }
  close() {
    this.db.close();
  }
  /** All of it is written or nothing; inside another `tx` it is part of that one. */
  tx<T>(fn: () => T): T {
    if (this.inTx) return fn();
    this.db.exec('BEGIN');
    this.inTx = true;
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      this.kept.clear();
      throw e;
    } finally {
      this.inTx = false;
    }
  }
  /** The statement for this SQL, prepared once. */
  private sql(sql: string): StatementSync {
    let s = this.statements.get(sql);
    if (!s) this.statements.set(sql, (s = this.db.prepare(sql)));
    return s;
  }
  /** ENG-35: what `read` works out from an item's rows, kept until anything about the item is written:
   * the item, its trail, visits, section, step runs, decisions, sessions or events. */
  keep<T>(item: number, what: string, read: () => T): T {
    const had = this.kept.get(item);
    if (had?.has(what)) return had.get(what) as T;
    const v = read();
    // `read` may itself have written, which drops what was kept
    const now = this.kept.get(item) ?? new Map<string, unknown>();
    this.kept.set(item, now.set(what, v));
    return v;
  }
  /** Something about this item was written, so nothing kept about it counts any more. */
  private touch(item: unknown) {
    this.kept.delete(item as number);
  }
  private all<T>(table: string, sql: string, ...p: Param[]): T[] {
    return (this.sql(sql).all(...p) as Record<string, unknown>[]).map((r) => decode<T>(table, r) as T);
  }
  private one<T>(table: string, sql: string, ...p: Param[]): T | undefined {
    return decode<T>(table, this.sql(sql).get(...p) as Record<string, unknown> | undefined);
  }
  private run(sql: string, ...p: Param[]) {
    return this.sql(sql).run(...p);
  }
  private enc(table: string, k: string, v: unknown): Param {
    if ((JSON_COLS[table] ?? []).includes(k)) return v == null && NULLABLE.includes(k) ? null : JSON.stringify(v ?? null);
    if (typeof v === 'boolean') return v ? 1 : 0;
    return (v ?? null) as Param;
  }
  private insert(table: string, row: Record<string, unknown>): number {
    const ks = Object.keys(row);
    const r = this.run(
      `INSERT INTO ${table} (${ks.join(',')}) VALUES (${ks.map(() => '?').join(',')})`,
      ...ks.map((k) => this.enc(table, k, row[k])),
    );
    this.touch(row.item_id);
    return Number(r.lastInsertRowid);
  }
  private update(table: string, key: string, id: Param, patch: Record<string, unknown>) {
    const ks = Object.keys(patch);
    if (!ks.length) return;
    const sql = `UPDATE ${table} SET ${ks.map((k) => `${k} = ?`).join(', ')} WHERE ${key} = ? RETURNING ${table === 'items' ? 'id' : 'item_id'} AS item`;
    for (const r of this.sql(sql).all(...ks.map((k) => this.enc(table, k, patch[k])), id)) this.touch(r.item);
  }

  // meta
  meta(k: string): string | undefined {
    return (this.sql('SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined)?.v;
  }
  setMeta(k: string, v: string) {
    this.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v);
  }

  // versions
  addVersion(source: string, json: string, now: number): number {
    const last = this.sql('SELECT id, json FROM versions ORDER BY id DESC LIMIT 1').get() as { id: number; json: string } | undefined;
    if (last && last.json === json) return last.id;
    return this.insert('versions', { created_at: now, source, json });
  }
  version(id: number): { id: number; json: string; source: string } | undefined {
    return this.sql('SELECT * FROM versions WHERE id = ?').get(id) as never;
  }
  latestVersion(): { id: number; json: string; source: string } | undefined {
    return this.sql('SELECT * FROM versions ORDER BY id DESC LIMIT 1').get() as never;
  }

  // items
  insertItem(row: Omit<Item, 'id' | 'rev'>): Item {
    const id = this.insert('items', row as unknown as Record<string, unknown>);
    return this.item(id) as Item;
  }
  item(id: number): Item | undefined {
    return this.one<Item>('items', 'SELECT * FROM items WHERE id = ?', id);
  }
  items(): Item[] {
    return this.all<Item>('items', 'SELECT * FROM items ORDER BY id');
  }
  openItems(): Item[] {
    return this.all<Item>('items', "SELECT * FROM items WHERE status IN ('active','blocked') ORDER BY id");
  }
  /** ENG-32: items that have not started because of what they run after */
  waitingItems(): Item[] {
    return this.all<Item>('items', "SELECT * FROM items WHERE waits = 1 AND status = 'active' ORDER BY id");
  }
  /** ENG-44: items that a ticket came out of */
  itemsWithTicket(): Item[] {
    return this.all<Item>('items', 'SELECT * FROM items WHERE ticket IS NOT NULL ORDER BY id');
  }
  finishedIds(): number[] {
    return (this.sql("SELECT id FROM items WHERE status IN ('done','dropped','cancelled') ORDER BY id").all() as { id: number }[]).map((r) => r.id);
  }
  /** Finished items not yet seen in Done (CLI-9). */
  finishedUnseen(): Item[] {
    return this.all<Item>(
      'items',
      "SELECT * FROM items WHERE status IN ('done','dropped','cancelled') AND NOT EXISTS (SELECT 1 FROM item_sections s WHERE s.item_id = items.id AND s.section = 'done') ORDER BY id",
    );
  }
  openItemForRef(source: string, ref: string): Item | undefined {
    return this.one<Item>(
      'items',
      "SELECT * FROM items WHERE source = ? AND source_ref = ? AND status IN ('active','blocked') LIMIT 1",
      source,
      ref,
    );
  }
  /** Any item, open or finished, made from this ticket (ENG-21). */
  /** ENG-31: the newest item of a source that is not finished yet */
  openItemOfSource(source: string): Item | undefined {
    return this.one<Item>('items', "SELECT * FROM items WHERE source = ? AND status IN ('active','blocked') ORDER BY id DESC LIMIT 1", source);
  }
  itemForRef(source: string, ref: string): Item | undefined {
    return this.one<Item>('items', 'SELECT * FROM items WHERE source = ? AND source_ref = ? ORDER BY id DESC LIMIT 1', source, ref);
  }
  /** Every item made from this ticket, the oldest first. */
  itemsForRef(source: string, ref: string): Item[] {
    return this.all<Item>('items', 'SELECT * FROM items WHERE source = ? AND source_ref = ? ORDER BY id', source, ref);
  }
  patchItem(id: number, patch: Partial<Item>, now: number) {
    this.update('items', 'id', id, { ...patch, updated_at: now });
    this.run('UPDATE items SET rev = rev + 1 WHERE id = ?', id);
  }

  /** The section an item was last seen in and since when (CLI-9). */
  itemSection(item: number): { section: string; since: number } | undefined {
    return this.sql('SELECT section, since FROM item_sections WHERE item_id = ?').get(item) as never;
  }
  setItemSection(item: number, section: string, since: number) {
    this.run('INSERT INTO item_sections (item_id, section, since) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET section = excluded.section, since = excluded.since', item, section, since);
    this.touch(item);
  }

  // AGT-17
  addCloud(row: Omit<CloudRow, 'id'>): CloudRow {
    return this.cloud(this.insert('cloud_sessions', row as unknown as Record<string, unknown>)) as CloudRow;
  }
  cloud(id: number): CloudRow | undefined {
    return this.one<CloudRow>('cloud_sessions', 'SELECT * FROM cloud_sessions WHERE id = ?', id);
  }
  /** those of an item, or all, oldest first */
  clouds(item?: number): CloudRow[] {
    return item === undefined ? this.all<CloudRow>('cloud_sessions', 'SELECT * FROM cloud_sessions ORDER BY id') : this.all<CloudRow>('cloud_sessions', 'SELECT * FROM cloud_sessions WHERE item_id = ? ORDER BY id', item);
  }
  patchCloud(id: number, patch: Partial<CloudRow>) {
    this.update('cloud_sessions', 'id', id, patch);
  }

  // visits and trail
  visits(item: number, stage: string): number {
    return (this.sql('SELECT count FROM visits WHERE item_id = ? AND stage = ?').get(item, stage) as { count: number } | undefined)?.count ?? 0;
  }
  allVisits(item: number): Record<string, number> {
    const rows = this.sql('SELECT stage, count FROM visits WHERE item_id = ?').all(item) as { stage: string; count: number }[];
    return Object.fromEntries(rows.map((r) => [r.stage, r.count]));
  }
  setVisits(item: number, stage: string, count: number) {
    this.run('INSERT INTO visits (item_id, stage, count) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET count = excluded.count', item, stage, count);
    this.touch(item);
  }
  resetVisits(item: number, stages?: string[]) {
    if (!stages) this.run('DELETE FROM visits WHERE item_id = ?', item);
    else for (const s of stages) this.run('DELETE FROM visits WHERE item_id = ? AND stage = ?', item, s);
    this.touch(item);
  }
  addTrail(item: number, stage: string, visit: number, reason: string, now: number): number {
    return this.insert('trail', { item_id: item, ts: now, stage, visit, reason });
  }
  trail(item: number): { id: number; ts: number; stage: string; visit: number; reason: string }[] {
    return this.sql('SELECT id, ts, stage, visit, reason FROM trail WHERE item_id = ? ORDER BY id').all(item) as never;
  }

  // step runs
  addStepRun(row: Omit<StepRun, 'id'>): StepRun {
    const id = this.insert('step_runs', row as unknown as Record<string, unknown>);
    return this.stepRun(id) as StepRun;
  }
  stepRun(id: number): StepRun | undefined {
    return this.one<StepRun>('step_runs', 'SELECT * FROM step_runs WHERE id = ?', id);
  }
  patchStepRun(id: number, patch: Partial<StepRun>) {
    this.update('step_runs', 'id', id, patch as Record<string, unknown>);
  }
  stepRuns(item: number): StepRun[] {
    return this.all<StepRun>('step_runs', 'SELECT * FROM step_runs WHERE item_id = ? ORDER BY id', item);
  }
  lastStepRun(item: number, step: string, stage?: string): StepRun | undefined {
    return stage
      ? this.one<StepRun>('step_runs', 'SELECT * FROM step_runs WHERE item_id = ? AND step = ? AND stage = ? ORDER BY id DESC LIMIT 1', item, step, stage)
      : this.one<StepRun>('step_runs', 'SELECT * FROM step_runs WHERE item_id = ? AND step = ? ORDER BY id DESC LIMIT 1', item, step);
  }
  activeStepRuns(item: number): StepRun[] {
    return this.all<StepRun>('step_runs', "SELECT * FROM step_runs WHERE item_id = ? AND status IN ('queued','running','waiting') ORDER BY id", item);
  }

  // decisions
  addDecision(row: Omit<Decision, 'id' | 'status' | 'choice' | 'comment' | 'closed_at'>): Decision {
    const id = this.insert('decisions', { ...row, status: 'open' } as Record<string, unknown>);
    return this.decision(id) as Decision;
  }
  decision(id: number): Decision | undefined {
    return this.one<Decision>('decisions', 'SELECT * FROM decisions WHERE id = ?', id);
  }
  findDecision(item: number, kind: string, entry: number, ref: string): Decision | undefined {
    return this.one<Decision>('decisions', 'SELECT * FROM decisions WHERE item_id = ? AND kind = ? AND entry = ? AND ref = ? ORDER BY id DESC LIMIT 1', item, kind, entry, ref);
  }
  /** ENG-17: answers remembered for every item, by stage. */
  rememberedAnswers(): Record<string, { choice: string; if: 'verdict_pass' | 'always' }> {
    const rows = this.sql('SELECT stage, choice, cond FROM standing_orders').all() as { stage: string; choice: string; cond: string }[];
    return Object.fromEntries(rows.map((r) => [r.stage, { choice: r.choice, if: r.cond as 'verdict_pass' | 'always' }]));
  }
  remember(stage: string, choice: string, cond: 'verdict_pass' | 'always', now: number) {
    this.run('INSERT OR REPLACE INTO standing_orders (stage, choice, cond, created_at) VALUES (?, ?, ?, ?)', stage, choice, cond, now);
  }
  forget(stage?: string) {
    if (stage) this.run('DELETE FROM standing_orders WHERE stage = ?', stage);
    else this.run('DELETE FROM standing_orders');
  }
  decisions(item: number): Decision[] {
    return this.all<Decision>('decisions', 'SELECT * FROM decisions WHERE item_id = ? ORDER BY id', item);
  }
  openDecisions(item?: number): Decision[] {
    return item === undefined
      ? this.all<Decision>('decisions', "SELECT * FROM decisions WHERE status = 'open' ORDER BY id")
      : this.all<Decision>('decisions', "SELECT * FROM decisions WHERE status = 'open' AND item_id = ? ORDER BY id", item);
  }
  closeDecision(id: number, choice: string | null, comment: string | null, now: number) {
    this.update('decisions', 'id', id, { status: 'closed', choice, comment, closed_at: now });
  }
  patchDecision(id: number, patch: Partial<Decision>) {
    this.update('decisions', 'id', id, patch as Record<string, unknown>);
  }

  // sessions
  addSession(row: SessionRow) {
    this.insert('sessions', row as unknown as Record<string, unknown>);
  }
  session(id: string): SessionRow | undefined {
    return this.one<SessionRow>('sessions', 'SELECT * FROM sessions WHERE id = ?', id);
  }
  sessions(item?: number | null): SessionRow[] {
    if (item === undefined) return this.all<SessionRow>('sessions', 'SELECT * FROM sessions ORDER BY started_at');
    if (item === null) return this.all<SessionRow>('sessions', 'SELECT * FROM sessions WHERE item_id IS NULL ORDER BY started_at');
    return this.all<SessionRow>('sessions', 'SELECT * FROM sessions WHERE item_id = ? ORDER BY started_at', item);
  }
  patchSession(id: string, patch: Partial<SessionRow>) {
    this.update('sessions', 'id', id, patch as Record<string, unknown>);
  }

  // events
  addEvent(item: number | null, type: string, data: unknown, now: number): number {
    return this.insert('events', { item_id: item, ts: now, type, data: JSON.stringify(data ?? {}) });
  }
  events(item: number, after = 0): { id: number; ts: number; type: string; data: unknown }[] {
    return (this.sql('SELECT * FROM events WHERE item_id = ? AND id > ? ORDER BY id').all(item, after) as { id: number; ts: number; type: string; data: string }[]).map(
      (e) => ({ ...e, data: JSON.parse(e.data) }),
    );
  }

  // owner's word
  addOwnerPrompt(session: string, text: string, now: number) {
    this.insert('owner_prompts', { session_id: session, ts: now, text });
  }
  ownerPrompts(session: string, since: number): string[] {
    return (this.sql('SELECT text FROM owner_prompts WHERE session_id = ? AND ts >= ? ORDER BY id').all(session, since) as { text: string }[]).map((r) => r.text);
  }
  addAgentAction(session: string, item: number | null, action: string, now: number) {
    this.insert('agent_actions', { session_id: session, item_id: item, ts: now, action });
  }
  agentActionsSince(session: string, since: number): number {
    return (this.sql('SELECT COUNT(*) AS n FROM agent_actions WHERE session_id = ? AND ts >= ?').get(session, since) as { n: number }).n;
  }

  // waits (ENG-40)
  /** A wait starts; the same wait of a run is never open twice. */
  openWait(item: number, step_run: number | null, kind: Wait['kind'], now: number) {
    if (this.sql('SELECT 1 AS n FROM waits WHERE item_id = ? AND step_run IS ? AND kind = ? AND ended_at IS NULL').get(item, step_run, kind)) return;
    this.run('INSERT INTO waits (item_id, step_run, kind, started_at) VALUES (?, ?, ?, ?)', item, step_run, kind, now);
  }
  closeWait(item: number, step_run: number | null, kind: Wait['kind'], now: number) {
    this.run('UPDATE waits SET ended_at = MAX(started_at, ?) WHERE item_id = ? AND step_run IS ? AND kind = ? AND ended_at IS NULL', now, item, step_run, kind);
  }
  /** Every open wait ends: Towercab stops, or stopped without a chance to say so. */
  closeWaits(at: number) {
    this.run('UPDATE waits SET ended_at = MAX(started_at, ?) WHERE ended_at IS NULL', at);
  }
  waits(): Wait[] {
    return this.sql('SELECT * FROM waits ORDER BY id').all() as never;
  }

  // what GitHub and the flow's plugins say (ENG-41, ENG-42)
  pullRequests(): PullRequestRow[] {
    return this.all<PullRequestRow>('pull_requests', 'SELECT * FROM pull_requests ORDER BY item_id, number');
  }
  putPullRequest(r: PullRequestRow) {
    this.put('pull_requests', { ...r });
  }
  links(): TaskLink[] {
    return this.sql('SELECT * FROM task_links ORDER BY from_item, to_item').all() as never;
  }
  putLink(l: TaskLink) {
    this.put('task_links', { ...l });
  }
  deployments(): DeploymentRow[] {
    return this.sql('SELECT * FROM deployments ORDER BY created_at').all() as never;
  }
  putDeployment(d: DeploymentRow) {
    this.put('deployments', { ...d });
  }
  outsideFacts(): OutsideFact[] {
    return this.sql('SELECT * FROM outside_facts ORDER BY ts, ref').all() as never;
  }
  putOutsideFact(f: OutsideFact) {
    this.put('outside_facts', { ...f });
  }
  /** The addresses of the pull requests Towercab's own steps opened, by item. */
  openedPullRequests(): { item_id: number; url: string; at: number }[] {
    return this.sql("SELECT item_id, json_extract(data, '$.url') AS url, MIN(ts) AS at FROM events WHERE type = 'pull_request' GROUP BY item_id, url ORDER BY at").all() as never;
  }
  private put(table: string, row: Record<string, unknown>) {
    const ks = Object.keys(row);
    this.run(`INSERT OR REPLACE INTO ${table} (${ks.join(',')}) VALUES (${ks.map(() => '?').join(',')})`, ...ks.map((k) => this.enc(table, k, row[k])));
  }

  // artifacts (ENG-48)
  artifacts(item: number): ArtifactRow[] {
    return this.sql('SELECT * FROM artifacts WHERE item_id = ? ORDER BY rowid').all(item) as never;
  }
  /** What the item's view needs to know; undefined for an item that never had any. */
  artifactCount(item: number): { kept: number; removed: boolean } | undefined {
    const n = this.sql("SELECT COUNT(*) AS n, SUM(state = 'kept') AS kept, SUM(state = 'removed') AS removed FROM artifacts WHERE item_id = ?").get(item) as { n: number; kept: number; removed: number };
    return n.n ? { kept: n.kept, removed: n.removed === n.n } : undefined;
  }
  replaceArtifacts(item: number, gone: string[], rows: ArtifactRow[]) {
    this.tx(() => {
      for (const id of gone) this.run('DELETE FROM artifacts WHERE id = ?', id);
      for (const r of rows) this.insert('artifacts', { ...r });
    });
    this.touch(item);
  }
  artifactsRemoved(item: number) {
    this.run("UPDATE artifacts SET state = 'removed' WHERE item_id = ?", item);
    this.touch(item);
  }
  /** Finished items that still have artifacts, with their flow, the last to finish first. */
  finishedWithArtifacts(): { id: number; route: string }[] {
    return this.sql(
      `SELECT id, route FROM items WHERE status IN ('done','dropped','cancelled')
       AND id IN (SELECT item_id FROM artifacts WHERE state = 'kept')
       ORDER BY (SELECT MAX(t.id) FROM trail t WHERE t.item_id = items.id) DESC`,
    ).all() as never;
  }

  // tickets and what is to be told to their source (ENG-45..ENG-47)
  ticket(source: string, ref: string): TicketRow | undefined {
    const r = this.one<TicketRow>('tickets', 'SELECT * FROM tickets WHERE source = ? AND ref = ?', source, ref);
    return r && { ...r, kept_order: r.kept_order ? (JSON.parse(String(r.kept_order)) as RunAfter[]) : null };
  }
  putTicket(t: TicketRow) {
    this.put('tickets', { ...t, kept_order: t.kept_order ? JSON.stringify(t.kept_order) : null });
  }
  ticketChanges(source: string, ref: string): TicketChange[] {
    return this.sql('SELECT * FROM ticket_changes WHERE source = ? AND ref = ? ORDER BY at, part').all(source, ref) as never;
  }
  /** What a source has still to be told, or to be asked about, the oldest first. */
  unsettledChanges(source: string): TicketChange[] {
    return this.sql("SELECT * FROM ticket_changes WHERE source = ? AND state IN ('waiting', 'on_its_way') ORDER BY at, CASE part WHEN 'end' THEN 0 WHEN 'work' THEN 1 ELSE 2 END").all(source) as never;
  }
  /** Replaces what was still to be sent for the same part of the ticket. */
  putTicketChange(c: TicketChange) {
    this.put('ticket_changes', { ...c });
    this.touch(c.item_id);
  }
  /** Changes nothing when a newer change has taken this one's place. */
  patchTicketChange(id: string, patch: Partial<TicketChange>) {
    this.update('ticket_changes', 'id', id, patch);
  }
  dropTicketChange(id: string) {
    this.run('DELETE FROM ticket_changes WHERE id = ?', id);
  }

  // readings (MET-50)
  addReading(r: Reading) {
    this.run(
      'INSERT OR REPLACE INTO readings (part, ts, n, cpu_avg, cpu_mid, cpu_max, mem_avg, mem_mid, mem_max) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      r.part, r.ts, r.n, r.cpu_avg, r.cpu_mid, r.cpu_max, r.mem_avg, r.mem_mid, r.mem_max,
    );
  }
  readings(part: string, from: number): Reading[] {
    return this.sql('SELECT * FROM readings WHERE part = ? AND ts >= ? ORDER BY ts').all(part, from) as never;
  }
  /** Whole hours older than two days become one row per part; rows older than 90 days go. */
  foldReadings(now: number) {
    this.run('DELETE FROM readings WHERE ts < ?', now - HOURS_KEPT);
    const until = Math.floor((now - MINUTES_KEPT) / HOUR) * HOUR;
    const old = this.sql('SELECT * FROM readings WHERE n = 1 AND ts < ? ORDER BY part, ts').all(until) as never as Reading[];
    const hours = new Map<string, Reading[]>();
    for (const r of old) {
      const k = `${r.part} ${Math.floor(r.ts / HOUR)}`;
      const list = hours.get(k);
      if (list) list.push(r);
      else hours.set(k, [r]);
    }
    for (const rs of hours.values()) {
      const ts = Math.floor(rs[0].ts / HOUR) * HOUR;
      // an hour with one reading is already one row
      if (rs.length === 1 && rs[0].ts === ts) continue;
      for (const r of rs) this.run('DELETE FROM readings WHERE part = ? AND ts = ?', r.part, r.ts);
      const of = (k: 'cpu_avg' | 'mem_avg') => {
        const v = rs.flatMap((r) => (r[k] == null ? [] : [{ v: r[k], n: 1 }]));
        return v.length ? { avg: v.reduce((n, x) => n + x.v, 0) / v.length, mid: weightedMedian(v), max: Math.max(...v.map((x) => x.v)) } : { avg: null, mid: null, max: null };
      };
      const cpu = of('cpu_avg');
      const mem = of('mem_avg');
      this.addReading({ part: rs[0].part, ts, n: rs.length, cpu_avg: cpu.avg, cpu_mid: cpu.mid, cpu_max: cpu.max, mem_avg: mem.avg, mem_mid: mem.mid, mem_max: mem.max });
    }
  }
}
