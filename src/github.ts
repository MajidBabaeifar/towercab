// GitHub steps and repository lookup, done by Towercab itself (ENG-30, WF-27). Who signs in is
// kept apart: the steps only use `GitHubApi`, and `GhCli` answers it with the person's `gh`
// sign-in. A GitHub App can answer the same interface later without touching the steps.

import { execFile } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface PullRequest {
  number: number;
  url: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  baseRefName: string;
  /** check runs (status, conclusion) and commit statuses (state), as GitHub's status rollup lists them */
  checks: RawCheck[];
}

export interface RawCheck {
  __typename?: string;
  name?: string;
  workflowName?: string;
  context?: string;
  status?: string;
  conclusion?: string;
  state?: string;
  detailsUrl?: string;
  targetUrl?: string;
  description?: string;
}

/** What the GitHub steps need from GitHub, whoever signs in. Repositories are `owner/name`. */
export interface GitHubApi {
  /** the pull request whose head is this branch (an open one first), or null when there is none */
  pullRequest(repo: string, branch: string): Promise<PullRequest | null>;
  /** opens a pull request and gives its address */
  createPullRequest(repo: string, pr: { head: string; base: string; title: string; body: string }): Promise<string>;
  editPullRequest(repo: string, number: number, text: { title: string; body: string }): Promise<void>;
  /** merges and deletes the branch; throws with GitHub's words when GitHub refuses */
  mergePullRequest(repo: string, number: number, method: 'squash' | 'merge' | 'rebase'): Promise<void>;
  /** a GitHub Actions job's log */
  jobLog(repo: string, job: string): Promise<string>;
  /** whether the repository has GitHub Actions workflows at all */
  hasWorkflows(repo: string): Promise<boolean>;
  /** the repositories the sign-in owns or reaches through its organisations */
  reachableRepos(): Promise<{ name: string; base: string }[]>;
  defaultBranch(repo: string): Promise<string>;
  /** git arguments that let git push and fetch over https with this sign-in */
  gitAuth(url: string): string[];
}

/** The person's `gh` sign-in. `bin` is the gh command (tests use a fake). */
export class GhCli implements GitHubApi {
  bin: string;
  constructor(bin = 'gh') {
    this.bin = bin;
  }

  run(args: string[]): Promise<string> {
    return new Promise((ok, fail) => {
      execFile(this.bin, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1' } }, (err, stdout, stderr) => {
        if (err) fail(new Error(`gh ${args.slice(0, 2).join(' ')}: ${String(stderr || err.message).trim().split('\n').slice(-3).join(' ')}`));
        else ok(stdout);
      });
    });
  }

  async pullRequest(repo: string, branch: string): Promise<PullRequest | null> {
    try {
      const pr = JSON.parse(await this.run(['pr', 'view', branch, '-R', repo, '--json', 'number,url,state,mergeable,baseRefName,statusCheckRollup'])) as PullRequest & { statusCheckRollup?: RawCheck[] };
      return { ...pr, checks: pr.statusCheckRollup ?? [] };
    } catch (e) {
      if (/no pull requests? found/i.test((e as Error).message)) return null;
      throw e;
    }
  }

  async createPullRequest(repo: string, pr: { head: string; base: string; title: string; body: string }): Promise<string> {
    const out = await this.run(['pr', 'create', '-R', repo, '--head', pr.head, '--base', pr.base, '--title', pr.title, '--body', pr.body]);
    return out.trim().split('\n').at(-1) ?? '';
  }

  async editPullRequest(repo: string, number: number, text: { title: string; body: string }): Promise<void> {
    await this.run(['pr', 'edit', String(number), '-R', repo, '--title', text.title, '--body', text.body]);
  }

  async mergePullRequest(repo: string, number: number, method: 'squash' | 'merge' | 'rebase'): Promise<void> {
    await this.run(['pr', 'merge', String(number), '-R', repo, `--${method}`, '--delete-branch']);
  }

  jobLog(repo: string, job: string): Promise<string> {
    return this.run(['api', `repos/${repo}/actions/jobs/${job}/logs`]);
  }

  async hasWorkflows(repo: string): Promise<boolean> {
    try {
      const files = JSON.parse(await this.run(['api', `repos/${repo}/contents/.github/workflows`])) as unknown;
      return Array.isArray(files) && files.length > 0;
    } catch {
      return false;
    }
  }

  async reachableRepos(): Promise<{ name: string; base: string }[]> {
    const out = await this.run(['api', '--paginate', 'user/repos?per_page=100&affiliation=owner,organization_member', '--jq', '.[] | "\\(.full_name) \\(.default_branch)"']);
    return out
      .split('\n')
      .map((l) => l.trim().split(/\s+/))
      .filter((x) => x[0])
      .map(([name, base]) => ({ name, base: base ?? 'main' }));
  }

  async defaultBranch(repo: string): Promise<string> {
    return (await this.run(['repo', 'view', repo, '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'])).trim() || 'main';
  }

  gitAuth(url: string): string[] {
    return url.startsWith('https://') ? ['-c', 'credential.helper=', '-c', `credential.helper=!${this.bin} auth git-credential`] : [];
  }
}

