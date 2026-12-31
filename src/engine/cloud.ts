// AGT-17..AGT-19, SAF-10, WF-46: agents that work in Claude's cloud. Towercab pushes a branch for the session,
// starts it with Claude Code, and once a minute fetches what the session pushed: its code and a report.
// Nothing here runs or checks out the project's code, and whatever goes wrong asks the person.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { ownedByWf, trustFolder } from '../claude-trust.ts';
import { INTERVIEW_STAGE } from '../config/load.ts';
import type { AgentActor, StageDef, StepDef, Where } from '../config/types.ts';
import { agentsOf, CLOUD_AGENTS, CLOUD_SILENCE, isWhere, onlyHere, whereOf, whereProblem } from '../config/where.ts';
import { fetchInto, isCached, resolveRepo } from '../repos.ts';
import { filterEnv } from '../sessions.ts';
import { type CloudRow, type Decision, FINAL, type Item, type SessionRow, type StepRun } from '../store.ts';
import { span } from '../util/span.ts';
import { headCommit, NO_FILES, NO_HOOKS, slugify } from '../workspace.ts';
import { cloudTask, MOST_REPORT, readReport, type Told } from './cloud-text.ts';
import { exprEnv, renderTemplate } from './context.ts';
import { Aborted, Admission, dropParentClaudeEnv, type Engine, gitOut, type StepResult } from './engine.ts';
import { stripAnsi } from './ops.ts';
import { ending, Outside, type Part } from './outside.ts';
import { hide } from './scrub.ts';

const START_MS = 60_000;
const LINK = /https:\/\/claude\.ai\/code\/(session_\w+)/;
/** where the branches of sessions are kept in the clone: no agent's `origin/*` shows them */
const REFS = 'refs/tcb-cloud';

type Trouble = 'not_started' | 'silent' | 'gone' | 'unsent' | 'unfit' | 'invalid' | 'unreachable' | 'unlinked';
const CHOICES: Record<Trouble, string[]> = {
  not_started: ['start_again', 'run_here'],
  silent: ['ask_report', 'wait_longer', 'start_again', 'run_here'],
  gone: ['start_again', 'run_here'],
  unsent: ['send_again', 'start_again', 'run_here'],
  unfit: ['ask_report', 'start_again', 'run_here'],
  invalid: ['ask_report', 'start_again', 'run_here'],
  unreachable: ['run_here'],
  unlinked: ['start_again', 'run_here'],
};
export const CLOUD_LABELS: Record<string, string> = {
  ask_report: 'Ask for its report',
  wait_longer: 'Wait longer',
  start_again: 'Start again',
  send_again: 'Send it again',
  run_here: 'Run on this computer',
  cancel: 'Cancel this item',
};

/** A session whose step waits for it now. */
interface Watcher {
  row: number;
  wake(): void;
  /** fetches in a row that failed, and why the last one did */
  failed: number;
  why: string;
  /** whether one has worked since the step began to wait */
  looked: boolean;
}

/** What the page says about a session (UI-58). */
export interface CloudView {
  url: string | null;
  heard_at: number;
  /** Towercab stopped reading it, and nothing stopped the session itself */
  left: boolean;
}

export class Cloud {
  private e: Engine;
  /** WF-46: the agents in the cloud have places of their own */
  places = new Admission(CLOUD_AGENTS);
  private watchers = new Map<number, Watcher>();
  private timer?: NodeJS.Timeout;
  private busy: Promise<void> | null = null;
  private ending = new AbortController();
  /** the command that starts Claude Code, and how long it may take to give a link; tests have a stand-in */
  command: string[] = ['claude'];
  startMs = START_MS;

  constructor(e: Engine) {
    this.e = e;
  }

  start() {
    // the branches of items that ended while Towercab was off
    for (const id of new Set(this.e.store.clouds().filter((r) => !r.cleaned).map((r) => r.item_id))) if (FINAL.includes(this.e.store.item(id)?.status ?? 'active')) void this.ended(id);
    this.timer = setInterval(() => void this.take(), Math.max(10, this.e.clock.ms('PT1M')));
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    this.ending.abort(new Error('Towercab stops'));
    await this.busy;
  }

  // ------------------------------------------------------------ where an agent works (WF-46)

  /** `mock` agents stand in for every other, so nothing goes to the cloud for them. */
  private wanted(item: Item, agent: string): Where {
    const wf = this.e.flow(item.version_id);
    if (whereOf(wf, item, agent) !== 'cloud') return 'computer';
    const a = wf.actors[agent] as AgentActor;
    return a.adapter === 'claude' && this.e.adapterFor(item, agent, a.adapter) === 'mock' ? 'computer' : 'cloud';
  }

  private agents(item: Item): string[] {
    return agentsOf(this.e.flow(item.version_id), item.route);
  }

  /** Whether any agent of the item works in the cloud. */
  has(item: Item): boolean {
    return this.agents(item).some((a) => this.wanted(item, a) === 'cloud');
  }

  /** Where this step's agent works: settled at its first try on this visit, until the person moves it. */
  placeOf(item: Item, stage: StageDef, step: StepDef): Where {
    const agent = step.actor ?? '';
    if (stage.id === INTERVIEW_STAGE || item.here?.includes(agent)) return 'computer';
    if (this.e.store.clouds(item.id).some((r) => r.step === step.id && r.entry === item.entry)) return 'cloud';
    if (this.e.store.stepRuns(item.id).some((r) => r.step === step.id && r.entry === item.entry && r.session_id)) return 'computer';
    return this.wanted(item, agent);
  }

