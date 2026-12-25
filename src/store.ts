// SQLite state under <home>/run/tcb.db (ENG-13).

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type ItemStatus = 'active' | 'blocked' | 'done' | 'dropped' | 'cancelled';
export const FINAL: ItemStatus[] = ['done', 'dropped', 'cancelled'];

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
  repo: string | null;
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
  kind: 'approval' | 'person' | 'held' | 'talk' | 'proposal' | 'question' | 'complete' | 'wait';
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

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS versions (id INTEGER PRIMARY KEY, created_at INTEGER, source TEXT, json TEXT);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY, key TEXT, source TEXT, source_ref TEXT, title TEXT, name TEXT, status TEXT,
  autonomy TEXT, route TEXT, stage TEXT, step_idx INTEGER DEFAULT 0, gate_idx INTEGER DEFAULT 0, entry INTEGER DEFAULT 0,
  version_id INTEGER, repo TEXT, base_branch TEXT, branch TEXT, workspace TEXT, stage_base TEXT,
  fields TEXT, labels TEXT, carried TEXT DEFAULT '{}', blocked_reason TEXT, standing_orders TEXT DEFAULT '{}',
  ask TEXT, escalate INTEGER DEFAULT 0, held TEXT, commands TEXT DEFAULT '{}', rev INTEGER DEFAULT 1, created_at INTEGER, updated_at INTEGER);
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
`;

const JSON_COLS: Record<string, string[]> = {
  items: ['fields', 'labels', 'carried', 'standing_orders', 'commands'],
  step_runs: ['outputs'],
  decisions: ['choices', 'data'],
  sessions: ['flags'],
};

function decode<T>(table: string, row: Record<string, unknown> | undefined): T | undefined {
  if (!row) return undefined;
  const out: Record<string, unknown> = { ...row };
  for (const c of JSON_COLS[table] ?? []) out[c] = out[c] == null ? (c === 'labels' || c === 'choices' ? [] : {}) : JSON.parse(String(out[c]));
  return out as T;
}

type Param = string | number | null | bigint | Uint8Array;

export class Store {
  db: DatabaseSync;
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    // columns added after a database was made
    const cols = (this.db.prepare('PRAGMA table_info(items)').all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes('commands')) this.db.exec("ALTER TABLE items ADD COLUMN commands TEXT DEFAULT '{}'");
  }
  close() {
    this.db.close();
  }
  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  private all<T>(table: string, sql: string, ...p: Param[]): T[] {
    return (this.db.prepare(sql).all(...p) as Record<string, unknown>[]).map((r) => decode<T>(table, r) as T);
  }
  private one<T>(table: string, sql: string, ...p: Param[]): T | undefined {
    return decode<T>(table, this.db.prepare(sql).get(...p) as Record<string, unknown> | undefined);
  }
  private run(sql: string, ...p: Param[]) {
    return this.db.prepare(sql).run(...p);
  }
  private enc(table: string, k: string, v: unknown): Param {
    if ((JSON_COLS[table] ?? []).includes(k)) return JSON.stringify(v ?? null);
    if (typeof v === 'boolean') return v ? 1 : 0;
    return (v ?? null) as Param;
  }
  private insert(table: string, row: Record<string, unknown>): number {
    const ks = Object.keys(row);
    const r = this.run(
      `INSERT INTO ${table} (${ks.join(',')}) VALUES (${ks.map(() => '?').join(',')})`,
      ...ks.map((k) => this.enc(table, k, row[k])),
    );
    return Number(r.lastInsertRowid);
  }
  private update(table: string, key: string, id: Param, patch: Record<string, unknown>) {
    const ks = Object.keys(patch);
    if (!ks.length) return;
    this.run(`UPDATE ${table} SET ${ks.map((k) => `${k} = ?`).join(', ')} WHERE ${key} = ?`, ...ks.map((k) => this.enc(table, k, patch[k])), id);
  }

  // meta
  meta(k: string): string | undefined {
    return (this.db.prepare('SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined)?.v;
  }
  setMeta(k: string, v: string) {
    this.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v);
  }

  // versions
  addVersion(source: string, json: string, now: number): number {
    const last = this.db.prepare('SELECT id, json FROM versions ORDER BY id DESC LIMIT 1').get() as { id: number; json: string } | undefined;
    if (last && last.json === json) return last.id;
    return this.insert('versions', { created_at: now, source, json });
  }
  version(id: number): { id: number; json: string; source: string } | undefined {
    return this.db.prepare('SELECT * FROM versions WHERE id = ?').get(id) as never;
  }
  latestVersion(): { id: number; json: string; source: string } | undefined {
    return this.db.prepare('SELECT * FROM versions ORDER BY id DESC LIMIT 1').get() as never;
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
  patchItem(id: number, patch: Partial<Item>, now: number) {
    this.update('items', 'id', id, { ...patch, updated_at: now });
    this.run('UPDATE items SET rev = rev + 1 WHERE id = ?', id);
  }

  /** The section an item was last seen in and since when (CLI-9). */
  itemSection(item: number): { section: string; since: number } | undefined {
    return this.db.prepare('SELECT section, since FROM item_sections WHERE item_id = ?').get(item) as never;
  }
  setItemSection(item: number, section: string, since: number) {
    this.run('INSERT INTO item_sections (item_id, section, since) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET section = excluded.section, since = excluded.since', item, section, since);
  }

  // visits and trail
  visits(item: number, stage: string): number {
    return (this.db.prepare('SELECT count FROM visits WHERE item_id = ? AND stage = ?').get(item, stage) as { count: number } | undefined)?.count ?? 0;
  }
  allVisits(item: number): Record<string, number> {
    const rows = this.db.prepare('SELECT stage, count FROM visits WHERE item_id = ?').all(item) as { stage: string; count: number }[];
    return Object.fromEntries(rows.map((r) => [r.stage, r.count]));
  }
  setVisits(item: number, stage: string, count: number) {
    this.run('INSERT INTO visits (item_id, stage, count) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET count = excluded.count', item, stage, count);
  }
  resetVisits(item: number, stages?: string[]) {
    if (!stages) this.run('DELETE FROM visits WHERE item_id = ?', item);
    else for (const s of stages) this.run('DELETE FROM visits WHERE item_id = ? AND stage = ?', item, s);
  }
  addTrail(item: number, stage: string, visit: number, reason: string, now: number): number {
    return this.insert('trail', { item_id: item, ts: now, stage, visit, reason });
  }
  trail(item: number): { id: number; ts: number; stage: string; visit: number; reason: string }[] {
    return this.db.prepare('SELECT id, ts, stage, visit, reason FROM trail WHERE item_id = ? ORDER BY id').all(item) as never;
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
    const rows = this.db.prepare('SELECT stage, choice, cond FROM standing_orders').all() as { stage: string; choice: string; cond: string }[];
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
    return (this.db.prepare('SELECT * FROM events WHERE item_id = ? AND id > ? ORDER BY id').all(item, after) as { id: number; ts: number; type: string; data: string }[]).map(
      (e) => ({ ...e, data: JSON.parse(e.data) }),
    );
  }

  // owner's word
  addOwnerPrompt(session: string, text: string, now: number) {
    this.insert('owner_prompts', { session_id: session, ts: now, text });
  }
  ownerPrompts(session: string, since: number): string[] {
    return (this.db.prepare('SELECT text FROM owner_prompts WHERE session_id = ? AND ts >= ? ORDER BY id').all(session, since) as { text: string }[]).map((r) => r.text);
  }
  addAgentAction(session: string, item: number | null, action: string, now: number) {
    this.insert('agent_actions', { session_id: session, item_id: item, ts: now, action });
  }
  agentActionsSince(session: string, since: number): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM agent_actions WHERE session_id = ? AND ts >= ?').get(session, since) as { n: number }).n;
  }
}
