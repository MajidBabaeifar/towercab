// The GitHub steps of an item with several repositories (REPO-9, REPO-10, ENG-25): one pull request
// per repository changed, checked together, and merged in the order the item lists.

import { joinAnd } from '../config/v3.ts';
import { type GitHubResult, mergePullRequest, openPullRequest, readyToMerge, type StepEnv, waitForChecks, waitForMaintainers, withLinks } from '../github.ts';
import type { StepRun } from '../store.ts';

/** What the GitHub steps recorded about one repository; commits, except the pull request's address. */
export interface RepoState {
  pull_request?: string | null;
  /** the commit Towercab pushed last, the one whose checks passed and the one that was merged */
  pushed?: string | null;
  checked?: string | null;
  merged?: string | null;
  /** ENG-54: the pushed commit, when Towercab made it by combining the branch with its base */
  combined?: string | null;
  /** the item has nothing to merge in it */
  unchanged?: boolean;
}

/** Each repository's state by checkout name, from every GitHub step so far. */
export function repoStates(runs: StepRun[]): Record<string, RepoState> {
  const out: Record<string, RepoState> = {};
  for (const r of runs)
    for (const [name, s] of Object.entries((r.outputs.repositories ?? {}) as Record<string, RepoState>)) out[name] = s.unchanged ? { unchanged: true } : { ...out[name], unchanged: false, ...s };
  return out;
}

export interface Part {
  name: string;
  env: StepEnv;
  state: RepoState;
  /** its checkout's newest commit, and how many commits it has that its base does not */
  head: string;
  commits: number;
  /** files changed and not committed */
  dirty: boolean;
}

/** What Towercab pushed last is merged, and the checkout has nothing newer: it is still at that commit, or
 * has no commits of its own any more (rebased onto a base that holds the merged change). */
const isMerged = (p: Part) => !!p.state.merged && p.state.merged === p.state.pushed && (p.state.merged === p.head || !p.commits);
const isOpen = (p: Part) => !!p.state.pushed && !isMerged(p);
/** A reason that others follow on the same line ends like a sentence. */
const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);
const names = (ps: Part[]) => joinAnd(ps.map((p) => p.name));
const save = (p: Part, s: RepoState) => {
  Object.assign(p.state, s);
  p.env.save(s as Record<string, unknown>);
};

/** ENG-25: "Merged: … Not merged: …", or '' while nothing is merged. */
export function mergeState(parts: { name: string; state: RepoState }[]): string {
  const at = (p: { name: string; state: RepoState }) => `${p.name} (${p.state.pull_request})`;
  const done = parts.filter((p) => p.state.pushed && p.state.merged === p.state.pushed);
  const left = parts.filter((p) => p.state.pushed && p.state.merged !== p.state.pushed);
  if (!done.length) return '';
  return `Merged: ${joinAnd(done.map(at))}.${left.length ? ` Not merged: ${joinAnd(left.map(at))}.` : ''}`;
}

/** REPO-9: a pull request for each repository with commits, each listing the others. */
export async function openAll(parts: Part[], text: (name: string) => { title: string; body: string }): Promise<GitHubResult> {
  // nothing is pushed while work in some repository would be left out
  const forgotten = parts.filter((p) => (!p.commits || isMerged(p)) && p.dirty);
  if (forgotten.length)
    return { outcome: 'fail', why: `Files changed in ${names(forgotten)} without a commit, so no pull request would have them. Commit them there, or undo them.`, outputs: {} };
  const todo = parts.filter((p) => p.commits && !isMerged(p));
  const strange = todo.filter((p) => !p.env.repo);
  if (strange.length) throw new Error(`${names(strange)} ${strange.length > 1 ? 'are not GitHub repositories' : 'is not a GitHub repository'}, so Towercab cannot open a pull request there.`);
  for (const p of parts.filter((x) => !x.commits && !isMerged(x))) {
    if (p.state.pushed) {
      const pr = await p.env.api.pullRequest(p.env.repo, p.env.branch, p.env.signal);
      if (pr?.state === 'OPEN') throw new Error(`${pr.url} is open, but ${p.name} has no changes any more. Close it on GitHub, then try again.`);
    }
    save(p, { unchanged: true });
  }
  if (!todo.length && !parts.some(isMerged)) throw new Error('No repository of this item has a commit, so there is no pull request to open.');
  for (const p of todo) {
    const r = await openPullRequest(p.env, text(p.name), p.state.pushed ?? null);
    save(p, { unchanged: false, pull_request: r.outputs.pull_request as string, pushed: r.outputs.pushed as string, merged: null });
  }
  const urls = parts.filter((p) => p.state.pull_request && !p.state.unchanged).map((p) => p.state.pull_request as string);
  if (urls.length > 1)
    // ENG-57: in somebody else's project the text stays as it was approved
    for (const p of todo.filter((x) => !x.env.foreign)) {
      const url = p.state.pull_request as string;
      const t = text(p.name);
      p.env.signal.throwIfAborted();
      await p.env.api.editPullRequest(p.env.repo, Number(/\/pull\/(\d+)/.exec(url)?.[1]), { title: t.title, body: withLinks(t.body, urls, url) }, p.env.signal);
    }
  return { outcome: 'pass', outputs: { report: { summary: todo.length ? `Opened or updated ${joinAnd(todo.map((p) => p.state.pull_request as string))}` : 'Every change is merged already' } } };
}

