// ENG-53, ENG-54: parallel work is combined before an agent looks at it. GitHub is the fake one over a
// JSON file and local bare repositories; a script stands for the agent's commits.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { ASK_STAGE } from '../src/config/v3.ts';
import { combine } from '../src/engine/base.ts';
import { GhCli } from '../src/github.ts';
import { FINAL, type Item } from '../src/store.ts';
import { boot, gitRepo, until, type Booted } from './helpers.ts';

const PASS = [{ __typename: 'CheckRun', workflowName: 'CI', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/me/x/actions/runs/1/job/11' }];
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
const git = (cwd: string, ...a: string[]) => execFileSync('git', [...ID, ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const LINES = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
/** list.txt with one line changed */
const list = (line: number, text: string) => `${LINES.map((l, i) => (i === line - 1 ? text : l)).join('\n')}\n`;

interface Home {
  home: string;
  boot(): Promise<Booted>;
  state(): Record<string, any>;
  /** a commit on a branch of a repository on GitHub, as someone else's merge or push would make */
  push(repo: string, file: string, text: string, branch?: string): string;
  /** its bare repository there; a finished item has no workspace any more */
  remote(repo: string): string;
}

/** The "agent" changes line 1 of list.txt in each repository, and resolves a conflict when `resolves`. */
function shared(o: { max_tries?: number; resolves?: boolean; state?: Record<string, unknown> } = {}): Home {
  const root = mkdtempSync(join(tmpdir(), 'tcb-base-'));
  const home = join(root, 'flow');
  const files: Record<string, string> = {
    'code.sh': `cd "$TCB_WORKSPACE"
export GIT_AUTHOR_NAME=b GIT_AUTHOR_EMAIL=b@example.invalid GIT_COMMITTER_NAME=b GIT_COMMITTER_EMAIL=b@example.invalid GIT_EDITOR=true
work() {
  if ! grep -q mine list.txt; then sed -i '1s/.*/mine/' list.txt; git commit -qam mine; fi
  ${o.resolves === false ? 'return' : 'git merge-base --is-ancestor origin/main HEAD && return'}
  git rebase -q origin/main && return
  sed -i -e '/^<<<<<<</d' -e '/^=======/d' -e '/^>>>>>>>/d' list.txt; git add list.txt; git rebase --continue
}
if [ -e .git ]; then work; else for d in */; do (cd $d; work); done; fi
echo pass
`,
    'agents/builder.md': '---\nruns_on: claude\nmodel: opus\nsandbox: false\n---\nBuild {{item.title}}. {{feedback}}\n',
    'agents/reviewer.md': '---\nruns_on: claude\nmodel: opus\nread_only: true\nsandbox: false\n---\nReview {{item.title}}.\n',
    'settings.yaml': 'sources:\n  build now:\n    title: Build now\n    description: Build it.\n',
    'workflow.yaml': `version: 3
name: t
autonomy:
  careful:
    ask_me_before: [open pull request, merge]
  ask:
    ask_me_before: [merge]
  free:
    default: true
    ask_me_before: []
flows:
  ship:
    starts_from: [build now]
    steps:
      - name: build
        agent: builder
      - name: code
        script: sh ${home}/code.sh
      - name: review
        agent: reviewer
      - name: open pull request
        github: open_pull_request
      - name: checks
        github: wait_for_checks
      - name: merge
        github: merge
    on_fail: build
    max_tries: ${o.max_tries ?? 6}
`,
  };
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(home, p)), { recursive: true });
    writeFileSync(join(home, p), c);
  }
  const remotes = join(root, 'remotes');
  mkdirSync(join(remotes, 'me'), { recursive: true });
  for (const name of ['me/shop', 'me/web']) {
    const src = gitRepo(join(root, 'src', name));
    writeFileSync(join(src, 'list.txt'), `${LINES.join('\n')}\n`);
    git(src, 'add', '.');
    git(src, 'commit', '-q', '-m', 'list');
    execFileSync('git', ['clone', '-q', '--bare', src, join(remotes, `${name}.git`)]);
  }
  const file = join(root, 'github.json');
  writeFileSync(file, JSON.stringify({ remotes, repos: ['shop', 'web'].map((n) => ({ name: `me/${n}`, base: 'main' })), checks: PASS, workflows: true, ...o.state }));
  let n = 0;
  return {
    home,
    boot() {
      process.env.FAKE_GH_STATE = file;
      return boot(home, { engine: { github: new GhCli([process.execPath, resolve('tests/fake-gh.mjs')]), githubUrl: `file://${remotes}` } });
    },
    state: () => JSON.parse(readFileSync(file, 'utf8')),
    push(repo, path, text, branch = 'main') {
      const w = join(root, `other-${++n}`);
      execFileSync('git', ['clone', '-q', '--branch', branch, join(remotes, `me/${repo}.git`), w]);
      writeFileSync(join(w, path), text);
      git(w, 'add', '.');
      git(w, 'commit', '-q', '-m', `other ${n}`);
      git(w, 'push', '-q', 'origin', `HEAD:${branch}`);
      return git(w, 'rev-parse', 'HEAD');
    },
    remote: (repo) => join(remotes, `me/${repo}.git`),
  };
}

const BUILT = { report: { summary: 'Done.', title: 'feat: mine', body: 'Changes it.' } };
const REVIEWED = { report: { summary: 'Read it.' }, verdict: { verdict: 'pass', notes: '' } };
/** an agent that works long enough for the base to move meanwhile */
const slow = (outputs: Record<string, unknown>) => [{ sleep: 1_500_000 }, { submit: outputs }];
const create = (b: Booted, o: { level?: string; repo?: string | string[]; mock?: Record<string, unknown> } = {}): Item =>
  b.e.create({ title: 'Mine', source: 'build now', repo: o.repo ?? 'shop', autonomy: o.level ?? 'free', fields: { mock: { build: { outputs: BUILT }, review: { outputs: REVIEWED }, ...o.mock } } });
const asked = (b: Booted, id: number, ref: string, n = 1) =>
  until(() => (b.store.decisions(id).filter((d) => d.ref === ref).length === n ? b.store.openDecisions(id).find((d) => d.ref === ref) : null), 40_000, `asks: ${ref} (${n})`);
const working = (b: Booted, id: number, stage: string, visit = 1) =>
  until(() => b.store.stepRuns(id).find((r) => r.stage === stage && r.visit === visit && r.status === 'running' && r.agent_session), 40_000, `${stage} ${visit}`);
const settled = (b: Booted, id: number) =>
  until(
    () => {
      const it = b.e.mustItem(id);
      return FINAL.includes(it.status) || it.status === 'blocked' || (it.stage === ASK_STAGE && b.store.openDecisions(id).length) ? it : null;
    },
    40_000,
    'the item to settle',
  );
const visits = (b: Booted, id: number, ...stages: string[]) => stages.map((s) => b.store.visits(id, s));
const says = (b: Booted, it: Item): string => JSON.stringify(b.hub.describe(b.e.mustItem(it.id)));
const mergedHead = (h: Home, repo = 'me/shop') => h.state().prs.find((p: { repo: string }) => p.repo === repo).mergedHead as string;

test('base: work is combined with a moved base before the review', async () => {
  const h = shared();
  const b = await h.boot();
  try {
    const it = create(b, { mock: { build: slow(BUILT) } });
    await working(b, it.id, 'build');
    const main = h.push('shop', 'other.txt', 'theirs\n');
    const end = await settled(b, it.id);
    assert.equal(end.status, 'done', JSON.stringify(end.carried.stuck));
    const review = b.store.stepRuns(it.id).find((r) => r.stage === 'review');
    const at = (review?.outputs.commit as Record<string, string>)[''];
    assert.equal(git(h.remote('shop'), 'rev-parse', `${at}^`), main, 'the reviewer saw the work on top of the new base');
    assert.equal(mergedHead(h), at);
    assert.deepEqual(visits(b, it.id, 'build', 'review', 'checks'), [1, 1, 1]);
    assert.ok(says(b, it).includes('main moved, so Towercab updated the branch with it"'), says(b, it));
    const { steps, carried } = b.hub.describe(b.e.mustItem(it.id));
    assert.deepEqual(Object.keys(steps?.find((s) => s.step === 'review')?.outputs ?? {}).sort(), ['report', 'verdict']);
    assert.doesNotMatch(JSON.stringify([steps?.filter((s) => s.kind === 'agent'), carried]), /[0-9a-f]{40}/, 'no commit hash on the page');
  } finally {
    await b.close();
  }
});

test('base: a conflict goes back before a review is spent on it, and is not one of the tries', async () => {
  const h = shared({ max_tries: 1 });
  const b = await h.boot();
  try {
    const it = create(b, { mock: { build: slow(BUILT) } });
    await working(b, it.id, 'build');
    const main = h.push('shop', 'list.txt', list(1, 'theirs'));
    await working(b, it.id, 'build', 2);
    const back = b.e.mustItem(it.id);
    assert.equal(back.carried.feedback, 'The step "review" sent this back: This branch conflicts with main. Rebase this branch onto origin/main (already fetched), resolve the conflicts keeping what both sides meant, and run the checks.');
    assert.equal(git(back.workspace as string, 'rev-parse', 'origin/main'), main);
    assert.equal(git(back.workspace as string, 'status', '--porcelain'), '', 'nothing is left of the attempt');
    assert.ok(b.store.stepRuns(it.id).filter((r) => r.stage === 'review').every((r) => !r.agent_session), 'no reviewer started');
    const end = await settled(b, it.id);
    assert.equal(end.status, 'done', JSON.stringify(end.carried.stuck));
    assert.match(git(h.remote('shop'), 'show', `${mergedHead(h)}:list.txt`), /^theirs\nmine\n/);
    assert.ok(says(b, it).includes('main moved and conflicts with this work, so it goes back to build'), says(b, it));
    assert.doesNotMatch(says(b, it), /sent it back to|ended with conflict/, 'no reviewer said it');
  } finally {
    await b.close();
  }
});

test('base: a conflict that nobody resolves uses up the tries', async () => {
  const h = shared({ max_tries: 1, resolves: false });
  const b = await h.boot();
  try {
    const it = create(b, { mock: { build: slow(BUILT) } });
    await working(b, it.id, 'build');
    h.push('shop', 'list.txt', list(1, 'theirs'));
    const end = await settled(b, it.id);
    assert.equal(end.stage, ASK_STAGE);
    assert.match((end.carried.stuck as { why: string }).why, /not counting the runs after a conflict or a moved base, the most this flow allows/);
    assert.deepEqual(visits(b, it.id, 'build', 'review'), [2, 2]);
  } finally {
    await b.close();
  }
});

test('base: a clean combination after the review runs only the checks again, and the approval holds', async () => {
  const h = shared({ max_tries: 1 });
  const b = await h.boot();
  try {
    const it = create(b, { level: 'ask' });
    const d = await asked(b, it.id, 'merge');
    const main = h.push('shop', 'other.txt', 'theirs\n');
    b.e.decide(d.id, 'approve');
    const end = await settled(b, it.id);
    assert.equal(end.status, 'done', JSON.stringify(end.carried.stuck));
    assert.equal(git(h.remote('shop'), 'rev-parse', `${mergedHead(h)}^`), main);
    assert.deepEqual(visits(b, it.id, 'build', 'review', 'open pull request', 'checks', 'merge'), [1, 1, 1, 2, 2]);
    assert.equal(b.store.decisions(it.id).filter((x) => x.kind === 'approval').length, 1);
    assert.ok(says(b, it).includes('main moved, so Towercab updated the branch with it and runs the checks again'), says(b, it));
  } finally {
    await b.close();
  }
});

test('base: an approval is asked again when the base changed a file of the item', async () => {
  const h = shared();
  const b = await h.boot();
  try {
    const it = create(b, { level: 'careful' });
    // before the pull request: combined, and asked at once
    const first = await asked(b, it.id, 'open pull request');
    h.push('shop', 'list.txt', list(20, 'theirs'));
    b.e.decide(first.id, 'approve');
    const second = await asked(b, it.id, 'open pull request', 2);
    assert.match(second.prompt ?? '', /^After you approved it, main changed a file this work changes too: list\.txt\. Towercab combined them\. Towercab is about to run the step "open pull request"\./);
    assert.equal(h.state().prs, undefined, 'nothing was pushed');
    b.e.decide(second.id, 'approve');
    // before the merge: combined, checked again, and asked then
    const third = await asked(b, it.id, 'merge');
    h.push('shop', 'list.txt', list(20, 'theirs again'));
    b.e.decide(third.id, 'approve');
    const fourth = await asked(b, it.id, 'merge', 2);
    assert.match(fourth.prompt ?? '', /^After you approved it, main changed a file this work changes too: list\.txt\./);
    assert.deepEqual(visits(b, it.id, 'build', 'review', 'open pull request', 'checks'), [1, 1, 1, 2]);
    assert.equal(h.state().prs[0].state, 'OPEN');
    b.e.decide(fourth.id, 'approve');
    const end = await settled(b, it.id);
    assert.equal(end.status, 'done', JSON.stringify(end.carried.stuck));
    assert.equal(git(h.remote('shop'), 'show', `${mergedHead(h)}:list.txt`), `mine\n${LINES.slice(1, 19).join('\n')}\ntheirs again`);
  } finally {
    await b.close();
  }
});

test('base: after a conflict the reviewer is told what changed since the version it passed', async () => {
  const h = shared();
  const b = await h.boot();
  try {
    const it = create(b, { level: 'careful', mock: { review: slow(REVIEWED) } });
    const prompt = () => {
      const cur = b.e.mustItem(it.id);
      const stage = b.e.stageDef(cur);
      return b.e.agentPrompt(cur, stage, stage.steps[0]);
    };
    await working(b, it.id, 'review');
    assert.doesNotMatch(prompt(), /This round is about a conflict/);
    const d = await asked(b, it.id, 'open pull request');
    const ws = b.e.mustItem(it.id).workspace as string;
    const passed = git(ws, 'rev-parse', 'HEAD');
    h.push('shop', 'list.txt', list(1, 'theirs'));
    b.e.decide(d.id, 'approve');
    await working(b, it.id, 'review', 2);
    const text = prompt();
    assert.match(text, /This round is about a conflict\. The step "review" passed this work before;.*Your verdict decides whether the result goes on\./);
    assert.ok(text.includes(`you passed ${passed.slice(0, 7)}.`), text);
    assert.match(text, /It touches list\.txt\./);
    const tree = /`git diff (\w+) HEAD`/.exec(text)?.[1] as string;
    const changed = git(ws, 'diff', tree, 'HEAD').split('\n').filter((l) => /^[-+]/.test(l) && !/^(---|\+\+\+) /.test(l));
    assert.deepEqual(changed.map((l) => l.slice(0, 8)).filter((l) => l.startsWith('-')).sort(), ['-<<<<<<<', '-=======', '->>>>>>>', ...changed.filter((l) => l === '-mine' || l === '-theirs')].sort(), 'only how the conflict was resolved');
    // the approval was for other code, so it is asked again
    await asked(b, it.id, 'open pull request', 2);
  } finally {
    await b.close();
  }
});

test('base: work sent back to the first step finds the base fetched', async () => {
  const h = shared();
  const b = await h.boot();
  try {
    const it = create(b, { level: 'careful', mock: { build: slow(BUILT) } });
    const d = await asked(b, it.id, 'open pull request');
    const ws = b.e.mustItem(it.id).workspace as string;
    const head = git(ws, 'rev-parse', 'HEAD');
    const main = h.push('shop', 'list.txt', list(1, 'theirs'));
    assert.notEqual(git(ws, 'rev-parse', 'origin/main'), main);
    b.e.decide(d.id, 'send_back', 'Resolve the conflict with main.');
    await working(b, it.id, 'build', 2);
    assert.equal(git(ws, 'rev-parse', 'origin/main'), main, 'fetched before the builder starts');
    assert.equal(git(ws, 'rev-parse', 'HEAD'), head, 'its branch is left to the builder');
    assert.ok(says(b, it).includes('main moved, so Towercab fetched it for build'), says(b, it));
    await asked(b, it.id, 'open pull request', 2);
    assert.match(readFileSync(join(ws, 'list.txt'), 'utf8'), /^theirs\nmine\n/);
  } finally {
    await b.close();
  }
});

test("base: a branch with someone else's commit on GitHub is not combined", async () => {
  const h = shared();
  const b = await h.boot();
  try {
    const it = create(b, { level: 'ask' });
    const d = await asked(b, it.id, 'merge');
    const cur = b.e.mustItem(it.id);
    const head = git(cur.workspace as string, 'rev-parse', 'HEAD');
    const foreign = h.push('shop', 'foreign.txt', 'x\n', cur.branch as string);
    h.push('shop', 'other.txt', 'theirs\n');
    b.e.decide(d.id, 'approve');
    const end = await settled(b, it.id);
    assert.equal(end.stage, ASK_STAGE);
    assert.equal(git(h.remote('shop'), 'rev-parse', cur.branch as string), foreign);
    assert.equal(git(cur.workspace as string, 'rev-parse', 'HEAD'), head);
    assert.ok(says(b, it).includes('main moved, but Towercab left the branch as it was, because someone else changed the branch on GitHub'), says(b, it));
  } finally {
    await b.close();
  }
});

test('base: each repository of an item is combined, and a merged one is left alone', async () => {
  const h = shared({ state: { mergeFor: { 'me/web': ['refuse', 'refuse', 'refuse', 'refuse'] } } });
  const b = await h.boot();
  try {
    const it = create(b, { repo: ['shop', 'web'], mock: { build: slow(BUILT) } });
    await working(b, it.id, 'build');
    const mains = [h.push('shop', 'other.txt', '1\n'), h.push('web', 'other.txt', '1\n')];
    const stuck = await settled(b, it.id);
    assert.equal(stuck.stage, ASK_STAGE);
    const [shop, web] = stuck.repos.map((r) => r.workspace as string);
    assert.deepEqual([git(shop, 'rev-parse', 'HEAD^'), git(web, 'rev-parse', 'HEAD^')], mains);
    const kept = git(shop, 'rev-parse', 'HEAD');
    // shop is merged; the base of both moves again
    h.push('shop', 'other.txt', '2\n');
    const main = h.push('web', 'other.txt', '2\n');
    b.e.decide((await until(() => b.store.openDecisions(it.id)[0], 10_000, 'your call')).id, 'try_again');
    const end = await until(() => (b.e.mustItem(it.id).status === 'done' ? b.e.mustItem(it.id) : null), 40_000, 'done');
    assert.equal(mergedHead(h), kept);
    assert.equal(git(h.remote('web'), 'rev-parse', `${mergedHead(h, 'me/web')}^`), main);
    assert.deepEqual(h.state().mergeOrder, ['me/shop', 'me/web']);
    assert.deepEqual(visits(b, end.id, 'build', 'review'), [1, 1]);
  } finally {
    await b.close();
  }
});

test('base: a combination cut off by a restart is undone and made again', async () => {
  const h = shared();
  const b = await h.boot();
  try {
    const it = create(b, { level: 'ask' });
    const d = await asked(b, it.id, 'merge');
    const cur = b.e.mustItem(it.id);
    const ws = cur.workspace as string;
    const from = git(ws, 'rev-parse', 'HEAD');
    const main = h.push('shop', 'other.txt', 'theirs\n');
    // as a restart between the rebase and the push leaves it
    git(ws, 'fetch', '-q', 'origin', 'main');
    git(ws, 'rebase', '-q', 'origin/main');
    b.store.patchItem(it.id, { carried: { ...cur.carried, base: { now: { '': { from, to: git(ws, 'rev-parse', 'HEAD') } } } } }, Date.now());
    b.e.decide(d.id, 'approve');
    const end = await settled(b, it.id);
    assert.equal(end.status, 'done', JSON.stringify(end.carried.stuck));
    assert.equal(git(h.remote('shop'), 'rev-parse', `${mergedHead(h)}^`), main);
  } finally {
    await b.close();
  }
});

test('base: a combination keeps what the branch merged, runs no hooks, and never touches unfinished work', async () => {
  const dir = gitRepo(join(mkdtempSync(join(tmpdir(), 'tcb-combine-')), 'r'));
  const commit = (file: string, text: string) => {
    writeFileSync(join(dir, file), text);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', file);
    return git(dir, 'rev-parse', 'HEAD');
  };
  const on = (branch: string) => git(dir, 'checkout', '-q', branch);
  commit('a.txt', 'a\n');
  git(dir, 'checkout', '-q', '-b', 'work');
  const mine = commit('a.txt', 'mine\n');
  on('main');
  commit('a.txt', 'theirs\n');
  on('work');
  assert.throws(() => git(dir, 'merge', '-q', 'main'));
  const resolved = commit('a.txt', 'both\n');
  on('main');
  const base = commit('b.txt', 'b\n');
  on('work');
  writeFileSync(join(dir, '.git/hooks/post-merge'), '#!/bin/sh\ntouch hooked\n', { mode: 0o755 });

  const r = await combine(dir, 'work', base, resolved);
  assert.equal(r.did, 'combined');
  assert.equal(git(dir, 'show', 'HEAD:a.txt'), 'both');
  assert.equal(git(dir, 'merge-base', mine, 'HEAD'), mine);
  assert.equal(git(dir, 'status', '--porcelain'), '', 'no hook ran');

  const head = git(dir, 'rev-parse', 'HEAD');
  assert.deepEqual(await combine(dir, 'work', base, head), { did: 'nothing' });
  on('main');
  const next = commit('c.txt', 'c\n');
  on('work');
  writeFileSync(join(dir, 'a.txt'), 'unfinished\n');
  assert.deepEqual(await combine(dir, 'work', next, head), { did: 'left', why: 'the workspace has changes without a commit', todo: 'Commit or undo them.' });
  git(dir, 'checkout', '-q', 'a.txt');
  // a new file of the agent's that the base has too
  writeFileSync(join(dir, 'c.txt'), 'my own\n');
  assert.deepEqual(await combine(dir, 'work', next, head), { did: 'left', why: 'the workspace has a file without a commit that the base has too', todo: 'Commit, rename or remove c.txt.' });
  assert.equal(readFileSync(join(dir, 'c.txt'), 'utf8'), 'my own\n');
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  // anything else git refuses: a plain sentence, and git's own words only for the record
  git(dir, 'clean', '-fdq');
  mkdirSync(join(dir, 'c.txt'));
  writeFileSync(join(dir, 'c.txt/mine.txt'), 'x\n');
  const refused = await combine(dir, 'work', next, head);
  assert.ok(refused.did === 'left' && refused.why === 'git could not combine the two', JSON.stringify(refused));
  assert.match(refused.git ?? '', /^git merge --no-edit: /);
});
