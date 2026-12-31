// ENG-53, ENG-54: an item's branch is kept up to date with its base, so parallel work meets before an
// agent looks at it and not after the review. Only version 3 flows with GitHub steps.

import { joinAnd } from '../config/v3.ts';
import { conflictText } from '../github.ts';
import { resolveRepo, syncRepo } from '../repos.ts';
import type { Decision, Item, StepRun } from '../store.ts';
import type { StageDef, StepDef } from '../config/types.ts';
import { git } from '../workspace.ts';
import { Aborted, type Engine, gitOut } from './engine.ts';
import { mergeState } from './together.ts';

/** The reason in the trail when only the checks run again; `src/facts.ts` reads it too. */
export const CHECKS_AGAIN = 'the base moved, so the checks run again';

/** What Towercab remembers about an item and its base, in `carried.base`. Checkouts go by name, '' for the only one. */
export interface BaseNotes {
  /** a combination that is not finished: the branch's commit before it and after it; a restart undoes it */
  now?: Record<string, { from: string; to?: string }>;
  /** the base commit the history spoke of last */
  told?: Record<string, string>;
  /** the bases of the last conflict: the same ones again mean that it was not resolved */
  conflict?: string;
  /** runs of a step that a conflict or a moved base caused, which `max_tries` does not count */
  free?: Record<string, number>;
  /** the base changed files of the item after an approval: ask again before `stage` */
  ask?: { stage: string; decision: number | null; files: string[] };
  /** an approval that still holds for exactly the pushed commits */
  approved?: { stage: string; commit: string };
}

/** nothing: go on. conflict: a "no". checks: pushed again, so the checks come first. ask: the approval is asked again. */
export type Up = { did: 'nothing' | 'checks' | 'ask' } | { did: 'conflict'; why: string };

export type Combined = { did: 'nothing' } | { did: 'combined'; head: string; both: string[] } | { did: 'conflict' } | ({ did: 'left' } & Left);

/** Why a branch was left as it was, in words, with what to do about it; `git` is what git said, for the record only. */
export interface Left {
  why: string;
  todo?: string;
  git?: string;
}

/** What Towercab keeps with a step's outputs for itself; the page and the agents do not get it. */
export const OWN_OUTPUTS = ['commit', 'combined', 'conflict', 'waiting_for'];
export const shownOutputs = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([k]) => !OWN_OUTPUTS.includes(k)));
export const shownCarried = ({ base: _, on_github: __, ...rest }: Record<string, unknown>): Record<string, unknown> => rest;

/** Puts the branch on top of `base` when they combine without a conflict; otherwise it stays as it was. A
 * branch with merges of its own gets one more, because a rebase would drop what they resolved. */