  /** Why the item cannot go on in the cloud, and which agents would have to work here instead. */
  private problem(item: Item): { agents: string[]; why: string } | null {
    const wf = this.e.flow(item.version_id);
    if (wf.version !== 3) return null;
    const all = this.agents(item);
    const word = item.fields.where;
    if (word !== undefined && word !== null && !isWhere(word) && !all.every((a) => item.here?.includes(a))) return { agents: all, why: `This item cannot start: its ${whereProblem(word)}` };
    const cloud = all.filter((a) => this.wanted(item, a) === 'cloud');
    if (!cloud.length) return null;
    const stuck = cloud.find((a) => onlyHere(wf.actors[a] as AgentActor));
    if (stuck) return { agents: [stuck], why: `This item is set to work in Claude's cloud, but its agent "${stuck}" cannot work there, because ${onlyHere(wf.actors[stuck] as AgentActor)}.` };
    if (item.repos.length) return { agents: cloud, why: `This item is set to work in Claude's cloud, but it has ${item.repos.length} repositories and a cloud session takes only one.` };
    if (!item.repo || !this.onGitHub(item.repo)) return { agents: cloud, why: `This item is set to work in Claude's cloud, but ${item.repo ? 'its repository is not on GitHub' : 'it has no repository'}, and a cloud session gets the code from GitHub.` };
    return null;
  }

  private onGitHub(repo: string): boolean {
    if (isCached(repo, this.e.runDir)) return !!this.e.githubName({ repo } as Item);
    const r = resolveRepo(repo, this.e.repoConfig(), this.e.home, this.e.runDir);
    // a bare name is looked up on GitHub (WF-27)
    return r.kind === 'remote' ? r.host.id === 'github' : !isAbsolute(repo) && !repo.startsWith('.') && !this.e.repoConfig().repos[repo];
  }

  /** Before a step: true when the item can go on. Without it the item waits for the person, and never works
   * here by itself; false when they cancelled it. */
  async ready(item: Item, signal: AbortSignal): Promise<boolean> {
    for (;;) {
      item = this.e.mustItem(item.id);
      const p = this.problem(item);
      if (!p) return true;
      const names = p.agents.length > 1 ? 'its agents' : `"${p.agents[0]}"`;
      const d = this.e.openDecision(item, 'cloud', `cannot:${p.agents.join(',')}`, `${p.why}\n\nRun ${names} on this computer, where the project's code then runs, or cancel the item.`, ['run_here', 'cancel'], { reason: 'an agent cannot work in the cloud', title: 'This item cannot work in the cloud as it is' });
      const closed = await this.e.waitDecision(d, signal);
      if (closed.choice === 'cancel') {
        this.e.finish(item.id, 'cancelled', 'you cancelled it, because it cannot work in the cloud');
        return false;
      }
      if (closed.choice === 'run_here') this.here(item.id, p.agents);
    }
  }

  private here(id: number, agents: string[]) {
    const item = this.e.mustItem(id);
    this.e.store.patchItem(id, { here: [...new Set([...(item.here ?? []), ...agents])] }, this.e.now());
    this.e.event(id, 'cloud_here', { agents });
  }

  /** Whether the item waits for a place in the cloud. */
  queued(id: number): boolean {
    return this.places.queue.some((x) => x.turn.item === id);
  }

  // ------------------------------------------------------------ a step in the cloud

  /** Runs the step in the cloud. `here`: the person moved its agent to this computer. */
  async run(item: Item, stage: StageDef, step: StepDef, run: StepRun, signal: AbortSignal, before: () => Promise<StepResult | null>): Promise<StepResult | 'here'> {
    const { store } = this.e;
    this.e.admission.forget(item.id);
    const release = await this.places
      .acquire(
        signal,
        () => {
          store.patchStepRun(run.id, { status: 'queued' });
          store.openWait(item.id, run.id, 'queue', this.e.now());
          this.e.changed(item.id);
        },
        { ...this.e.turnOf(item), finishing: false },
      )
      .finally(() => {
        if (!this.e.stopping) store.closeWait(item.id, run.id, 'queue', this.e.now());
      });
    try {
      if (signal.aborted) throw new Aborted();
      store.patchStepRun(run.id, { status: 'running' });
      // one that Towercab's restart or an upgrade cut off goes on; one it was still preparing never existed
      let row = store.clouds(item.id).findLast((r) => r.step === step.id && r.entry === item.entry && !['left', 'done'].includes(r.state));
      if (row?.state === 'preparing') {
        this.leave(row);
        row = undefined;
      }
      // its report was taken just before Towercab stopped
      const got = store.clouds(item.id).findLast((r) => r.step === step.id && r.entry === item.entry);
      if (!row && got?.state === 'done') {
        store.patchStepRun(run.id, { session_id: got.sid, outputs: { ...store.stepRun(got.run_id)?.outputs } });
        return { ok: true };
      }
      const goesOn = !!row;
      if (row) this.adopt(row, run);
      else {
        const no = await before();
        if (no) return no;
        item = this.e.mustItem(item.id);
        if (step.output.verdict) store.patchStepRun(run.id, { outputs: { ...store.stepRun(run.id)?.outputs, commit: this.e.upToDate.heads(item) } });
        const last = step.session?.context === 'continue' ? store.clouds(item.id).findLast((r) => r.step === step.id) : undefined;
        if (last?.state === 'done' && last.session) row = await this.nextRound(item, stage, step, run, last, signal);
      }
      for (;;) {
        row ??= await this.begin(this.e.mustItem(item.id), stage, step, run, signal);
        const r = await this.follow(row.id, step, run, signal, goesOn);
        if (r !== 'again' && r !== 'here') return r;
        this.leave(this.row(row.id));
        row = undefined;
        if (r === 'here') {
          this.here(item.id, [step.actor as string]);
          return 'here';
        }
      }
    } finally {
      release();
    }
  }

  private row(id: number): CloudRow {
    return this.e.store.cloud(id) as CloudRow;
  }

  private adopt(row: CloudRow, run: StepRun) {
    this.e.store.patchCloud(row.id, { run_id: run.id });
    this.e.store.patchStepRun(run.id, { session_id: row.sid });
    this.e.store.patchSession(row.sid, { step_run: run.id, state: 'running', ended_at: null });
  }

