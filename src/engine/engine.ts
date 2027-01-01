// The engine (ENG-1..ENG-13): items through stages, steps, gates and edges.

import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { isAbsolute, join, relative, resolve } from 'node:path';
import AjvMod from 'ajv/dist/2020.js';
import { KEEP_ARTIFACTS_OF, keepArtifacts, removeArtifacts } from '../artifacts.ts';
import { buildLaunch, busyPatterns, effectiveActor, promptPatterns } from '../adapters.ts';
import { canResume, ownedByWf, trustFolder } from '../claude-trust.ts';
import { numbersOf } from '../facts.ts';
import { saidOf, usageOf } from '../usage.ts';
import { INTERVIEW_STAGE, loadWorkflowFile } from '../config/load.ts';
import { CLOUD_AGENTS, isWhere, whereProblem } from '../config/where.ts';
import { ASK_STAGE, BUILTIN_SCHEMAS, joinAnd, RETRIES, WITH_TICKET } from '../config/v3.ts';
import { findRepo, GhCli, type GitHubApi, mergePullRequest, openPullRequest, type StepEnv, waitForChecks, waitForMaintainers } from '../github.ts';
import type { ActorDef, AgentActor, Diagnostic, Edge, EdgeTarget, GateCond, ScriptActor, StageDef, StepDef, Workflow } from '../config/types.ts';
import { evalExpr } from '../expr.ts';
import { filterEnv, type Sessions } from '../sessions.ts';
import { type Ended, FINAL, type Decision, type Item, type ItemRepo, type SessionRow, type StepRun, type Store } from '../store.ts';
import type { Clock } from '../util/clock.ts';
import { baseRef, checkoutNames, DEFAULT_HOSTS, isCached, repoNames, resolveRepo, syncRepo, type RepoConfig } from '../repos.ts';
import { findBwrap, planSandbox, type Probe, probeSandbox, sandboxArgv } from '../sandbox.ts';
import { branchName, createWorkspace, diff, fillWorkspace, git, headCommit, isGitRepo, mergeBase, NO_HOOKS, noPushEnv, removeWorkspace } from '../workspace.ts';
import { BusyAgents } from './busy.ts';
import { computeName, exprEnv, fillReason, itemView, levelFrom, renderTemplate, resolveRef } from './context.ts';
import { Cloud } from './cloud.ts';
import { fromOutside, ON_A_CARD } from './cloud-text.ts';
import { ending, Outside, type Part as Words } from './outside.ts';
import { Forks, type Rules } from './forks.ts';
import { FactsPoller } from './facts-poller.ts';
import { GitHubWatch } from './github-watch.ts';
import { CHECKS_AGAIN, shownCarried, type Up, UpToDate } from './base.ts';
import { MergedOnGitHub } from './merged.ts';
import { Meter } from './meter.ts';
import { Poller } from './poller.ts';
import type { ReadProcesses, ReadTable } from '../processes.ts';
import { Scheduler } from './scheduler.ts';
import { circle, isWaiting, parseAfter, pendingOf, recognise } from './order.ts';
import { reasonOf, Tickets } from './tickets.ts';
import { claudeAllowRules, HARMLESS, type CommandPolicy } from '../commands.ts';
import { atPrompt, OpError, sectionOf, TALK_QUIET_MS } from './ops.ts';
import { checkAll, mergeAll, notPushed, openAll, type Part, repoStates, type RepoState } from './together.ts';

const Ajv = ((AjvMod as unknown as { default?: unknown }).default ?? AjvMod) as new (o: object) => {
  compile(s: object): ((d: unknown) => boolean) & { errors?: { instancePath: string; message?: string }[] | null };
};

/**
 * When tcb itself runs inside a Claude Code session (CLAUDECODE is set), that session's own variables
 * (session ids, sockets, child markers) must not reach tcb's agents. Kept: the config dir and the
 * provider choices a person sets (CLAUDE_CODE_USE_*).
 */
export function dropParentClaudeEnv(env: Record<string, string>): Record<string, string> {
  if (!env.CLAUDECODE) return env;
  for (const k of Object.keys(env)) if (/^CLAUDE/.test(k) && k !== 'CLAUDE_CONFIG_DIR' && !k.startsWith('CLAUDE_CODE_USE_')) delete env[k];
  return env;
}

export class Aborted extends Error {
  constructor() {
    super('aborted');
  }
}

export interface EngineOpts {
  home: string;
  store: Store;
  clock: Clock;
  sessions: Sessions;
  workflowFile?: string;
  adapterOverride?: Record<string, string>;
  url?: () => string;
  token?: string;
  /** ENG-30: who signs in to GitHub (default: the person's gh) */
  github?: GitHubApi;
  /** where GitHub repositories are cloned from (default https://github.com; tests use local folders) */
  githubUrl?: string;
  /** how long one clone or fetch may take (ENG-28; default 10 minutes) */
  gitTimeoutMs?: number;
  /** MET-49: how processes are read (default: this computer's; tests make them up) */
  readProcesses?: ReadProcesses;
  /** AGT-16: how the commands of a quiet agent are found (default: this computer's processes) */
  readTable?: ReadTable;
}

export interface CreateInput {
  title: string;
  key?: string | null;
  source?: string;
  source_ref?: string | null;
  autonomy?: string;
  labels?: string[];
  fields?: Record<string, unknown>;
  /** REPO-7: one repository, or several (a list, or text with commas between them), the main one first */
  repo?: string | string[];
  base_branch?: string;
  workflow?: string;
  priority?: number;
  /** ENG-32, ENG-43: the items it runs after (`WI-12`), and tickets without an item by their id */
  after?: string[];
  /** WF-34: the tickets of its own source it runs after */
  after_tickets?: string[];
}

/** ENG-57: what the person approves before it is posted to somebody else's project, kept with the approval. */
export interface Post {
  /** the project, the fork the branch is pushed to, and whether everyone can read that */
  repo: string;
  fork: string;
  public: boolean;
  /** the checkout, when the item has several repositories; else '' */
  name: string;
  commit: string;
  title: string;
  body: string;
  /** the person changed the text, now or in an earlier round */
  edited?: boolean;
  /** AGT-19: which of the two an agent in the cloud wrote */
  cloud?: ('title' | 'body')[];
  /** what the agent wrote since, when it is something else */
  proposal?: { title: string; body: string; cloud?: ('title' | 'body')[] };
  rules: Rules;
}

export interface StepResult {
  ok: boolean;
  outcome?: string;
  error?: string;
  /** WF-21: why a step said no, in words */
  why?: string;
  /** ENG-53: the person is asked again before this step, so it has not run */
  again?: boolean;
}

interface SubmitHandler {
  (payload: { outputs?: Record<string, unknown>; outcome?: string }): { ok: boolean; message: string; retry_after_ms?: number };
}

/** Where work stands in the line for a place (ENG-9, ENG-50). */
export interface Turn {
  /** the item, whose number is the order in which items came in */
  item?: number;
  /** its agent was cut off by a restart: it goes on before anything new starts */
  begun?: boolean;
  /** how far along the item is */
  rank?: number;
  priority?: number | null;
  /** work on it has begun, for example when a review sent it back */
  started?: boolean;
  /** short closing work, which may use the reserved places */
  finishing?: boolean;
}

/** Below zero when `a` gets a free place before `b` (ENG-50). */
export function before(a: Turn, b: Turn): number {
  const none = Number.NEGATIVE_INFINITY;
  const [p, q] = [a.priority ?? none, b.priority ?? none];
  return Number(!!b.begun) - Number(!!a.begun) || (b.rank ?? 0) - (a.rank ?? 0) || (p === q ? 0 : q > p ? 1 : -1) || Number(!!b.started) - Number(!!a.started) || (a.item ?? 0) - (b.item ?? 0);
}

/** ENG-50: an item's priority, when it has a number for one. */
export function priorityOf(item: Pick<Item, 'fields'>): number | null {
  const p = item.fields.priority;
  return typeof p === 'number' && Number.isFinite(p) ? p : null;
}

interface Holder {
  /** true while the agent waits for the person (ENG-51) */
  waits?: () => boolean;
  /** since when it waits */
  since: number | null;
  /** its place is free for other work */
  lent: boolean;
}

/** The places for agent sessions: who has one, and who gets the next (ENG-9, ENG-50, ENG-51). */
export class Admission {
  max: number;
  /** extra slots only finishing steps may use, so a short merge never waits behind long builds (ENG-9) */
  reserve: number;
  /** how many waiting agents are left out of the count (ENG-51) */
  lend = 0;
  queue: { go: () => void; turn: Turn }[] = [];
  /** items on their way to asking for a place, for example while their repository is fetched (ENG-50) */
  private coming = new Map<number, Turn>();
  private holders = new Set<Holder>();
  constructor(max: number, reserve = 0) {
    this.max = max;
    this.reserve = reserve;
  }
  /** the agents that count: all with a place, except those that gave it away */
  get running() {
    return [...this.holders].filter((h) => !h.lent).length;
  }
  acquire(signal: AbortSignal, onQueued: () => void, turn: Turn = {}, waits?: () => boolean): Promise<() => void> {
    if (turn.item !== undefined) this.coming.delete(turn.item);
    return new Promise((res, rej) => {
      const onAbort = () => {
        const i = this.queue.indexOf(entry);
        if (i < 0) return;
        this.queue.splice(i, 1);
        rej(new Aborted());
        this.pump();
      };
      const entry = {
        turn,
        go: () => {
          signal.removeEventListener('abort', onAbort);
          const h: Holder = { waits, since: null, lent: false };
          this.holders.add(h);
          res(
            once(() => {
              this.holders.delete(h);
              this.pump();
            }),
          );
        },
      };
      this.queue.push(entry);
      signal.addEventListener('abort', onAbort, { once: true });
      this.pump();
      if (this.queue.includes(entry)) onQueued();
    });
  }
  /** The item will ask for a place soon: what comes after it in line leaves one for it. */
  expect(item: number, turn: Turn) {
    this.coming.set(item, { ...turn, item });
  }
  /** It will not ask now: it is stopped, or does something else first. */
  forget(item: number) {
    if (this.coming.delete(item)) this.pump();
  }
  /** Give free places out in order. One that is kept for an item on its way counts as taken. */
  pump() {
    const line = [...this.queue, ...[...this.coming.values()].map((turn) => ({ turn, go: null }))].sort((a, b) => before(a.turn, b.turn));
    let n = this.running;
    const go: (typeof this.queue)[number][] = [];
    for (const x of line) {
      if (n >= this.max + (x.turn.finishing ? this.reserve : 0)) continue;
      n++;
      if (x.go) go.push(x as (typeof this.queue)[number]);
    }
    for (const x of go) {
      this.queue.splice(this.queue.indexOf(x), 1);
      x.go();
    }
  }
  /** It is in line, or on its way there. */
  waits(item: number): boolean {
    return this.coming.has(item) || this.queue.some((x) => x.turn.item === item);
  }
  /** The agents that wait for the person and do not count (ENG-51). */
  get lent() {
    return [...this.holders].filter((h) => h.lent).length;
  }
  /** How many are ahead of this item in line; null when it does not wait for a place. */
  ahead(item: number): number | null {
    const mine = this.queue.filter((x) => x.turn.item === item).sort((a, b) => before(a.turn, b.turn))[0];
    if (!mine) return null;
    const others = new Set([...this.queue.map((x) => x.turn), ...this.coming.values()].filter((t) => t.item !== item && before(t, mine.turn) < 0).map((t) => t.item));
    return others.size;
  }
  /** ENG-51: an agent that has waited for the person for `after` ms gives its place away, the longest
   * waiting first, and counts again as soon as it no longer waits. */
  review(now: number, after: number) {
    for (const h of this.holders) {
      if (this.lend > 0 && h.waits?.()) h.since ??= now;
      else {
        h.since = null;
        h.lent = false;
      }
    }
    const ready = [...this.holders].filter((h) => h.since !== null && (h.lent || now - h.since >= after)).sort((a, b) => Number(b.lent) - Number(a.lent) || (a.since as number) - (b.since as number));
    ready.forEach((h, i) => {
      h.lent = i < this.lend;
    });
    this.pump();
  }
}

function once(f: () => void): () => void {
  let done = false;
  return () => {
    if (!done) {
      done = true;
      f();
    }
  };
}

/** How long tcb keeps a new session's folder marked trusted while Claude Code starts (SAF-4). */
const TRUST_HOLD_MS = 20000;

export class Engine extends EventEmitter {
  home: string;
  runDir: string;
  store: Store;
  clock: Clock;
  sessions: Sessions;
  workflowFile: string;
  overrides: Record<string, string>;
  url: () => string;
  token: string;
  /** ENG-30 */
  github: GitHubApi;
  githubUrl?: string;
  gitTimeoutMs?: number;
  latest?: { id: number; wf: Workflow };
  invalid: Diagnostic[] | null = null;
  admission: Admission;
  /** ENG-21 */
  poller: Poller;
  /** ENG-45..ENG-47 */
  tickets: Tickets;
  /** ENG-23 */
  scheduler: Scheduler;
  /** MET-49 */
  meter: Meter;
  /** AGT-16 */
  busy: BusyAgents;
  /** ENG-41: what became of the pull requests Towercab opened */
  watch: GitHubWatch;
  /** ENG-56: pull requests merged or closed on GitHub while their items wait */
  merged: MergedOnGitHub;
  upToDate: UpToDate;
  /** REPO-11 */
  forks: Forks;
  cloud: Cloud;
  /** ENG-42: facts the flow's plugins bring in */
  facts: FactsPoller;
  private flows = new Map<number, Workflow>();
  private drivers = new Map<number, { ac: AbortController; p: Promise<void> }>();
  private waiters = new Map<number, (d: Decision) => void>();
  submitters = new Map<string, SubmitHandler>();
  private ajv = new Ajv({ allErrors: true, strict: false });
  stopping = false;
  /** ENG-50: `<item>:<entry>` of the stages whose agent a restart cut off, until that agent has a place again */
  private cutOff = new Set<string>();
  private lending?: NodeJS.Timeout;
  /** ENG-52: the setups that run now, stopped when their item gives up its turn */
  private setups = new Map<number, AbortController>();

  constructor(o: EngineOpts) {
    super();
    this.setMaxListeners(100);
    this.home = resolve(o.home);
    this.runDir = join(this.home, 'run');
    this.store = o.store;
    this.clock = o.clock;
    this.sessions = o.sessions;
    this.workflowFile = o.workflowFile ?? 'workflow.yaml';
    this.overrides = o.adapterOverride ?? {};
    this.url = o.url ?? (() => '');
    this.token = o.token ?? '';
    this.github = o.github ?? new GhCli();
    this.githubUrl = o.githubUrl ?? process.env.TCB_GITHUB_URL;
    this.gitTimeoutMs = o.gitTimeoutMs;
    this.admission = new Admission(4);
    this.poller = new Poller(this);
    this.tickets = new Tickets(this);
    this.scheduler = new Scheduler(this);
    this.meter = new Meter(this, o.readProcesses);
    this.busy = new BusyAgents(this, o.readTable);
    this.watch = new GitHubWatch(this);
    this.merged = new MergedOnGitHub(this);
    this.upToDate = new UpToDate(this);
    this.forks = new Forks(this);
    this.cloud = new Cloud(this);
    this.facts = new FactsPoller(this);
    mkdirSync(this.runDir, { recursive: true });
  }

  get mode(): string {
    return this.overrides['*'] === 'mock' ? 'mock' : 'real';
  }

  now() {
    return this.clock.now();
  }

  // ------------------------------------------------------------ versions (ENG-12)

  reload(): { ok: boolean; version?: number; diagnostics: Diagnostic[] } {
    const r = loadWorkflowFile(this.home, this.workflowFile);
    if (!r.workflow) {
      this.invalid = r.diagnostics;
      this.changed();
      return { ok: false, diagnostics: r.diagnostics };
    }
    const json = JSON.stringify(r.workflow);
    const id = this.store.addVersion(r.source, json, this.now());
    this.flows.set(id, r.workflow);
    this.latest = { id, wf: r.workflow };
    this.invalid = null;
    this.applyLimits();
    this.pruneArtifacts();
    if (this.tickets.running) this.tickets.refresh();
    this.changed();
    return { ok: true, version: id, diagnostics: r.diagnostics };
  }

  /** ENG-9, ENG-51: the limits of the latest flow. */
  applyLimits() {
    const l = this.wf.limits;
    this.admission.max = l.max_running_sessions;
    this.admission.reserve = l.finishing_slots;
    this.admission.lend = l.waiting_agents ?? 2;
    this.admission.pump();
    this.cloud.places.max = l.cloud_agents ?? CLOUD_AGENTS;
    this.cloud.places.pump();
  }

  flow(versionId: number): Workflow {
    let wf = this.flows.get(versionId);
    if (!wf) {
      const v = this.store.version(versionId);
      if (!v) throw new Error(`workflow version ${versionId} is missing`);
      wf = JSON.parse(v.json) as Workflow;
      // ENG-12: a version saved by an older tcb lacks the settings added since
      wf.commands ??= { modes: {}, ask: false };
      wf.security.agent_allowed_commands ??= [];
      wf.security.sandbox ??= { agents: false, write: [], hide: [] };
      this.flows.set(versionId, wf);
    }
    return wf;
  }

  get wf(): Workflow {
    if (!this.latest) throw new Error('no valid workflow is loaded');
    return this.latest.wf;
  }

  /** Global keys always come from the latest valid version (ENG-12). */
  global(): Workflow {
    return this.wf;
  }

  // ------------------------------------------------------------ events

  changed(item?: number) {
    this.emit('changed', item);
  }

  event(item: number | null, type: string, data: Record<string, unknown> = {}) {
    this.store.addEvent(item, type, data, this.now());
    this.emit('event', { item, type, data });
    this.changed(item ?? undefined);
  }

  // ------------------------------------------------------------ items (ENG-1)

  routeFor(wf: Workflow, item: Item, forced?: string): string {
    if (forced) {
      if (!wf.workflows.some((w) => w.id === forced)) throw new Error(`unknown workflow '${forced}'`);
      return forced;
    }
    const env = exprEnv(this.store, wf, item, this.mode);
    for (const w of wf.workflows) if (!w.when || evalExpr(w.when, env)) return w.id;
    throw new Error('no workflow matches and there is no fallback');
  }

  create(input: CreateInput): Item {
    const wf = this.wf;
    const versionId = this.latest?.id as number;
    const sourceId = input.source ?? Object.values(wf.sources).find((s) => s.kind === 'manual')?.id ?? Object.keys(wf.sources)[0];
    const source = wf.sources[sourceId];
    if (!source) throw new Error(`unknown source '${sourceId}'`);
    const ref = input.source_ref ?? input.key ?? null;
    if (ref && this.store.openItemForRef(sourceId, ref)) throw new Error(`an open item for ${sourceId}:${ref} already exists`);
    const labels = [...(source.defaults.labels ?? []), ...(input.labels ?? [])];
    const fields: Record<string, unknown> = { ...(input.fields ?? {}), priority: input.fields?.priority ?? source.defaults.priority };
    // autonomy: explicit, else from a label or field, else the default
    // ENG-29: a blank level is no level
    let autonomy = input.autonomy?.trim() || levelFrom(source, labels, fields);
    // CLI-5: the reason may name the ticket's own fields; a ticket without them gets the fixed sentence
    const refuse = (fallback: string, view: Record<string, unknown>) =>
      new Error(`refused: ${(source.accept_reason !== undefined && fillReason(source.accept_reason, view)) || fallback}`);
    if (!autonomy && source.require_autonomy)
      throw refuse(`${sourceId} items need an autonomy level`, { ...fields, key: input.key ?? null, title: input.title, labels, source: sourceId });
    autonomy ??= wf.autonomy.default;
    // ENG-29: in version 3 an unknown level is held for the person to pick one, never replaced
    if (wf.version !== 3 && !wf.autonomy.levels.includes(autonomy)) throw new Error(`unknown autonomy level '${autonomy}' (levels: ${wf.autonomy.levels.join(', ')})`);
    // WF-46: a wrong word never counts as this computer
    if (fields.where !== undefined && fields.where !== null && !isWhere(fields.where)) throw new Error(`refused: ${whereProblem(fields.where)}`);
    if (fields.where && wf.version !== 3) throw new Error('refused: only a version 3 flow can say where an item works.');
    const run_after = [...parseAfter(this.store, input.after ?? [], Object.keys(wf.sources), { source: sourceId, run_after: [] }), ...[...new Set(input.after_tickets ?? [])].map((t) => ({ ref: t }))];
    const now = this.now();
    const chosen = this.repoList(wf, input.repo ?? source.defaults.repo ?? wf.defaults.repo, input.base_branch ?? source.defaults.base_branch);
    const draft: Item = {
      id: 0,
      key: input.key ?? null,
      source: sourceId,
      source_ref: ref,
      title: input.title,
      name: '',
      status: 'active',
      autonomy,
      route: '',
      stage: '',
      step_idx: 0,
      gate_idx: 0,
      entry: 0,
      version_id: versionId,
      ...chosen,
      branch: null,
      workspace: null,
      stage_base: null,
      fields,
      labels,
      carried: {},
      blocked_reason: null,
      standing_orders: {},
      commands: {},
      ask: null,
      escalate: 0,
      held: null,
      run_after,
      waits: 0,
      rev: 1,
      created_at: now,
      updated_at: now,
    };
    if (source.accept && !evalExpr(source.accept, exprEnv(this.store, wf, draft, this.mode)))
      throw refuse(`does not match ${sourceId}.accept`, itemView(draft));
    const loop = circle(this.store, draft, run_after);
    if (loop) throw new Error(`refused: ${loop}`);
    const waits = pendingOf(this.store, draft).length ? 1 : 0;
    const route = this.routeFor(wf, draft, input.workflow ?? source.workflow);
    const first = wf.workflows.find((w) => w.id === route)?.stages[0] as string;
    const { id: _drop, rev: _rev, ...row } = { ...draft, waits, route, stage: first, name: computeName(wf, draft) };
    const item = this.store.insertItem(row);
    if (waits) {
      // ENG-32: nothing is made for it before what it runs after is finished
      this.event(item.id, 'created', { route, source: sourceId });
      this.event(item.id, 'waits', { for: pendingOf(this.store, item).map((p) => p.label) });
      return this.mustItem(item.id);
    }
    // workspace: at once for a local folder; before the first stage for a remote repository (REPO-3).
    // A folder that isn't a repository is left to the driver, which blocks the item with the reason (REPO-1).
    if (!wf.interview || !Object.keys(this.missingNeeds(item)).length) {
      const r = item.repo && wf.defaults.workspace === 'worktree' ? resolveRepo(item.repo, this.repoConfig(), this.home, this.runDir) : null;
      if (wf.version !== 3 && !item.repos.length && r?.kind === 'local' && isGitRepo(r.path) && !wf.repos[item.repo as string]?.setup) {
        const ws = createWorkspace({
          kind: 'worktree',
          repo: r.path,
          baseBranch: item.base_branch,
          branch: branchName(source.branch, item.id, item.title, item.key),
          dir: join(this.runDir, 'ws', `WI-${item.id}`),
        });
        this.store.patchItem(item.id, { workspace: ws.dir, branch: ws.branch, repo: r.path }, this.now());
      } else if (!r && !item.repo) {
        const dir = join(this.runDir, 'ws', `WI-${item.id}`);
        mkdirSync(dir, { recursive: true });
        this.store.patchItem(item.id, { workspace: dir }, this.now());
      }
    }
    this.event(item.id, 'created', { route, source: sourceId });
    this.begin(item.id, 'created');
    return this.mustItem(item.id);
  }