/** `cloud`: an agent of the item works in the cloud, so the branch only ever grows by a merge (AGT-17); `bare`: git does it without the project's files (SAF-10). */
export async function combine(dir: string, branch: string, base: string, head: string, o: { cloud?: boolean; bare?: boolean } = {}): Promise<Combined> {
  const run = (...args: string[]) => gitOut(dir, args);
  const say = async (...args: string[]) => (await run(...args)).trim();
  if (await run('merge-base', '--is-ancestor', base, head).then(() => true, () => false)) return { did: 'nothing' };
  if ((await say('symbolic-ref', '--short', '-q', 'HEAD').catch(() => '')) !== branch) return { did: 'left', why: 'the workspace is not on the branch of this item', todo: `Switch the workspace to ${branch}.` };
  if (await say('status', '--porcelain', '--untracked-files=no')) return { did: 'left', why: 'the workspace has changes without a commit', todo: 'Commit or undo them.' };
  const from = await say('merge-base', base, head).catch(() => '');
  if (!from) return { did: 'left', why: 'they have no history in common' };
  const files = async (to: string) => (await run('diff', '--name-only', '--no-renames', '-z', from, to)).split('\0').filter(Boolean);
  const theirs = new Set(await files(base));
  // git would refuse to write over them
  const loose = (await run('ls-files', '--others', '--exclude-standard', '-z')).split('\0').filter((f) => theirs.has(f));
  if (loose.length) {
    const one = loose.length === 1;
    return { did: 'left', why: `the workspace has ${one ? 'a file' : 'files'} without a commit that the base has too`, todo: `Commit, rename or remove ${joinAnd(loose.slice(0, 10))}${loose.length > 10 ? ` and ${loose.length - 10} more` : ''}.` };
  }
  const both = (await files(head)).filter((f) => theirs.has(f));
  const merges = o.cloud || !!(await say('rev-list', '--merges', '-n', '1', `${base}..${head}`));
  const [name, email] = (await say('log', '-1', '--format=%cn%n%ce', head)).split('\n');
  // hooks come from the repository and would run outside the agents' sandbox; the rest are the person's git settings
  const settings = ['core.hooksPath=/dev/null', 'rerere.enabled=false', 'rebase.autoStash=false', 'rebase.autoSquash=false', 'rebase.updateRefs=false', 'rebase.rebaseMerges=false', 'merge.autoStash=false', `user.name=${name}`, `user.email=${email}`];
  if (o.bare) {
    // without the project's attributes, which can name programs of the person's git settings to merge with
    const none = await say('hash-object', '-t', 'tree', '/dev/null');
    const plain = [`--attr-source=${none}`, ...settings.flatMap((s) => ['-c', s])];
    let tree: string;
    try {
      tree = (await say(...plain, 'merge-tree', '--write-tree', '--no-messages', head, base)).split('\n')[0];
    } catch (e) {
      // 1 says conflict; anything else is git in trouble
      if ((e as { code?: unknown }).code === 1) return { did: 'conflict' };
      throw e;
    }
    const next = await say(...plain, 'commit-tree', tree, '-p', head, '-p', base, '-m', `Merge ${base.slice(0, 12)} into ${branch}`);
    await run(...plain, 'reset', '--quiet', '--hard', next);
    return { did: 'combined', head: next, both };
  }
  const how = merges ? 'merge' : 'rebase';
  try {
    await run(...settings.flatMap((s) => ['-c', s]), ...(merges ? ['merge', '--no-edit', '--no-ff', base] : ['rebase', base]));
  } catch (e) {
    const open = await say('diff', '--name-only', '--diff-filter=U').catch(() => '');
    await run(how, '--abort').catch(() => '');
    if ((await say('rev-parse', 'HEAD')) !== head) throw e;
    return open ? { did: 'conflict' } : { did: 'left', why: 'git could not combine the two', todo: `${merges ? 'Merge the base into' : 'Rebase'} the branch in the workspace to see why.`, git: (e as Error).message };
  }
  return { did: 'combined', head: await say('rev-parse', 'HEAD'), both };
}

interface Checkout {
  name: string;
  /** the item as seen inside it */
  at: Item;
  dir: string;
  /** owner/name on GitHub */
  repo: string;
  /** REPO-11: `origin`, or `fork` when the project is somebody else's */
  remote: string;
  /** the branch as a pull request of the project names it */
  head: string;
}

export class UpToDate {
  private e: Engine;
  constructor(e: Engine) {
    this.e = e;
  }

  notes(item: Item): BaseNotes {
    return (item.carried.base ?? {}) as BaseNotes;
  }

  note(id: number, patch: Partial<BaseNotes>) {
    const item = this.e.mustItem(id);
    this.e.store.patchItem(id, { carried: { ...item.carried, base: { ...this.notes(item), ...patch } } }, this.e.now());
  }

  private checkouts(item: Item): Checkout[] {
    return (item.repos.length ? item.repos.map((r) => ({ name: r.name, at: this.e.inRepo(item, r) })) : [{ name: '', at: item }]).flatMap(({ name, at }) => {
      const repo = this.e.githubName(at);
      const fork = this.e.forkOf(at);
      return repo && at.workspace && at.branch ? [{ name, at, dir: at.workspace, repo, remote: fork ? 'fork' : 'origin', head: fork ? `${fork.fork.split('/')[0]}:${at.branch}` : at.branch }] : [];
    });
  }

  private actionOf(item: Item, stage: string) {
    return this.e.flow(item.version_id).stages[stage]?.steps[0]?.github?.action;
  }

  /** The step that waits for the checks a merge at `stage` needs. */
  checksBefore(item: Item, stage: string): string | undefined {
    const line = this.e.line(item);
    return line.slice(0, line.indexOf(stage)).findLast((s) => this.actionOf(item, s) === 'wait_for_checks');
  }

  /** ENG-53: before the person is asked about a step, so that they see the combined code. Trouble with git or
   * GitHub is left to the step itself, which does this again and tries again (ENG-28). */
  async beforeAsking(item: Item, stage: StageDef, signal: AbortSignal): Promise<Up> {
    const step = stage.steps[0];
    try {
      if (step?.kind === 'agent') return await this.beforeAgent(item, stage, null, signal);
      if (step?.kind === 'github') return await this.beforeGitHub(item, stage, signal, true);
    } catch (e) {
      if (signal.aborted || e instanceof Aborted) throw new Aborted();
    }
    return { did: 'nothing' };
  }