/** ENG-30: why the pull requests may not be checked or merged as they are: work that was never pushed. */
export function notPushed(parts: Part[]): string | null {
  const p = parts.find((x) => (x.commits || x.state.pushed) && !isMerged(x) && x.state.pushed !== x.head);
  if (p) return `The newest commit in ${p.name} (${p.head.slice(0, 7)}) was never pushed, so Towercab does not check or merge without it.`;
  return parts.some((x) => x.state.pushed) ? null : 'Towercab has not pushed any repository of this item yet, so there is nothing to check or merge.';
}

/** Waits for the checks of every open pull request; one trip back carries what failed in each of them. */
export async function checkAll(parts: Part[], giveUpAfter: string): Promise<GitHubResult> {
  const open = parts.filter(isOpen);
  const results = await Promise.allSettled(
    open.map(async (p) => {
      const r = await waitForChecks(p.env, giveUpAfter, p.state.pushed as string);
      if (r.outcome === 'pass') save(p, { checked: p.state.pushed });
      p.env.note('');
      return r;
    }),
  );
  for (const p of open) p.env.signal.throwIfAborted();
  const no = results.flatMap((r) => (r.status === 'fulfilled' && r.value.outcome === 'fail' ? [r.value.why as string] : []));
  // ENG-54: a conflict only when nothing else failed
  const conflict = results.every((r) => r.status !== 'fulfilled' || r.value.outcome === 'pass' || r.value.outputs.conflict === true);
  if (no.length) return { outcome: 'fail', why: [...no, mergeState(parts)].filter(Boolean).join('\n\n'), outputs: conflict ? { conflict: true } : {} };
  const broken = results.flatMap((r) => (r.status === 'rejected' ? [(r.reason as Error).message] : []));
  if (broken.length) throw new Error(broken.map(sentence).join(' '));
  return { outcome: 'pass', outputs: { report: { summary: open.length ? `The checks of ${names(open)} passed` : 'Every change is merged already' } } };
}

/** REPO-10, ENG-25: merges every open pull request in the item's order, once all of them can be. The
 * first that does not merge stops the rest, and the answer says which are merged and which are not. */
export async function mergeAll(parts: Part[], method: 'squash' | 'merge' | 'rebase', refuse: (p: Part) => string | null, onMerged: (p: Part) => void): Promise<GitHubResult | { outcome: 'closed'; repo: string; url: string }> {
  const open = parts.filter(isOpen);
  const said = (why: string) => `${sentence(why)} ${mergeState(parts) || 'Nothing is merged.'}`;
  try {
    for (const p of open.filter((x) => !x.env.foreign)) {
      const why = refuse(p);
      if (why) throw new Error(why);
    }
    for (const p of open.filter((x) => !x.env.foreign)) {
      const r = await readyToMerge(p.env, p.state.pushed as string);
      if (r.outcome === 'fail') return { ...r, why: said(r.why as string) };
      // the person merged it on GitHub at this commit
      if (r.outputs.merged) {
        save(p, { merged: p.state.pushed });
        onMerged(p);
      }
    }
    for (const p of open.filter(isOpen)) {
      const r = p.env.foreign ? await waitForMaintainers(p.env, p.state.pushed as string) : await mergePullRequest(p.env, method, p.state.pushed as string);
      if (r.outcome === 'closed') return { outcome: 'closed', repo: p.env.repo, url: r.url };
      if (r.outcome === 'fail') return { ...r, why: said(r.why as string) };
      save(p, { merged: p.state.pushed });
      onMerged(p);
    }
  } catch (e) {
    for (const p of open) p.env.signal.throwIfAborted();
    throw new Error(said((e as Error).message));
  }
  return { outcome: 'pass', outputs: { report: { summary: mergeState(parts) } } };
}