// ------------------------------------------------------------ repositories (REPO-*, WF-27)

export type Found = { kind: 'one'; repo: string; base: string } | { kind: 'many'; options: string[] } | { kind: 'none' };

/** An item's repository: `github:<owner>/<name>` as it is, or a bare name looked up among the
 * repositories the sign-in reaches. The main branch comes from GitHub. */
export async function findRepo(api: GitHubApi, value: string): Promise<Found> {
  const full = /^github:([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(value.trim());
  if (full) return { kind: 'one', repo: full[1], base: await api.defaultBranch(full[1]) };
  const want = value.trim().toLowerCase();
  const hits = (await api.reachableRepos()).filter((r) => r.name.split('/')[1]?.toLowerCase() === want || r.name.toLowerCase() === want);
  if (hits.length === 1) return { kind: 'one', repo: hits[0].name, base: hits[0].base };
  if (hits.length > 1) return { kind: 'many', options: hits.map((h) => `github:${h.name}`) };
  return { kind: 'none' };
}

// ------------------------------------------------------------ the steps (ENG-30)

export interface StepEnv {
  api: GitHubApi;
  /** owner/name */
  repo: string;
  branch: string;
  base: string;
  workspace: string;
  /** git in the workspace, with the sign-in for https remotes */
  git(args: string[]): Promise<string>;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** a flow duration in real milliseconds (the time scale applies) */
  ms(iso: string): number;
  /** what the step is waiting for now, shown with the item */
  note(text: string): void;
}

/** pass, or a "no" with the reason in words. A technical problem throws instead. */
export interface GitHubResult {
  outcome: 'pass' | 'fail';
  why?: string;
  outputs: Record<string, unknown>;
}

const FAILURE_FILE = join('.tcb', 'ci-failure.txt');

/** Pushes the item's branch and opens its pull request, or updates the open one. */
export async function openPullRequest(env: StepEnv, text: { title: string; body: string }): Promise<GitHubResult> {
  const ref = `HEAD:refs/heads/${env.branch}`;
  try {
    await env.git(['push', 'origin', ref]);
  } catch (e) {
    if (!/non-fast-forward|rejected|fetch first|stale info/i.test((e as Error).message)) throw e;
    // a rebased branch: replace what is there, but only if nobody else pushed since we last saw it
    const seen = await env.git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${env.branch}`]).catch(() => '');
    const remote = seen.trim() || (await env.git(['ls-remote', 'origin', `refs/heads/${env.branch}`])).trim().split(/\s+/)[0];
    await env.git(['push', remote ? `--force-with-lease=refs/heads/${env.branch}:${remote}` : '--force-with-lease', 'origin', ref]);
  }
  const pr = await env.api.pullRequest(env.repo, env.branch);
  let url: string;
  let summary: string;
  if (pr?.state === 'OPEN') {
    await env.api.editPullRequest(env.repo, pr.number, text);
    url = pr.url;
    summary = `Pushed the branch and updated ${url}`;
  } else {
    url = await env.api.createPullRequest(env.repo, { head: env.branch, base: env.base, ...text });
    summary = `Opened ${url}`;
  }
  return { outcome: 'pass', outputs: { report: { summary }, pull_request: url } };
}

/** "pending", "pass" or "red" for one entry of the status rollup. */
function result(c: RawCheck): 'pending' | 'pass' | 'red' {
  if (c.__typename === 'StatusContext' || (c.state && !c.status))
    return ({ PENDING: 'pending', EXPECTED: 'pending', SUCCESS: 'pass', ERROR: 'red', FAILURE: 'red' } as Record<string, 'pending' | 'pass' | 'red'>)[c.state ?? ''] ?? 'pending';
  if (c.status !== 'COMPLETED') return 'pending';
  return ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion ?? '') ? 'pass' : 'red';
}

function checkName(c: RawCheck): string {
  return c.__typename === 'StatusContext' || (c.state && !c.status) ? (c.context ?? 'status') : [c.workflowName, c.name].filter(Boolean).join(' / ') || 'check';
}

function conflict(pr: PullRequest): string {
  return `${pr.url} conflicts with ${pr.baseRefName}. Rebase this branch onto origin/${pr.baseRefName} (already fetched), resolve the conflicts keeping what both sides meant, and run the checks.`;
}

/** Looks every 30 seconds until the pull request's checks pass or fail. A repository without
 * checks passes after a minute; a conflict with the base is a "no", with the base fetched first. */
export async function waitForChecks(env: StepEnv, giveUpAfter: string): Promise<GitHubResult> {
  const start = env.now();
  let noChecksSince: number | null = null;
  for (;;) {
    const pr = await env.api.pullRequest(env.repo, env.branch);
    if (!pr) throw new Error(`there is no pull request for ${env.branch}; open one first`);
    if (pr.state === 'MERGED') return { outcome: 'pass', outputs: { report: { summary: `${pr.url} is already merged` } } };
    if (pr.state === 'CLOSED') throw new Error(`${pr.url} was closed`);
    if (pr.mergeable === 'CONFLICTING') {
      await env.git(['fetch', 'origin', pr.baseRefName]);
      return { outcome: 'fail', why: conflict(pr), outputs: { conflict: true } };
    }
    const all = pr.checks.map(result);
    if (all.includes('red')) {
      const failed = pr.checks.filter((_, i) => all[i] === 'red');
      await saveFailure(env, failed);
      const names = failed.map(checkName);
      return {
        outcome: 'fail',
        why: `These checks failed on ${pr.url}: ${names.join(', ')}. The failing jobs' log tails are in ${FAILURE_FILE} in this workspace; read it first and fix what it shows.`,
        outputs: { failed: names },
      };
    }
    if (all.length && all.every((r) => r === 'pass')) {
      rmSync(join(env.workspace, FAILURE_FILE), { force: true });
      return { outcome: 'pass', outputs: { report: { summary: `The checks of ${pr.url} passed` } } };
    }
    // a repository without workflows never gets checks: nothing to wait for after a minute
    if (!all.length) {
      noChecksSince ??= env.now();
      if (env.now() - noChecksSince >= env.ms('PT1M') && !(await env.api.hasWorkflows(env.repo))) {
        rmSync(join(env.workspace, FAILURE_FILE), { force: true });
        return { outcome: 'pass', outputs: { report: { summary: `${pr.url} has no checks to wait for` } } };
      }
    } else noChecksSince = null;
    if (env.now() - start >= env.ms(giveUpAfter)) throw new Error(`the checks of ${pr.url} did not finish in time`);
    env.note(all.length ? `waiting for ${all.filter((r) => r === 'pending').length} of ${all.length} checks` : 'waiting for checks to start');
    await env.sleep(env.ms('PT30S'));
  }
}