  async beforeAgent(item: Item, stage: StageDef, run: StepRun | null, signal: AbortSignal): Promise<Up> {
    const wf = this.e.flow(item.version_id);
    const line = this.e.line(item);
    const at = line.indexOf(stage.id);
    if (wf.version !== 3 || at < 0 || !line.some((s) => this.actionOf(item, s))) return { did: 'nothing' };
    if (line.find((s) => wf.stages[s]?.steps[0]?.kind === 'agent') === stage.id) {
      // the first time, the workspace was made from the base a moment ago
      const back = this.e.store.stepRuns(item.id).some((r) => r.id !== run?.id && r.status !== 'skipped' && !r.stage.startsWith('@'));
      return back ? this.update(item, stage, signal, 'fetch') : { did: 'nothing' };
    }
    const up = await this.update(item, stage, signal, 'agent');
    const on_fail = stage.on_fail ? line.indexOf(stage.on_fail) : -1;
    if (up.did !== 'conflict' || on_fail < at) return up;
    // work with a conflict comes back to this step, so its agent resolves it now
    const cur = this.e.mustItem(item.id);
    const said = typeof cur.carried.feedback === 'string' ? cur.carried.feedback : '';
    if (!said.includes(up.why)) this.e.store.patchItem(item.id, { carried: { ...cur.carried, feedback: [said, up.why].filter(Boolean).join('\n\n') } }, this.e.now());
    return { did: 'nothing' };
  }

  /** `asking`: the person has yet to approve, so work for somebody else's project is combined now or not at all (ENG-57). */
  async beforeGitHub(item: Item, stage: StageDef, signal: AbortSignal, asking = false): Promise<Up> {
    const action = this.actionOf(item, stage.id);
    if (action === 'open_pull_request') return this.update(item, stage, signal, 'open', asking);
    if (action !== 'merge') return { did: 'nothing' };
    const checks = this.checksBefore(item, stage.id);
    if (!checks && this.e.hasChecks(item)) return { did: 'nothing' };
    const up = await this.update(item, stage, signal, 'merge');
    if (up.did === 'conflict') {
      const parts = Object.entries(this.e.repoStates(item)).map(([name, state]) => ({ name, state }));
      return item.repos.length ? { did: 'conflict', why: `${up.why} ${mergeState(parts) || 'Nothing is merged.'}` } : up;
    }
    // also what a combination just before a restart pushed
    const cur = this.e.mustItem(item.id);
    if (checks && this.checkouts(cur).some((c) => this.uncheckedCombination(cur, c.name))) return { did: 'checks' };
    return up;
  }

  /** What the GitHub steps recorded about a checkout. */
  state(item: Item, name: string) {
    if (name) return this.e.repoStates(item)[name] ?? {};
    const last = (k: string) => this.e.lastOutput(item, k);
    return { pull_request: last('pull_request'), pushed: last('pushed'), checked: last('checked'), merged: last('merged'), combined: last('combined') };
  }

  private skippedFor(item: Item, name: string): unknown {
    const s = item.carried.checks_skipped;
    return name ? (s as Record<string, string> | undefined)?.[name] : s;
  }

  private uncheckedCombination(item: Item, name: string): boolean {
    const s = this.state(item, name);
    return !!s.pushed && s.combined === s.pushed && s.checked !== s.pushed && s.merged !== s.pushed && this.skippedFor(item, name) !== s.pushed;
  }

  /** A combination pushed `sha`: from now on it is the commit Towercab pushed last. */
  private pushed(item: Item, name: string, sha: string) {
    const was = this.state(item, name).pushed;
    type States = Record<string, Record<string, unknown>>;
    const run = this.e.store.stepRuns(item.id).findLast((r) => (name ? (r.outputs.repositories as States | undefined)?.[name]?.pushed : r.outputs.pushed) === was);
    if (!run) return;
    const all = (run.outputs.repositories ?? {}) as States;
    const now = { pushed: sha, combined: sha };
    this.e.store.patchStepRun(run.id, { outputs: name ? { ...run.outputs, repositories: { ...all, [name]: { ...all[name], ...now } } } : { ...run.outputs, ...now } });
  }