  /** Item, step and round: the same for every try of one round. */
  private taskOf(item: Item, step: StepDef, run: StepRun): string {
    const rounds = new Set(this.e.store.stepRuns(item.id).flatMap((r) => (r.step === step.id && r.status !== 'skipped' && r.id <= run.id ? [r.entry] : [])));
    return `WI-${item.id}/${slugify(step.id)}/${rounds.size}`;
  }

  /** The repository a session works in and pushes to: the item's, or the person's fork of it. */
  private place(item: Item): { repo: string; url: string } {
    const own = this.e.githubName(item) as string;
    const repo = this.e.forkOf(item)?.fork ?? own;
    return { repo, url: this.e.forks.url(repo) };
  }

  private async pushTo(cache: string, url: string, refs: string[], signal?: AbortSignal) {
    await gitOut(cache, [...NO_HOOKS, ...this.e.github.gitAuth(url), 'push', '--quiet', url, ...refs], signal);
  }

  private async begin(item: Item, stage: StageDef, step: StepDef, run: StepRun, signal: AbortSignal): Promise<CloudRow> {
    const { store } = this.e;
    const agent = step.actor as string;
    const cache = item.repo as string;
    const { repo, url } = this.place(item);
    const given = headCommit(item.workspace as string);
    if (!given) throw new Error('the workspace of this item has no commit to start from');
    const base = `claude/tcb-${item.id}-${slugify(step.id)}-`;
    // a branch from elsewhere with one of these names is left alone
    const there = (await gitOut(cache, [...this.e.github.gitAuth(url), 'ls-remote', url, `refs/heads/${base}*`], signal)).matchAll(/-(\d+)(?:-report|-base|-target)?$/gm);
    const n = Math.max(0, ...store.clouds(item.id).map((r) => r.n), ...[...there].map((m) => Number(m[1]))) + 1;
    const draft = { code: `${base}${n}`, task: this.taskOf(item, step, run), given, repo };
    // a text that is too long is a problem before anything is made
    const told = await this.told(item, stage, step, draft, signal, null);
    const text = this.safe(cloudTask(told, false), agent, item);
    const now = this.e.now();
    const sid = `wi${item.id}-${slugify(step.id)}-cloud${n}`;
    const row = store.addCloud({
      item_id: item.id,
      n,
      step: step.id,
      agent,
      entry: item.entry,
      run_id: run.id,
      sid,
      session: null,
      url: null,
      cache,
      remote: url,
      state: 'preparing',
      trouble: null,
      trouble_text: null,
      handled: null,
      code_tip: given,
      report_tip: null,
      heard_at: now,
      quiet_since: now,
      outbox: null,
      nudges: 0,
      cleaned: 0,
      ...draft,
    });
    try {
      await this.pushTo(cache, url, [`${given}:refs/heads/${draft.code}`, ...this.targets(told)], signal);
      const folder = await this.folder(item, url, draft.code, given, signal);
      store.addSession({
        id: sid,
        item_id: item.id,
        role: 'step',
        name: step.id,
        step_run: run.id,
        actor: agent,
        adapter: 'cloud',
        state: 'running',
        agent_session: null,
        log: join(this.e.runDir, 'sessions', `${sid}.log`),
        interactive: 0,
        flags: { cloud: row.id },
        started_at: now,
        ended_at: null,
        last_output_at: null,
        last_input_at: null,
        exit_code: null,
      });
      store.patchStepRun(run.id, { session_id: sid });
      // from here on a session may exist, so nothing starts another one by itself
      store.patchCloud(row.id, { state: 'starting' });
      this.e.event(item.id, 'cloud_sent', { session: sid, step: step.id, first: true, text });
      const r = await this.launch(row.id, sid, folder, text, `WI-${item.id} ${step.id}`, signal);
      const at = this.e.now();
      if ('url' in r) {
        store.patchCloud(row.id, { state: 'working', session: r.session, url: r.url, heard_at: at, quiet_since: at });
        this.e.event(item.id, 'cloud_started', { step: step.id, url: r.url });
      } else this.trouble(this.row(row.id), 'not_started', r.said, ending(r.said, r.said));
      return this.row(row.id);
    } catch (e) {
      if (this.row(row.id).state === 'preparing') this.leave(this.row(row.id));
      throw e;
    }
  }

  /** SAF-10: the folder Claude Code is started and messaged from: the session's branch and its history, where
   * `origin` is the repository it works in, and none of the project's files, so none of its settings or hooks. */
  private async folder(item: Item, url: string, code: string, at: string, signal?: AbortSignal): Promise<string> {
    const dir = this.folderOf(item.id);
    const git = (...args: string[]) => gitOut(dir, [...NO_HOOKS, ...args], signal);
    if (!existsSync(join(dir, '.git', 'HEAD'))) {
      mkdirSync(dir, { recursive: true });
      await git('init', '--quiet', '--template=');
      mkdirSync(join(dir, '.git', 'objects', 'info'), { recursive: true });
      mkdirSync(join(dir, '.git', 'info'), { recursive: true });
      writeFileSync(join(dir, '.git', 'objects', 'info', 'alternates'), `${join(item.repo as string, 'objects')}\n`);
      writeFileSync(join(dir, '.git', 'info', 'sparse-checkout'), `${NO_FILES}\n`);
      await git('config', 'core.hooksPath', '/dev/null');
      await git('config', 'core.sparseCheckout', 'true');
    }
    // set, not added: a folder whose making was cut off is finished here
    await git('config', 'remote.origin.url', url);
    await git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
    await git('update-ref', `refs/heads/${code}`, at);
    await git('update-ref', `refs/remotes/origin/${code}`, at);
    await git('config', `branch.${code}.remote`, 'origin');
    await git('config', `branch.${code}.merge`, `refs/heads/${code}`);
    await git('symbolic-ref', 'HEAD', `refs/heads/${code}`);
    await git('read-tree', '-m', '-u', 'HEAD');
    return dir;
  }