  /** The item's first stage, or the interview before it, and from there its driver. */
  begin(id: number, reason: string) {
    const item = this.mustItem(id);
    // ENG-16: a ticket missing what its route needs is interviewed first; ENG-18: so is one whose
    // command mode the person picks
    const missing = this.flow(item.version_id).interview ? Object.keys(this.interviewMissing(item)) : [];
    if (missing.length) this.event(id, 'interview', { missing });
    this.enterStage(item, missing.length ? INTERVIEW_STAGE : this.line(item)[0], reason);
    if (item.waits) this.store.patchItem(id, { waits: 0 }, this.now());
    this.emit('item-created', id);
    this.startDriver(id);
  }

  /** ENG-32: start every waiting item whose order is through. */
  releaseWaiting() {
    for (const { id } of this.store.waitingItems()) {
      const it = this.mustItem(id);
      if (!isWaiting(it) || pendingOf(this.store, it).length) continue;
      try {
        this.event(id, 'released', {});
        this.begin(id, 'what it waited for is finished');
      } catch (e) {
        // its own problem, never that of the item that just finished
        this.store.patchItem(id, { waits: 0 }, this.now());
        this.block(id, `internal error: ${(e as Error).message}`);
      }
    }
  }

  /** REPO-7: an item's repository and base branch from what a task names, and the list of them when it
   * names several. A folder whose own name has a comma is one repository. */
  repoList(wf: Workflow, value: string | string[] | undefined | null, base?: string): Pick<Item, 'repo' | 'base_branch' | 'repos'> {
    const names = typeof value === 'string' && value && isGitRepo(resolve(this.home, value)) ? [value] : repoNames(value);
    // WF-27: version 3 asks GitHub for the main branch before work starts
    const baseOf = (r: string) => wf.repos[r]?.base_branch ?? (wf.version === 3 ? '' : wf.defaults.base_branch);
    const main = names[0] ?? (typeof value === 'string' ? value : null);
    const repos = names.length > 1 ? names.map((r, i) => ({ named: r, repo: r, base_branch: (i === 0 ? base : undefined) ?? baseOf(r), name: '', workspace: null, stage_base: null, ready: false })) : [];
    return { repo: main, base_branch: base ?? baseOf(main ?? ''), repos };
  }

  /** REPO-8: the item as its scripts, diffs and GitHub steps see it inside one of its repositories. */
  inRepo(item: Item, r: ItemRepo): Item {
    return { ...item, repo: r.repo, base_branch: r.base_branch, workspace: r.workspace, stage_base: r.stage_base };
  }

  /** ENG-16: what the item's route needs that the item has no value for, field → what it is. */
  missingNeeds(item: Item): Record<string, string> {
    const wf = this.flow(item.version_id);
    const out: Record<string, string> = {};
    for (const sid of wf.workflows.find((w) => w.id === item.route)?.stages ?? [])
      for (const [k, what] of Object.entries(wf.stages[sid]?.needs ?? {})) {
        const v = k === 'repo' ? item.repo : k === 'base_branch' ? item.base_branch : item.fields[k];
        if (!(k in out) && (v === undefined || v === null || (typeof v === 'string' && !v.trim()))) out[k] = what;
      }
    return out;
  }

  /** ENG-16, ENG-18: what the interview still has to fill, field → what it is. */
  interviewMissing(item: Item): Record<string, string> {
    const out = this.missingNeeds(item);
    if (this.asksCommands(item)) {
      const modes = this.flow(item.version_id).commands.modes;
      out.commands = `how freely agents may run commands on this item, one of: ${Object.entries(modes)
        .map(([id, m]) => `${id} (${m.description})`)
        .join('; ')}`;
    }
    return out;
  }

  /** ENG-18: the interview asks for the command mode until the item has one. */
  asksCommands(item: Item): boolean {
    const c = this.flow(item.version_id).commands;
    return c.ask && !(item.commands.mode && c.modes[item.commands.mode]);
  }

  /** ENG-18: the item's command mode: the one picked in the interview, else the flow's default. */
  commandMode(item: Item): string | null {
    const c = this.flow(item.version_id).commands;
    const m = item.commands.mode;
    return m && c.modes[m] ? m : (c.default ?? null);
  }

  /** ENG-18: false when the flow lists no command modes; then Claude Code's own prompts stay for
   * every command that is not harmless. */
  hasCommandModes(item: Item): boolean {
    return Object.keys(this.flow(item.version_id).commands.modes).length > 0;
  }

  /** ENG-18: Claude Code allow rules for a session of this item, from its command policy. */
  allowRules(item: Item | null, readOnly: boolean, actor?: string | null): string[] {
    return item ? claudeAllowRules(this.commandPolicy(item, readOnly, actor)) : [];
  }

  /** ENG-18, ENG-20: which commands a session of this item may run without the person. A read-only
   * session never gets a mode's '*': it keeps the harmless commands and what the person allowed. */
  commandPolicy(item: Item, readOnly: boolean, actor?: string | null): CommandPolicy {
    const c = this.flow(item.version_id).commands;
    const mode = this.commandMode(item);
    const allow = mode ? c.modes[mode].allow : [];
    // WF-22: an agent's own allowed_commands count for its sessions only
    const own = actor ? this.flow(item.version_id).actors[actor] : undefined;
    const extra = [...this.flow(item.version_id).security.agent_allowed_commands, ...(own?.kind === 'agent' ? (own.allowed_commands ?? []) : [])];
    return { allow: readOnly && allow === '*' ? [] : allow, harmless: [...HARMLESS, ...extra], granted: item.commands.allowed ?? [] };
  }

  /** ENG-16: every need on the item's route, field → what it is, with the stages that need it. */
  routeNeeds(item: Item): { stage: string; title: string; needs: Record<string, string> }[] {
    const wf = this.flow(item.version_id);
    return (wf.workflows.find((w) => w.id === item.route)?.stages ?? []).map((sid) => ({ stage: sid, title: wf.stages[sid]?.title ?? sid, needs: wf.stages[sid]?.needs ?? {} }));
  }

