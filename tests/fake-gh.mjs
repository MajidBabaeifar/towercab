#!/usr/bin/env node
// A fake GitHub CLI for hermetic tests (ENG-30). Its whole GitHub is one JSON file, $FAKE_GH_STATE:
//   remotes: the folder of the local bare repositories (<owner>/<name>.git) that stand for GitHub;
//            a pull request's head commit is its branch there
//   repos:   [{ name: 'owner/name', base: 'main' }]   what the sign-in reaches
//   prs:     pull requests it opened ({ number, repo, head, base, title, body, state, mergeable, url })
//   checks:  the status rollup every pull request shows
//   checksFor: { 'owner/name': […] }: the same, for the pull requests of one repository
//   mergeState: { 'owner/name': 'BLOCKED' }: what GitHub says about merging there (CLEAN otherwise)
//   headOverride: a commit every pull request shows as its head instead (GitHub lagging behind a push)
//   workflows: whether repositories have GitHub Actions workflows; workflowsError: how asking fails
//   logs:    { <job id>: <log text> }
//   checkRuns: a commit's check runs as the REST API gives them; annotations: { <run id>: […] }
//   alerts:  { 'pr=1' | 'ref=refs/heads/main': […] } open code scanning alerts; what is not here answers 403
//   merge:   what the next `pr merge` calls answer, in order: ok | conflict | base_modified | refuse
//   mergeFor: { 'owner/name': […] }: the same, for one repository
//   rights:  { 'owner/name': { viewerPermission, isArchived, isPrivate, forkingAllowed } }; what is not here may be pushed to (ADMIN)
//   login:   whose sign-in it is ('me'); forks: { 'owner/name': 'me/fork' }; forkFails: how making one fails
//   forkAfter: how many looks a new fork takes until it is there
//   folders: { 'owner/name': { 'docs/CONTRIBUTING.md': text } } files the contents API gives; foldersError: how asking fails
//   held:    checks wait until a maintainer lets them run
//   calls:   every call, when it is a list
//   down:    how many next calls fail as if GitHub were unreachable
//   slow:    { view | logs | merge: ms }: that call writes <state>.<name> and then takes this long
// It writes the file only when something changes, so a test can change it while the fake only reads.
import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const file = process.env.FAKE_GH_STATE;
const s = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
let dirty = false;
// in one move: the test reads the file while this runs
const save = () => {
  if (!dirty) return;
  writeFileSync(`${file}.${process.pid}`, JSON.stringify(s, null, 2));
  renameSync(`${file}.${process.pid}`, file);
};
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const fail = (msg) => {
  save();
  process.stderr.write(`${msg}\n`);
  process.exit(1);
};
const out = (text) => {
  save();
  process.stdout.write(text);
  process.exit(0);
};
const slow = (name) => {
  const ms = s.slow?.[name];
  if (!ms) return;
  writeFileSync(`${file}.${name}`, String(process.pid));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};