/** One section per failed check: its name, result and link, then its log tail for a GitHub Actions
 * job. The folder is kept out of git without touching the repository's own ignore files. */
async function saveFailure(env: StepEnv, failed: RawCheck[]) {
  const sections: string[] = [];
  for (const c of failed) {
    const status = c.__typename === 'StatusContext' || (!!c.state && !c.status);
    const url = (status ? c.targetUrl : c.detailsUrl) ?? '';
    const head = `== ${checkName(c)}: ${String(status ? c.state : c.conclusion).toLowerCase()} ${url}`.trim();
    const job = /github\.com\/([^/]+\/[^/]+)\/actions\/runs\/\d+\/job\/(\d+)/.exec(url);
    if (!job) {
      sections.push([head, c.description, '(no log: not a GitHub Actions job)'].filter(Boolean).join('\n'));
      continue;
    }
    try {
      sections.push(`${head}\n${logTail(await env.api.jobLog(job[1], job[2]))}`);
    } catch {
      sections.push(`${head}\n(the log could not be read)`);
    }
  }
  try {
    const dir = join(env.workspace, '.tcb');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.gitignore'), '*\n');
    writeFileSync(join(env.workspace, FAILURE_FILE), `${sections.join('\n\n')}\n`);
  } catch {
    // the outcome matters more than the file
  }
}