  private folderOf(id: number): string {
    return join(this.e.runDir, 'ws', `WI-${id}.cloud`);
  }

  /** What Claude Code itself needs from this computer; none of it goes to the session. */
  private env(): Record<string, string> {
    return dropParentClaudeEnv(Object.fromEntries(Object.entries(filterEnv(process.env, this.e.global().security.env_deny)).filter(([k]) => !k.startsWith('TCB_'))));
  }

  /** SAF-10, AGT-19: without anything that looks like a sign-in or a key, or is the value of a kept variable. */
  private safe(text: string, agent: string, item: Item): string {
    const a = this.e.flow(item.version_id).actors[agent] as AgentActor;
    return hide(text, {}, [...this.e.global().security.env_deny, ...(a.keep_env ?? [])]);
  }

  /** Starts Claude Code in a terminal, because it refuses without one, and reads the session's link. */
  private async launch(row: number, sid: string, cwd: string, task: string, name: string, signal: AbortSignal): Promise<{ url: string; session: string } | { said: string }> {
    signal.throwIfAborted();
    const log = join(this.e.runDir, 'sessions', `${sid}.log`);
    try {
      if (this.e.global().security.pretrust_workspaces && ownedByWf(this.e.home, cwd)) trustFolder(cwd);
    } catch (e) {
      this.e.event(this.row(row).item_id, 'trust_failed', { folder: cwd, error: (e as Error).message });
    }
    const live = this.e.sessions.spawn({ id: `${sid}-start`, argv: [...this.command, '--cloud', task, '--name', name], cwd, env: this.env(), log });
    let ended = false;
    void live.exited.then(() => {
      ended = true;
    });
    const said = () => stripAnsi(readFileSync(log, 'utf8'));
    const pause = () => new Promise((r) => setTimeout(r, 100));
    const until = Date.now() + this.startMs;
    let screen = '';
    while (Date.now() < until && !signal.aborted && !ended) {
      const text = said();
      const m = LINK.exec(text);
      // the whole link is there once something follows it
      if (m && /\s/.test(text.slice(m.index + m[0].length))) break;
      screen = live.screen().join('\n');
      await pause();
    }
    const found = LINK.exec(said());
    if (!ended) {
      // it ends by itself after printing the link
      for (let i = 0; found && !ended && !signal.aborted && i < 50; i++) await pause();
      if (!ended) await this.e.sessions.stop(live.id, 3000);
    }
    if (found) return { url: found[0], session: found[1] };
    signal.throwIfAborted();
    const text = (screen.trim() ? screen : said())
      .split('\n')
      .map((l) => l.trimEnd())
      .filter(Boolean)
      .slice(-30)
      .join('\n');
    return { said: hide(text, {}, this.e.global().security.env_deny).slice(-3000) || 'It printed nothing.' };
  }

  // ------------------------------------------------------------ what it is told

  private async told(item: Item, stage: StageDef, step: StepDef, row: Told['row'], signal: AbortSignal, session: CloudRow | null): Promise<Told> {
    const wf = this.e.flow(item.version_id);
    const fork = this.e.forkOf(item);
    const dir = item.workspace as string;
    const git = async (...args: string[]) => (await gitOut(dir, args, signal)).trim();
    const has = (a: string, b: string) => git('merge-base', '--is-ancestor', a, b).then(
      () => true,
      () => false,
    );
    // nothing about this computer: its folders are not the session's
    const seen: Item = { ...item, workspace: null, branch: row.code, repo: `github:${fork?.fork ?? this.e.githubName(item)}` };
    const why = typeof item.carried.feedback === 'string' ? item.carried.feedback : '';
    const instructions = session ? '' : renderTemplate(step.prompt_text ?? '', exprEnv(this.e.store, wf, seen, this.e.mode, Outside.of(this.e, item)));
    const file = join(dir, '.tcb', 'ci-failure.txt');
    const base = `refs/remotes/origin/${item.base_branch}`;
    const merge: Told['merge'] = [];
    if (session?.code_tip && !(await has(row.given, session.code_tip))) merge.push({ branch: `${row.code}-base`, what: 'the newest state of this work' });
    if (!step.output.verdict && /conflicts with/.test(why) && !(await has(base, row.given))) merge.push({ branch: `${row.code}-target`, what: `the newest ${item.base_branch}` });
    this.at.set(row.code, { base: row.given, target: await git('rev-parse', `${base}^{commit}`) });
    const hints = this.e.reportHints(step);
    return {
      item,
      stage,
      step,
      row,
      instructions,
      notes: [...this.e.upToDate.reviewNote(item, stage, step), ...(session ? [] : this.e.forks.note(item, wf.actors[step.actor as string]))],
      why: why && !instructions.includes(why) ? why : '',
      // before they are shortened: half a key looks like no key
      logs: why.includes('ci-failure.txt') && existsSync(file) ? this.safe(readFileSync(file, 'utf8'), step.actor as string, item) : '',
      from: await git('merge-base', base, row.given).catch(() => null),
      merge,
      shape: hints.length ? [`What it holds: ${hints.join('; ')}.`] : [],
    };
  }

  /** the commits of the branches a session is told to merge, by its code branch */
  private at = new Map<string, { base: string; target: string }>();

  private targets(t: Told): string[] {
    const at = this.at.get(t.row.code);
    return at ? t.merge.map((m) => `+${m.branch.endsWith('-base') ? at.base : at.target}:refs/heads/${m.branch}`) : [];
  }