  /** ENG-16: the person fills in what the interview asks for, from the page or `tcb interview`. */
  answerInterview(item: Item, fields: Record<string, unknown>): { ok: boolean; message: string } {
    const run = this.store.activeStepRuns(item.id).find((r) => r.stage === INTERVIEW_STAGE && r.status === 'running');
    const handler = run?.session_id ? this.submitters.get(run.session_id) : undefined;
    if (item.stage !== INTERVIEW_STAGE || !handler) return { ok: false, message: `WI-${item.id} is not waiting for interview answers` };
    const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => typeof v !== 'string' || v.trim()).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
    const r = handler({ outputs: { fields: clean } }) as { ok: boolean; message?: string };
    return { ok: r.ok, message: r.message ?? '' };
  }

  /** ENG-16: set the interview's answers on the item. */
  private applyInterview(item: Item): Item {
    const run = this.store.lastStepRun(item.id, 'interview', INTERVIEW_STAGE);
    const answers = (run?.outputs.fields ?? {}) as Record<string, unknown>;
    const wanted = new Set(this.routeNeeds(item).flatMap((s) => Object.keys(s.needs)));
    const fields = { ...item.fields };
    const patch: Partial<Item> = {};
    for (const [k, v] of Object.entries(answers)) {
      if (!wanted.has(k) || v === undefined || v === null) continue;
      if (k === 'repo') {
        const base = typeof answers.base_branch === 'string' ? answers.base_branch.trim() : '';
        const { base_branch, ...chosen } = this.repoList(this.flow(item.version_id), v as string | string[], base || undefined);
        Object.assign(patch, chosen, chosen.repos.length ? { base_branch } : {});
      }
      else if (k === 'base_branch') patch.base_branch = String(v);
      else fields[k] = v;
    }
    const repoDef = patch.repo && !patch.repos?.length ? this.flow(item.version_id).repos[patch.repo] : undefined;
    if (repoDef?.base_branch && !('base_branch' in answers)) patch.base_branch = repoDef.base_branch;
    // ENG-18: the command mode the person picked
    const mode = typeof answers.commands === 'string' ? answers.commands.trim() : '';
    if (this.asksCommands(item) && this.flow(item.version_id).commands.modes[mode]) {
      patch.commands = { ...item.commands, mode };
      wanted.add('commands');
    }
    this.store.patchItem(item.id, { ...patch, fields }, this.now());
    this.event(item.id, 'interviewed', { fields: Object.keys(answers).filter((k) => wanted.has(k)), ...(patch.commands ? { commands: mode } : {}) });
    return this.mustItem(item.id);
  }

  /** REPO-3, ENG-7: make the item's workspace, cloning or fetching a remote repository first. */
  /** ENG-28: a call to GitHub tried again three times with growing pauses before it counts as failed. */
  async retried<T>(call: () => Promise<T>, signal: AbortSignal): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await call();
      } catch (e) {
        if (signal.aborted) throw new Aborted();
        if (i >= RETRIES) throw e;
        await this.clock.sleep(this.clock.ms('PT10S') * 2 ** i, signal);
      }
    }
  }

  /** REPO-1, REPO-2: the flow's repositories and hosts, with GitHub cloned from githubUrl when set. */
  repoConfig(): RepoConfig {
    const g = this.global();
    return { repos: g.repos, hosts: this.githubUrl ? { ...DEFAULT_HOSTS, github: { ...DEFAULT_HOSTS.github, url: this.githubUrl }, ...g.hosts } : g.hosts };
  }

  /** WF-27: a version 3 item's repository by name: `github:<owner>/<name>`, or a bare name looked up
   * among the repositories the GitHub sign-in reaches, with its main branch from GitHub. Two matches
   * ask the person; none blocks the item and says so. A local folder is used as it is. */
  private async lookupRepo(item: Item, signal: AbortSignal): Promise<Item | null | 'again'> {
    for (const i of item.repos.length ? item.repos.keys() : [0]) {
      const cur = this.mustItem(item.id);
      const at = cur.repos[i] ?? { repo: cur.repo as string, base_branch: cur.base_branch };
      const found = await this.lookupOne(cur, i, at.repo, at.base_branch, signal);
      if (!found || found === 'again') return found;
    }
    return this.mustItem(item.id);
  }

  /** The item's `i`th repository gets the name and base branch found for it. */
  private setRepo(id: number, i: number, repo: string, base_branch: string) {
    const repos = this.mustItem(id).repos.map((r, j) => (j === i ? { ...r, repo, base_branch } : r));
    this.store.patchItem(id, { ...(i === 0 ? { repo, base_branch } : {}), ...(repos.length ? { repos } : {}) }, this.now());
  }

  private async lookupOne(item: Item, i: number, repo: string, base: string, signal: AbortSignal): Promise<Item | null | 'again'> {
    if (isAbsolute(repo) || repo.startsWith('.')) {
      if (!base) this.setRepo(item.id, i, repo, 'main');
      return this.mustItem(item.id);
    }
    if (repo.startsWith('github:') && base) return item;
    let found: Awaited<ReturnType<typeof findRepo>> | undefined;
    let problem = '';
    // WF-27: the item's history says what Towercab is doing, and each failed try, from the first one
    this.event(item.id, 'repo_lookup', { name: repo });
    for (let i = 0; i <= RETRIES && !found; i++) {
      try {
        found = await findRepo(this.github, repo, signal);
      } catch (e) {
        if (signal.aborted) throw new Aborted();
        problem = (e as Error).message;
        this.admission.forget(item.id);
        const pause = i < RETRIES ? this.clock.ms('PT10S') * 2 ** i : 0;
        this.event(item.id, 'repo_lookup_failed', { name: repo, error: problem, try: i + 1, tries: RETRIES + 1 });
        if (pause) await this.clock.sleep(pause, signal);
      }
    }
    if (!found) {
      this.block(item.id, `Towercab could not ask GitHub about the repository '${repo}': ${problem}. Check your GitHub sign-in, then resume.`);
      return null;
    }
    if (found.kind === 'none') {
      this.event(item.id, 'repo_not_found', { name: repo });
      // a flow that asks for the repository asks again, saying why
      const wf = this.flow(item.version_id);
      const cleared: Item = { ...item, repo: null };
      const all = item.repos.map((r) => r.named).join(', ');
      if (wf.interview && 'repo' in this.missingNeeds(cleared)) {
        this.store.patchItem(item.id, { repo: null, base_branch: '', repos: [], carried: { ...item.carried, repo_not_found: repo, ...(all ? { repos_named: all } : {}) } }, this.now());
        this.event(item.id, 'interview', { missing: Object.keys(this.interviewMissing(this.mustItem(item.id))) });
        this.enterStage(this.mustItem(item.id), INTERVIEW_STAGE, `no repository called '${repo}'`);
        return 'again';
      }
      this.block(
        item.id,
        `No repository called '${repo}' is among those your GitHub sign-in can reach. Give the item ${all ? 'all its repositories, with commas between them' : 'its repository'} (github:<owner>/<name>) with \`tcb op WI-${item.id} set_repo <repository> --reason "<why>"\`, or ask its coordinator to; Towercab then carries on.`,
      );
      return null;
    }
    if (found.kind === 'many') {
      const d = this.openDecision(item, 'person', i ? `repo:${repo}` : 'repo', `More than one repository is called '${repo}'. Which one is this item for?`, found.options);
      const closed = await this.waitDecision(d, signal);
      this.setRepo(item.id, i, closed.choice as string, '');
      return this.lookupOne(this.mustItem(item.id), i, closed.choice as string, '', signal);
    }
    if (item.carried.repo_not_found !== undefined) {
      const carried = { ...item.carried };
      delete carried.repo_not_found;
      delete carried.repos_named;
      this.store.patchItem(item.id, { carried }, this.now());
    }
    this.setRepo(item.id, i, `github:${found.repo}`, base || found.base);
    if (`github:${found.repo}` !== repo) this.event(item.id, 'repo_found', { name: repo, repo: `github:${found.repo}`, base: found.base });
    return this.mustItem(item.id);
  }

  private async ensureWorkspace(item: Item, signal: AbortSignal): Promise<boolean | 'again'> {
    const wf = this.flow(item.version_id);
    const dir = join(this.runDir, 'ws', `WI-${item.id}`);
    // WF-27: a task whose flow needs a repository, and has none, is asked for one; it never works in
    // a plain folder instead
    if (wf.version === 3 && !item.repo && wf.interview && 'repo' in this.missingNeeds(item)) {
      this.event(item.id, 'interview', { missing: Object.keys(this.interviewMissing(item)) });
      this.enterStage(item, INTERVIEW_STAGE, 'the item has no repository');
      return 'again';
    }
    if (wf.defaults.workspace !== 'worktree' || !item.repo) {
      mkdirSync(dir, { recursive: true });
      this.store.patchItem(item.id, { workspace: dir }, this.now());
      return true;
    }
    if (wf.version === 3) {
      const found = await this.lookupRepo(item, signal);
      if (!found || found === 'again') return found ?? false;
      if (!(await this.forks.ensure(found, signal))) return false;
      item = this.mustItem(item.id);
    }
    if (item.repos.length) return this.ensureCheckouts(item, signal);
    // SAF-10: the project's files and its setup come with the first agent that works here
    const bare = this.cloud.has(item);
    try {
      const { repo, base } = await this.fetchRepo(item, item.repo as string, item.base_branch, signal);
      const cur = this.mustItem(item.id);
      if (cur.status !== 'active') return false;
      const source = this.global().sources[item.source];
      const ws = createWorkspace({ kind: 'worktree', repo, baseBranch: base, branch: branchName(source?.branch ?? 'tcb/{id}-{slug}', item.id, item.title, item.key), dir, bare });
      this.store.patchItem(item.id, { workspace: ws.dir, branch: ws.branch, repo, stage_base: headCommit(ws.dir), bare: bare ? 1 : 0 }, this.now());
    } catch (e) {
      // a clone or fetch stopped by shutdown, cancel or upgrade is not a failure: it starts again
      if (signal.aborted || e instanceof Aborted) throw new Aborted();
      this.block(item.id, `could not get repository ${item.repo}: ${(e as Error).message}`);
      return false;
    }
    const failed = bare ? null : await this.setUp(item.id, item.repo as string);
    if (failed) this.block(item.id, failed);
    return !failed;
  }

  /** REPO-6: the repository's setup (dependencies) runs once in the new workspace, with network. Gives why it failed.
   * `name`: the repository as the item named it. */
  private async setUp(id: number, name: string): Promise<string | null> {
    const setup = this.global().repos[name]?.setup;
    if (!setup?.length) return null;
    this.event(id, 'setup', { command: setup.join(' ') });
    const ac = new AbortController();
    this.setups.set(id, ac);
    const r = await this.runCommand(this.mustItem(id), 'script', 'setup', setup, this.baseEnv(this.mustItem(id), '', false), this.clock.ms('PT20M'), ac.signal).finally(() => this.setups.delete(id));
    return r.code === 0 ? null : `setup \`${setup.join(' ')}\` failed${r.timedOut ? ' (timed out after 20 minutes)' : ` (exit ${r.code})`}: ${lastLines(r.tail)}`;
  }

  /** SAF-10: an agent of this item works here after all, so the project's files and its setup come now. */
  private async fill(item: Item) {
    if (!item.bare) return;
    fillWorkspace(item.workspace as string);
    const cfg = this.repoConfig();
    // the item keeps the clone's folder; the setup is under the name the flow gives that repository
    const name = Object.keys(this.global().repos).find((k) => {
      const r = resolveRepo(k, cfg, this.home, this.runDir);
      return (r.kind === 'local' ? r.path : r.cache) === item.repo;
    });
    const failed = name ? await this.setUp(item.id, name) : null;
    if (failed) throw new Error(failed);
    this.store.patchItem(item.id, { bare: 0 }, this.now());
  }

  /** REPO-1, REPO-3: the folder of a repository, cloned or fetched first when it is remote, and the ref
   * its worktree starts from. */
  private async fetchRepo(item: Item, name: string, base_branch: string, signal: AbortSignal): Promise<{ repo: string; base: string }> {
    const r = resolveRepo(name, this.repoConfig(), this.home, this.runDir);
    if (r.kind === 'local') {
      if (!isGitRepo(r.path)) throw new Error(this.global().repos[name] ? `${r.path} is not a git repository` : `'${name}' is not one of the flow's repos, and ${r.path} is not a git repository`);
      return { repo: r.path, base: base_branch };
    }
    this.event(item.id, 'repo_sync', { repo: `${r.host.id}:${r.name}` });
    const sync = () =>
      syncRepo(r, { signal, timeoutMs: this.gitTimeoutMs }).catch((e: unknown) => {
        // ENG-50: a host that does not answer holds no place for this item while it tries again
        this.admission.forget(item.id);
        throw e;
      });
    const how = this.flow(item.version_id).version === 3 ? await this.retried(sync, signal) : await sync();
    this.event(item.id, how === 'cloned' ? 'repo_cloned' : 'repo_fetched', { repo: `${r.host.id}:${r.name}` });
    const fork = r.host.id === 'github' ? this.forks.of(this.mustItem(item.id), r.name) : undefined;
    if (fork) {
      await this.forks.connect(fork, r.cache, base_branch, signal);
      const rules = await this.forks.rules(fork.original, r.cache, base_branch, signal);
      this.store.patchItem(item.id, { forks: { ...this.mustItem(item.id).forks, [r.name]: { ...fork, rules } } }, this.now());
    }
    return { repo: r.cache, base: `origin/${base_branch}` };
  }

  /** REPO-8: a plain folder with a checkout of each repository inside, all on the item's branch. Every
   * repository is there before the first checkout is made, so a failed clone leaves nothing behind. */
  private async ensureCheckouts(item: Item, signal: AbortSignal): Promise<boolean | 'again'> {
    const folderOf = (r: ItemRepo) => {
      const x = resolveRepo(r.repo, this.repoConfig(), this.home, this.runDir);
      return x.kind === 'local' ? x.path : x.cache;
    };
    let now = '';
    try {
      // two names for one repository are one checkout
      const seen = new Set<string>();
      const repos = item.repos.filter((r) => {
        now = r.repo;
        const k = folderOf(r);
        return !seen.has(k) && !!seen.add(k);
      });
      if (repos.length === 1) {
        this.store.patchItem(item.id, { repos: [] }, this.now());
        return 'again';
      }
      const names = checkoutNames(repos.map((r) => r.repo));
      const fetched = new Map<ItemRepo, { repo: string; base: string }>();
      for (const r of repos) {
        now = r.repo;
        if (!r.workspace) fetched.set(r, await this.fetchRepo(item, r.repo, r.base_branch, signal));
      }
      const cur = this.mustItem(item.id);
      if (cur.status !== 'active') return false;
      const dir = cur.workspace ?? join(this.runDir, 'ws', `WI-${item.id}`);
      const branch = cur.branch ?? branchName(this.global().sources[item.source]?.branch ?? 'tcb/{id}-{slug}', item.id, item.title, item.key);
      mkdirSync(dir, { recursive: true });
      const list: ItemRepo[] = [];
      try {
        for (const [i, r] of repos.entries()) {
          now = r.repo;
          const f = fetched.get(r);
          const name = r.name || names[i];
          if (!f) list.push(r);
          else {
            const ws = createWorkspace({ kind: 'worktree', repo: f.repo, baseBranch: f.base, branch, dir: join(dir, name) });
            list.push({ ...r, repo: f.repo, name, workspace: ws.dir, stage_base: headCommit(ws.dir), ready: false });
          }
        }
      } catch (e) {
        for (const r of list) if (!repos.includes(r)) removeWorkspace(r.repo, r.workspace as string);
        throw e;
      }
      this.store.patchItem(item.id, { workspace: dir, branch, repo: list[0].repo, base_branch: list[0].base_branch, repos: list, stage_base: null }, this.now());
    } catch (e) {
      if (signal.aborted || e instanceof Aborted) throw new Aborted();
      this.block(item.id, `could not get repository ${now}: ${(e as Error).message}`);
      return false;
    }
    // REPO-6: each repository's own setup, in its checkout; one that failed runs again on resume
    for (const [i, r] of this.mustItem(item.id).repos.entries()) {
      if (r.ready) continue;
      const setup = this.global().repos[r.named]?.setup;
      if (setup?.length) {
        const it = this.inRepo(this.mustItem(item.id), r);
        this.event(item.id, 'setup', { command: setup.join(' '), repo: r.name });
        const x = await this.runCommand(it, 'script', `setup-${r.name}`, setup, this.baseEnv(it, '', false), this.clock.ms('PT20M'), signal);
        if (x.code !== 0) {
          this.block(item.id, `setup \`${setup.join(' ')}\` in ${r.name} failed${x.timedOut ? ' (timed out after 20 minutes)' : ` (exit ${x.code})`}: ${lastLines(x.tail)}`);
          return false;
        }
      }
      this.store.patchItem(item.id, { repos: this.mustItem(item.id).repos.map((y, j) => (j === i ? { ...y, ready: true } : y)) }, this.now());
    }
    return true;
  }

  /** REPO-8: a checkout of an item with several repositories is still to be made or set up. */
  private lacksCheckouts(item: Item): boolean {
    return item.repos.some((r) => !r.ready) && this.flow(item.version_id).defaults.workspace === 'worktree';
  }

  mustItem(id: number): Item {
    const i = this.store.item(id);
    if (!i) throw new Error(`no item WI-${id}`);
    return i;
  }

  stageDef(item: Item): StageDef {
    const s = this.flow(item.version_id).stages[item.stage];
    if (!s) throw new Error(`stage '${item.stage}' is not in the item's workflow`);
    return s;
  }

  line(item: Item): string[] {
    return this.flow(item.version_id).workflows.find((w) => w.id === item.route)?.stages ?? [];
  }

  // ------------------------------------------------------------ stage entry and edges (WF-12)

  enterStage(item: Item, stage: string, reason: string, resetVisits?: boolean | string[]): 'entered' | 'final' | 'blocked' {
    const wf = this.flow(item.version_id);
    if (resetVisits === true) this.store.resetVisits(item.id, [stage]);
    else if (Array.isArray(resetVisits)) this.store.resetVisits(item.id, resetVisits);
    const def = wf.stages[stage];
    if (resetVisits) {
      const free = { ...this.upToDate.notes(this.mustItem(item.id)).free };
      for (const s of resetVisits === true ? [stage] : resetVisits) delete free[s];
      if (this.upToDate.notes(item).free) this.upToDate.note(item.id, { free });
    }
    const count = this.store.visits(item.id, stage) + 1;
    // ENG-54: a run that a conflict or a moved base caused is not one of the tries
    const free = this.upToDate.notes(this.mustItem(item.id)).free?.[stage] ?? 0;
    if (def.max_visits !== 'unbounded' && count - free > def.max_visits) {
      // WF-27: the form asked often enough; the task waits with a way to give it its repository
      if (wf.version === 3 && stage === INTERVIEW_STAGE) {
        const missing = Object.keys(this.interviewMissing(item));
        const notFound = typeof item.carried.repo_not_found === 'string' ? ` ('${item.carried.repo_not_found}' matched none)` : '';
        this.block(
          item.id,
          missing.includes('repo')
            ? `The form was asked ${def.max_visits} times and the item still has no repository Towercab can find${notFound}. Give it one with \`tcb op WI-${item.id} set_repo <repository> --reason "<why>"\`, or ask its coordinator to; Towercab then carries on.`
            : `The form was asked ${def.max_visits} times and the item still lacks ${missing.join(', ')}. Fill it in with \`tcb interview WI-${item.id} <field>=<value>\` after resuming.`,
        );
        return 'blocked';
      }
      // ENG-29: version 3 asks the person instead: try again, skip this step, or drop
      if (wf.version === 3) {
        this.store.addTrail(item.id, stage, count - 1, `max_tries ${def.max_visits} reached`, this.now());
        return this.askPerson(item, stage, `"${def.title}" has run ${def.max_visits} times${free ? ', not counting the runs after a conflict or a moved base' : ''}, the most this flow allows (max_tries).`);
      }
      if (def.on_exhausted && !reason.startsWith('exhausted')) {
        this.store.addTrail(item.id, stage, count - 1, `visit cap ${def.max_visits} reached`, this.now());
        return this.follow(item, def.on_exhausted, `exhausted ${stage}`);
      }
      this.block(item.id, `visit cap ${def.max_visits} reached for stage ${stage}`);
      return 'blocked';
    }
    this.store.tx(() => {
      // WF-40: work starts with the first stage of its own; Towercab's (the interview) is no work on the ticket
      const starts = !stage.startsWith('@') && this.store.trail(item.id).every((t) => t.stage.startsWith('@') || (FINAL as string[]).includes(t.stage));
      this.store.setVisits(item.id, stage, count);
      const entry = this.store.addTrail(item.id, stage, count, reason, this.now());
      this.store.patchItem(item.id, { stage, entry, step_idx: 0, gate_idx: 0, ...this.stageBase(this.mustItem(item.id)) }, this.now());
      if (starts) this.tickets.note(item.id, 'started', 'Work on it started.');
      this.event(item.id, 'stage', { stage, visit: count, reason });
    });
    this.cloud.moved(this.mustItem(item.id));
    return 'entered';
  }

  /** ENG-8: the commit each checkout is at now, what "this attempt" is compared with. */
  private stageBase(item: Item): Partial<Item> {
    if (!item.repos.length) return { stage_base: item.workspace ? headCommit(item.workspace) : null };
    return { stage_base: null, repos: item.repos.map((r) => ({ ...r, stage_base: r.workspace ? headCommit(r.workspace) : null })) };
  }

  /** Follow an edge from the current stage. */
  follow(item: Item, edge: Edge, reason: string): 'entered' | 'final' | 'blocked' {
    let target: EdgeTarget | undefined;
    if ('branches' in edge) {
      const env = exprEnv(this.store, this.flow(item.version_id), item, this.mode);
      target = edge.branches.find((b) => !b.if || evalExpr(b.if, env));
      if (!target) {
        this.block(item.id, `no branch matched for ${reason}`);
        return 'blocked';
      }
    } else target = edge;
    if (Object.keys(target.carry).length) {
      const carried = { ...item.carried };
      for (const [k, ref] of Object.entries(target.carry)) carried[k] = resolveRef(this.store, item, ref.split('.'));
      this.store.patchItem(item.id, { carried }, this.now());
      item = this.mustItem(item.id);
    }
    return this.goTo(item, target.to, reason, target.reset_visits);
  }

  goTo(item: Item, to: string, reason: string, resetVisits?: boolean | string[]): 'entered' | 'final' | 'blocked' {
    if (to === 'done' || to === 'dropped') {
      this.finish(item.id, to, reason);
      return 'final';
    }
    if (to === 'blocked') {
      this.block(item.id, reason);
      return 'blocked';
    }
    if (to === '@start') {
      const wf = this.flow(item.version_id);
      const route = this.routeFor(wf, item, this.wf.sources[item.source]?.workflow);
      this.store.patchItem(item.id, { route }, this.now());
      const first = wf.workflows.find((w) => w.id === route)?.stages[0] as string;
      return this.enterStage(this.mustItem(item.id), first, `${reason} → @start (${route})`, resetVisits);
    }
    return this.enterStage(item, to, reason, resetVisits);
  }

  /** Outcome of a stage → next stage (WF-12). */
  transition(item: Item, outcome: string, conflict?: string): 'entered' | 'final' | 'blocked' {
    if (item.stage === INTERVIEW_STAGE && outcome === 'pass') {
      const it = this.applyInterview(item);
      const missing = Object.keys(this.interviewMissing(it));
      const first = this.line(it)[0];
      if (!missing.length) return this.enterStage(it, first, 'interview: done');
      const cap = this.flow(it.version_id).interview?.max_visits ?? 3;
      if (this.store.visits(it.id, INTERVIEW_STAGE) >= cap) {
        this.block(it.id, `the interview could not fill ${missing.join(', ')}`);
        return 'blocked';
      }
      return this.enterStage(it, INTERVIEW_STAGE, `interview: still missing ${missing.join(', ')}`);
    }
    if (this.flow(item.version_id).version === 3) return this.transitionV3(item, outcome, conflict);
    const def = this.stageDef(item);
    const reason = `${item.stage}: ${outcome}`;
    const edge = def.on[outcome];
    if (edge) return this.follow(item, edge, reason);
    if (outcome === 'pass') {
      const line = this.line(item);
      const i = line.indexOf(item.stage);
      const next = i >= 0 ? line[i + 1] : undefined;
      return next ? this.enterStage(item, next, reason) : this.goTo(item, 'done', reason);
    }
    if (outcome === 'error') {
      this.block(item.id, `${item.stage} failed: ${this.lastError(item) ?? 'a step failed'}`);
      return 'blocked';
    }
    if (def.on.default) return this.follow(item, def.on.default, reason);
    this.block(item.id, `unhandled outcome '${outcome}' in stage ${item.stage}`);
    return 'blocked';
  }

  /** WF-21, ENG-28, ENG-29: version 3: a "pass" goes on to the next step; a "no" goes back to
   * on_fail with feedback in words, or asks the person; a technical problem retries did not fix asks
   * the person. `conflict` is the reason of one found before the step ran (ENG-53). */
  private transitionV3(item: Item, outcome: string, conflict?: string): 'entered' | 'final' | 'blocked' {
    const def = this.stageDef(item);
    const line = this.line(item);
    const next = (after: string) => {
      const i = line.indexOf(after);
      return i >= 0 ? line[i + 1] : undefined;
    };
    if (item.stage === ASK_STAGE) {
      const stuck = item.carried.stuck as { stage?: string } | undefined;
      const at = stuck?.stage && this.flow(item.version_id).stages[stuck.stage] ? stuck.stage : line[0];
      const carried = { ...item.carried };
      delete carried.stuck;
      this.store.patchItem(item.id, { carried }, this.now());
      const it = this.mustItem(item.id);
      if (outcome === 'drop') return this.goTo(it, 'dropped', 'you dropped it');
      if (outcome === 'skip') {
        // ENG-30: skipping the checks is the person's decision for the commit pushed now, and that
        // commit only; its merge still asks them first
        const skipped = this.flow(item.version_id).stages[at]?.steps[0]?.github?.action === 'wait_for_checks' ? this.pushedNow(it) : null;
        if (skipped) this.store.patchItem(item.id, { carried: { ...it.carried, checks_skipped: skipped } }, this.now());
        this.event(item.id, 'skipped', { stage: at, ...(skipped ? { commit: skipped } : {}) });
        const n = next(at);
        const cur = this.mustItem(item.id);
        return n ? this.enterStage(cur, n, `you skipped ${at}`) : this.goTo(cur, 'done', `you skipped ${at}`);
      }
      // try again: the step, and the steps after it, get their full number of tries back
      return this.enterStage(it, at, `you asked to try ${at} again`, [at, ...line.slice(line.indexOf(at) + 1)]);
    }
    if (outcome === 'pass') {
      const n = next(item.stage);
      return n ? this.enterStage(item, n, `${item.stage}: pass`) : this.goTo(item, 'done', `${item.stage}: pass`);
    }
    // ENG-56: the person approved a card that said so
    if (outcome === 'dropped') return this.goTo(item, 'dropped', 'you dropped it');
    // ENG-57
    if (outcome === 'finished') return this.goTo(item, 'done', 'the maintainers closed the pull request, and you finished the item');
    if (outcome === 'merged') {
      const n = next(this.merged.mergeOf(item, def.id) ?? def.id);
      const why = 'you accepted the merge on GitHub';
      return n ? this.enterStage(item, n, why) : this.goTo(item, 'done', why);
    }
    if (outcome === 'base_moved') {
      // ENG-54: the branch was combined with its base and pushed, so only the checks run again
      const checks = this.upToDate.checksBefore(item, def.id) as string;
      this.upToDate.free(item, checks, def.id);
      return this.enterStage(this.mustItem(item.id), checks, CHECKS_AGAIN);
    }
    if (outcome === 'fail') {
      const no: ReturnType<Engine['whyNo']> = conflict ? { why: conflict, you: false } : this.whyNo(item, def);
      const conflicts = !!conflict || (!no.you && this.lastRun(item, def)?.outputs.conflict === true);
      if (conflicts) this.upToDate.conflict(item, def, no.why);
      else if (this.upToDate.notes(item).ask || this.upToDate.notes(item).approved) this.upToDate.note(item.id, { ask: undefined, approved: undefined });
      item = this.mustItem(item.id);
      if (def.on_fail) {
        // AGT-19: what a cloud agent wrote is no word of the person
        const said = no.cloud ? fromOutside(no.why) : no.why;
        const feedback = no.you ? `You sent this back before the step "${def.title}": ${no.why}` : `The step "${def.title}" sent this back: ${said}`;
        this.store.patchItem(item.id, { carried: { ...item.carried, feedback } }, this.now());
        this.event(item.id, 'sent_back', { from: def.id, to: def.on_fail, why: no.why, by: no.you ? 'you' : def.id, ...(conflicts ? { conflict: true } : {}), ...ending(no.why, no.cloud ? no.why : undefined) });
        return this.enterStage(this.mustItem(item.id), def.on_fail, `${def.id}: ${conflicts ? 'conflict' : 'sent back'}`);
      }
      const why = no.you ? `You sent "${def.title}" back: ${no.why}` : `"${def.title}" said no: ${no.why}`;
      return this.askPerson(item, def.id, why, ending(why, no.cloud ? no.why : undefined));
    }
    return this.askPerson(item, def.id, `"${def.title}" ran into a problem ${RETRIES + 1} times: ${this.lastError(item) ?? 'it failed'}`);
  }

  /** WF-21: why the current stage said no: the person's comment, a reviewer's notes, or a step's reason. */
  private whyNo(item: Item, def: StageDef): { why: string; you: boolean; cloud?: boolean } {
    const d = this.store.findDecision(item.id, 'approval', item.entry, def.id);
    if (d?.choice === 'send_back') return { why: d.comment?.trim() || 'no comment', you: true };
    const run = this.lastRun(item, def);
    const o = run?.outputs ?? {};
    const verdict = o.verdict as { notes?: unknown } | undefined;
    if (typeof o.why === 'string' && o.why) return { why: o.why, you: false };
    // AGT-19: `cloud`: these are the words of an agent in the cloud
    if (typeof verdict?.notes === 'string' && verdict.notes.trim()) return { why: verdict.notes.trim(), you: false, cloud: !!run?.session_id && !!this.cloud.of(run.session_id) };
    return { why: 'it gave no reason', you: false };
  }

  private lastRun(item: Item, def: StageDef): StepRun | undefined {
    return this.store.stepRuns(item.id).findLast((r) => r.stage === def.id && r.entry === item.entry && r.status === 'passed');
  }

  /** ENG-29: the item stops at "Your call": try the step again, skip it, or drop the item. */
  askPerson(item: Item, stage: string, why: string, words: { outside?: Words } = {}): 'entered' | 'final' | 'blocked' {
    this.store.patchItem(item.id, { carried: { ...item.carried, stuck: { stage, why, ...words } } }, this.now());
    this.event(item.id, 'asks_you', { stage, why, ...words });
    return this.enterStage(this.mustItem(item.id), ASK_STAGE, why);
  }

  /** WF-20: before a step, a version 3 item waits for the person when its level asks for that step.
   * An item without a level is asked before every step; an escalated one before the next. */
  asksBefore(item: Item, stage: string): boolean {
    const wf = this.flow(item.version_id);
    if (wf.version !== 3 || stage.startsWith('@')) return false;
    // ENG-57: always before something is posted to somebody else's project, never before its maintainers merge
    if (this.postsAbroad(item, stage)) return true;
    if (this.mergesAbroad(item, stage)) return false;
    if (item.escalate > 0 || this.uncheckedMerge(item, stage)) return true;
    const def = wf.autonomy.defs[item.autonomy];
    return !def || (def.ask_before ?? []).includes(stage);
  }

  /** ENG-57: the step opens a pull request in a project that isn't the person's. */
  private postsAbroad(item: Item, stage: string): boolean {
    return this.forks.any(item) && this.actionAt(item, stage) === 'open_pull_request';
  }

  /** ENG-57: every pull request the merge step would take is in somebody else's project. */
  private mergesAbroad(item: Item, stage: string): boolean {
    if (!this.forks.any(item) || this.actionAt(item, stage) !== 'merge') return false;
    const states = this.repoStates(item);
    return !item.repos.length || item.repos.every((r) => !!this.forkOf(this.inRepo(item, r)) || !states[r.name]?.pushed || states[r.name].merged === states[r.name].pushed);
  }

  private actionAt(item: Item, stage: string) {
    return this.flow(item.version_id).stages[stage]?.steps[0]?.github?.action;
  }

  /** REPO-11: the fork used for the item's repository, or for that of one of its checkouts. */
  forkOf(item: Item) {
    return this.forks.of(item, this.githubName(item));
  }

  /** ENG-30: the commit a merge step would take without passing checks, because the person skipped
   * the checks for exactly that commit; null when its checks passed or nobody skipped them. */
  uncheckedMerge(item: Item, stage: string): string | null {
    if (this.flow(item.version_id).stages[stage]?.steps[0]?.github?.action !== 'merge') return null;
    if (item.repos.length) {
      const skipped = (item.carried.checks_skipped ?? {}) as Record<string, string>;
      const states = this.repoStates(item);
      const open = item.repos.filter((r) => !this.forkOf(this.inRepo(item, r))).filter(({ name }) => this.mergesUnchecked(states[name], skipped[name]));
      return open.length ? joinAnd(open.map(({ name }) => `${name} ${skipped[name].slice(0, 7)}`)) : null;
    }
    const pushed = this.lastOutput(item, 'pushed');
    if (this.forks.any(item) || !pushed || this.lastOutput(item, 'checked') === pushed) return null;
    return item.carried.checks_skipped === pushed ? pushed : null;
  }

  private mergesUnchecked(s: RepoState | undefined, skipped: string | undefined): boolean {
    return !!s?.pushed && s.checked !== s.pushed && s.merged !== s.pushed && skipped === s.pushed;
  }

  /** The commit Towercab pushed last; with several repositories, of each that has a pull request. */
  pushedNow(item: Item): string | Record<string, string> | null {
    if (!item.repos.length) return this.lastOutput(item, 'pushed');
    const all = Object.entries(this.repoStates(item)).flatMap(([name, s]) => (s.pushed ? [[name, s.pushed]] : []));
    return all.length ? (Object.fromEntries(all) as Record<string, string>) : null;
  }

  /** REPO-9, REPO-10: what the GitHub steps did in each repository of an item with several. */
  repoStates(item: Item): Record<string, RepoState> {
    return repoStates(this.store.stepRuns(item.id));
  }

  /** What the approval before a step says; for a merge in several repositories, which and in what order. */
  aboutTo(item: Item, stage: StageDef): string {
    const states = this.repoStates(item);
    const open = stage.steps[0]?.github?.action === 'merge' ? item.repos.filter((r) => !this.forkOf(this.inRepo(item, r)) && states[r.name]?.pushed && states[r.name].merged !== states[r.name].pushed) : [];
    if (open.length > 1) return `Towercab is about to merge the pull requests of ${joinAnd(open.map((r) => r.name))}, in this order.`;
    return `Towercab is about to run the step "${stage.title}".`;
  }

  /** WF-20: approve, or send back with a comment; each time the item gets to the step. */
  private async approveBefore(item: Item, stage: StageDef, signal: AbortSignal): Promise<'pass' | 'fail' | 'dropped' | 'merged'> {
    if (this.postsAbroad(item, stage.id)) {
      const posts = await this.posts(item, stage, signal);
      if (posts.length) return this.approvePosts(item, stage, posts, signal);
    }
    // an approval asked for on this visit is answered, whatever the level says now: one still open
    // after a restart, or one an upgrade closed unanswered, is asked again (WF-20)
    const asked = this.store.findDecision(item.id, 'approval', item.entry, stage.id);
    // ENG-56: merged on GitHub, which is the person's approval of every step up to the merge
    if ((asked?.choice == null || this.upToDate.asksAgain(item, stage.id)) && this.merged.settled(item.id)) {
      if (asked?.status === 'open') this.merged.approve(item, asked);
      if (this.upToDate.asksAgain(item, stage.id)) this.upToDate.note(item.id, { ask: undefined });
      return 'pass';
    }
    // ENG-54: the base changed files of the item after the person approved it
    const again = this.upToDate.asksAgain(item, stage.id);
    if (!again && !asked && !this.asksBefore(item, stage.id)) return 'pass';
    // approved before, and only the base has moved since, in other files
    if (!asked && item.escalate <= 0 && !this.uncheckedMerge(item, stage.id) && this.upToDate.holds(item, stage.id)) return 'pass';
    // an answer given before (this visit, before a restart) does not use up a later escalation
    const waits = !asked || asked.status === 'open' || asked.choice == null;
    const unchecked = this.uncheckedMerge(item, stage.id);
    const changed = again ? `After you approved it, ${item.repos.length ? 'a base branch' : item.base_branch} changed ${again.files.length > 1 ? 'files' : 'a file'} this work changes too: ${joinAnd(again.files.slice(0, 10))}${again.files.length > 10 ? ` and ${again.files.length - 10} more` : ''}. Towercab combined them. ` : '';
    const d = this.openDecision(
      item,
      'approval',
      stage.id,
      `${changed}${unchecked
        ? `You skipped the checks for ${item.repos.length ? unchecked : unchecked.slice(0, 7)}, so Towercab is about to merge ${item.repos.length ? 'the pull requests' : 'it'} without passing checks. Approve the merge, or send the work back with a comment that says what to change.`
        : `${this.aboutTo(item, stage)} Approve it, or send the work back with a comment that says what to change.`}`,
      ['approve', 'send_back'],
      { comment: { required_if: ['send_back'] }, map: { send_back: 'fail' } },
      null,
      !!asked && again?.decision === asked.id,
    );
    this.merged.tell(item, d);
    const closed = await this.waitDecision(d, signal);
    if (again) this.upToDate.note(item.id, { ask: undefined });
    // an escalation is used up only by the person answering now
    if (waits && this.mustItem(item.id).escalate > 0) this.store.patchItem(item.id, { escalate: 0 }, this.now());
    if (closed.choice === 'drop') return 'dropped';
    if (closed.choice !== 'approve') return 'fail';
    return closed.data.merged ? 'merged' : 'pass';
  }

  /** ENG-57: what the step would post to projects that aren't the person's, at the commits of now. Text the
   * person edited before is kept, with what the agent wrote since beside it. */
  private async posts(item: Item, stage: StageDef, signal: AbortSignal): Promise<Post[]> {
    const step = stage.steps[0];
    const before = this.store.decisions(item.id).findLast((d) => d.kind === 'approval' && d.ref === stage.id && d.status === 'closed' && Array.isArray(d.data.posts) && (d.data.posts as Post[]).some((p) => p.edited));
    const out: Post[] = [];
    for (const at of item.repos.length ? item.repos.map((r) => ({ name: r.name, item: this.inRepo(item, r) })) : [{ name: '', item }]) {
      const fork = this.forkOf(at.item);
      if (!fork || !at.item.workspace || !at.item.repo) continue;
      const git = (...args: string[]) => gitOut(at.item.workspace as string, args, signal);
      const base = `refs/remotes/origin/${at.item.base_branch}`;
      if (at.name && !Number(await git('rev-list', '--count', `${base}..HEAD`))) continue;
      const own = this.pullRequestText(item, step, at.name || undefined);
      const kept = (before?.data.posts as Post[] | undefined)?.find((p) => p.repo === fork.original && p.edited);
      const text = kept ? { title: kept.title, body: kept.body, cloud: kept.cloud } : own;
      out.push({
        repo: fork.original,
        fork: fork.fork,
        public: fork.public,
        name: at.name,
        commit: (await git('rev-parse', 'HEAD')).trim(),
        ...text,
        ...(kept ? { edited: true, ...(own.title !== text.title || own.body !== text.body ? { proposal: own } : {}) } : {}),
        rules: await this.forks.rules(fork.original, at.item.repo, at.item.base_branch, signal),
      });
    }
    return out;
  }

  /** ENG-57: the approval is for exactly these commits and texts, and no level or earlier answer gives it. */
  private async approvePosts(item: Item, stage: StageDef, posts: Post[], signal: AbortSignal): Promise<'pass' | 'fail' | 'dropped'> {
    const asked = this.store.findDecision(item.id, 'approval', item.entry, stage.id);
    const same = (d: Decision) => JSON.stringify(((d.data.posts ?? []) as Post[]).map((p) => [p.repo, p.commit])) === JSON.stringify(posts.map((p) => [p.repo, p.commit]));
    if (asked?.choice === 'approve' && same(asked)) return 'pass';
    if (asked?.choice === 'send_back') return 'fail';
    const where = joinAnd(posts.map((p) => p.repo));
    const open = posts.filter((p) => this.pullRequestOf(item, p.name));
    const again = this.upToDate.asksAgain(item, stage.id);
    const prompt = `${again ? `The base changed files of this work since you approved it, and Towercab combined them. ` : ''}${open.length ? `Nothing new is in ${where} yet. Once you approve, Towercab pushes the new commits to your fork, where the open pull request shows them, and updates its title and text.` : `Nothing is in ${where} yet. Once you approve, Towercab pushes the branch to your fork and opens the pull request with this title and text.`}`;
    const d = this.openDecision(item, 'approval', stage.id, prompt, ['approve', 'send_back'], { comment: { required_if: ['send_back'] }, map: { send_back: 'fail' }, posts }, null, asked?.choice === 'approve');
    if (d.status === 'open') this.store.patchDecision(d.id, { prompt, data: { ...d.data, posts } });
    this.merged.tell(item, d);
    const closed = await this.waitDecision(d, signal);
    if (again) this.upToDate.note(item.id, { ask: undefined });
    if (this.mustItem(item.id).escalate > 0) this.store.patchItem(item.id, { escalate: 0 }, this.now());
    if (closed.choice === 'drop') return 'dropped';
    return closed.choice === 'approve' ? 'pass' : 'fail';
  }

  private pullRequestOf(item: Item, name: string): string | null {
    return (name ? this.repoStates(item)[name]?.pull_request : this.lastOutput(item, 'pull_request')) ?? null;
  }

  /** ENG-57: the text approved for this checkout at this commit; null when that was not approved. */
  private approvedPost(item: Item, name: string, commit: string): Post | null {
    const d = this.store.findDecision(item.id, 'approval', item.entry, item.stage);
    return (d?.choice === 'approve' && (d.data.posts as Post[] | undefined)?.find((p) => p.name === name && p.commit === commit)) || null;
  }

  /** ENG-29: an item naming a level the flow does not have waits for the person to pick one. */
  private async pickLevel(item: Item, signal: AbortSignal): Promise<void> {
    const levels = this.flow(item.version_id).autonomy.levels;
    // the ref names the flow version and the unknown level, so an answer given under another flow
    // version is never taken again (it may name a level that is gone)
    const d = this.openDecision(item, 'person', `level:${item.version_id}:${item.autonomy}`, `This item asks for the level '${item.autonomy}', which your flow does not have. Pick the level it runs at.`, levels);
    const closed = await this.waitDecision(d, signal);
    const cur = this.mustItem(item.id);
    if (closed.choice && !levels.includes(cur.autonomy)) {
      const to = closed.choice;
      this.store.tx(() => {
        this.store.patchItem(item.id, { autonomy: to }, this.now());
        this.tickets.note(item.id, 'level_changed', `You picked the level ${to}.`);
        this.event(item.id, 'level_picked', { from: item.autonomy, to });
      });
    }
  }

  lastError(item: Item): string | null {
    const runs = this.store.stepRuns(item.id).filter((r) => r.stage === item.stage && r.status === 'failed');
    return runs.at(-1)?.error ?? null;
  }

  block(id: number, reason: string) {
    this.store.patchItem(id, { status: 'blocked', blocked_reason: reason }, this.now());
    this.event(id, 'blocked', { reason });
  }

  /** `byTicket`: its ticket was closed (ENG-47), so there is nothing to tell the tracker; the caller looks at what waits. */
  finish(id: number, status: 'done' | 'dropped' | 'cancelled', reason: string, byTicket = false) {
    this.store.tx(() => {
      this.store.patchItem(id, { status, blocked_reason: null }, this.now());
      for (const d of this.store.openDecisions(id)) this.store.closeDecision(d.id, null, 'item finished', this.now());
      this.store.addTrail(id, status, 0, reason, this.now());
      const what = status === 'done' ? 'finished' : 'closed';
      if (!byTicket) this.tickets.note(id, what, reasonOf(what, reason));
      this.event(id, status === 'done' ? 'done' : status, { reason });
    });
    // REPO-4: a cached repository's worktree goes; the branch stays in the cache
    const it = this.mustItem(id);
    if (it.repos.length) this.removeCheckouts(it, (r) => isCached(r.repo, this.runDir));
    else if (it.workspace && isCached(it.repo, this.runDir)) {
      try {
        removeWorkspace(it.repo, it.workspace);
        rmSync(it.workspace, { recursive: true, force: true });
        this.store.patchItem(id, { workspace: null }, this.now());
      } catch {
        /* left for purge */
      }
    }
    this.pruneArtifacts();
    void this.cloud.ended(id);
    void this.forks.tidy(id);
    if (status === 'done' && !byTicket) this.releaseWaiting();
  }

  /** REPO-4, REPO-8: the checkouts `which` picks go, and the workspace with the last of them. */
  private removeCheckouts(item: Item, which: (r: ItemRepo) => boolean) {
    if (!item.workspace) return;
    const repos = item.repos.map((r) => {
      if (!r.workspace || !which(r)) return r;
      try {
        removeWorkspace(r.repo, r.workspace);
        rmSync(r.workspace, { recursive: true, force: true });
        return { ...r, workspace: null, ready: false };
      } catch {
        return r; // left for purge
      }
    });
    const empty = repos.every((r) => !r.workspace);
    if (empty) rmSync(item.workspace, { recursive: true, force: true });
    this.store.patchItem(item.id, { repos, ...(empty ? { workspace: null } : {}) }, this.now());
  }

  // ------------------------------------------------------------ the driver (ENG-2)

  startDriver(id: number) {
    // ENG-32: an item that waits for others has no driver, so no agent, workspace or slot
    if (this.stopping || this.drivers.has(id) || isWaiting(this.mustItem(id))) return;
    const ac = new AbortController();
    // ENG-50: known to be on its way before any item that comes in with it asks for a place
    this.admission.expect(id, this.turnOf(this.mustItem(id)));
    const p = this.drive(id, ac.signal)
      .catch((e: unknown) => {
        if (e instanceof Aborted || ac.signal.aborted) return;
        this.block(id, `internal error: ${(e as Error).message}`);
      })
      .finally(() => {
        if (this.drivers.get(id)?.ac !== ac) return;
        this.drivers.delete(id);
        this.admission.forget(id);
      });
    this.drivers.set(id, { ac, p });
  }

  async stopDriver(id: number) {
    const d = this.drivers.get(id);
    if (!d) return;
    this.drivers.delete(id);
    d.ac.abort(new Aborted());
    this.admission.forget(id);
    await d.p;
  }

  /** ENG-9, ENG-50: where the item stands in the line for a place. */
  turnOf(item: Item): Turn {
    return {
      item: item.id,
      begun: this.cutOff.has(`${item.id}:${item.entry}`),
      rank: Math.max(0, this.line(item).indexOf(item.stage)),
      priority: priorityOf(item),
      started: this.workedOn(item.id),
      finishing: !!this.flow(item.version_id).stages[item.stage]?.finishing,
    };
  }

  /** ENG-52: no agent has worked on the item yet: it waits for its first place, or is on its way there. */
  waitsForFirstPlace(item: Item): boolean {
    if (item.status !== 'active' || item.waits || !this.drivers.has(item.id)) return false;
    if (!this.admission.waits(item.id)) return false;
    return !this.agentStarted(item);
  }

  /** ENG-52: an agent was started for a step, or a GitHub step ran, which others can see. Scripts do not
   * count: they run again when the item enters its first stage anew. */
  private agentStarted(item: Item): boolean {
    const wf = this.flow(item.version_id);
    const runs = this.store.stepRuns(item.id).filter((r) => r.stage !== INTERVIEW_STAGE);
    const mine = new Set(runs.map((r) => r.id));
    return (
      runs.some((r) => r.status !== 'skipped' && wf.stages[r.stage]?.steps.find((s) => s.id === r.step)?.kind === 'github') ||
      this.store.sessions(item.id).some((s) => s.role === 'step' && s.step_run !== null && mine.has(s.step_run))
    );
  }

  /** ENG-50: a step of the item has run, or an agent was started for one; the interview is not work on it. */
  private workedOn(id: number): boolean {
    return this.store.stepRuns(id).some((r) => r.stage !== INTERVIEW_STAGE && r.status !== 'skipped' && (['passed', 'failed', 'waiting'].includes(r.status) || !!r.session_id || !!r.agent_session));
  }

  /** ENG-52: the item's repository under the name it is fetched by, where the item has its folder. */
  private repoName(repo: string): string {
    const cfg = this.repoConfig();
    const known = Object.keys(cfg.repos).find((n) => {
      const r = resolveRepo(n, cfg, this.home, this.runDir);
      return (r.kind === 'local' ? r.path : r.cache) === repo;
    });
    if (known || !isCached(repo, this.runDir)) return known ?? repo;
    const [host, ...name] = relative(join(this.runDir, 'repos'), repo).split('/');
    return `${host}:${name.join('/').replace(/\.git$/, '')}`;
  }

  /** ENG-52: removes a workspace nobody worked in, and its branch unless that holds commits of its own. */
  private dropUnused(item: Item): Partial<Item> {
    const drop = (r: { repo: string | null; base_branch: string; workspace: string | null }) => {
      if (!r.workspace) return;
      removeWorkspace(r.repo, r.workspace);
      rmSync(r.workspace, { recursive: true, force: true });
      if (!r.repo || !item.branch) return;
      try {
        git(r.repo, ['worktree', 'prune']);
        git(r.repo, ['merge-base', '--is-ancestor', item.branch, baseRef(r.repo, r.base_branch, this.runDir)]);
        git(r.repo, ['branch', '-D', item.branch]);
      } catch {
        /* it holds commits, or is in use elsewhere: it stays */
      }
    };
    if (item.repos.length) for (const r of item.repos) drop(r);
    else drop(item);
    if (item.workspace) rmSync(item.workspace, { recursive: true, force: true });
    return {
      workspace: null,
      branch: null,
      stage_base: null,
      repo: item.repo && this.repoName(item.repo),
      repos: item.repos.map((r) => ({ ...r, repo: this.repoName(r.repo), workspace: null, stage_base: null, ready: false })),
    };
  }

  /** ENG-52: the item gives up its turn and waits for what it runs after, as if it had never started.
   * Its unused checkout goes, so it starts from the repository as it is then. */
  async lineUp(id: number, run_after: Item['run_after'], log: () => void) {
    this.setups.get(id)?.abort();
    await this.restartItem(id, () => {
      const it = this.mustItem(id);
      if (it.status !== 'active') throw new OpError(409, `WI-${id} is ${it.status} by now, so its order stays as it was`);
      const unused = this.dropUnused(it);
      this.store.tx(() => {
        this.store.patchItem(id, { ...unused, run_after, waits: 1, step_idx: 0, gate_idx: 0 }, this.now());
        // it enters its first stage anew, and that is no second visit
        this.store.resetVisits(id);
        // ENG-47: who gives it an order keeps it, also when its ticket was closed
        for (const d of this.store.openDecisions(id)) if (d.kind === 'ticket') this.store.closeDecision(d.id, 'keep_working', 'its order was changed', this.now());
        log();
        this.event(id, 'waits', { for: pendingOf(this.store, this.mustItem(id)).map((p) => p.label) });
      });
    });
    // ENG-32: an item that waits for others has no coordinator
    const sid = coordinatorId(id);
    if (this.sessions.get(sid)) {
      this.store.patchSession(sid, { state: 'hibernated' });
      await this.sessions.stop(sid, 2000);
      this.store.patchSession(sid, { state: 'hibernated' });
    }
    this.releaseWaiting();
  }

  isDriving(id: number) {
    return this.drivers.has(id);
  }

  private async drive(id: number, signal: AbortSignal) {
    for (;;) {
      // yield to the event loop on every stage, so a loop of instant stages cannot starve it
      await new Promise((r) => setImmediate(r));
      if (signal.aborted) throw new Aborted();
      let item = this.mustItem(id);
      if (item.status !== 'active') return;
      const v3 = this.flow(item.version_id).version === 3;
      if (v3 && item.autonomy && !this.flow(item.version_id).autonomy.levels.includes(item.autonomy)) {
        await this.pickLevel(item, signal);
        continue;
      }
      // WF-46: an item that cannot work in the cloud as it is asks before its first step
      if (v3 && !item.stage.startsWith('@') && !(!item.repo && 'repo' in this.missingNeeds(item))) {
        if (!(await this.cloud.ready(item, signal))) return;
        item = this.mustItem(id);
      }
      // Towercab's own stages (the interview, "Your call") need no workspace
      if ((!item.workspace || this.lacksCheckouts(item)) && !item.stage.startsWith('@')) {
        const ws = await this.ensureWorkspace(item, signal);
        if (ws === 'again') continue;
        if (!ws) return;
        item = this.mustItem(id);
      }
      const stage = this.stageDef(item);
      const visit = this.store.visits(id, item.stage);
      let outcome: string | undefined;
      let conflict: string | undefined;
      if (v3 && item.step_idx === 0) {
        // ENG-53: the person is asked about the combined code
        const asked = this.store.findDecision(id, 'approval', item.entry, stage.id);
        if (asked?.choice == null && (asked || this.asksBefore(item, stage.id)) && !this.upToDate.holds(item, stage.id)) {
          const up = await this.upToDate.beforeAsking(item, stage, signal);
          if (up.did === 'conflict') {
            outcome = 'fail';
            conflict = up.why;
          } else if (up.did === 'checks') outcome = 'base_moved';
          item = this.mustItem(id);
        }
        const answer = outcome ? 'pass' : await this.approveBefore(item, stage, signal);
        if (answer !== 'pass') outcome = answer;
      }
      let again = false;
      for (let i = item.step_idx; !outcome && i < stage.steps.length; i++) {
        const step = stage.steps[i];
        const cur = this.mustItem(id);
        const env = exprEnv(this.store, this.flow(cur.version_id), cur, this.mode);
        let skip = false;
        try {
          skip = !!step.when && !evalExpr(step.when, env);
        } catch (e) {
          this.block(id, `expression error in ${stage.id}.${step.id}.when: ${(e as Error).message}`);
          return;
        }
        if (skip) {
          this.recordSkip(cur, step, visit);
          this.store.patchItem(id, { step_idx: i + 1 }, this.now());
          continue;
        }
        const r = await this.runStep(cur, stage, step, visit, signal);
        if (r === 'blocked') return;
        if (r.again) {
          again = true;
          break;
        }
        if (!r.ok && !step.allow_failure) {
          outcome = 'error';
          break;
        }
        // version 3: a step that said anything but pass keeps step_idx, so a restart reads its outcome
        // again (ENG-28); version 2 moves on as it always did, so resume after a block goes on
        if (!v3) this.store.patchItem(id, { step_idx: i + 1 }, this.now());
        if (r.outcome && r.outcome !== 'pass') {
          outcome = r.outcome;
          break;
        }
        if (v3) this.store.patchItem(id, { step_idx: i + 1 }, this.now());
      }
      if (again) continue;
      if (!outcome) {
        const g = await this.runGate(this.mustItem(id), stage, visit, signal);
        if (g === 'blocked') return;
        outcome = g;
      }
      if (signal.aborted) throw new Aborted();
      // ENG-48: before the item moves on, so a restart in between copies them again
      if (outcome === 'pass') for (const step of stage.steps) if (step.artifacts) await this.keepStepArtifacts(this.mustItem(id), step, signal);
      const res = this.transition(this.mustItem(id), outcome, conflict);
      if (res !== 'entered') return;
    }
  }

  /** ENG-48: copies what the step made for the person. Trouble with it never holds up the item. */
  private async keepStepArtifacts(item: Item, step: StepDef, signal: AbortSignal) {
    if (!item.workspace) return;
    const dirs = item.repos.length ? item.repos.flatMap((r) => (r.workspace ? [{ repo: r.name, dir: r.workspace }] : [])) : [{ repo: '', dir: item.workspace }];
    try {
      const r = await keepArtifacts({ store: this.store, runDir: this.runDir, item: item.id, step: step.id, workspace: item.workspace, dirs, patterns: step.artifacts ?? [], now: this.now(), signal });
      if (r.kept) this.event(item.id, 'artifacts_kept', { step: step.id, count: r.kept });
      if (r.none.length) this.event(item.id, 'artifacts_none', { step: step.id, patterns: r.none });
      if (r.outside.length) this.event(item.id, 'artifacts_outside', { step: step.id, count: r.outside.length, links: r.outside.slice(0, 20) });
      if (r.left_out.length) this.event(item.id, 'artifacts_left_out', { step: step.id, count: r.left_out.length, files: r.left_out.slice(0, 20) });
    } catch (e) {
      if (signal.aborted) throw new Aborted();
      this.event(item.id, 'artifacts_failed', { step: step.id, error: (e as Error).message });
    }
  }

  /** ENG-48: of each flow's finished items, only the last ones keep their artifacts. */
  private pruneArtifacts() {
    if (!this.latest) return;
    const most = this.latest.wf.limits.keep_artifacts_of ?? KEEP_ARTIFACTS_OF;
    const seen = new Map<string, number>();
    for (const { id, route } of this.store.finishedWithArtifacts()) {
      const n = (seen.get(route) ?? 0) + 1;
      seen.set(route, n);
      if (n <= most) continue;
      try {
        if (removeArtifacts(this.store, this.runDir, id)) this.event(id, 'artifacts_removed', { most });
      } catch {
        /* tried again when the next item finishes */
      }
    }
  }

  private recordSkip(item: Item, step: StepDef, visit: number) {
    this.store.addStepRun({
      item_id: item.id,
      stage: item.stage,
      visit,
      entry: item.entry,
      step: step.id,
      actor: step.actor ?? null,
      attempt: 0,
      status: 'skipped',
      outcome: null,
      outputs: {},
      session_id: null,
      agent_session: null,
      error: null,
      nudges: 0,
      started_at: this.now(),
      ended_at: this.now(),
    });
  }

  /** A step with retries and restart handling (ENG-3, ENG-13). */
  private async runStep(item: Item, stage: StageDef, step: StepDef, visit: number, signal: AbortSignal): Promise<StepResult | 'blocked'> {
    const prev = this.store.lastStepRun(item.id, step.id, stage.id);
    const entry = item.entry;
    let resume: StepRun | undefined;
    let attempt = 1;
    if (prev && prev.entry === entry && ['running', 'queued', 'waiting'].includes(prev.status)) {
      // interrupted by a restart
      const actor = step.actor ? this.flow(item.version_id).actors[step.actor] : undefined;
      const rerunnable = step.on_restart === 'rerun' || (actor?.kind === 'script' && actor.idempotent);
      if (step.kind === 'wait' || step.kind === 'human') resume = prev;
      else if (step.kind === 'agent' && step.on_restart === 'resume' && prev.agent_session) resume = prev;
      // ENG-50: it only waited for a place, so nothing was interrupted
      else if (prev.status === 'queued' && !prev.agent_session) this.store.patchStepRun(prev.id, { status: 'cancelled', error: 'interrupted by a restart; rerun', ended_at: this.now() });
      else if (step.on_restart === 'block' || (!rerunnable && step.kind !== 'agent')) {
        this.store.patchStepRun(prev.id, { status: 'failed', error: 'interrupted by a restart', ended_at: this.now() });
        this.block(item.id, `restart interrupted ${stage.id}.${step.id}, which is not safe to rerun`);
        return 'blocked';
      } else this.store.patchStepRun(prev.id, { status: 'cancelled', error: 'interrupted by a restart; rerun', ended_at: this.now() });
      attempt = prev.attempt + (resume ? 0 : 1);
    } else if (prev && prev.entry === entry && prev.status === 'passed') {
      return { ok: true, outcome: prev.outcome ?? undefined };
    } else if (prev && prev.entry === entry) attempt = prev.attempt + 1;
    let last: StepResult = { ok: false, error: 'not run' };
    for (let tries = 0; tries <= step.retry; tries++, attempt++) {
      const run =
        resume ??
        this.store.addStepRun({
          item_id: item.id,
          stage: stage.id,
          visit,
          entry,
          step: step.id,
          actor: step.actor ?? step.actors?.join(',') ?? null,
          attempt,
          status: 'running',
          outcome: null,
          outputs: {},
          session_id: null,
          agent_session: null,
          error: null,
          nudges: 0,
          started_at: this.now(),
          ended_at: null,
        });
      const resuming = !!resume;
      resume = undefined;
      this.changed(item.id);
      try {
        last = await this.runOnce(this.mustItem(item.id), stage, step, run, signal, resuming);
      } catch (e) {
        if (e instanceof Aborted || signal.aborted) {
          // on shutdown the run stays running, so a restart knows it was interrupted (ENG-13)
          const cur = this.store.stepRun(run.id);
          if (!this.stopping && cur && !['passed', 'failed'].includes(cur.status)) this.store.patchStepRun(run.id, { status: 'cancelled', ended_at: this.now() });
          throw new Aborted();
        }
        last = { ok: false, error: (e as Error).message };
      }
      // a result that arrives after the item was stopped (upgrade, cancel, shutdown) is not kept: the
      // step runs again, so its outcome cannot be lost between saving it and acting on it (ENG-28)
      if (this.stopping || signal.aborted) {
        if (!this.stopping) this.store.patchStepRun(run.id, { status: 'cancelled', error: 'stopped before its result was used', ended_at: this.now() });
        throw new Aborted();
      }
      if (last.again) {
        this.store.patchStepRun(run.id, { status: 'cancelled', error: 'the base changed files of this work, so you are asked again', ended_at: this.now() });
        return last;
      }
      if (last.ok && step.ticket_source) {
        // ENG-44: kept before the step counts as passed, so a restart in between cannot lose it
        const ref = (this.store.stepRun(run.id)?.outputs.report as { ticket?: unknown } | undefined)?.ticket;
        if (typeof ref === 'string' && ref.trim()) this.store.patchItem(item.id, { ticket: recognise(this.store, { source: step.ticket_source, ref: ref.trim() }) }, this.now());
      }
      this.store.patchStepRun(run.id, {
        status: last.ok ? 'passed' : 'failed',
        outcome: last.outcome ?? (last.ok ? 'pass' : 'error'),
        error: last.error ?? null,
        ended_at: this.now(),
        ...(last.why ? { outputs: { ...this.store.stepRun(run.id)?.outputs, why: last.why } } : {}),
      });
      if (last.ok) return last;
      this.event(item.id, 'step_failed', { stage: stage.id, step: step.id, attempt, error: last.error });
      // ENG-28: a technical problem is tried again after a pause that doubles each time
      this.admission.forget(item.id);
      if (step.retry_pause && tries < step.retry) await this.clock.sleep(this.clock.ms(step.retry_pause) * 2 ** tries, signal);
    }
    return last;
  }

  private async runOnce(item: Item, stage: StageDef, step: StepDef, run: StepRun, signal: AbortSignal, resuming: boolean): Promise<StepResult> {
    const wf = this.flow(item.version_id);
    // ENG-50: other work comes first, so it does not ask for a place now
    if (step.kind !== 'agent' && step.kind !== 'parallel') this.admission.forget(item.id);
    switch (step.kind) {
      case 'script':
        return this.runScript(item, step, run, wf.actors[step.actor as string] as ScriptActor, signal);
      case 'agent':
        // ENG-18: with a coordinator, the coordinator leads the interview in its own terminal
        if (stage.id === INTERVIEW_STAGE && this.global().coordinator) return this.runCoordinatorInterview(item, step, run, signal);
        if (wf.version === 3 && this.cloud.placeOf(item, stage, step) === 'cloud') {
          const r = await this.cloud.run(item, stage, step, run, signal, async () => this.toldBase(run, await this.upToDate.beforeAgent(item, stage, run, signal)));
          if (r !== 'here') return r;
          item = this.mustItem(item.id);
        }
        return this.runAgent(item, stage, step, run, step.actor as string, signal, resuming);
      case 'human':
        return this.runHuman(item, stage, step, run, signal);
      case 'wait':
        return this.runWait(item, step, run, signal);
      case 'command':
        return this.runCommandStep(item, step, run, signal);
      case 'github':
        return this.runGitHub(item, stage, step, run, signal);
      case 'parallel': {
        if ((step.actors ?? []).every((a) => wf.actors[a].kind === 'script')) this.admission.forget(item.id);
        const results = await Promise.all(
          (step.actors ?? []).map((a) => {
            const actor = wf.actors[a];
            return actor.kind === 'script' ? this.runScript(item, step, run, actor, signal, a) : this.runAgent(item, stage, step, run, a, signal, false, a);
          }),
        );
        const bad = results.find((r) => !r.ok);
        return bad ? { ok: false, error: bad.error } : { ok: true };
      }
    }
  }

  // ------------------------------------------------------------ sessions

  sessionId(item: Item | null, name: string, run?: StepRun, suffix?: string): string {
    const base = item ? `wi${item.id}-${name}` : name;
    return `${base}${run ? `-r${run.id}` : ''}${suffix ? `-${suffix}` : ''}`.replace(/[^\w.-]/g, '_');
  }

  baseEnv(item: Item | null, sessionId: string, agent: boolean, opts: { push?: boolean; secrets?: boolean; keep?: string[] } = {}): Record<string, string> {
    const wf = this.global();
    const env = agent && !opts.secrets ? filterEnv(process.env, wf.security.env_deny) : (Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>);
    // SAF-5: names this actor keeps even though env_deny matches them
    for (const k of opts.keep ?? []) if (process.env[k] !== undefined) env[k] = process.env[k] as string;
    if (agent) dropParentClaudeEnv(env);
    return {
      ...env,
      ...(opts.push ? {} : noPushEnv(this.runDir)),
      TCB_HOME: this.home,
      TCB_URL: this.url(),
      TCB_TOKEN: this.token,
      TCB_SESSION: sessionId,
      TCB_MODE: this.mode,
      TCB_TIME_SCALE: String(this.clock.scale),
      ...(item
        ? {
            TCB_ITEM: `WI-${item.id}`,
            TCB_ITEM_KEY: item.key ?? '',
            TCB_STAGE: item.stage,
            TCB_WORKSPACE: item.workspace ?? '',
            TCB_BRANCH: item.branch ?? '',
            TCB_BASE_BRANCH: item.base_branch,
            TCB_REPO: item.repo ?? '',
            ...(item.repos.length ? this.reposEnv(item) : {}),
            TCB_ITEM_FIELDS: JSON.stringify({ ...item.fields, labels: item.labels, title: item.title, key: item.key, autonomy: item.autonomy, route: item.route }),
            TCB_CARRIED: JSON.stringify(shownCarried(item.carried)),
          }
        : {}),
    };
  }

  /** REPO-8: what scripts and agents get about the item's repositories. Git never looks above the
   * workspace, which is a plain folder, so a command run in it cannot reach a repository around it. */
  private reposEnv(item: Item): Record<string, string> {
    return {
      TCB_REPOS: JSON.stringify(item.repos.map((r) => ({ name: r.name, repo: r.repo, base_branch: r.base_branch, workspace: r.workspace }))),
      GIT_CEILING_DIRECTORIES: join(this.runDir, 'ws'),
    };
  }

  private probed: { at: number; probe: Probe } | null = null;

  /** SAF-7: whether the sandbox holds on this machine; a pass is kept, a failure is tried again after a minute. */
  sandboxProbe(): Probe {
    if (this.probed && (this.probed.probe.ok || Date.now() - this.probed.at < 60_000)) return this.probed.probe;
    this.probed = { at: Date.now(), probe: probeSandbox() };
    return this.probed.probe;
  }

  spawnSession(row: Omit<SessionRow, 'started_at' | 'ended_at' | 'last_output_at' | 'last_input_at' | 'exit_code' | 'log'>, argv: string[], cwd: string, env: Record<string, string>, append = false) {
    if (this.stopping) throw new Aborted();
    // SAF-4: Claude Code starts without its folder-trust prompt in folders tcb created
    if (row.adapter === 'claude' && this.global().security.pretrust_workspaces && ownedByWf(this.home, cwd)) {
      // a worktree's repository (tcb's cache) is trusted too: Claude Code may check the main repository
      const it = row.item_id ? this.store.item(row.item_id) : undefined;
      const inside = it?.workspace === cwd ? (it.repos.length ? it.repos.flatMap((r) => [r.workspace, r.repo]) : [it.repo]) : [];
      const folders = [cwd, ...inside.filter((f): f is string => !!f && ownedByWf(this.home, f))];
      const trustAll = () => {
        for (const f of folders) trustFolder(f);
      };
      try {
        trustAll();
      } catch (e) {
        this.event(row.item_id, 'trust_failed', { folder: cwd, error: (e as Error).message });
      }
      // other running Claude sessions rewrite the same config from their own copy and can drop the
      // entry before the new session reads it: keep it there while the session starts
      let left = TRUST_HOLD_MS / 250;
      const hold = setInterval(() => {
        try {
          trustAll();
        } catch {}
        if (--left <= 0) clearInterval(hold);
      }, 250);
      hold.unref();
    }
    // SAF-7: a sandboxed agent starts inside the sandbox or not at all
    if (row.flags.sandbox) {
      const sb = this.global().security.sandbox;
      const probe = this.sandboxProbe();
      if (!probe.ok) throw new Error(`This agent must run in the sandbox, and the sandbox cannot start. ${probe.why}`);
      const cache = join(this.runDir, 'sandbox-cache');
      mkdirSync(join(cache, 'npm'), { recursive: true });
      env = { ...env, npm_config_cache: join(cache, 'npm'), TCB_SANDBOX: '1' };
      const at = row.item_id ? this.store.item(row.item_id) : undefined;
      const checkouts = at?.repos.length && at.workspace === cwd ? at.repos.flatMap((r) => (r.workspace ? [r.workspace] : [])) : undefined;
      const plan = planSandbox({ bwrap: findBwrap() as string, cwd, checkouts, adapter: row.adapter, push: !!row.flags.push, secrets: !!row.flags.secrets, write: sb.write, hide: sb.hide, flowHome: this.home, cache, env });
      argv = sandboxArgv(plan, argv);
    }
    // WF-22: the folders an agent's caches point at exist before it starts
    const caches = join(this.runDir, 'sandbox-cache');
    for (const v of Object.values(env)) if (v.startsWith(`${caches}/`)) mkdirSync(v, { recursive: true });
    const log = join(this.runDir, 'sessions', `${row.id}.log`);
    const existing = this.store.session(row.id);
    if (existing) this.store.patchSession(row.id, { state: 'running', ended_at: null, exit_code: null, agent_session: row.agent_session, started_at: this.now(), flags: { ...existing.flags, ...row.flags, cwd } });
    else this.store.addSession({ ...row, flags: { ...row.flags, cwd }, log, started_at: this.now(), ended_at: null, last_output_at: null, last_input_at: null, exit_code: null });
    const live = this.sessions.spawn({ id: row.id, argv, cwd, env, log, append: append || !!existing });
    live.exited.then((code) => {
      const cur = this.store.session(row.id);
      // ENG-40: a session that ended at a prompt waits there no longer
      if (row.role === 'step' && row.item_id !== null && !this.stopping) this.store.closeWait(row.item_id, row.step_run, 'prompt', this.now());
      if (cur && cur.state !== 'hibernated') this.store.patchSession(row.id, { state: 'ended', ended_at: this.now(), exit_code: code });
      // AGT-11: keep what the session used; its workspace may be gone later
      const used = cur?.adapter === 'claude' && cur.agent_session ? usageOf(cwd, cur.agent_session) : null;
      if (cur && used) this.store.patchSession(row.id, { flags: { ...(this.store.session(row.id)?.flags ?? cur.flags), usage: used } });
      // UI-17: and what an agent that talks with the person said to them; the file can disappear
      const said = cur?.adapter === 'claude' && cur.agent_session && cur.flags.talk === 'required' ? saidOf(cwd, cur.agent_session) : null;
      if (cur && said?.length) this.store.patchSession(row.id, { flags: { ...(this.store.session(row.id)?.flags ?? cur.flags), said } });
      // AGT-5: a question nobody can answer any more (its agent ended) no longer waits for anyone
      if (cur?.state !== 'hibernated' && row.item_id && !this.stopping)
        for (const d of this.store.openDecisions(row.item_id)) if (d.kind === 'question' && d.data.from === row.id) this.store.closeDecision(d.id, null, 'the agent that asked has ended', this.now());
      this.changed(row.item_id ?? undefined);
    });
    this.changed(row.item_id ?? undefined);
    return live;
  }

  expand(s: string, item: Item | null): string {
    const vars: Record<string, string> = {
      TCB_HOME: this.home,
      TCB_ITEM: item ? `WI-${item.id}` : '',
      TCB_WORKSPACE: item?.workspace ?? '',
      TCB_STAGE: item?.stage ?? '',
      TCB_BRANCH: item?.branch ?? '',
      TCB_MODE: this.mode,
    };
    return s.replace(/\$\{(TCB_\w+)\}/g, (m, k: string) => vars[k] ?? m);
  }

  argvOf(cmd: string[] | string, item: Item | null, extra: string[] = []): string[] {
    if (typeof cmd === 'string') return [this.global().defaults.shell, '-c', [this.expand(cmd, item), ...extra.map((a) => this.expand(a, item))].join(' ')];
    return [...cmd, ...extra].map((a) => this.expand(a, item));
  }

  /** Run a command in a read-only session; resolves with exit code and stdout tail. */
  async runCommand(
    item: Item,
    role: 'script' | 'check' | 'wait',
    name: string,
    argv: string[],
    env: Record<string, string>,
    timeoutMs: number,
    signal: AbortSignal,
    run?: StepRun,
  ): Promise<{ code: number; tail: string; timedOut: boolean }> {
    const id = this.sessionId(item, name, run);
    const live = this.spawnSession(
      { id, item_id: item.id, role, name, step_run: run?.id ?? null, actor: null, adapter: null, state: 'running', agent_session: null, interactive: 0, flags: {} },
      argv,
      item.workspace ?? this.home,
      env,
      role === 'wait',
    );
    let timedOut = false;
    const grace = this.clock.ms(this.global().defaults.cancel_grace);
    const t = setTimeout(() => {
      timedOut = true;
      void this.sessions.stop(id, grace);
    }, timeoutMs);
    const onAbort = () => void this.sessions.stop(id, grace);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const code = await live.exited;
      if (signal.aborted) throw new Aborted();
      return { code, tail: live.tail, timedOut };
    } finally {
      clearTimeout(t);
      signal.removeEventListener('abort', onAbort);
    }
  }

  // ------------------------------------------------------------ scripts

  /** WF-21: a version 3 script says pass or fail on its last line (`fail: <why>`); exit 0 without
   * either is a pass. With repeat_every, any other line means "not yet". A non-zero exit, or no answer
   * within give_up_after, is a technical problem (ENG-28). */
  private async runCommandStep(item: Item, step: StepDef, run: StepRun, signal: AbortSignal): Promise<StepResult> {
    const start = this.now();
    if (!step.command?.each_repository || !item.repos.length) return this.runCommandIn(item, step, run, signal, start);
    // ENG-26: in each repository in turn; the first that does not pass ends the step
    const states = this.repoStates(item);
    for (const r of item.repos) {
      const changed = !!states[r.name]?.pushed || (await this.commitsIn(r, signal)) > 0;
      const res = await this.runCommandIn(this.inRepo(item, r), step, run, signal, start, { TCB_REPO_NAME: r.name, TCB_REPO_CHANGED: String(changed) });
      if (!res.ok) return { ...res, error: `${r.name}: ${res.error}` };
      if (res.outcome !== 'pass') return { ...res, why: `${r.name}: ${res.why}` };
    }
    return { ok: true, outcome: 'pass' };
  }

  /** How many commits a checkout has that its base branch does not. */
  private async commitsIn(r: ItemRepo, signal: AbortSignal): Promise<number> {
    return Number((await gitOut(r.workspace as string, ['rev-list', '--count', `${baseRef(r.repo, r.base_branch, this.runDir)}..HEAD`], signal)).trim());
  }

  private async runCommandIn(item: Item, step: StepDef, run: StepRun, signal: AbortSignal, start: number, more: Record<string, string> = {}): Promise<StepResult> {
    const c = step.command as NonNullable<StepDef['command']>;
    const repo = more.TCB_REPO_NAME;
    // the step's numbers add up over the repositories it ran in
    const before = repo ? numbersOf(this.store.stepRun(run.id)?.outputs ?? {}) : {};
    const limit = this.clock.ms(c.give_up_after);
    const env = { ...this.baseEnv(item, '', false, { push: c.push, secrets: true }), TCB_STEP: step.id, ...more };
    for (;;) {
      const left = Math.max(1, limit - (this.now() - start));
      const r = await this.runCommand(item, c.repeat_every ? 'wait' : 'script', step.id, this.argvOf(c.run, item), env, left, signal, run);
      if (r.timedOut) return { ok: false, error: `no answer within ${c.give_up_after}` };
      if (r.code !== 0) return { ok: false, error: `exit code ${r.code}: ${lastLines(r.tail)}${item.bare ? NO_FILES_HERE : ''}` };
      // MET-43: a `numbers: {...}` line is kept with the run
      const numbers = numbersLine(r.tail);
      for (const [k, v] of Object.entries(numbers ? before : {})) (numbers as Record<string, number>)[k] = (numbers?.[k] ?? 0) + v;
      if (numbers) this.store.patchStepRun(run.id, { outputs: { ...this.store.stepRun(run.id)?.outputs, numbers } });
      const said = lastLines(r.tail, 1).trim();
      const m = /^(pass|fail)\b[\s:-]*(.*)$/i.exec(said);
      if (m && m[1].toLowerCase() === 'fail') return { ok: true, outcome: 'fail', why: m[2].trim() || lastLines(r.tail, 5).trim() || 'the script said fail' };
      if (m || !c.repeat_every) return { ok: true, outcome: 'pass' };
      this.store.patchStepRun(run.id, { outputs: { ...this.store.stepRun(run.id)?.outputs, last: `${repo ? `${repo}: ` : ''}${said}`.slice(0, 80) } });
      this.changed(item.id);
      // ENG-56: what it waits for before the merge no longer matters
      if (this.merged.endsWait(item.id)) return { ok: true, outcome: 'pass' };
      if (this.now() - start >= limit) return { ok: false, error: `no answer within ${c.give_up_after}` };
      await this.merged.sleep(item.id, Math.min(this.clock.ms(c.repeat_every), Math.max(0, limit - (this.now() - start))), signal);
    }
  }

  /** ENG-30: a GitHub step, done by Towercab with its GitHub sign-in. A "no" is an outcome; a
   * technical problem throws and is retried (ENG-28). */
  private async runGitHub(item: Item, stage: StageDef, step: StepDef, run: StepRun, signal: AbortSignal): Promise<StepResult> {
    const gh = step.github as NonNullable<StepDef['github']>;
    const up = this.toldBase(run, await this.upToDate.beforeGitHub(item, stage, signal));
    if (up) return up;
    item = this.mustItem(item.id);
    if (item.repos.length) return this.runGitHubTogether(item, step, run, signal);
    const repo = this.githubName(item);
    if (!repo || !item.workspace || !item.branch) return { ok: false, error: 'this item has no GitHub repository to work on' };
    const env = this.stepEnv(item, repo, signal, {
      note: (text) => {
        this.store.patchStepRun(run.id, { outputs: { ...this.store.stepRun(run.id)?.outputs, last: text } });
        this.changed(item.id);
      },
      save: (outputs) => this.store.patchStepRun(run.id, { outputs: { ...this.store.stepRun(run.id)?.outputs, ...outputs } }),
      hold: (why) => this.hold(run, why),
    });
    // ENG-30: the commit Towercab last pushed for this item, the only one it may replace or merge
    const pushed = this.lastOutput(item, 'pushed');
    let r;
    if (gh.action === 'open_pull_request') {
      let text = this.pullRequestText(item, step);
      if (env.foreign) {
        const post = this.approvedPost(item, '', (await env.git(['rev-parse', 'HEAD'])).trim());
        // ENG-57: other work than what was approved is shown first
        if (!post) return { ok: true, again: true };
        text = { title: post.title, body: post.body };
      }
      r = await openPullRequest(env, text, pushed);
    } else {
      if (!pushed) return { ok: false, error: 'Towercab has not pushed this branch yet, so there is nothing to check or merge; run the step that opens the pull request first' };
      // ENG-30: newer work in the workspace than the pushed commit (its push failed and was skipped)
      // is never left out silently: the older commit is not checked or merged in its place
      const head = (await env.git(['rev-parse', 'HEAD'])).trim();
      if (head !== pushed)
        return {
          ok: false,
          error: `The newest commit in the workspace (${head.slice(0, 7)}) was never pushed, so Towercab does not check or merge the older pushed commit (${pushed.slice(0, 7)}) in its place. Run the step that opens the pull request again (\`tcb op WI-${item.id} goto <that step> --reason "<why>"\`), or drop the item.`,
        };
      if (gh.action === 'wait_for_checks') r = await waitForChecks(env, gh.give_up_after, pushed);
      else if (env.foreign) {
        const m = await waitForMaintainers(env, pushed);
        if (m.outcome === 'closed') return this.closedAbroad(item, repo, m.url, signal);
        r = m;
      } else {
        // only the commit whose checks passed is merged; the approval before merge saw that commit
        const checks = this.hasChecks(item);
        const checked = this.lastOutput(item, 'checked');
        const unchecked = this.uncheckedMerge(item, item.stage);
        const approved = this.store.findDecision(item.id, 'approval', item.entry, item.stage)?.choice === 'approve';
        const refuse =
          !checks || checked === pushed || (unchecked === pushed && approved)
            ? null
            : `The checks have not passed on ${pushed.slice(0, 7)}, the commit Towercab pushed last, and nobody skipped them, so Towercab does not merge it. Send the item through its checks again (\`tcb op WI-${item.id} goto <checks step> --reason "<why>"\`), or drop it.`;
        r = await mergePullRequest(env, gh.method, pushed, refuse);
      }
    }
    this.store.patchStepRun(run.id, { outputs: { ...this.store.stepRun(run.id)?.outputs, ...r.outputs } });
    if (r.outputs.pull_request) this.event(item.id, 'pull_request', { url: r.outputs.pull_request });
    return { ok: true, outcome: r.outcome, why: r.why };
  }

  /** ENG-57: shown as the reason the item is under Waiting. */
  private hold(run: StepRun, why: string | null) {
    const { waiting_for: was, ...rest } = this.store.stepRun(run.id)?.outputs ?? {};
    if ((was ?? null) === why) return;
    this.store.patchStepRun(run.id, { outputs: why ? { ...rest, waiting_for: why } : rest });
    this.changed(run.item_id);
  }

  /** ENG-57: the maintainers closed the pull request without merging it. */
  private async closedAbroad(item: Item, repo: string, url: string, signal: AbortSignal): Promise<StepResult> {
    const d = this.openDecision(item, 'person', `closed:${url}`, `The maintainers of ${repo} closed ${url} without merging it. Finish the item, or send the work back with a comment that says what to change; Towercab then asks you before it opens a new pull request.`, ['finish', 'send_back'], { comment: { required_if: ['send_back'] } });
    const closed = await this.waitDecision(d, signal);
    if (closed.choice === 'finish') return { ok: true, outcome: 'finished', why: `The maintainers of ${repo} closed ${url}` };
    return { ok: true, outcome: 'fail', why: `The maintainers of ${repo} closed ${url} without merging it. The owner says: ${closed.comment?.trim()}` };
  }

  /** ENG-53, ENG-54: what a moved base means for a step that is about to run; null when it goes on. */
  private toldBase(run: StepRun, up: Up): StepResult | null {
    if (up.did === 'ask') return { ok: true, again: true };
    if (up.did === 'checks') return { ok: true, outcome: 'base_moved' };
    if (up.did !== 'conflict') return null;
    this.store.patchStepRun(run.id, { outputs: { ...this.store.stepRun(run.id)?.outputs, conflict: true } });
    return { ok: true, outcome: 'fail', why: up.why };
  }

  /** git in a checkout with the GitHub sign-in, for calls that reach the remote. */
  async gitWith(dir: string, args: string[], signal: AbortSignal): Promise<string> {
    const url = await gitOut(dir, ['remote', 'get-url', 'origin'], signal).catch(() => '');
    return gitOut(dir, [...this.github.gitAuth(url.trim()), ...args], signal);
  }

  private stepEnv(item: Item, repo: string, signal: AbortSignal, o: Pick<StepEnv, 'note' | 'save' | 'folder' | 'hold'>): StepEnv {
    const workspace = item.workspace as string;
    const fork = this.forkOf(item);
    return {
      api: this.github,
      remote: fork ? 'fork' : 'origin',
      head: fork ? `${fork.fork.split('/')[0]}:${item.branch}` : (item.branch as string),
      foreign: !!fork,
      repo,
      branch: item.branch as string,
      base: item.base_branch,
      workspace,
      signal,
      // SAF-10: a push must not run a hook of the project
      git: (args) => this.gitWith(workspace, this.cloud.has(item) ? [...NO_HOOKS, ...args] : args, signal),
      fetchBase: () => this.upToDate.fetch(repo, signal),
      sleep: (ms) => this.clock.sleep(ms, signal),
      now: () => this.now(),
      ms: (iso) => this.clock.ms(iso),
      ...o,
    };
  }

  hasChecks(item: Item): boolean {
    const wf = this.flow(item.version_id);
    return this.line(item).some((s) => wf.stages[s]?.steps[0]?.github?.action === 'wait_for_checks');
  }

  /** The title and body the agent wrote, or the ones it wrote for the repository `name` (REPO-9). */
  private pullRequestText(item: Item, step: StepDef, name?: string): { title: string; body: string; cloud?: ('title' | 'body')[] } {
    const from = step.github?.pr_from ? this.store.stepRuns(item.id).filter((x) => x.step === step.github?.pr_from && x.status === 'passed').at(-1) : undefined;
    const report = (from?.outputs.report ?? {}) as { title?: unknown; body?: unknown; summary?: unknown; pull_requests?: Record<string, { title?: unknown; body?: unknown } | null> };
    const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
    const own = name && report.pull_requests && typeof report.pull_requests === 'object' ? report.pull_requests[name] : undefined;
    const title = text(own?.title)?.trim() ?? text(report.title)?.trim();
    const body = text(own?.body) ?? text(report.body) ?? (typeof report.summary === 'string' ? report.summary : undefined);
    const cloud = from?.session_id && this.cloud.of(from.session_id) ? { cloud: [...(title === undefined ? [] : ['title' as const]), ...(body === undefined ? [] : ['body' as const])] } : {};
    return { title: title ?? item.title, body: body ?? item.title, ...cloud };
  }

  /** ENG-25: a GitHub step of an item with several repositories, done in all of them together. */
  private async runGitHubTogether(item: Item, step: StepDef, run: StepRun, signal: AbortSignal): Promise<StepResult> {
    const gh = step.github as NonNullable<StepDef['github']>;
    const outputs = () => this.store.stepRun(run.id)?.outputs ?? {};
    const states = this.repoStates(item);
    const notes = new Map<string, string>();
    const parts: Part[] = [];
    const artifacts = new Set(this.store.artifacts(item.id).map((a) => `${a.repo}/${a.path}`));
    for (const r of item.repos) {
      const at = this.inRepo(item, r);
      const env = this.stepEnv(at, this.githubName(at) ?? '', signal, {
        folder: r.name,
        note: (text) => {
          if (text) notes.set(r.name, text);
          else notes.delete(r.name);
          const { last: _, ...rest } = outputs();
          this.store.patchStepRun(run.id, { outputs: { ...rest, ...(notes.size ? { last: [...notes].map(([n, t]) => `${n}: ${t}`).join('; ') } : {}) } });
          this.changed(item.id);
        },
        hold: (why) => this.hold(run, why),
        save: (o) => {
          const all = (outputs().repositories ?? {}) as Record<string, RepoState>;
          this.store.patchStepRun(run.id, { outputs: { ...outputs(), repositories: { ...all, [r.name]: { ...all[r.name], ...o } } } });
        },
      });
      parts.push({
        name: r.name,
        env,
        state: { ...states[r.name] },
        head: (await env.git(['rev-parse', 'HEAD'])).trim(),
        commits: await this.commitsIn(r, signal),
        // a new file kept as an artifact (ENG-48) needs no commit, so it is not a forgotten one
        dirty: (await env.git(['status', '--porcelain', '-z', '--untracked-files=all'])).split('\0').some((l) => l && !(l.startsWith('?? ') && artifacts.has(`${r.name}/${l.slice(3)}`))),
      });
    }
    let r;
    if (gh.action === 'open_pull_request') {
      const abroad = parts.filter((p) => p.env.foreign && p.commits);
      if (abroad.some((p) => p.state.pushed !== p.head && !this.approvedPost(item, p.name, p.head))) return { ok: true, again: true };
      r = await openAll(parts, (name) => {
        const p = abroad.find((x) => x.name === name);
        const post = p && this.approvedPost(item, name, p.head);
        return post ? { title: post.title, body: post.body } : this.pullRequestText(item, step, name);
      });
      if (r.outcome === 'pass') for (const p of parts) if (p.state.pull_request && !p.state.unchanged && p.state.merged !== p.state.pushed) this.event(item.id, 'pull_request', { url: p.state.pull_request, repo: p.name });
    } else {
      const why = notPushed(parts);
      if (why) return { ok: false, error: `${why} Run the step that opens the pull requests again (\`tcb op WI-${item.id} goto <that step> --reason "<why>"\`), or drop the item.` };
      if (gh.action === 'wait_for_checks') r = await checkAll(parts, gh.give_up_after);
      else {
        const skipped = (item.carried.checks_skipped ?? {}) as Record<string, string>;
        const approved = this.store.findDecision(item.id, 'approval', item.entry, item.stage)?.choice === 'approve';
        const refuse = (p: Part) =>
          !this.hasChecks(item) || p.state.checked === p.state.pushed || this.merged.settled(item.id) || (approved && this.mergesUnchecked(p.state, skipped[p.name]))
            ? null
            : `The checks have not passed on ${p.state.pushed?.slice(0, 7)}, the commit Towercab pushed last in ${p.name}, and nobody skipped them. Send the item through its checks again (\`tcb op WI-${item.id} goto <checks step> --reason "<why>"\`), or drop it.`;
        const m = await mergeAll(parts, gh.method, refuse, (p) => this.event(item.id, 'merged', { url: p.state.pull_request, repo: p.name }));
        if (m.outcome === 'closed') return this.closedAbroad(item, m.repo, m.url, signal);
        r = m;
      }
    }
    this.store.patchStepRun(run.id, { outputs: { ...outputs(), ...r.outputs } });
    return { ok: true, outcome: r.outcome, why: r.why };
  }

  /** ENG-30: the newest value a GitHub step of the item recorded under `key` (pushed, checked). */
  lastOutput(item: Item, key: string): string | null {
    const runs = this.store.stepRuns(item.id).filter((r) => typeof r.outputs[key] === 'string');
    return (runs.at(-1)?.outputs[key] as string | undefined) ?? null;
  }

  /** ENG-30: `owner/name` of the item's GitHub repository, from its name or tcb's clone of it. */
  githubName(item: Item): string | null {
    const repo = item.repo ?? '';
    if (repo.startsWith('github:')) return repo.slice(7).replace(/\.git$/, '');
    const rel = relative(join(this.runDir, 'repos', 'github'), repo);
    return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.replace(/\.git$/, '') : null;
  }

  private async runScript(item: Item, step: StepDef, run: StepRun, actor: ScriptActor, signal: AbortSignal, sub?: string): Promise<StepResult> {
    const outFile = join(this.runDir, 'outputs', `${run.id}${sub ? `-${sub}` : ''}.json`);
    mkdirSync(join(this.runDir, 'outputs'), { recursive: true });
    rmSync(outFile, { force: true });
    const env = { ...this.baseEnv(item, '', false, { push: actor.push, secrets: true }), ...actor.env, TCB_STEP: step.id, TCB_OUTPUT: outFile, TCB_INPUTS: JSON.stringify(this.inputs(item, step)) };
    const r = await this.runCommand(
      item,
      'script',
      sub ? `${step.id}-${sub}` : step.id,
      this.argvOf(actor.run, item, step.args),
      env,
      this.clock.ms(step.timeout ?? actor.timeout),
      signal,
      run,
    );
    if (r.timedOut) return { ok: false, error: `timed out after ${step.timeout ?? actor.timeout}` };
    let outputs: Record<string, unknown> = {};
    if (existsSync(outFile)) {
      try {
        outputs = JSON.parse(readFileSync(outFile, 'utf8')) as Record<string, unknown>;
      } catch (e) {
        return { ok: false, error: `bad $TCB_OUTPUT JSON: ${(e as Error).message}` };
      }
    }
    const outcome = typeof outputs.outcome === 'string' ? outputs.outcome : undefined;
    this.store.patchStepRun(run.id, { outputs: { ...this.store.stepRun(run.id)?.outputs, ...outputs } });
    if (r.code !== 0) return { ok: false, error: `exit code ${r.code}: ${lastLines(r.tail)}${item.bare ? NO_FILES_HERE : ''}` };
    if (outcome && step.outcomes && !step.outcomes.includes(outcome) && outcome !== 'pass') return { ok: false, error: `outcome '${outcome}' is not one of ${step.outcomes.join(', ')}` };
    return { ok: true, outcome };
  }

  inputs(item: Item, step: StepDef, outside?: Outside | null): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const carried = outside?.carried(item.carried) ?? item.carried;
    for (const [k, ref] of Object.entries(step.inputs)) out[k] = ref.startsWith('carried.') ? carried[ref.slice(8)] : resolveRef(this.store, item, ref.split('.'), outside);
    return out;
  }

  // ------------------------------------------------------------ agents (AGT-2, ENG-5)

  /** A step output's schema; the interview's is made from the item's missing needs (ENG-16). */
  outputSchema(path: string, item: Item): Record<string, unknown> {
    if (path.startsWith('@pr') && item.repos.length) {
      const pr = this.schema(path) as { properties: Record<string, unknown> };
      const one = { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' } } };
      const pull_requests = { type: 'object', additionalProperties: one, description: `optional: a title and body of its own for a repository, by folder: ${item.repos.map((r) => r.name).join(', ')}` };
      return { ...pr, properties: { ...pr.properties, pull_requests } };
    }
    if (path !== INTERVIEW_STAGE) return this.schema(path);
    const missing = this.interviewMissing(item);
    const modes = Object.keys(this.flow(item.version_id).commands.modes);
    const text = { type: 'string', minLength: 1 };
    return {
      type: 'object',
      properties: Object.fromEntries(
        Object.entries(missing).map(([k, what]) => [k, k === 'commands' && this.asksCommands(item) ? { enum: modes, description: what } : k === 'repo' ? { anyOf: [text, { type: 'array', minItems: 1, items: text }], description: what } : { ...text, description: what }]),
      ),
      required: Object.keys(missing),
    };
  }

  schema(path: string): Record<string, unknown> {
    // WF-21: version 3's outputs are built in
    if (BUILTIN_SCHEMAS[path]) return BUILTIN_SCHEMAS[path];
    if (path.endsWith(WITH_TICKET)) {
      const report = this.schema(path.slice(0, -WITH_TICKET.length)) as { required: string[]; properties: Record<string, unknown> };
      return { ...report, required: [...report.required, 'ticket'], properties: { ...report.properties, ticket: { type: 'string', pattern: '\\S', description: 'the id of the ticket you wrote' } } };
    }
    return JSON.parse(readFileSync(resolve(this.home, path), 'utf8')) as Record<string, unknown>;
  }

  private validators = new Map<string, ReturnType<InstanceType<typeof Ajv>['compile']>>();

  validateOutputs(step: StepDef, outputs: Record<string, unknown>, item?: Item): string[] {
    const errs: string[] = [];
    for (const [name, path] of Object.entries(step.output)) {
      if (!(name in outputs)) {
        errs.push(`missing output '${name}'`);
        continue;
      }
      if (path === INTERVIEW_STAGE && item) {
        const got = outputs[name];
        const obj = got && typeof got === 'object' && !Array.isArray(got) ? (got as Record<string, unknown>) : {};
        const still = Object.keys(this.interviewMissing(item)).filter((k) => (k === 'repo' ? !repoNames(obj[k]).length : typeof obj[k] !== 'string' || !(obj[k] as string).trim()));
        if (still.length) errs.push(`${name}: still missing ${still.join(', ')}; ask the person for them`);
        const modes = this.flow(item.version_id).commands.modes;
        if (this.asksCommands(item) && typeof obj.commands === 'string' && obj.commands.trim() && !modes[obj.commands.trim()])
          errs.push(`${name}.commands: '${obj.commands}' is not one of ${Object.keys(modes).join(', ')}`);
        continue;
      }
      try {
        let v = this.validators.get(path);
        if (!v) {
          v = this.ajv.compile(this.schema(path));
          this.validators.set(path, v);
        }
        if (!v(outputs[name])) for (const e of v.errors ?? []) errs.push(`${name}${e.instancePath}: ${e.message}`);
      } catch (e) {
        errs.push(`${name}: schema ${path} cannot be used: ${(e as Error).message}`);
      }
    }
    return errs;
  }

  adapterFor(item: Item | null, actorId: string, adapter: string): string {
    const src = item ? this.global().sources[item.source] : undefined;
    return this.overrides[actorId] ?? this.overrides['*'] ?? src?.actor_overrides[actorId] ?? src?.actor_overrides['*'] ?? adapter;
  }

  /** ENG-16: what the interview agent is told. */
  interviewPrompt(item: Item): string {
    const wf = this.flow(item.version_id);
    const missing = this.interviewMissing(item);
    const own = wf.interview?.prompt ? renderTemplate(readFileSync(resolve(this.home, wf.interview.prompt), 'utf8'), exprEnv(this.store, wf, item, this.mode, Outside.of(this, item))) : '';
    const stages = this.routeNeeds(item).map((s) => `- ${s.title}${Object.keys(s.needs).length ? `: needs ${Object.entries(s.needs).map(([k, w]) => `${k} (${w})`).join(', ')}` : ''}`);
    const repos = Object.keys(wf.repos);
    return [
      `You are tcb's interview for ${item.name}: "${item.title}". Before work starts, the flow needs details this ticket does not have yet.`,
      '',
      `Ticket fields: ${JSON.stringify({ key: item.key, source: item.source, labels: item.labels, repo: item.repo, base_branch: item.base_branch, ...item.fields })}`,
      '',
      'The stages this item will go through:',
      ...stages,
      '',
      'Missing:',
      ...Object.entries(missing).map(([k, w]) => `- ${k}: ${w}`),
      ...(missing.repo !== undefined
        ? ['', `For repo, give a repository name from the flow${repos.length ? ` (${repos.join(', ')})` : ''}, a remote like github:owner/name, or a local folder. When the change touches several repositories, name them all, with commas between them, the main one first: they merge in that order.`]
        : []),
      // WF-27: the name the task had matched no repository
      ...(typeof item.carried.repo_not_found === 'string'
        ? [`The task named the repository '${item.carried.repo_not_found}', but no repository your GitHub sign-in reaches is called that. Tell the person, and ask which one it is.${typeof item.carried.repos_named === 'string' ? ` The task named ${item.carried.repos_named}; give all its repositories again.` : ''}`]
        : []),
      '',
      ...(missing.commands !== undefined
        ? ['', 'For commands, give the name of one choice; agents will not stop to ask about anything it allows.']
        : []),
      '',
      'Ask the person in this terminal for each missing value.',
      'Do not change any files. When you have every value, call tcb_submit with outputs { fields: { <name>: <value> } }.',
      ...(own.trim() ? ['', own.trim()] : []),
    ].join('\n');
  }

  /** AGT-20: a conversation that began with the person's own setup keeps it when it is resumed. One from before
   * Towercab left that setup out has no mark, and holds it too. */
  holdsSetup(item: number, conversation: string): boolean {
    return this.store.sessions(item).some((s) => s.agent_session === conversation && s.flags.personal_setup !== false);
  }

  /** What a step's agent has to hand in, in words. */
  reportHints(step: StepDef): string[] {
    return Object.entries(step.output).map(([k, p]) => (outputHint(p) ? `${k} ${outputHint(p)}` : k));
  }

  agentPrompt(item: Item, stage: StageDef, step: StepDef): string {
    const wf = this.flow(item.version_id);
    const env = exprEnv(this.store, wf, item, this.mode, Outside.of(this, item));
    const text = step.prompt_text ?? (step.prompt ? readFileSync(resolve(this.home, step.prompt), 'utf8') : '');
    const body = stage.id === INTERVIEW_STAGE ? this.interviewPrompt(item) : renderTemplate(text, env);
    const outs = this.reportHints(step);
    return [
      body.trim(),
      '',
      `--- tcb ---`,
      `Item ${item.name} (WI-${item.id}), stage ${stage.id}, step ${step.id}. Workspace: ${item.workspace ?? '(none)'}.`,
      ...(item.repos.length ? [reposNote(item)] : []),
      ...this.upToDate.reviewNote(item, stage, step),
      ...this.forks.note(item, step.actor ? wf.actors[step.actor] : undefined),
      ...this.cloud.note(item),
      `Read the full context with the tcb_context tool. When finished, call tcb_submit` +
        (outs.length ? ` with outputs ${outs.join(', ')}` : '') +
        (step.outcomes ? ` and an outcome (${step.outcomes.join(' | ')})` : '') +
        `. ${reachNote(step.actor ? wf.actors[step.actor] : undefined)}`,
      ...(step.session?.talk === 'required'
        ? [
            // ENG-24: questions typed out here are what the owner reads; a tcb_ask shows only as a folded tool call
            'The owner talks with you in this terminal and reads what you write here. Ask your questions here as plain text, then stop and wait for the reply. Do not use tcb_ask for them.',
          ]
        : this.global().coordinator && stage.id !== INTERVIEW_STAGE
        ? [
            `The owner does not watch this terminal. If you need the owner (a decision, or a command tcb refuses), ask once with tcb_ask. ${ON_A_CARD} You can go on meanwhile; the answer is typed in here.`,
          ]
        : []),
    ].join('\n');
  }

  /** ENG-16, ENG-18: the coordinator asks the person in its own terminal and submits the answers
   * with tcb_submit. It waits on the person, so it has no time limit (ENG-19). */
  private async runCoordinatorInterview(item: Item, step: StepDef, run: StepRun, signal: AbortSignal): Promise<StepResult> {
    const sid = coordinatorId(item.id);
    this.admission.forget(item.id);
    this.store.patchStepRun(run.id, { status: 'running', session_id: sid });
    let finish!: (r: StepResult) => void;
    const done = new Promise<StepResult>((r) => {
      finish = r;
    });
    const handler: SubmitHandler = (payload) => {
      const outputs = payload.outputs ?? {};
      const errs = this.validateOutputs(step, outputs, this.mustItem(item.id));
      if (errs.length) return { ok: false, message: `not yet: ${errs.join('; ')}` };
      this.store.patchStepRun(run.id, { outputs });
      finish({ ok: true });
      return { ok: true, message: 'accepted; tcb fills in the item and starts the work' };
    };
    this.submitters.set(sid, handler);
    this.event(item.id, 'interview_waiting', { missing: Object.keys(this.interviewMissing(item)) });
    const onAbort = () => finish({ ok: false, error: 'cancelled' });
    signal.addEventListener('abort', onAbort, { once: true });
    const res = await done;
    signal.removeEventListener('abort', onAbort);
    if (this.submitters.get(sid) === handler) this.submitters.delete(sid);
    if (signal.aborted) throw new Aborted();
    return res;
  }

  /** ENG-19: a step's time limit counts only the time its agent is not waiting on the person. A tick
   * that comes much later than planned means the computer slept; that gap is not the agent's time. */
  private stepTimer(itemId: number, sid: string, limitMs: number, finished: () => boolean, onTimeout: () => void): () => void {
    const every = Math.max(10, Math.min(1000, Math.floor(limitMs / 20)));
    let used = 0;
    let last = this.now();
    const t = setInterval(() => {
      const now = this.now();
      const dt = Math.max(0, Math.min(now - last, 2 * every));
      last = now;
      if (finished() || this.waitsOnPerson(itemId, sid)) return;
      used += dt;
      if (used >= limitMs) {
        clearInterval(t);
        onTimeout();
      }
    }, every);
    t.unref();
    return () => clearInterval(t);
  }

  /** ENG-19: a session waits on the person while it has an open question, its item has an open
   * decision for the person or a question from the coordinator, its terminal shows a prompt, or it
   * talks with the person and has finished its turn: still, and no longer showing that it works. */
  waitsOnPerson(itemId: number, sid: string): boolean {
    const item = this.store.item(itemId);
    if (item?.ask) return true;
    const open = this.store.openDecisions(itemId);
    if (open.some((d) => (d.kind === 'question' && d.data.from === sid) || ['approval', 'person', 'proposal', 'held', 'complete', 'talk', 'cloud'].includes(d.kind))) return true;
    const live = this.sessions.get(sid);
    // ENG-24: an agent that talks with the owner and has stopped writing waits for a reply
    const row = this.store.session(sid);
    if (live && row?.flags.talk === 'required' && Date.now() - live.lastOutputAt > TALK_QUIET_MS && !atPrompt(live, busyPatterns(row.adapter))) return true;
    return atPrompt(live, (row?.flags.prompt_patterns as string[] | undefined) ?? []);
  }

  private async runAgent(item: Item, stage: StageDef, step: StepDef, run: StepRun, actorId: string, signal: AbortSignal, resuming: boolean, sub?: string): Promise<StepResult> {
    const wf = this.flow(item.version_id);
    const g = this.global();
    const eff = effectiveActor(wf.actors[actorId] as AgentActor, item.autonomy);
    // ENG-16: the interview never edits files
    const actor: AgentActor = stage.id === INTERVIEW_STAGE ? { ...eff, permissions: 'read_only' } : eff;
    const adapter = this.adapterFor(item, actorId, actor.adapter);
    const sid = this.sessionId(item, sub ? `${step.id}-${sub}` : step.id, run);
    const release = await this.admission.acquire(
      signal,
      () => {
        this.store.patchStepRun(run.id, { status: 'queued' });
        // ENG-40: the wait for a free slot, with its start and end
        this.store.openWait(item.id, run.id, 'queue', this.now());
        this.changed(item.id);
      },
      this.turnOf(item),
      // ENG-51: the rule for Needs you, asked about this agent
      () => sectionOf(this, this.mustItem(item.id), false, sid).section === 'your_move',
    ).finally(() => {
      // a shutdown has ended the open waits itself, and the store may be closed
      if (!this.stopping) this.store.closeWait(item.id, run.id, 'queue', this.now());
    });
    try {
      if (signal.aborted) throw new Aborted();
      // ENG-50: what the restart cut off goes on now; what comes after it takes its turn
      this.cutOff.delete(`${item.id}:${item.entry}`);
      this.store.patchStepRun(run.id, { status: 'running' });
      if (item.bare) {
        await this.fill(item);
        item = this.mustItem(item.id);
      }
      // ENG-53: after the wait for a place, in which the base can move; never under an agent that goes on
      if (!resuming) {
        const up = this.toldBase(run, await this.upToDate.beforeAgent(item, stage, run, signal));
        if (up) return up;
        item = this.mustItem(item.id);
        // ENG-54: the version a reviewer looks at
        if (wf.version === 3 && step.output.verdict) this.store.patchStepRun(run.id, { outputs: { ...this.store.stepRun(run.id)?.outputs, commit: this.upToDate.heads(item) } });
      }
      // session context: fresh, continue (this step's last session), or resume another step's
      let resumeId: string | null = resuming ? run.agent_session : null;
      const sc = step.session?.context ?? 'fresh';
      if (!resumeId && sc === 'continue') resumeId = this.store.stepRuns(item.id).filter((r) => r.step === step.id && r.id !== run.id && r.agent_session).at(-1)?.agent_session ?? null;
      if (!resumeId && typeof sc === 'object') resumeId = this.store.stepRuns(item.id).filter((r) => r.step === sc.resume && r.agent_session).at(-1)?.agent_session ?? null;
      // a conversation Claude never saved (stopped before its first message) can't be resumed: start fresh
      if (resumeId && adapter === 'claude' && !canResume(item.workspace ?? this.home, resumeId)) {
        this.event(item.id, 'resume_skipped', { step: step.id, reason: 'the earlier conversation was never saved; starting fresh' });
        resumeId = null;
      }
      if (resumeId && adapter === 'claude' && !actor.personal_setup && this.holdsSetup(item.id, resumeId)) {
        this.event(item.id, 'resume_skipped', { step: step.id, reason: 'the earlier conversation holds the personal setup, which this agent no longer gets; starting fresh' });
        resumeId = null;
      }
      const launch = buildLaunch({
        actor,
        adapter,
        adapterDef: g.adapters[adapter],
        level: item.autonomy,
        prompt: this.agentPrompt(item, stage, step),
        resume: resumeId,
        continuing: !resuming && !!resumeId,
        restarted: resuming,
        home: this.home,
        cwd: item.workspace ?? this.home,
        env: { ...this.baseEnv(item, sid, true, { push: actor.push, secrets: actor.secrets, keep: actor.keep_env }), TCB_STEP: step.id },
        disallowed: g.security.agent_disallowed_commands,
        allowed: [...g.security.agent_allowed_commands, ...(actor.allowed_commands ?? [])],
        mockFile: actor.mock,
        role: 'step',
        push: actor.push,
        network: actor.network,
        allowRules: this.allowRules(item, actor.permissions === 'read_only' || actor.permissions === 'review', actorId),
      });
      this.store.patchStepRun(run.id, { session_id: sid, agent_session: launch.agentSession });
      let finish!: (r: StepResult) => void;
      const done = new Promise<StepResult>((r) => {
        finish = r;
      });
      let submitted = false;
      const quiet = this.clock.ms(g.defaults.person_quiet);
      this.submitters.set(sid, (payload0) => {
        if (submitted) return { ok: false, message: 'already submitted' };
        // AGT-13: a version 3 agent says yes or no with its verdict; an outcome word is ignored
        const payload = wf.version === 3 ? { ...payload0, outcome: undefined } : payload0;
        const outputs = payload.outputs ?? {};
        const errs = this.validateOutputs(step, outputs, this.mustItem(item.id));
        if (payload.outcome && step.outcomes && !step.outcomes.includes(payload.outcome) && payload.outcome !== 'pass')
          errs.push(`outcome '${payload.outcome}' is not one of ${step.outcomes.join(', ')}`);
        const cur = this.store.stepRun(run.id) as StepRun;
        if (errs.length) {
          const nudges = cur.nudges + 1;
          this.store.patchStepRun(run.id, { nudges });
          if (nudges > g.defaults.output_nudges) {
            submitted = true;
            finish({ ok: false, error: `invalid outputs after ${g.defaults.output_nudges} nudges: ${errs.join('; ')}` });
            return { ok: false, message: `invalid outputs; the step failed: ${errs.join('; ')}` };
          }
          return { ok: false, message: `invalid outputs, fix them and call tcb_submit again: ${errs.join('; ')}` };
        }
        if (step.session?.talk === 'required' && !this.store.session(sid)?.last_input_at)
          return { ok: false, message: 'a person must talk to you before you can finish: ask them and wait for their answer' };
        this.store.patchStepRun(run.id, { outputs: { ...cur.outputs, ...outputs }, outcome: payload.outcome ?? null });
        submitted = true;
        const live = this.sessions.get(sid);
        const typing = live && live.personInputAt && this.now() - live.personInputAt < quiet;
        void (async () => {
          try {
            if (typing || step.session?.complete === 'person') {
              const kind = step.session?.complete === 'person' ? 'complete' : 'held';
              const d = this.openDecision(item, kind, `${step.id}`, kind === 'held' ? 'The agent finished while you were typing. Release it when you are done.' : 'Click Done when the agent has finished.', ['done']);
              await this.waitDecision(d, signal);
            }
            this.event(item.id, 'step_done', { step: step.id, outcome: payload.outcome ?? 'pass' });
            finish({ ok: true, outcome: payload.outcome });
          } catch {
            finish({ ok: false, error: 'cancelled' });
          }
        })();
        return { ok: true, message: 'accepted' };
      });
      const live = this.spawnSession(
        {
          id: sid,
          item_id: item.id,
          role: 'step',
          name: sub ? `${step.id}/${sub}` : step.id,
          step_run: run.id,
          actor: actorId,
          adapter,
          state: 'running',
          agent_session: launch.agentSession,
          interactive: 1,
          flags: { permissions: actor.permissions, personal_setup: !!actor.personal_setup, push: actor.push, network: actor.network, secrets: actor.secrets, sandbox: !!actor.sandbox, talk: step.session?.talk ?? null, prompt_patterns: promptPatterns(adapter, g.adapters[adapter]?.prompt_patterns) },
        },
        launch.argv,
        item.workspace ?? this.home,
        launch.env,
        resuming,
      );
      if (step.session?.talk === 'required') this.event(item.id, 'talk_required', { step: step.id });
      const timeoutMs = this.clock.ms(step.timeout ?? g.defaults.timeout);
      const stopTimer = this.stepTimer(item.id, sid, timeoutMs, () => submitted, () => finish({ ok: false, error: `timed out after ${step.timeout ?? g.defaults.timeout}` }));
      live.exited.then((code) => {
        if (!submitted) finish({ ok: false, error: `agent exited (code ${code}) without submitting` });
      });
      const onAbort = () => finish({ ok: false, error: 'cancelled' });
      signal.addEventListener('abort', onAbort, { once: true });
      const res = await done;
      stopTimer();
      signal.removeEventListener('abort', onAbort);
      this.submitters.delete(sid);
      // stay open to talk to for available.until, then stop
      const until = step.session?.available_until;
      const grace = this.clock.ms(g.defaults.cancel_grace);
      if (until && res.ok && !signal.aborted) setTimeout(() => void this.sessions.stop(sid, grace), this.clock.ms(until));
      else await this.sessions.stop(sid, grace);
      if (signal.aborted) throw new Aborted();
      return res;
    } finally {
      release();
    }
  }

  // ------------------------------------------------------------ people and decisions

  openDecision(item: Item, kind: Decision['kind'], ref: string, prompt: string | null, choices: string[], data: Record<string, unknown> = {}, dueAt: number | null = null, again = false): Decision {
    const visit = this.store.visits(item.id, item.stage);
    const existing = this.store.findDecision(item.id, kind, item.entry, ref);
    // an answered approval is kept for this entry; one closed unanswered by a restart of the item (superseded) asks again
    if (existing && (existing.status === 'open' || (!again && (kind === 'approval' || kind === 'person') && existing.choice != null))) return existing;
    const d = this.store.addDecision({ item_id: item.id, kind, stage: item.stage, visit, entry: item.entry, ref, prompt, choices, data, created_at: this.now(), due_at: dueAt });
    if (kind === 'approval' || kind === 'person') this.event(item.id, 'gate_opened', { decision: d.id, ref, choices });
    else this.changed(item.id);
    return d;
  }

  /** AGT-5: a question of a step's agent. The coordinator gets the first try at it. */
  childQuestion(item: Item, row: SessionRow, question: string) {
    const host = this.global().coordinator;
    const due = host ? this.now() + this.clock.ms(host.relay_timeout) : this.now();
    const d = this.store.addDecision({ item_id: item.id, kind: 'question', stage: item.stage, visit: null, entry: item.entry, ref: row.name, prompt: question, choices: [], data: { from: row.id }, created_at: this.now(), due_at: due });
    this.event(item.id, 'child_question', { decision: d.id, from: row.id, question });
  }

  waitDecision(d: Decision, signal: AbortSignal): Promise<Decision> {
    const cur = this.store.decision(d.id) as Decision;
    if (cur.status === 'closed') return Promise.resolve(cur);
    this.admission.forget(d.item_id);
    return new Promise((res, rej) => {
      const onAbort = () => {
        this.waiters.delete(d.id);
        rej(new Aborted());
      };
      this.waiters.set(d.id, (x) => {
        signal.removeEventListener('abort', onAbort);
        res(x);
      });
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Settle an open decision. */
  decide(decisionId: number, choice: string, comment?: string | null, more: Record<string, unknown> = {}, texts?: { repo: string; title: string; body: string }[]): Decision {
    const d = this.store.decision(decisionId);
    if (!d) throw new Error(`no decision ${decisionId}`);
    if (d.status !== 'open') throw new Error(`decision ${decisionId} is already settled`);
    if (d.choices.length && !d.choices.includes(choice)) throw new Error(`'${choice}' is not one of ${d.choices.join(', ')}`);
    const rule = d.data.comment as 'optional' | 'required' | { required_if: string[] } | undefined;
    const needComment = rule === 'required' || (typeof rule === 'object' && rule?.required_if?.includes(choice));
    if (needComment && !comment?.trim()) throw new Error(`a comment is required for '${choice}'`);
    // ENG-57: what the person approves is posted as it stands
    if (texts && Array.isArray(d.data.posts)) {
      const posts = (d.data.posts as Post[]).map((p) => {
        const t = texts.find((x) => x.repo === p.repo);
        if (!t || (t.title === p.title && t.body === p.body)) return p;
        if (!t.title.trim()) throw new Error(`The pull request for ${p.repo} needs a title.`);
        // what the person did not change is still the agent's
        return { ...p, title: t.title.trim(), body: t.body, edited: true, cloud: p.cloud?.filter((k) => t[k] === p[k]) };
      });
      this.store.patchDecision(d.id, { data: { ...d.data, posts } });
    }
    this.store.closeDecision(d.id, choice, comment ?? null, this.now());
    const closed = this.store.decision(d.id) as Decision;
    this.event(d.item_id, 'decided', { decision: d.id, kind: d.kind, ref: d.ref, choice, comment: comment ?? null, ...more });
    this.waiters.get(d.id)?.(closed);
    this.waiters.delete(d.id);
    if (d.kind === 'ticket') void this.tickets.answer(d.item_id, choice, d.data.closed as Ended).catch((e: unknown) => this.block(d.item_id, `internal error: ${(e as Error).message}`));
    return closed;
  }

  private async runHuman(item: Item, stage: StageDef, step: StepDef, run: StepRun, signal: AbortSignal): Promise<StepResult> {
    const actor = this.flow(item.version_id).actors[step.actor as string];
    const stuck = stage.id === ASK_STAGE ? (item.carried.stuck as { why?: string; outside?: Words } | undefined) : undefined;
    const prompt = stuck
      ? `${stuck.why ?? 'The item stopped.'}\n\nTry this step again, skip it and go on to the next one, or drop the item.`
      : step.prompt && existsSync(resolve(this.home, step.prompt))
        ? readFileSync(resolve(this.home, step.prompt), 'utf8')
        : (actor?.kind === 'human' ? actor.description : undefined) ?? `${stage.title}: ${step.id}`;
    const d = this.openDecision(item, 'person', step.id, prompt, step.outcomes ?? ['pass'], { step_run: run.id, ...(stuck?.outside ? { outside: stuck.outside } : {}) });
    this.store.patchStepRun(run.id, { status: 'waiting' });
    this.changed(item.id);
    const closed = await this.waitDecision(d, signal);
    this.store.patchStepRun(run.id, { outputs: { decision: closed.choice, comment: closed.comment } });
    return { ok: true, outcome: closed.choice ?? 'pass' };
  }

  // ------------------------------------------------------------ waits (WF-10, ENG-11)

  private async runWait(item: Item, step: StepDef, run: StepRun, signal: AbortSignal): Promise<StepResult> {
    const w = step.wait as NonNullable<StepDef['wait']>;
    this.store.patchStepRun(run.id, { status: 'waiting' });
    const due = w.timeout ? run.started_at + this.clock.ms(w.timeout.after) : null;
    const d = this.openDecision(item, 'wait', step.id, `Waiting: ${step.id}`, [...new Set([...w.person_outcomes, ...w.outcomes, ...(w.timeout ? [w.timeout.outcome] : [])])], { on: w.on, step_run: run.id }, due);
    const forced = this.waitDecision(d, signal).then((x) => x.choice as string);
    const ac = new AbortController();
    const stopAll = () => ac.abort(new Aborted());
    signal.addEventListener('abort', stopAll, { once: true });
    const poll = (async (): Promise<string> => {
      let failures = 0;
      for (;;) {
        if (due && this.now() >= due) return (w.timeout as { outcome: string }).outcome;
        const r = await this.runCommand(item, 'wait', step.id, this.argvOf(w.until, item), this.baseEnv(item, '', false), this.clock.ms('PT10M'), ac.signal, run);
        const out = lastLines(r.tail, 1).trim();
        if (r.code === 0 && w.outcomes.includes(out)) return out;
        // what the poll last said, shown with the item, so an outcome the step doesn't know is easy to spot
        const said = r.code === 0 ? out.slice(0, 80) : `exit ${r.code}`;
        const cur = this.store.decision(d.id);
        if (cur && cur.status === 'open' && cur.data.last !== said) {
          this.store.patchDecision(d.id, { data: { ...cur.data, last: said } });
          this.changed(item.id);
        }
        if (r.code !== 0 && ++failures > step.retry && step.retry > 0) throw new Error(`poll failed ${failures} times`);
        const wait = this.clock.ms(w.every);
        await this.clock.sleep(due ? Math.min(wait, Math.max(0, due - this.now())) : wait, ac.signal);
      }
    })();
    try {
      const outcome = await Promise.race([forced, poll]);
      if (this.store.decision(d.id)?.status === 'open') this.store.closeDecision(d.id, outcome, 'settled by poll', this.now());
      this.waiters.delete(d.id);
      return { ok: true, outcome };
    } catch (e) {
      if (signal.aborted) throw new Aborted();
      return { ok: false, error: (e as Error).message };
    } finally {
      stopAll();
      signal.removeEventListener('abort', stopAll);
      poll.catch(() => {});
      forced.catch(() => {});
    }
  }

  // ------------------------------------------------------------ gates (WF-11)

  private async runGate(item: Item, stage: StageDef, visit: number, signal: AbortSignal): Promise<string | 'blocked'> {
    // ENG-50: a check can take long, and the item does not ask for a place meanwhile
    this.admission.forget(item.id);
    for (const [i, cond] of stage.gate.entries()) {
      const cur = this.mustItem(item.id);
      let r: string;
      try {
        r = await this.runCond(cur, stage, visit, cond, i, signal);
      } catch (e) {
        if (e instanceof Aborted || signal.aborted) throw new Aborted();
        this.block(item.id, `gate ${stage.id}[${i}]: ${(e as Error).message}`);
        return 'blocked';
      }
      if (r !== 'pass') return r;
    }
    return 'pass';
  }

  private async runCond(item: Item, stage: StageDef, visit: number, cond: GateCond, idx: number, signal: AbortSignal): Promise<string> {
    const env = exprEnv(this.store, this.flow(item.version_id), item, this.mode);
    const forcedOpen = cond.kind === 'approval' && item.escalate > 0;
    if (cond.when && !evalExpr(cond.when, env) && !forcedOpen) return 'pass';
    switch (cond.kind) {
      case 'check': {
        const r = await this.runCommand(item, 'check', `${stage.id}-check${idx}`, this.argvOf(cond.check, item), this.baseEnv(item, '', false), this.clock.ms(cond.timeout ?? 'PT30M'), signal);
        return r.code === 0 && !r.timedOut ? 'pass' : cond.else;
      }
      case 'verdict': {
        const run = this.store.stepRuns(item.id).filter((r) => r.step === cond.step && r.entry === item.entry && r.status === 'passed').at(-1);
        const out = run?.outputs[cond.output];
        const value = out && typeof out === 'object' ? (out as Record<string, unknown>)[cond.field] : out;
        if (value === undefined) throw new Error(`no ${cond.output}.${cond.field} from step ${cond.step}`);
        const outcome = cond.map[String(value)] ?? String(value);
        this.event(item.id, 'verdict', { step: cond.step, value, outcome });
        return outcome;
      }
      case 'any': {
        for (const [j, c] of cond.of.entries()) if ((await this.runCond(item, stage, visit, c, idx * 10 + j, signal)) === 'pass') return 'pass';
        return cond.else;
      }
      case 'approval': {
        // standing orders pre-decide the next approval of a stage
        const so = item.standing_orders[stage.id];
        const allVerdictsPass = stage.gate.filter((g) => g.kind === 'verdict').length > 0 && this.store.stepRuns(item.id).filter((r) => r.entry === item.entry && r.status === 'failed').length === 0;
        const d = this.openDecision(item, 'approval', cond.id, cond.prompt ? renderTemplate(readFileSync(resolve(this.home, cond.prompt), 'utf8'), env) : `${stage.title}: approve?`, cond.choices, {
          comment: cond.comment,
          map: cond.map,
        });
        if (item.escalate > 0) this.store.patchItem(item.id, { escalate: 0 }, this.now());
        if (so && d.status === 'open' && (so.if === 'always' || allVerdictsPass)) {
          const orders = { ...item.standing_orders };
          delete orders[stage.id];
          this.store.patchItem(item.id, { standing_orders: orders }, this.now());
          this.decide(d.id, so.choice, 'standing order');
        }
        // ENG-17: an answer the person asked tcb to remember, for every item (never when escalated)
        const kept = this.store.rememberedAnswers()[stage.id];
        if (kept && !forcedOpen && this.store.decision(d.id)?.status === 'open' && cond.choices.includes(kept.choice) && (kept.if === 'always' || allVerdictsPass)) {
          this.event(item.id, 'remembered_answer', { stage: stage.id, choice: kept.choice });
          this.decide(d.id, kept.choice, 'remembered answer');
        }
        // WF-16: the item's autonomy level may pass this approval on its own (never when escalated)
        const passes = this.flow(item.version_id).autonomy.defs[item.autonomy]?.passes ?? [];
        if (d.status === 'open' && this.store.decision(d.id)?.status === 'open' && !forcedOpen && (passes === '*' || passes.includes(cond.id) || passes.includes(stage.id))) {
          const choice = cond.choices.includes('approve') ? 'approve' : cond.choices[0];
          this.event(item.id, 'autonomy_passed', { level: item.autonomy, ref: cond.id, choice });
          this.decide(d.id, choice, `autonomy ${item.autonomy}`);
        }
        const closed = await this.waitDecision(d, signal);
        const choice = closed.choice as string;
        return cond.map[choice] ?? (choice === 'approve' ? 'pass' : choice);
      }
    }
  }

  // ------------------------------------------------------------ restart (ENG-13)

  start() {
    // ENG-40: a wait an earlier server left open ended when that server last showed a sign of life
    if (!this.store.meta('waits_since')) this.store.setMeta('waits_since', String(this.now()));
    this.store.closeWaits(this.store.readings('own', 0).at(-1)?.ts ?? 0);
    // AGT-5: questions from agents that had already ended before this start wait for no one
    for (const d of this.store.openDecisions()) {
      if (d.kind !== 'question') continue;
      const s = this.store.session(String(d.data.from ?? ''));
      if (!s || s.state === 'ended' || s.state === 'crashed') this.store.closeDecision(d.id, null, 'the agent that asked has ended', this.now());
    }
    for (const s of this.store.sessions()) {
      // AGT-18: a session in the cloud went on while Towercab was off
      if (this.cloud.goesOn(s)) continue;
      // a coordinator marked crashed by an earlier shutdown sleeps too, and wakes when needed
      if ((['running', 'starting', 'idle', 'queued'].includes(s.state) || (s.role === 'coordinator' && s.state === 'crashed')) && !this.sessions.get(s.id))
        this.store.patchSession(s.id, { state: s.role === 'coordinator' ? 'hibernated' : 'ended', ended_at: this.now() });
    }
    const active = this.store.items().filter((it) => it.status === 'active');
    for (const it of active) if (this.store.activeStepRuns(it.id).some((r) => r.agent_session)) this.cutOff.add(`${it.id}:${it.entry}`);
    this.cloud.start();
    for (const it of active) this.startDriver(it.id);
    this.releaseWaiting();
    this.tickets.start();
    this.lending = setInterval(() => this.reviewPlaces(), Math.max(10, Math.round(1000 / this.clock.scale)));
    this.lending.unref();
    this.poller.start();
    this.scheduler.start();
    this.meter.start();
    this.watch.start();
    this.merged.start();
    this.facts.start();
  }

  /** ENG-51: agents that wait for the person give their places away, and count again once answered. */
  private reviewPlaces() {
    if (this.stopping) return;
    const before = this.admission.lent;
    this.admission.review(this.now(), this.clock.ms('PT1M'));
    if (this.admission.lent !== before) this.changed();
  }

  async shutdown() {
    this.stopping = true;
    clearInterval(this.lending);
    this.store.closeWaits(this.now());
    this.meter.stop();
    await Promise.all([this.tickets.stop(), this.poller.stop(), this.facts.stop(), this.watch.stop(), this.merged.stop(), this.cloud.stop()]);
    this.scheduler.stop();
    const ds = [...this.drivers.values()];
    for (const d of ds) d.ac.abort(new Aborted());
    await this.sessions.stopAll(1000);
    await Promise.allSettled(ds.map((d) => d.p));
  }

  /** Stop and restart an item's driver around a state change. */
  async restartItem(id: number, mutate: () => void) {
    await this.stopDriver(id);
    for (const s of this.store.sessions(id)) if (s.role !== 'coordinator' && this.sessions.get(s.id)) await this.sessions.stop(s.id, this.clock.ms(this.global().defaults.cancel_grace));
    for (const r of this.store.activeStepRuns(id)) this.store.patchStepRun(r.id, { status: 'cancelled', ended_at: this.now() });
    for (const d of this.store.openDecisions(id)) if (['approval', 'person', 'held', 'complete', 'wait', 'talk', 'cloud'].includes(d.kind)) this.store.closeDecision(d.id, null, 'superseded', this.now());
    mutate();
    const it = this.mustItem(id);
    if (it.status === 'active') this.startDriver(id);
    this.changed(id);
  }

  // ------------------------------------------------------------ views

  progress(item: Item): { phase: string; state: 'done' | 'current' | 'todo'; gate: boolean }[] {
    const wf = this.flow(item.version_id);
    const line = this.line(item).map((s) => wf.stages[s]).filter((s) => s.progress === 'show');
    // ENG-16: an interviewed item shows the interview as its first phase
    if (wf.stages[INTERVIEW_STAGE] && (item.stage === INTERVIEW_STAGE || this.store.visits(item.id, INTERVIEW_STAGE) > 0)) line.unshift(wf.stages[INTERVIEW_STAGE]);
    const phases: { phase: string; stages: StageDef[] }[] = [];
    for (const s of line) {
      const last = phases.at(-1);
      if (last && last.phase === s.phase) last.stages.push(s);
      else phases.push({ phase: s.phase, stages: [s] });
    }
    const final = FINAL.includes(item.status);
    const curIdx = phases.findIndex((p) => p.stages.some((s) => s.id === item.stage));
    return phases.map((p, i) => ({
      phase: p.phase,
      state: final && item.status === 'done' ? 'done' : i < curIdx ? 'done' : i === curIdx && !isWaiting(item) ? 'current' : 'todo',
      gate: p.stages.some((s) => s.gate.some((g) => g.kind === 'approval') || s.steps.some((st) => st.kind === 'human') || this.asksBefore(item, s.id)),
    }));
  }

  /** UI-27: the diff of each repository of an item with several. */
  diffsOf(item: Item, attempt: boolean, stat: boolean): { name: string; diff: string }[] {
    return item.repos.filter((r) => r.name).map((r) => ({ name: r.name, diff: this.diffOf({ ...this.inRepo(item, r), repos: [] }, attempt, stat) }));
  }

  diffOf(item: Item, attempt: boolean, stat: boolean): string {
    if (item.repos.length) return this.diffsOf(item, attempt, stat).flatMap((d) => (d.diff ? [`# ${d.name}\n${d.diff}`] : [])).join('\n');
    if (!item.branch) return '';
    const ref = baseRef(item.repo, item.base_branch, this.runDir);
    if (!item.workspace) {
      // REPO-4: the worktree is gone; read the branch from the cache
      if (!item.repo || !isCached(item.repo, this.runDir)) return '';
      try {
        const mb = git(item.repo, ['merge-base', ref, item.branch]);
        return git(item.repo, ['diff', ...(item.bare ? ['--no-ext-diff', '--no-textconv'] : []), ...(stat ? ['--stat'] : []), mb, item.branch]);
      } catch {
        return '';
      }
    }
    const base = attempt ? (item.stage_base ?? mergeBase(item.workspace, ref)) : mergeBase(item.workspace, ref);
    return diff(item.workspace, base, stat, !!item.bare);
  }

  purge(id: number) {
    const it = this.mustItem(id);
    if (!FINAL.includes(it.status)) throw new Error(`WI-${id} is not final; cancel it first`);
    if (it.repos.length) this.removeCheckouts(it, () => true);
    else if (it.workspace) {
      removeWorkspace(it.repo, it.workspace);
      rmSync(it.workspace, { recursive: true, force: true });
    }
    removeArtifacts(this.store, this.runDir, id);
    this.store.patchItem(id, { workspace: null }, this.now());
    this.event(id, 'purged', {});
  }

  writeToken(token: string) {
    const f = join(this.runDir, 'server.token');
    writeFileSync(f, token, { mode: 0o600 });
  }

  itemView = itemView;
}

/** git for the GitHub steps: stops with the step, and gives up after 2 minutes (10 for a push or a fetch). */
/** SAF-10: added to why a script failed in a workspace without the project's files. */
const NO_FILES_HERE = "\nThe project's files are not on this computer, because this item's agents work in Claude's cloud. A script that needs them cannot run here; it finds only git's history.";

export function gitOut(cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  // without the settings in front of the command
  const what = `git ${args.filter((a, i) => a !== '-c' && args[i - 1] !== '-c').slice(0, 2).join(' ')}`;
  const long = args.includes('push') || args.includes('fetch');
  return new Promise((ok, fail) => {
    execFile('git', args, { cwd, encoding: 'utf8', signal, timeout: long ? 600_000 : 120_000, killSignal: 'SIGKILL', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
      if (signal?.aborted) fail(signal.reason);
      else if (err && (err as { killed?: boolean }).killed) fail(new Error(`${what}: no answer within ${long ? 10 : 2} minutes`));
      else if (err) fail(Object.assign(new Error(`${what}: ${String(stderr || err.message).trim().split('\n').slice(-3).join(' ')}`), { code: err.code }));
      else ok(stdout);
    });
  });
}

/** REPO-8: what an agent is told about an item's several repositories. */
function reposNote(item: Item): string {
  return [
    `This task may change several repositories. Each has its own checkout in the workspace, on the branch ${item.branch}:`,
    ...item.repos.map((r) => `- ${r.name}/ (base branch ${r.base_branch})`),
    'Run git and the project commands inside a checkout, and follow the instructions (CLAUDE.md, AGENTS.md) each one has. Commit in every repository you change and leave the others as they are. Each changed repository gets its own pull request; they merge together, in the order above. To work in a repository that is not listed, ask the owner first.',
  ].join('\n');
}

/** WF-21: what an agent is told about Towercab's built-in outputs. */
const OUTPUT_HINTS: Record<string, string> = {
  '@report': '{ summary }',
  '@pr': '{ summary, title, body }: title and body are those of the pull request',
  '@verdict': '{ verdict: pass | fail, notes }: fail sends the work back, and notes say what to change',
};

function outputHint(path: string): string | undefined {
  if (!path.endsWith(WITH_TICKET)) return OUTPUT_HINTS[path];
  return `${OUTPUT_HINTS[path.slice(0, -WITH_TICKET.length)].replace(' }', ', ticket }')}${path.startsWith('@pr') ? ',' : ':'} ticket is the id of the ticket you wrote`;
}

/** The coordinator's session id for an item (AGT-3). */
export function coordinatorId(item: number): string {
  return `wi${item}-coordinator`;
}

/** One line telling an agent what it may reach (SAF-5, SAF-6). */
export function reachNote(actor: ActorDef | undefined): string {
  const a = actor && actor.kind !== 'human' ? actor : undefined;
  const box = a?.kind === 'agent' && a.sandbox ? ' You run in a sandbox: only this workspace and /tmp can be written, and files outside it may be missing.' : '';
  if (a?.push && a.network) return `You may push and use the network.${box}`;
  if (a?.push) return `You may push your branch and use gh; do not call other remote services.${box}`;
  if (a?.network) return `You may use the network, but never push.${box}`;
  return `Never push, fetch or call remote services.${box}`;
}

/** MET-43: the numbers of a script's last `numbers: {"name": 3}` line, or null. */
export function numbersLine(tail: string): Record<string, number> | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI
  const lines = tail.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*numbers:\s*(\{.*\})\s*$/.exec(lines[i]);
    if (!m) continue;
    try {
      const got = numbersOf({ numbers: JSON.parse(m[1]) });
      return Object.keys(got).length ? got : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function lastLines(s: string, n = 3): string {
  // strip ANSI escapes
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI
  const clean = s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
  return clean.trim().split('\n').slice(-n).join(' | ');
}