  private tell(item: Item, c: Checkout, base: string, did: string, more: Record<string, unknown> = {}) {
    const told = this.notes(this.e.mustItem(item.id)).told ?? {};
    if (did !== 'combined' && told[c.name] === base) return;
    this.note(item.id, { told: { ...told, [c.name]: base } });
    this.e.event(item.id, 'base_moved', { did, base: c.at.base_branch, ...(c.name ? { repo: c.name } : {}), ...more });
  }

  private under(item: Item, name: string, value?: { from: string; to?: string }) {
    const { [name]: _, ...rest } = this.notes(this.e.mustItem(item.id)).now ?? {};
    this.note(item.id, { now: value ? { ...rest, [name]: value } : rest });
  }

  private async onGitHub(item: Item, c: Checkout, signal: AbortSignal): Promise<string> {
    return (await this.e.gitWith(c.dir, ['ls-remote', c.remote, `refs/heads/${item.branch}`], signal)).trim().split(/\s+/)[0] ?? '';
  }

  /** A combination that a restart or a failed push cut off is undone, or kept when GitHub has it already. */
  private async recover(item: Item, c: Checkout, signal: AbortSignal) {
    const was = this.notes(this.e.mustItem(item.id)).now?.[c.name];
    if (!was) return;
    for (const how of ['rebase', 'merge']) await gitOut(c.dir, [how, '--abort']).catch(() => '');
    if (was.to && (await gitOut(c.dir, ['rev-parse', 'HEAD'])).trim() === was.to) {
      if ((await this.onGitHub(item, c, signal)) === was.to) this.pushed(item, c.name, was.to);
      else await gitOut(c.dir, ['reset', '--keep', was.from]);
    }
    this.under(item, c.name);
  }

  private async update(item: Item, stage: StageDef, signal: AbortSignal, how: 'fetch' | 'agent' | 'open' | 'merge', asking = false): Promise<Up> {
    const held = this.holds(item, stage.id);
    const agreed = this.agreed(item);
    const conflicts: string[] = [];
    const both: string[] = [];
    let moved = false;
    for (const c of this.checkouts(item)) {
      if (c.remote === 'fork' && (how === 'merge' || (how === 'open' && !asking))) continue;
      await this.recover(item, c, signal);
      await this.fetch(c.repo, signal);
      const r = await this.one(item, c, signal, how, !!agreed, stage.id);
      if (r.did === 'conflict') conflicts.push(r.why);
      if (r.did === 'combined') {
        moved = true;
        both.push(...r.both);
      }
      if (signal.aborted) throw new Aborted();
    }
    if (conflicts.length) return { did: 'conflict', why: conflicts.join('\n\n') };
    if (!moved) return { did: 'nothing' };
    if (agreed && both.length) return { did: 'ask' };
    if (held && how === 'merge') this.note(item.id, { approved: { stage: stage.id, commit: this.commits(this.e.mustItem(item.id)) } });
    return { did: 'nothing' };
  }

  /** REPO-3: all fetches of a repository take turns, because its items share one clone. */
  async fetch(repo: string, signal: AbortSignal) {
    const r = resolveRepo(`github:${repo}`, this.e.repoConfig(), this.e.home, this.e.runDir);
    if (r.kind === 'remote') await syncRepo(r, { signal, timeoutMs: this.e.gitTimeoutMs });
  }