  /** AGT-17: work that came back goes to the session that did it, when its agent keeps its conversation. */
  private async nextRound(item: Item, stage: StageDef, step: StepDef, run: StepRun, last: CloudRow, signal: AbortSignal): Promise<CloudRow> {
    const given = headCommit(item.workspace as string) as string;
    const row = { code: last.code, repo: last.repo, given, task: this.taskOf(item, step, run) };
    const told = await this.told(item, stage, step, row, signal, last);
    const text = this.safe(cloudTask(told, true), last.agent, item);
    const refs = this.targets(told);
    if (refs.length) await this.pushTo(last.cache, last.remote, refs, signal);
    this.e.store.patchCloud(last.id, { task: row.task, given, entry: item.entry, state: 'working', outbox: text, nudges: 0, trouble: null, trouble_text: null, quiet_since: this.e.now() });
    this.adopt(this.row(last.id), run);
    return this.row(last.id);
  }

  // ------------------------------------------------------------ following it (AGT-18)

  private cardOf(row: CloudRow): Decision | undefined {
    return this.e.store.openDecisions(row.item_id).find((d) => d.kind === 'cloud' && d.data.row === row.id);
  }

  private async follow(id: number, step: StepDef, run: StepRun, signal: AbortSignal, goesOn: boolean): Promise<StepResult | 'again' | 'here'> {
    if (this.row(id).state === 'starting' && !this.row(id).trouble) this.trouble(this.row(id), 'not_started', 'Towercab stopped while the session was starting, so it does not know whether there is one.');
    let woken = false;
    let resume = () => {};
    const w: Watcher = {
      row: id,
      failed: 0,
      why: '',
      looked: !goesOn,
      wake: () => {
        woken = true;
        resume();
      },
    };
    this.watchers.set(id, w);
    const abort = () => w.wake();
    signal.addEventListener('abort', abort, { once: true });
    const answers: Decision[] = [];
    const asked = new Set<number>();
    let unsent = 0;
    // the first look comes at once after a restart, so work finished meanwhile counts
    if (goesOn) void this.take();
    try {
      for (;;) {
        if (signal.aborted) throw new Aborted();
        woken = false;
        const done = await this.look(id, step, run, w);
        if (done) return done;
        for (let x = answers.shift(); x; x = answers.shift()) {
          const r = this.chosen(id, x);
          if (r) return r;
          unsent = 0;
        }
        let row = this.row(id);
        if (row.outbox && row.session && (!row.trouble || row.trouble === 'silent')) {
          const r = await this.send(row, signal);
          if (r === 'sent') unsent = 0;
          else if (r === 'gone') this.trouble(this.row(id), 'gone', '');
          else if (++unsent >= 3) this.trouble(this.row(id), 'unsent', r.why, ending(r.why, r.why));
        }
        this.judge(this.row(id), w);
        row = this.row(id);
        let card = this.cardOf(row);
        if (card && (!String(card.ref).endsWith(`:${row.trouble}`) || card.data.text !== row.trouble_text)) {
          this.settle(id, row.trouble ? 'something else is wrong now' : 'it was heard from');
          card = undefined;
        }
        // one that was just answered is taken up on the next turn
        if (row.trouble && !card && !answers.length) {
          this.ask(row);
          card = this.cardOf(row);
        }
        if (card && !asked.has(card.id)) {
          asked.add(card.id);
          this.e.waitDecision(card, signal).then(
            (x) => {
              if (x.choice) answers.push(x);
              w.wake();
            },
            () => w.wake(),
          );
        }
        if (woken || answers.length) continue;
        await new Promise<void>((r) => {
          resume = r;
        });
      }
    } finally {
      signal.removeEventListener('abort', abort);
      this.watchers.delete(id);
    }
  }

  /** What the person chose on its card. */
  private chosen(id: number, d: Decision): 'again' | 'here' | null {
    const { store } = this.e;
    const row = this.row(id);
    if (d.choice === 'start_again') return 'again';
    if (d.choice === 'run_here') return 'here';
    const clear = { trouble: null, trouble_text: null, quiet_since: this.e.now() };
    if (d.choice === 'ask_report') {
      const wrong = row.trouble === 'unfit' || row.trouble === 'invalid' ? `Towercab could not take your last report: ${row.trouble_text}\nPut that right first. ` : '';
      store.patchCloud(id, { ...clear, nudges: 0, outbox: `${wrong}Report now, as you were told, with the task ${row.task}: that you are finished, or a question when something keeps you from it.` });
    } else store.patchCloud(id, clear);
    return null;
  }

  /** Without a card, whether it needs one now. */
  private judge(row: CloudRow, w: Watcher) {
    const now = this.e.now();
    if (row.trouble === 'unreachable' && !w.failed) this.e.store.patchCloud(row.id, { trouble: null, trouble_text: null, quiet_since: now });
    else if (row.trouble) return;
    else if (w.failed >= 3) this.trouble(row, 'unreachable', w.why);
    // nothing is said about silence before Towercab has looked, or while a message is on its way
    else if (row.state === 'working' && w.looked && !(row.outbox && row.session) && now - row.quiet_since >= this.e.clock.ms(this.silence())) this.trouble(row, 'silent', '');
  }

  private silence(): string {
    return this.e.global().limits.cloud_silence ?? CLOUD_SILENCE;
  }

  /** `words`: which part of the text Towercab did not write itself (AGT-19). */
  private trouble(row: CloudRow, why: Trouble, text: string, words: { outside?: Part } = {}) {
    this.e.store.patchCloud(row.id, { trouble: why, trouble_text: text });
    this.e.event(row.item_id, 'cloud_trouble', { row: row.id, step: row.step, why, text, url: row.url, ...words });
  }