/** The 200 lines up to just after the job's last `##[error]` line (the cleanup after it is noise),
 * or the last 200 lines when there is none; timestamps are dropped. */
export function logTail(log: string): string {
  const lines = log
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ''));
  const last = lines.findLastIndex((l) => l.startsWith('##[error]'));
  const end = last < 0 ? lines.length : Math.min(lines.length, last + 6);
  return lines.slice(Math.max(0, end - 200), end).join('\n').trimEnd();
}

/** Merges the pull request and passes only when GitHub says it is merged. Waits for GitHub to know
 * whether it can merge, tries again when the base just changed, and a conflict is a "no". */
export async function mergePullRequest(env: StepEnv, method: 'squash' | 'merge' | 'rebase'): Promise<GitHubResult> {
  const view = async () => {
    const pr = await env.api.pullRequest(env.repo, env.branch);
    if (!pr) throw new Error(`there is no pull request for ${env.branch}`);
    return pr;
  };
  // GitHub works out mergeability after a push or a change to the base: wait up to a minute for it
  const settle = async (pr: PullRequest) => {
    for (let i = 0; i < 12 && pr.state === 'OPEN' && pr.mergeable === 'UNKNOWN'; i++) {
      env.note('waiting for GitHub to know whether it can merge');
      await env.sleep(env.ms('PT5S'));
      pr = await view();
    }
    return pr;
  };
  const merged = (pr: PullRequest): GitHubResult => ({ outcome: 'pass', outputs: { report: { summary: `${pr.url} is merged` } } });
  const conflicted = async (pr: PullRequest): Promise<GitHubResult> => {
    await env.git(['fetch', 'origin', pr.baseRefName]);
    return { outcome: 'fail', why: conflict(pr), outputs: { conflict: true } };
  };
  let pr = await settle(await view());
  if (pr.state === 'MERGED') return merged(pr);
  if (pr.state !== 'OPEN') throw new Error(`${pr.url} is ${pr.state.toLowerCase()}, not open`);
  if (pr.mergeable === 'CONFLICTING') return conflicted(pr);
  // another merge into the same base a moment earlier makes GitHub say "Base branch was modified"
  let refused = '';
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      await env.api.mergePullRequest(env.repo, pr.number, method);
      refused = '';
      break;
    } catch (e) {
      refused = (e as Error).message;
      if (!/base branch was modified|try the merge again/i.test(refused) || attempt === 4) break;
      await env.sleep(env.ms('PT10S') * attempt);
      pr = await view();
      if (pr.mergeable === 'CONFLICTING') return conflicted(pr);
    }
  }
  // a merge that landed in the base just before this one can turn the pull request into a conflict
  pr = await settle(await view());
  if (pr.state === 'MERGED') return merged(pr);
  if (pr.mergeable === 'CONFLICTING') return conflicted(pr);
  throw new Error(refused ? `GitHub refused the merge of ${pr.url}: ${refused}` : `${pr.url} is still ${pr.state.toLowerCase()} (mergeable: ${pr.mergeable.toLowerCase()})`);
}