const headOf = (pr) => {
  if (pr.state === 'MERGED') return pr.mergedHead;
  if (s.headOverride) return s.headOverride;
  try {
    return execFileSync('git', ['--git-dir', join(s.remotes, `${pr.head.includes(':') ? Object.values(s.forks ?? {}).find((f) => f.startsWith(`${pr.head.split(':')[0]}/`)) : pr.repo}.git`), 'rev-parse', `refs/heads/${pr.head.split(':').at(-1)}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

if (s.down > 0) {
  s.down--;
  dirty = true;
  fail('error connecting to api.github.com');
}
const [a, b] = args;
if (s.calls) {
  s.calls.push(args.join(' '));
  dirty = true;
}
const prs = s.prs ?? [];
const find = (repo, head) => {
  const mine = prs.filter((p) => p.repo === repo && (p.head === head || String(p.number) === head));
  return mine.find((p) => p.state === 'OPEN') ?? mine.at(-1);
};

if (a === 'pr' && b === 'view') {
  slow('view');
  const pr = find(opt('-R'), args[2]);
  if (!pr) fail(`no pull requests found for branch "${args[2]}"`);
  out(JSON.stringify({ number: pr.number, url: pr.url, state: pr.state, mergeable: pr.mergeable, mergeStateStatus: s.mergeState?.[pr.repo] ?? 'CLEAN', baseRefName: pr.base, headRefOid: headOf(pr), statusCheckRollup: s.checksFor?.[pr.repo] ?? s.checks ?? [] }));
}
if (a === 'pr' && b === 'create') {
  const repo = opt('-R');
  const number = prs.length + 1;
  const pr = { number, repo, head: opt('--head'), base: opt('--base'), title: opt('--title'), body: opt('--body'), state: 'OPEN', mergeable: 'MERGEABLE', url: `https://github.com/${repo}/pull/${number}` };
  s.prs = [...prs, pr];
  dirty = true;
  out(`${pr.url}\n`);
}
// gh 2.46 asks for classic projects here, which GitHub has retired
if (a === 'pr' && b === 'edit') fail('GraphQL: Projects (classic) is being deprecated in favor of the new Projects experience. (repository.pullRequest.projectCards)');
if (a === 'pr' && b === 'merge') {
  const pr = find(opt('-R'), args[2]);
  if (!pr) fail('no such pull request');
  slow('merge');
  const head = headOf(pr);
  if (opt('--match-head-commit') && opt('--match-head-commit') !== head) fail('GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)');
  const next = (s.mergeFor?.[pr.repo] ?? s.merge ?? []).shift() ?? 'ok';
  dirty = true;
  if (next === 'base_modified') fail('GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)');
  if (next === 'conflict') {
    pr.mergeable = 'CONFLICTING';
    fail('Pull request is not mergeable: the merge commit cannot be cleanly created.');
  }
  if (next === 'refuse') fail('GraphQL: Required status check "build" is expected. (mergePullRequest)');
  pr.state = 'MERGED';
  s.mergeOrder = [...(s.mergeOrder ?? []), pr.repo];
  pr.mergedHead = head;
  pr.method = args.find((x) => ['--squash', '--merge', '--rebase'].includes(x));
  pr.deleted = args.includes('--delete-branch');
  out('');
}
// ENG-41: what became of its pull requests. The state's own reviews, commits and deployments:
//   prs[]: createdAt, mergedAt, closedAt, mergeCommit, reviews: [{ at, by: 'User' | 'Bot' }], added: [path]
//   commits: [{ repo, sha, at, message, paths }]; deployments: [{ repo, id, environment, sha, at, state }]
if (a === 'api' && b === 'graphql') {
  const q = (opt('-f') ?? '').replace(/^query=/, '');
  const repo = /owner: "([^"]+)", name: "([^"]+)"/.exec(q).slice(1).join('/');
  // REPO-11
  if (q.includes('viewerPermission')) out(JSON.stringify({ data: { repository: { viewerPermission: 'ADMIN', isArchived: false, isPrivate: false, forkingAllowed: true, ...s.rights?.[repo] } } }));
  if (q.includes('forks(')) {
    const fork = s.forks?.[repo];
    if (fork && s.forkAfter > 0) {
      s.forkAfter--;
      dirty = true;
      out(JSON.stringify({ data: { repository: { forks: { nodes: [] } } } }));
    }
    out(JSON.stringify({ data: { repository: { forks: { nodes: [{ nameWithOwner: `someone/${repo.split('/')[1]}` }, ...(fork ? [{ nameWithOwner: fork }] : [])] } } } }));
  }
  s.asked = [...(s.asked ?? []), q];
  dirty = true;
  const r = {};
  for (const [, n] of q.matchAll(/pullRequest\(number: (\d+)\)/g)) {
    const p = prs.find((x) => x.repo === repo && x.number === Number(n));
    if (!p) fail(`gh: Could not resolve to a PullRequest with the number of ${n}.`);
    r[`p${n}`] = {
      number: p.number, state: p.state, createdAt: p.createdAt ?? null, mergedAt: p.mergedAt ?? null, closedAt: p.closedAt ?? null, headRefOid: headOf(p), mergeCommit: p.mergeCommit ? { oid: p.mergeCommit } : null,
      reviews: { nodes: (p.reviews ?? []).map((x) => ({ submittedAt: x.at, author: { __typename: x.by } })) },
      files: { nodes: (p.added ?? []).map((path) => ({ path, changeType: 'ADDED' })) },
    };
  }
  const target = {};
  for (const [, alias, since, path, after] of q.matchAll(/(?:(f\d+): )?history\(first: 100, since: "([^"]+)"(?:, path: "([^"]+)")?(?:, after: "([^"]+)")?\)/g)) {
    // newest first, in pages of 100; a cursor names the place after the last one read
    const list = (s.commits ?? []).filter((c) => c.repo === repo && c.at >= since && (!path || (c.paths ?? []).includes(path))).sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));
    const from = after ? list.findIndex((c) => `at ${c.sha}` === after) + 1 : 0;
    if (after && !from) fail(`gh: \`${after}\` does not appear to be a valid cursor.`);
    const nodes = list.slice(from, from + 100);
    target[alias ?? 'history'] = {
      nodes: nodes.map((c) => ({ oid: c.sha, committedDate: c.at, message: c.message })),
      pageInfo: { hasNextPage: list.length > from + 100, endCursor: nodes.length ? `at ${nodes.at(-1).sha}` : null },
    };
  }
  r.defaultBranchRef = { target };
  if (q.includes('deployments(')) r.deployments = { nodes: (s.deployments ?? []).filter((d) => d.repo === repo).map((d) => ({ databaseId: d.id, environment: d.environment, commitOid: d.sha, createdAt: d.at, state: d.state })) };
  out(JSON.stringify({ data: { repository: r } }));
}
if (a === 'api') {
  const path = args.find((x, i) => i > 0 && !x.startsWith('-') && !['--jq', '-X', '-f', '-H'].includes(args[i - 1]));
  const edit = /^repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/.exec(path ?? '');
  if (edit && opt('-X') === 'PATCH') {
    const pr = find(edit[1], edit[2]);
    if (!pr) fail('HTTP 404: Not Found');
    for (const [i, x] of args.entries())
      if (args[i - 1] === '-f') {
        const [k, ...v] = x.split('=');
        pr[k] = v.join('=');
      }
    pr.edits = (pr.edits ?? 0) + 1;
    dirty = true;
    out('{}');
  }
  const job = /^repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)\/logs$/.exec(path ?? '');
  if (job) {
    slow('logs');
    s.logs?.[job[1]] !== undefined ? out(s.logs[job[1]]) : fail('HTTP 404: Not Found');
  }
  // ENG-55: lists, one JSON text a line, as `--jq '… | tojson'` prints them
  const lines = (list) => (list ? out(list.map((x) => `${JSON.stringify(x)}\n`).join('')) : fail('gh: Resource not accessible by personal access token (HTTP 403)'));
  const url = new URL(path ?? '', 'https://api.github.com/');
  if (/\/commits\/[0-9a-f]{40}\/check-runs$/.test(url.pathname)) lines(s.checkRuns?.filter((r) => r.name === url.searchParams.get('check_name')));
  const notes = /\/check-runs\/(\d+)\/annotations$/.exec(url.pathname);
  if (notes) lines(s.annotations?.[notes[1]]);
  if (url.pathname.endsWith('/code-scanning/alerts')) lines(s.alerts?.[url.searchParams.has('pr') ? `pr=${url.searchParams.get('pr')}` : `ref=${url.searchParams.get('ref')}`]);
  if (/\/contents\/\.github\/workflows$/.test(path ?? '')) {
    if (s.workflowsError) fail(s.workflowsError);
    s.workflows ? out('[{"name":"ci.yml"}]') : fail('HTTP 404: Not Found');
  }
  if (path === 'user') out(`${s.login ?? 'me'}\n`);
  if (/\/actions\/runs$/.test(url.pathname) && url.searchParams.get('status') === 'action_required') out(s.held ? '1\n' : '0\n');
  // ENG-57
  const at = /^repos\/([^/]+\/[^/]+)\/contents\/(.*)$/.exec(path ?? '');
  if (at) {
    if (s.foldersError) fail(s.foldersError);
    const files = s.folders?.[at[1]] ?? {};
    if (files[at[2]] !== undefined) out(files[at[2]]);
    const here = Object.keys(files).filter((f) => f.split('/').slice(0, -1).join('/') === at[2]);
    here.length ? out(JSON.stringify(here.map((f) => ({ type: 'file', name: f.split('/').at(-1), path: f, html_url: `https://github.com/${at[1]}/blob/main/${f}` })))) : fail('HTTP 404: Not Found');
  }
  if ((path ?? '').startsWith('user/repos')) out((s.repos ?? []).map((r) => `${r.name} ${r.base}`).join('\n') + '\n');
}
if (a === 'repo' && b === 'fork') {
  if (s.forkFails) fail(s.forkFails);
  const fork = `${s.login ?? 'me'}/${args[2].split('/')[1]}`;
  execFileSync('git', ['clone', '-q', '--bare', join(s.remotes, `${args[2]}.git`), join(s.remotes, `${fork}.git`)]);
  s.forks = { ...s.forks, [args[2]]: fork };
  s.made = [...(s.made ?? []), fork];
  dirty = true;
  out('');
}
if (a === 'repo' && b === 'view') {
  const r = (s.repos ?? []).find((x) => x.name === args[2]);
  r ? out(`${r.base}\n`) : fail(`GraphQL: Could not resolve to a Repository with the name '${args[2]}'.`);
}
fail(`fake gh does not know: ${args.join(' ')}`);