  private ask(row: CloudRow) {
    const item = this.e.mustItem(row.item_id);
    const t = row.trouble as Trouble;
    const said = row.trouble_text ?? '';
    /** where that goes in the card */
    const text = '\0';
    const long = span(this.e.now() - row.heard_at);
    const say: Record<Trouble, [title: string, reason: string, body: string]> = {
      not_started: [
        `The cloud session of ${row.step} did not start`,
        `the cloud session of ${row.step} did not start`,
        `Claude Code gave no link to a session. There may be one all the same, so Towercab starts no second one by itself; look at claude.ai/code first. This is what it said:\n\n\`\`\`\n${text}\n\`\`\``,
      ],
      silent: [`${row.step} is silent in the cloud`, `${row.step} in the cloud has sent nothing for ${long}`, `Towercab has seen nothing from it for ${long}. It may be working, stopped, broken or waiting for a permission on its own page; Towercab cannot tell which from here.`],
      gone: [`The cloud session of ${row.step} is gone`, `the cloud session of ${row.step} is gone`, 'Claude Code says that this session does not exist any more. What it has pushed so far is not in the item.'],
      unsent: [`${row.step} did not get a message`, `a message did not reach ${row.step} in the cloud`, `Towercab tried three times to send it a message: ${text}`],
      unfit: [`The work of ${row.step} does not fit this item`, `the work of ${row.step} in the cloud does not fit`, `${text} Nothing was changed here.`],
      invalid: [`${row.step} sends no valid report`, `${row.step} in the cloud sends no valid report`, `Towercab sent its report back ${row.nudges - 1} times. The last one: ${text}`],
      unreachable: ['GitHub cannot be reached', 'GitHub cannot be reached', `Towercab could not fetch what ${row.step} pushed three times in a row: ${text} It keeps trying, and the item goes on by itself once GitHub answers.`],
      unlinked: [
        `Towercab cannot write to ${row.step}`,
        `${row.step} works in the cloud, but Towercab cannot write to it`,
        `Its session gave no link when it started, but it has pushed work. If it finishes, the item goes on by itself. To talk to it, find it at claude.ai/code.${said ? `\n\n${text}` : ''}`,
      ],
    };
    const [title, reason, form] = say[t];
    const at = form.indexOf(text);
    const body = form.replace(text, () => (t === 'not_started' ? said.replaceAll('```', "'''") : said));
    const last = this.e.store.events(item.id).findLast((ev) => ev.type === 'cloud_trouble' && (ev.data as { row?: number }).row === row.id)?.data as { outside?: Part } | undefined;
    const outside = at >= 0 && last?.outside ? { outside: last.outside.map((n) => n + at) } : {};
    const choices = CHOICES[t].filter((c) => row.session || c !== 'ask_report');
    this.e.openDecision(item, 'cloud', `cloud:${row.id}:${t}`, `${body}\n\nIf you run it on this computer, the project's code runs here.`, choices, { row: row.id, from: row.sid, title, reason, url: row.url, text: row.trouble_text, ...outside });
  }

  /** Its card goes, unanswered. */
  private settle(id: number, why: string) {
    const row = this.row(id);
    const d = this.cardOf(row);
    if (d) this.e.store.closeDecision(d.id, null, why, this.e.now());
    this.e.changed(row.item_id);
  }

  /** Towercab stops reading the session. Nothing it pushes later reaches the item. */
  private leave(row: CloudRow) {
    this.e.store.patchCloud(row.id, { state: 'left', outbox: null });
    this.end(row, 'Towercab no longer reads this session');
  }

  private end(row: CloudRow, why: string) {
    this.e.store.patchSession(row.sid, { state: 'ended', ended_at: this.e.now() });
    for (const d of this.e.store.openDecisions(row.item_id))
      if ((d.kind === 'question' && d.data.from === row.sid) || (d.kind === 'cloud' && d.data.row === row.id)) this.e.store.closeDecision(d.id, null, why, this.e.now());
  }

  /** The person runs the step anew: what its session did, or still does, no longer counts. */
  restarted(item: Item, step: string) {
    for (const r of this.e.store.clouds(item.id)) if (r.step === step && r.entry === item.entry && r.state !== 'left') this.leave(r);
  }

  /** The item goes to another step: sessions still at work for an earlier one are left. */
  moved(item: Item) {
    for (const r of this.e.store.clouds(item.id)) if (!['left', 'done'].includes(r.state) && r.entry !== item.entry) this.leave(r);
  }

  // ------------------------------------------------------------ what it pushed (AGT-19)