  private async one(item: Item, c: Checkout, signal: AbortSignal, how: 'fetch' | 'agent' | 'open' | 'merge', agreed: boolean, stage: string): Promise<{ did: 'nothing' } | { did: 'combined'; both: string[] } | { did: 'conflict'; why: string }> {
    const nothing = { did: 'nothing' } as const;
    const say = async (...args: string[]) => (await gitOut(c.dir, args)).trim();
    const head = await say('rev-parse', 'HEAD');
    const base = await say('rev-parse', `refs/remotes/origin/${c.at.base_branch}^{commit}`);
    if (await say('merge-base', '--is-ancestor', base, head).then(() => true, () => false)) return nothing;
    if (how === 'fetch') {
      this.tell(item, c, base, 'fetched', { stage });
      return nothing;
    }
    const s = this.state(item, c.name);
    if (s.pushed) {
      // merged already: only new commits would need the base
      if (s.merged === s.pushed && (head === s.merged || (await say('rev-list', '--count', `${base}..${head}`)) === '0')) return nothing;
      // the merge takes only the commit whose checks passed; anything else is for the merge itself to refuse
      if (how === 'merge' && (head !== s.pushed || (this.e.hasChecks(item) && s.checked !== s.pushed))) return nothing;
      if (head === s.pushed) {
        const pr = await this.e.github.pullRequest(c.repo, c.head, signal);
        if (pr && pr.state !== 'OPEN') return nothing;
        if ((await this.onGitHub(item, c, signal)) !== s.pushed) {
          this.tell(item, c, base, 'left', { why: 'someone else changed the branch on GitHub' });
          return nothing;
        }
      }
    } else if (how === 'merge') return nothing;

    this.under(item, c.name, { from: head });
    const r = await combine(c.dir, item.branch as string, base, head, { cloud: this.e.cloud.has(item), bare: !!item.bare });
    if (r.did === 'combined') {
      this.under(item, c.name, { from: head, to: r.head });
      // kept before the push, so a restart cannot lose that the person has to be asked again
      if (agreed && r.both.length) this.askAgain(item, stage, r.both);
      // ENG-57: in somebody else's project a push shows in the pull request, so it waits for the approval
      if (head === s.pushed && how !== 'open' && c.remote === 'origin') {
        try {
          signal.throwIfAborted();
          await this.e.gitWith(c.dir, ['push', `--force-with-lease=refs/heads/${item.branch}:${head}`, 'origin', `${r.head}:refs/heads/${item.branch}`], signal);
        } catch (e) {
          if (!signal.aborted) await this.recover(item, c, signal);
          throw e;
        }
        this.pushed(item, c.name, r.head);
      }
      this.rebased(item.id, c.name, head, r.head);
      this.tell(item, c, base, 'combined', { checks: how === 'merge' && !!this.checksBefore(item, stage) });
    }
    this.under(item, c.name);
    if (r.did === 'left') this.tell(item, c, base, 'left', { why: r.why, ...(r.todo ? { todo: r.todo } : {}), ...(r.git ? { git: r.git } : {}) });
    if (r.did === 'combined') return { did: 'combined', both: r.both };
    if (r.did === 'conflict') return { did: 'conflict', why: conflictText(s.pull_request ?? 'This branch', c.at.base_branch, c.name, this.e.cloud.has(item)) };
    return nothing;
  }

  /** ENG-8: "this attempt" starts at the combined code when nobody worked in it yet. */
  private rebased(id: number, name: string, from: string, to: string) {
    const item = this.e.mustItem(id);
    const at = <T extends { stage_base: string | null }>(x: T): T => (x.stage_base === from ? { ...x, stage_base: to } : x);
    this.e.store.patchItem(id, name ? { repos: item.repos.map((r) => (r.name === name ? at(r) : r)) } : { stage_base: at(item).stage_base }, this.e.now());
  }

  // ------------------------------------------------------------ approvals

  /** The commits an approval was about, in one string. */
  private commits(item: Item): string {
    return JSON.stringify(this.e.pushedNow(item));
  }

  /** The person's last approval of the work as it is: one from before the work was last sent back is about other code. */
  private agreed(item: Item): Decision | undefined {
    const wf = this.e.flow(item.version_id);
    const def = wf.stages[item.stage];
    const work = def?.on_fail ?? this.e.line(item).find((s) => wf.stages[s]?.steps[0]?.kind === 'agent');
    const since = this.e.store.trail(item.id).findLast((t) => t.stage === work)?.id ?? 0;
    return this.e.store.decisions(item.id).findLast((d) => d.kind === 'approval' && d.choice === 'approve' && (d.entry ?? 0) > since);
  }

  private askAgain(item: Item, stage: string, files: string[]) {
    const before = this.notes(this.e.mustItem(item.id)).ask;
    const all = [...new Set([...(before?.stage === stage ? before.files : []), ...files])];
    this.note(item.id, { ask: { stage, decision: this.e.store.findDecision(item.id, 'approval', item.entry, stage)?.id ?? null, files: all }, approved: undefined });
  }

  /** The approval before `stage` was given, on this entry or for exactly the commits pushed now. */
  holds(item: Item, stage: string): boolean {
    const n = this.notes(item);
    if (n.ask?.stage === stage) return false;
    if (this.e.store.findDecision(item.id, 'approval', item.entry, stage)?.choice === 'approve') return true;
    return n.approved?.stage === stage && n.approved.commit === this.commits(item);
  }

  /** The files because of which the person is asked again before `stage`, until they answer. */
  asksAgain(item: Item, stage: string): BaseNotes['ask'] {
    const a = this.notes(item).ask;
    return a?.stage === stage ? a : undefined;
  }

  // ------------------------------------------------------------ a conflict

