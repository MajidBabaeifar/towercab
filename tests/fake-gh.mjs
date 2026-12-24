#!/usr/bin/env node
// A fake GitHub CLI for hermetic tests (ENG-30). Its whole GitHub is one JSON file, $FAKE_GH_STATE:
//   repos:   [{ name: 'owner/name', base: 'main' }]   what the sign-in reaches
//   prs:     pull requests it opened ({ number, repo, head, base, title, body, state, mergeable, url })
//   checks:  the status rollup every pull request shows
//   workflows: whether repositories have GitHub Actions workflows
//   logs:    { <job id>: <log text> }
//   merge:   what the next `pr merge` calls answer, in order: ok | conflict | base_modified | refuse
//   down:    how many next calls fail as if GitHub were unreachable
// It writes the file only when something changes, so a test can change it while the fake only reads.
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.env.FAKE_GH_STATE;
const s = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
let dirty = false;
const save = () => dirty && writeFileSync(file, JSON.stringify(s, null, 2));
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

if (s.down > 0) {
  s.down--;
  dirty = true;
  fail('error connecting to api.github.com');
}
const [a, b] = args;
const prs = s.prs ?? [];
const find = (repo, head) => {
  const mine = prs.filter((p) => p.repo === repo && (p.head === head || String(p.number) === head));
  return mine.find((p) => p.state === 'OPEN') ?? mine.at(-1);
};

if (a === 'pr' && b === 'view') {
  const pr = find(opt('-R'), args[2]);
  if (!pr) fail(`no pull requests found for branch "${args[2]}"`);
  out(JSON.stringify({ number: pr.number, url: pr.url, state: pr.state, mergeable: pr.mergeable, baseRefName: pr.base, statusCheckRollup: s.checks ?? [] }));
}
if (a === 'pr' && b === 'create') {
  const repo = opt('-R');
  const number = prs.length + 1;
  const pr = { number, repo, head: opt('--head'), base: opt('--base'), title: opt('--title'), body: opt('--body'), state: 'OPEN', mergeable: 'MERGEABLE', url: `https://github.com/${repo}/pull/${number}` };
  s.prs = [...prs, pr];
  dirty = true;
  out(`${pr.url}\n`);
}
if (a === 'pr' && b === 'edit') {
  const pr = find(opt('-R'), args[2]);
  if (!pr) fail('no such pull request');
  pr.title = opt('--title');
  pr.body = opt('--body');
  pr.edits = (pr.edits ?? 0) + 1;
  dirty = true;
  out('');
}
if (a === 'pr' && b === 'merge') {
  const pr = find(opt('-R'), args[2]);
  if (!pr) fail('no such pull request');
  const next = (s.merge ?? []).shift() ?? 'ok';
  dirty = true;
  if (next === 'base_modified') fail('GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)');
  if (next === 'conflict') {
    pr.mergeable = 'CONFLICTING';
    fail('Pull request is not mergeable: the merge commit cannot be cleanly created.');
  }
  if (next === 'refuse') fail('GraphQL: Required status check "build" is expected. (mergePullRequest)');
  pr.state = 'MERGED';
  pr.method = args.find((x) => ['--squash', '--merge', '--rebase'].includes(x));
  pr.deleted = args.includes('--delete-branch');
  out('');
}
if (a === 'api') {
  const path = args.find((x, i) => i > 0 && !x.startsWith('-') && args[i - 1] !== '--jq');
  const job = /^repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)\/logs$/.exec(path ?? '');
  if (job) (s.logs?.[job[1]] !== undefined ? out(s.logs[job[1]]) : fail('HTTP 404: Not Found'));
  if (/\/contents\/\.github\/workflows$/.test(path ?? '')) (s.workflows ? out('[{"name":"ci.yml"}]') : fail('HTTP 404: Not Found'));
  if ((path ?? '').startsWith('user/repos')) out((s.repos ?? []).map((r) => `${r.name} ${r.base}`).join('\n') + '\n');
}
if (a === 'repo' && b === 'view') {
  const r = (s.repos ?? []).find((x) => x.name === args[2]);
  r ? out(`${r.base}\n`) : fail(`GraphQL: Could not resolve to a Repository with the name '${args[2]}'.`);
}
fail(`fake gh does not know: ${args.join(' ')}`);