  /** Reads its branches as they were fetched last. Gives the step's result once the report is accepted. */
  private async look(id: number, step: StepDef, run: StepRun, w: Watcher): Promise<StepResult | null> {
    const { store } = this.e;
    let row = this.row(id);
    if (row.state === 'left' || row.state === 'preparing') return null;
    const git = (...args: string[]) => gitOut(row.cache, args);
    const tip = async (branch: string) => (await git('rev-parse', '--verify', '--quiet', `${REFS}/${branch}^{commit}`).catch(() => '')).trim() || null;
    const code = await tip(row.code);
    const report = await tip(`${row.code}-report`);
    let heard = false;
    if ((code && code !== row.code_tip) || (report && report !== row.report_tip)) {
      heard = true;
      const now = this.e.now();
      // without its id nothing can be sent to it, so it stays with the person
      const well = row.session && ['silent', 'gone', 'unreachable'].includes(row.trouble ?? '') ? { trouble: null, trouble_text: null } : {};
      store.patchCloud(id, { code_tip: code ?? row.code_tip, report_tip: report ?? row.report_tip, heard_at: now, quiet_since: now, ...(row.state === 'starting' ? { state: 'working' as const } : {}), ...well });
      this.e.changed(row.item_id);
      row = this.row(id);
    }
    /** what it pushed ends nothing */
    const goesOn = () => {
      if (heard && !row.session && (row.trouble === 'not_started' || (row.trouble === 'unlinked' && row.trouble_text))) this.trouble(row, 'unlinked', '');
      return null;
    };
    if (!report || report === row.handled || row.state === 'asks') return goesOn();
    const size = Number((await git('cat-file', '-s', `${report}:report.json`).catch(() => '-1')).trim());
    if (size < 0) return this.refuse(row, report, 'the branch holds no report.json');
    if (size > MOST_REPORT) return this.refuse(row, report, `report.json is ${Math.ceil(size / 1024)} KB, and at most ${MOST_REPORT / 1024} KB are read`);
    const r = readReport(await git('show', `${report}:report.json`), row.task);
    if (r.kind === 'other') return goesOn();
    if (r.kind === 'invalid') return this.refuse(row, report, r.why);
    const item = this.e.mustItem(row.item_id);
    if (r.kind === 'question' && !row.session) {
      store.patchCloud(id, { handled: report });
      const question = this.safe(r.question, row.agent, item);
      const text = `It asks this. Answer it on its own page, or start again:\n\n${question}`;
      this.trouble(row, 'unlinked', text, ending(text, question));
      return null;
    }
    if (r.kind === 'question') {
      store.tx(() => {
        store.patchCloud(id, { handled: report, state: 'asks', trouble: null, trouble_text: null });
        this.e.childQuestion(item, store.session(row.sid) as SessionRow, this.safe(r.question, row.agent, item));
      });
      w.wake();
      return null;
    }
    const reads = !!step.output.verdict;
    // the code branch and the report can arrive one after the other
    if (r.commit !== (reads ? row.given : code)) return goesOn();
    const errs = this.e.validateOutputs(step, r.outputs, item);
    if (errs.length) return this.refuse(row, report, errs.join('; '));
    if (!reads) {
      const dir = item.workspace as string;
      const head = headCommit(dir) as string;
      const fits = await git('merge-base', '--is-ancestor', head, r.commit).then(
        () => true,
        () => false,
      );
      if (!fits) {
        store.patchCloud(id, { handled: report });
        this.trouble(this.row(id), 'unfit', `The commit it reports (${r.commit.slice(0, 7)}) does not build on the item's newest commit (${head.slice(0, 7)}).`);
        return null;
      }
      if (head !== r.commit) await gitOut(dir, item.bare ? [...NO_HOOKS, 'reset', '--quiet', '--hard', r.commit] : [...NO_HOOKS, 'merge', '--quiet', '--ff-only', r.commit]);
    }
    store.tx(() => {
      store.patchCloud(id, { handled: report, state: 'done', trouble: null, trouble_text: null, outbox: null });
      store.patchStepRun(run.id, { outputs: { ...store.stepRun(run.id)?.outputs, ...r.outputs }, outcome: null });
      this.end(row, 'its report came');
      // AGT-19: files that are not in git stay where the session is
      if (step.artifacts?.length) this.e.event(item.id, 'cloud_files', { step: step.id, url: row.url });
    });
    return { ok: true };
  }

  /** AGT-19: a report that is not valid goes back with what is wrong, only so many times. */
  private refuse(row: CloudRow, report: string, why: string): null {
    if (!row.session) {
      this.e.store.patchCloud(row.id, { handled: report });
      const text = `Towercab cannot use its report: ${why}`;
      this.trouble(row, 'unlinked', `${text}.`, ending(text, why));
      return null;
    }
    const nudges = row.nudges + 1;
    const most = this.e.global().defaults.output_nudges;
    this.e.store.patchCloud(row.id, { handled: report, nudges, ...(nudges > most ? {} : { outbox: `Towercab cannot use your report: ${why}. Put it right and push a new report, with the task ${row.task}.` }) });
    if (nudges > most) this.trouble(this.row(row.id), 'invalid', `${why}.`, ending(why, why));
    return null;
  }

  // ------------------------------------------------------------ talking to it

  /** The session of an agent that works in the cloud, by its row on the page. */
  of(sid: string): CloudRow | undefined {
    const id = this.e.store.session(sid)?.flags.cloud;
    return typeof id === 'number' ? this.e.store.cloud(id) : undefined;
  }

  /** Whether this session of the page is one in the cloud that is still read, also after a restart. */
  goesOn(s: SessionRow): boolean {
    const row = this.of(s.id);
    return !!row && !['left', 'done'].includes(row.state);
  }

  /** Why a message cannot reach a session that a step still waits for. */
  mute(row: CloudRow): string | null {
    return this.watchers.has(row.id) && !row.session ? `Towercab has no link to the cloud session of ${row.step}, so it cannot send to it. Find the session at claude.ai/code, or start again.` : null;
  }

  /** Whether a step waits for this session now, so a message still matters. */
  listens(row: CloudRow): boolean {
    return this.watchers.has(row.id) && !!row.session;
  }

  /** The person's or the coordinator's words. They go out right away; a second one before that joins the first. */
  tell(row: CloudRow, text: string) {
    const cur = this.row(row.id);
    const answer = cur.state === 'asks';
    const words = answer ? `The answer to your question:\n${text}\n\nGo on, and report as before, with the task ${cur.task}.` : text;
    this.e.store.patchCloud(row.id, { outbox: [cur.outbox, words].filter(Boolean).join('\n\n'), ...(answer ? { state: 'working' as const } : {}), quiet_since: this.e.now() });
    this.watchers.get(row.id)?.wake();
  }

  private async send(row: CloudRow, signal: AbortSignal): Promise<'sent' | 'gone' | { why: string }> {
    const item = this.e.mustItem(row.item_id);
    const outbox = row.outbox as string;
    const text = this.safe(outbox, row.agent, item);
    const cwd = await this.folder(item, row.remote, row.code, row.code_tip ?? row.given, signal);
    const [cmd, ...first] = this.command;
    const r = await new Promise<{ ok: boolean; error: string }>((done) => {
      const p = execFile(cmd, [...first, '-p', '--output-format', 'json', '--cloud', row.session as string], { cwd, env: this.env(), encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', signal, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        let said: { ok?: unknown; error?: unknown } = {};
        try {
          said = JSON.parse(stdout.trim().split('\n').at(-1) ?? '');
        } catch {
          /* no answer in the form it documents */
        }
        if (!err && said.ok === true) done({ ok: true, error: '' });
        else done({ ok: false, error: typeof said.error === 'string' ? said.error : (stderr.trim() || stdout.trim() || err?.message || 'Claude Code gave no answer').slice(-500) });
      });
      p.stdin?.on('error', () => {});
      p.stdin?.end(text);
    });
    if (signal.aborted) throw new Aborted();
    if (!r.ok) return /session not found/i.test(r.error) ? 'gone' : { why: hide(r.error, {}, this.e.global().security.env_deny) };
    const now = this.e.now();
    this.e.store.tx(() => {
      const cur = this.row(row.id).outbox ?? '';
      // what was added while it was on its way stays for the next time
      this.e.store.patchCloud(row.id, { outbox: cur.startsWith(outbox) ? cur.slice(outbox.length).trim() || null : cur || null, heard_at: now, quiet_since: now });
      this.e.event(row.item_id, 'cloud_sent', { session: row.sid, step: row.step, text });
    });
    return 'sent';
  }