  /** ENG-54: a conflict says nothing about the work, so the round it causes does not count towards `max_tries`:
   * once for each state of the base, or a conflict nobody resolves would go around for ever. */
  conflict(item: Item, def: StageDef, why: string) {
    const cs = this.checkouts(item);
    const told: Record<string, string> = {};
    for (const c of cs) {
      try {
        told[c.name] = git(c.dir, ['rev-parse', `refs/remotes/origin/${c.at.base_branch}`]);
      } catch {
        /* no such branch any more: it counts as unchanged */
      }
    }
    const conflict = JSON.stringify(told);
    if (this.notes(item).conflict !== conflict) this.free(item, def.on_fail ?? def.id, def.id);
    this.note(item.id, { told, conflict, ask: undefined, approved: undefined });
    this.e.event(item.id, 'base_moved', { did: 'conflict', base: joinAnd([...new Set(cs.map((c) => c.at.base_branch))]), to: def.on_fail ?? null, why });
  }

  /** One more run of every step from `from` up to `to` that `max_tries` does not count. */
  free(item: Item, from: string, to: string) {
    const line = this.e.line(item);
    const free = { ...this.notes(this.e.mustItem(item.id)).free };
    for (const s of line.slice(line.indexOf(from), line.indexOf(to) + 1)) free[s] = (free[s] ?? 0) + 1;
    this.note(item.id, { free });
  }

  /** The commit of each checkout, kept with a reviewer's run. */
  heads(item: Item): Record<string, string> {
    return Object.fromEntries(this.checkouts(item).map((c) => [c.name, git(c.dir, ['rev-parse', 'HEAD'])]));
  }

  /** ENG-54: what a reviewer is told when only a conflict brought back work that it passed. */
  reviewNote(item: Item, stage: StageDef, step: StepDef): string[] {
    if (!step.output.verdict || this.e.flow(item.version_id).version !== 3) return [];
    const passed = this.e.store.stepRuns(item.id).findLast((r) => r.step === step.id && r.entry !== item.entry && (r.outputs.verdict as { verdict?: unknown } | undefined)?.verdict === 'pass' && !!r.outputs.commit && r.status === 'passed');
    const since = passed ? this.e.store.trail(item.id).filter((t) => t.id > passed.entry).map((t) => t.reason) : [];
    if (!passed || !since.some((r) => r.endsWith(': conflict')) || !since.every((r) => /: (pass|conflict)$/.test(r) || r === CHECKS_AGAIN)) return [];
    const commit = passed.outputs.commit as Record<string, string>;
    const lines = this.checkouts(item).flatMap((c) => {
      const was = commit[c.name];
      const where = c.name ? `In ${c.name}/: ` : '';
      try {
        const base = git(c.dir, ['merge-base', 'HEAD', `refs/remotes/origin/${c.at.base_branch}`]);
        // the version that passed and the base in one tree, with conflict markers where they meet
        const plain = mergeTree(c.dir, was, base);
        const files = git(c.dir, ['diff', '--name-only', plain, 'HEAD']).split('\n').filter(Boolean);
        if (!files.length) return [];
        return [`- ${where}you passed ${was.slice(0, 7)}. \`git diff ${plain.slice(0, 12)} HEAD\` shows what the builder did beyond combining it with ${c.at.base_branch}, with the conflict markers as removed lines. It touches ${joinAnd(files.slice(0, 20))}${files.length > 20 ? ` and ${files.length - 20} more` : ''}.`];
      } catch {
        return was ? [`- ${where}you passed ${was.slice(0, 7)}, which the builder has since combined with ${c.at.base_branch}.`] : [];
      }
    });
    return [
      `This round is about a conflict. The step "${stage.title}" passed this work before; then the base moved and the builder resolved the conflict. Look at what changed since the version that passed instead of starting over, and decide whether that is enough.`,
      ...lines,
    ];
  }
}

/** The tree of a plain merge of two commits; `git merge-tree` prints it also when it exits with 1 for a conflict. */
function mergeTree(dir: string, a: string, b: string): string {
  let out: string;
  try {
    out = git(dir, ['merge-tree', '--write-tree', '--no-messages', a, b]);
  } catch (e) {
    const x = e as { status?: number; stdout?: string };
    if (x.status !== 1) throw e;
    out = String(x.stdout ?? '');
  }
  const tree = out.split('\n')[0].trim();
  if (!/^[0-9a-f]{40,64}$/.test(tree)) throw new Error('git merge-tree gave no tree');
  return tree;
}