  // ------------------------------------------------------------ asking GitHub

  /** One round: every repository once, however many sessions work in it. It never throws. */
  take(): Promise<void> {
    this.busy ??= this.round().finally(() => {
      this.busy = null;
    });
    return this.busy;
  }

  private async round(): Promise<void> {
    const groups = new Map<string, CloudRow[]>();
    for (const w of this.watchers.values()) {
      const r = this.row(w.row);
      const key = `${r.cache}\n${r.remote}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    await Promise.all(
      [...groups.values()].map(async (rows) => {
        const { cache, remote } = rows[0];
        let why = '';
        try {
          // a pattern, because a branch that is not there yet is no failure; only the exact names are read
          const specs = rows.map((r) => `+refs/heads/${r.code}*:${REFS}/${r.code}*`);
          await fetchInto(cache, remote, this.e.github.gitAuth(remote), specs, { signal: this.ending.signal, timeoutMs: this.e.gitTimeoutMs });
        } catch (e) {
          if (this.ending.signal.aborted) return;
          why = hide((e as Error).message, {}, this.e.global().security.env_deny);
        }
        for (const r of rows) {
          const w = this.watchers.get(r.id);
          if (!w) continue;
          w.failed = why ? w.failed + 1 : 0;
          w.why = why && !/[.!?]$/.test(why) ? `${why}.` : why;
          if (!why && !w.looked) {
            // silence counts from the first look after Towercab was off
            this.e.store.patchCloud(r.id, { quiet_since: this.e.now() });
            w.looked = true;
          }
          w.wake();
          // "last heard from 12 min ago" goes on
          this.e.changed(r.item_id);
        }
      }),
    );
  }

  // ------------------------------------------------------------ the end

  /** AGT-19: the branches of all the item's sessions go. */
  async ended(id: number): Promise<void> {
    const { store } = this.e;
    const rows = store.clouds(id).filter((r) => !r.cleaned);
    for (const r of rows) if (r.state !== 'done' && r.state !== 'left') this.leave(r);
    rmSync(this.folderOf(id), { recursive: true, force: true });
    for (const r of rows) {
      try {
        const auth = this.e.github.gitAuth(r.remote);
        const names = [r.code, `${r.code}-report`, `${r.code}-base`, `${r.code}-target`];
        const there = (await gitOut(r.cache, [...auth, 'ls-remote', r.remote, ...names.map((b) => `refs/heads/${b}`)], this.ending.signal)).split('\n').flatMap((l) => l.split('\t')[1] ?? []);
        if (there.length) await gitOut(r.cache, [...NO_HOOKS, ...auth, 'push', '--quiet', r.remote, '--delete', ...there], this.ending.signal);
        for (const b of names) await gitOut(r.cache, ['update-ref', '-d', `${REFS}/${b}`], this.ending.signal);
        if (this.e.stopping) return;
        store.patchCloud(r.id, { cleaned: 1 });
      } catch (e) {
        // tried again when Towercab starts
        if (this.e.stopping) return;
        console.error(`tcb: could not delete the branches of a cloud session of WI-${id}: ${(e as Error).message}`);
      }
    }
  }

  // ------------------------------------------------------------ what the page says (UI-58)

  view(sid: string): CloudView | null {
    const row = this.of(sid);
    return row ? { url: row.url, heard_at: row.heard_at, left: row.state === 'left' } : null;
  }

  /** For an agent here, when a step before it was done in the cloud. */
  note(item: Item): string[] {
    const steps = [...new Set(this.e.store.clouds(item.id).flatMap((r) => (r.state === 'done' ? [`"${r.step}"`] : [])))];
    return steps.length ? [`Done in Claude's cloud: ${steps.join(', ')}. Files outside git, such as those in .tcb/, did not come from there. Do not ask for them or say no because they are missing.`] : [];
  }

  /** Links to earlier sessions of this agent that may still be at work, until its step ends; it may be here now. */
  old(s: SessionRow): string[] {
    const run = s.role === 'step' && s.step_run !== null ? this.e.store.stepRun(s.step_run) : undefined;
    if (!run || run.ended_at !== null) return [];
    return this.e.store.clouds(run.item_id).flatMap((r) => (r.state === 'left' && r.step === run.step && r.entry === run.entry && r.url && r.sid !== s.id ? [r.url] : []));
  }

  /** What Towercab sent it, in order. */
  sent(sid: string): { ts: number; text: string }[] {
    const row = this.of(sid);
    if (!row) return [];
    return this.e.store.events(row.item_id).flatMap((ev) => {
      const d = (ev.data ?? {}) as Record<string, unknown>;
      return ev.type === 'cloud_sent' && d.session === sid ? [{ ts: ev.ts, text: String(d.text) }] : [];
    });
  }

  /** Why an item with an agent in the cloud is under Working. */
  reason(row: CloudRow): string {
    return row.state === 'preparing' || row.state === 'starting' ? `${row.step} starts in the cloud` : `${row.step} runs in the cloud, last heard from ${span(this.e.now() - row.heard_at)} ago`;
  }
}
