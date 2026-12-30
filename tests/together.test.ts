// REPO-7..REPO-10, ENG-25, ENG-26, UI-27: one item that changes several repositories. GitHub is the
// fake gh over a JSON file and local bare repositories; a script stands for the agent's commits.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { ASK_STAGE } from '../src/config/v3.ts';
import { pullRequestIn } from '../src/engine/explain.ts';
import { runOp } from '../src/engine/ops.ts';
import { GhCli } from '../src/github.ts';
import { checkoutNames, repoNames } from '../src/repos.ts';
import { FINAL, type Item } from '../src/store.ts';
import { boot, gitRepo, tmpHome, until, wf, type Booted } from './helpers.ts';

const check = (conclusion: string, job: number) => [{ __typename: 'CheckRun', workflowName: 'CI', name: 'test', status: 'COMPLETED', conclusion, detailsUrl: `https://github.com/me/x/actions/runs/1/job/${job}` }];
const PASS = check('SUCCESS', 11);
const RED = check('FAILURE', 12);
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

interface Home {
  home: string;
  boot(): Promise<Booted>;
  state(): Record<string, any>;
  set(patch: Record<string, unknown>): void;
  /** the repositories the "agent" commits in from now on, and leaves changed files in */
  change(commit: string[], dirty?: string[]): void;
}

/** A flow whose `code` step commits where change() says, and a fake GitHub with me/api, me/shop and me/web. */
function several(o: { steps?: string; needs?: string; state?: Record<string, unknown> } = {}): Home {
  const root = mkdtempSync(join(tmpdir(), 'tcb-together-'));
  const home = join(root, 'flow');
  const files: Record<string, string> = {
    'code.sh': `cd "$TCB_WORKSPACE"
for r in $(cat ${root}/commit); do
  [ -d $r ] || continue
  (cd $r && date +%N >> made.txt && git add made.txt && git -c user.name=t -c user.email=t@example.invalid commit -qm "made in $r")
done
for r in $(cat ${root}/dirty); do echo x > $r/forgotten.txt; done
echo pass
`,
    'agents/builder.md': '---\nruns_on: claude\nmodel: opus\nsandbox: false\n---\nBuild {{item.title}}. {{feedback}}\n',
    'agents/coordinator.md': '---\nruns_on: claude\nmodel: opus\nsandbox: false\n---\nYou help the owner with this task.\n',
    'settings.yaml': 'sources:\n  build now:\n    title: Build now\n    description: Build it.\ncoordinator: coordinator\n',
    'workflow.yaml': `version: 3
name: t
autonomy:
  ask:
    ask_me_before: [merge]
  free:
    default: true
    ask_me_before: []
flows:
  ship:
    starts_from: [build now]
${o.needs ?? ''}    steps:
      - name: build
        agent: builder
      - name: code
        script: sh ${home}/code.sh
${o.steps ?? ''}      - name: open pull request
        github: open_pull_request
      - name: checks
        github: wait_for_checks
      - name: merge
        github: merge
    on_fail: build
`,
  };
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(home, p)), { recursive: true });
    writeFileSync(join(home, p), c);
  }
  const remotes = join(root, 'remotes');
  mkdirSync(join(remotes, 'me'), { recursive: true });
  for (const name of ['me/shop', 'me/web', 'me/api']) execFileSync('git', ['clone', '-q', '--bare', gitRepo(join(root, 'src', name)), join(remotes, `${name}.git`)]);
  const file = join(root, 'gh.json');
  writeFileSync(file, JSON.stringify({ remotes, repos: ['shop', 'web', 'api'].map((n) => ({ name: `me/${n}`, base: 'main' })), checks: PASS, workflows: true, logs: { 12: '##[error]expected 2, got 3' }, ...o.state }));
  const h: Home = {
    home,
    boot() {
      process.env.FAKE_GH_STATE = file;
      return boot(home, { engine: { github: new GhCli([process.execPath, resolve('tests/fake-gh.mjs')]), githubUrl: `file://${remotes}` } });
    },
    state: () => JSON.parse(readFileSync(file, 'utf8')),
    set: (patch) => writeFileSync(file, JSON.stringify({ ...h.state(), ...patch })),
    change(commit, dirty = []) {
      writeFileSync(join(root, 'commit'), commit.join(' '));
      writeFileSync(join(root, 'dirty'), dirty.join(' '));
    },
  };
  h.change(['shop', 'web']);
  return h;
}

const REPORT = { summary: 'Done.', title: 'feat: totals', body: 'Adds totals.', pull_requests: { web: { title: 'feat: show totals', body: 'Shows the totals.' } } };
const create = (b: Booted, repo: string | string[], autonomy = 'free'): Item =>
  b.e.create({ title: 'Add totals', source: 'build now', repo, autonomy, fields: { mock: { build: { outputs: { report: REPORT } } } } });
const settled = (b: Booted, id: number) =>
  until(
    () => {
      const it = b.e.mustItem(id);
      const asked = it.stage === ASK_STAGE && b.store.openDecisions(id).some((d) => d.ref === 'your call');
      return FINAL.includes(it.status) || it.status === 'blocked' || asked ? it : null;
    },
    40_000,
    'the item to settle',
  );
/** Back at the agent after a "no", with the reason. */
const sentBack = (b: Booted, id: number) => until(() => (b.store.visits(id, 'build') === 2 ? b.e.mustItem(id) : null), 40_000, 'back to build');
const asked = (b: Booted, id: number, ref: string) => until(() => b.store.openDecisions(id).find((d) => d.ref === ref), 40_000, `asks: ${ref}`);
const stuck = (b: Booted, id: number) => (b.e.mustItem(id).carried.stuck as { why: string }).why;
const prOf = (h: Home, repo: string) => h.state().prs.filter((p: { repo: string }) => p.repo === repo).at(-1);
const shown = (b: Booted, it: Item) => b.hub.describe(it).repos?.map((r) => [r.name, r.state]);

test('repos: a task names several repositories, the main one first', async () => {
  assert.deepEqual(repoNames('shop, github:me/web\nshop'), ['shop', 'github:me/web']);
  assert.deepEqual(repoNames(['shop', ' web ', '']), ['shop', 'web']);
  assert.deepEqual(repoNames('shop'), ['shop']);
  assert.deepEqual(checkoutNames(['github:me/shop', 'github:other/shop.git', '/work/web/', '/x/web2']), ['me-shop', 'other-shop', 'web', 'web2']);
  const h = several({ needs: '    needs:\n      repo: the repository to change\n' });
  const b = await h.boot();
  try {
    const one = create(b, 'shop');
    assert.deepEqual([one.repo, one.repos], ['shop', []]);
    const two = create(b, ['shop', 'web']);
    assert.deepEqual([two.repo, two.repos.map((r) => r.named)], ['shop', ['shop', 'web']]);
    // the form and an agent's interview take several too, and a wrong name asks for all of them again
    const it = b.e.create({ title: 'No repository', source: 'build now' });
    assert.equal(b.e.mustItem(it.id).stage, '@interview');
    assert.match(b.e.interviewPrompt(b.e.mustItem(it.id)), /When the change touches several repositories, name them all/);
    await until(() => b.e.answerInterview(b.e.mustItem(it.id), { repo: 'shop, wbe' }).ok, 10_000, 'the answer is taken');
    const again = await until(() => (b.e.mustItem(it.id).carried.repo_not_found ? b.e.mustItem(it.id) : null), 20_000, 'asked again');
    assert.deepEqual([again.repo, again.repos], [null, []]);
    // the card comes when the form's step has started, a moment after the stage
    const why = await until(() => b.hub.describe(b.e.mustItem(it.id)).attention?.why, 10_000, 'the form says why');
    assert.match(why, /'wbe'.*The item named shop, wbe; give all its repositories again\.$/);
    await until(() => b.e.answerInterview(b.e.mustItem(it.id), { repo: ['shop', 'web'] }).ok, 10_000, 'the list is taken');
    const at = await until(() => (b.e.mustItem(it.id).workspace ? b.e.mustItem(it.id) : null), 20_000, 'the workspace');
    assert.deepEqual(at.repos.map((r) => r.name), ['shop', 'web']);
    assert.equal(at.carried.repos_named, undefined);
  } finally {
    await b.close();
  }
});

test('ops: set_repo gives a task several repositories', async () => {
  const h = several();
  const b = await h.boot();
  try {
    const it = create(b, ['shop', 'nowhere']);
    const blocked = await settled(b, it.id);
    assert.match(blocked.blocked_reason ?? '', /No repository called 'nowhere' .* Give the item all its repositories, with commas between them/);
    await runOp(b.e, it.id, { action: 'set_repo', args: ['shop, web'], reason: 'typo' });
    const at = await until(() => (b.e.mustItem(it.id).workspace ? b.e.mustItem(it.id) : null), 20_000, 'the workspace');
    assert.deepEqual(at.repos.map((r) => r.name), ['shop', 'web']);
  } finally {
    await b.close();
  }
});

test('repos: one workspace holds a checkout of each repository on the same branch', async () => {
  const h = several();
  const b = await h.boot();
  try {
    const it = create(b, ['shop', 'github:me/web'], 'ask');
    const d = await asked(b, it.id, 'merge');
    const at = b.e.mustItem(it.id);
    const ws = at.workspace as string;
    assert.deepEqual(at.repos.map((r) => [r.name, r.workspace, r.base_branch]), [['shop', join(ws, 'shop'), 'main'], ['web', join(ws, 'web'), 'main']]);
    for (const n of ['shop', 'web']) assert.equal(git(join(ws, n), 'branch', '--show-current'), at.branch);
    assert.ok(!existsSync(join(ws, '.git')));
    b.e.decide(d.id, 'approve');
    const end = await settled(b, it.id);
    assert.equal(end.status, 'done', end.blocked_reason ?? '');
    assert.equal(end.workspace, null);
    assert.ok(!existsSync(ws));
  } finally {
    await b.close();
  }
});

test('server: the changes and links of an item are kept apart per repository', async () => {
  const h = several();
  const b = await h.boot();
  try {
    const it = create(b, ['shop', 'web'], 'ask');
    const d = await asked(b, it.id, 'merge');
    const made = (x: Item) => b.e.diffsOf(x, false, true).map((r) => [r.name, /made\.txt/.test(r.diff)]);
    assert.deepEqual(made(b.e.mustItem(it.id)), [['shop', true], ['web', true]]);
    const seen = b.hub.describe(b.e.mustItem(it.id));
    assert.deepEqual(seen.links.map((l) => l.label), ['shop #1', 'web #2']);
    assert.deepEqual(seen.repos?.map((r) => [r.name, r.pull_request, r.state]), [['shop', 'https://github.com/me/shop/pull/1', 'open'], ['web', 'https://github.com/me/web/pull/2', 'open']]);
    const checks = b.store.stepRuns(it.id).find((r) => r.stage === 'checks');
    assert.ok(checks && !('last' in checks.outputs), 'no empty note is left once the checks passed');
    b.e.decide(d.id, 'approve');
    const end = await settled(b, it.id);
    assert.deepEqual(made(end), [['shop', true], ['web', true]], 'also once the checkouts are gone');
    assert.deepEqual(b.hub.changesOf(end, false, true).repos.map((r) => [r.name, r.pull_request]), [['shop', 'https://github.com/me/shop/pull/1'], ['web', 'https://github.com/me/web/pull/2']]);
    // an item with one repository has no list of them
    const one = b.hub.describe(create(b, 'shop'));
    assert.ok(!('repos' in one));
  } finally {
    await b.close();
  }
});

test('server: the changes of an item name their repository and its pull request', async () => {
  const h = several();
  h.change(['.']);
  const b = await h.boot();
  try {
    const it = create(b, 'shop', 'ask');
    await asked(b, it.id, 'merge');
    const read = async () => {
      const r = await fetch(`http://127.0.0.1:${b.srv.port}/api/items/${it.id}/diff`, { headers: { authorization: `Bearer ${b.srv.token}` } });
      return (await r.json()) as { diff: string; repos: { name: string; diff: string; pull_request: string | null }[] };
    };
    const got = await read();
    assert.match(got.diff, /^diff --git a\/made\.txt/, 'tcb diff prints no name for one repository');
    assert.deepEqual(got.repos, [{ name: 'shop', diff: got.diff, pull_request: 'https://github.com/me/shop/pull/1' }]);
    // before anything is done there is a name and no pull request yet
    assert.deepEqual(b.hub.changesOf({ ...b.e.mustItem(it.id), id: 999 }, false, true).repos.map((r) => [r.name, r.pull_request]), [['shop', null]]);
  } finally {
    await b.close();
  }
  // a pull request a flow's own script opened is found among the links, never one of another repository
  const links = ['https://github.com/me/web/pull/9', 'https://gitlab.com/me/tools/shop/-/merge_requests/4', 'https://github.com/me/shop/pull/3'].map((url) => ({ url }));
  assert.equal(pullRequestIn(links, 'shop'), links[1].url);
  assert.equal(pullRequestIn(links, 'Web'), links[0].url);
  assert.equal(pullRequestIn(links, 'api'), null);
});

test('repos: two names for one repository are one repository', async () => {
  const h = several();
  const b = await h.boot();
  try {
    const it = create(b, ['shop', 'github:me/shop']);
    const at = await until(() => (b.e.mustItem(it.id).workspace ? b.e.mustItem(it.id) : null), 20_000, 'the workspace');
    assert.deepEqual(at.repos, []);
    assert.ok(existsSync(join(at.workspace as string, 'README.md')));
  } finally {
    await b.close();
  }
});

test('repos: each repository runs its own setup, and one that failed runs again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tcb-setup-'));
  const [shop, web] = ['shop', 'web'].map((n) => gitRepo(join(root, n)));
  const home = tmpHome(
    wf(`repos:
  shop: { path: "${shop}", setup: [sh, -c, "echo x >> ready-shop"] }
  web: { path: "${web}", setup: [sh, -c, "test -e ${root}/ok && touch ready-web"] }
actors:
  agent: { adapter: mock }
  run: { run: [sh, -c, "sleep 30"] }
stages: [{ id: a, steps: [{ id: x, actor: run }] }]
`).replace('workspace: none', 'workspace: worktree'),
  );
  const b = await boot(home);
  try {
    const it = b.e.create({ title: 'deps', repo: 'shop, web' });
    const blocked = await until(() => (b.e.mustItem(it.id).status === 'blocked' ? b.e.mustItem(it.id) : null), 20_000, 'blocked');
    assert.match(blocked.blocked_reason ?? '', /^setup `.*` in web failed \(exit 1\)/);
    writeFileSync(join(root, 'ok'), '');
    await runOp(b.e, it.id, { action: 'resume', args: [], reason: 'fixed' });
    await until(() => b.store.activeStepRuns(it.id).some((r) => r.step === 'x'), 20_000, 'first step');
    const ws = b.e.mustItem(it.id).workspace as string;
    assert.ok(existsSync(join(ws, 'web', 'ready-web')));
    assert.equal(readFileSync(join(ws, 'shop', 'ready-shop'), 'utf8'), 'x\n', 'a setup that passed does not run again');
  } finally {
    await b.close();
  }
});

test('v3: each changed repository gets its own pull request, linked to the others, merged in order', async () => {
  const h = several();
  const b = await h.boot();
  try {
    // web is listed first, so it merges first
    const it = create(b, ['web', 'shop'], 'ask');
    const d = await asked(b, it.id, 'merge');
    assert.match(d.prompt ?? '', /^Towercab is about to merge the pull requests of web and shop, in this order\./);
    const [web, shop] = [prOf(h, 'me/web'), prOf(h, 'me/shop')];
    assert.equal(h.state().prs.length, 2);
    assert.deepEqual([web.title, shop.title], ['feat: show totals', 'feat: totals']);
    assert.ok(web.body.startsWith('Shows the totals.') && shop.body.startsWith('Adds totals.'));
    for (const pr of [web, shop]) assert.ok(pr.body.includes(`1. ${web.url}`) && pr.body.includes(`2. ${shop.url}`), pr.body);
    assert.deepEqual([web.state, shop.state], ['OPEN', 'OPEN']);
    b.e.decide(d.id, 'approve');
    const end = await settled(b, it.id);
    assert.equal(end.status, 'done', end.blocked_reason ?? '');
    assert.deepEqual(h.state().mergeOrder, ['me/web', 'me/shop']);
    assert.deepEqual(shown(b, end), [['web', 'merged'], ['shop', 'merged']]);
  } finally {
    await b.close();
  }
});

test('v3: an unchanged repository gets no pull request, and files without a commit go back first', async () => {
  const h = several();
  h.change(['shop'], ['web']);
  const b = await h.boot();
  try {
    const it = create(b, ['shop', 'web', 'api']);
    const back = await sentBack(b, it.id);
    h.change([]);
    assert.match(back.carried.feedback as string, /Files changed in web without a commit/);
    assert.equal(h.state().prs, undefined, 'nothing was pushed or opened');
    git(join(back.workspace as string, 'web'), 'clean', '-fdq');
    const end = await settled(b, it.id);
    assert.equal(end.status, 'done', end.blocked_reason ?? '');
    assert.deepEqual(h.state().prs.map((p: { repo: string }) => p.repo), ['me/shop']);
    assert.ok(!prOf(h, 'me/shop').body.includes('several repositories'), 'a single pull request lists no others');
    assert.deepEqual(shown(b, end), [['shop', 'merged'], ['web', 'unchanged'], ['api', 'unchanged']]);
  } finally {
    await b.close();
  }
});

test('v3: an artifact without a commit is not a forgotten file', async () => {
  const h = several({ steps: '        artifacts: [forgotten.txt]\n' });
  h.change(['shop'], ['web']);
  const b = await h.boot();
  try {
    const end = await settled(b, create(b, ['shop', 'web']).id);
    assert.equal(end.status, 'done', end.blocked_reason ?? '');
    assert.equal(b.store.visits(end.id, 'build'), 1);
    assert.deepEqual(b.store.artifacts(end.id).map((a) => [a.repo, a.path, a.state]), [['web', 'forgotten.txt', 'kept']]);
  } finally {
    await b.close();
  }
});

test('v3: nothing merges until every pull request is green and GitHub would take it', async () => {
  const h = several({ state: { checksFor: { 'me/web': RED } } });
  const b = await h.boot();
  try {
    const it = create(b, ['shop', 'web']);
    const back = await sentBack(b, it.id);
    // green from now on, but web misses an approval on GitHub: shop, which could merge, does not either
    h.set({ checksFor: {}, mergeState: { 'me/web': 'BLOCKED' } });
    assert.match(back.carried.feedback as string, /These checks failed on https:\/\/github\.com\/me\/web\/pull\/\d+: CI \/ test\. What GitHub knows about them \(log tails, findings\) is in web\/\.tcb\/ci-failure\.txt/);
    await settled(b, it.id);
    assert.match(stuck(b, it.id), /me\/web\/pull\/\d+ be merged yet: a review or a check it requires is missing.* Nothing is merged\./);
    assert.equal(h.state().mergeOrder, undefined);
    h.set({ mergeState: {} });
    b.e.decide((await asked(b, it.id, 'your call')).id, 'try_again');
    await until(() => b.e.mustItem(it.id).status === 'done', 40_000, 'done');
    assert.deepEqual(h.state().mergeOrder, ['me/shop', 'me/web']);
  } finally {
    await b.close();
  }
});

test('v3: a merge that fails halfway stops, says what is merged, and carries on from there', async () => {
  const h = several({ state: { mergeFor: { 'me/web': ['refuse', 'refuse', 'refuse', 'refuse'] } } });
  h.change(['shop', 'web', 'api']);
  const b = await h.boot();
  try {
    const it = create(b, ['shop', 'web', 'api']);
    const at = await settled(b, it.id);
    assert.equal(at.stage, ASK_STAGE);
    assert.match(stuck(b, it.id), /GitHub refused the merge of \S+me\/web\/pull\/\d+[^]* Merged: shop \(\S+me\/shop\/pull\/\d+\)\. Not merged: web \(\S+me\/web\/pull\/\d+\) and api \(\S+me\/api\/pull\/\d+\)\./);
    assert.deepEqual(h.state().mergeOrder, ['me/shop']);
    assert.deepEqual(shown(b, at), [['shop', 'merged'], ['web', 'open'], ['api', 'open']]);
    b.e.decide((await asked(b, it.id, 'your call')).id, 'try_again');
    await until(() => b.e.mustItem(it.id).status === 'done', 40_000, 'done');
    assert.deepEqual(h.state().mergeOrder, ['me/shop', 'me/web', 'me/api']);
  } finally {
    await b.close();
  }
});

test('v3: a conflict halfway through the merge goes back, and the merged repository stays merged', async () => {
  const h = several({ state: { mergeFor: { 'me/web': ['conflict'] } } });
  const b = await h.boot();
  try {
    const it = create(b, ['shop', 'web']);
    const back = await sentBack(b, it.id);
    h.change(['web']);
    const { prs } = h.state();
    for (const p of prs) p.mergeable = 'MERGEABLE';
    h.set({ prs });
    assert.match(back.carried.feedback as string, /me\/web\/pull\/\d+ conflicts with main\. In the folder web, rebase this branch onto origin\/main.* Merged: shop \(\S+\)\. Not merged: web \(\S+\)\./);
    const end = await settled(b, it.id);
    assert.equal(end.status, 'done', end.blocked_reason ?? '');
    assert.deepEqual(h.state().mergeOrder, ['me/shop', 'me/web']);
    assert.equal(h.state().prs.length, 2, 'no second pull request for what is merged');
  } finally {
    await b.close();
  }
});

test('v3: an item that runs after one with several repositories starts once all of it is merged', async () => {
  const h = several();
  const b = await h.boot();
  try {
    const first = create(b, ['shop', 'web'], 'ask');
    const next = b.e.create({ title: 'Use the totals', source: 'build now', repo: ['web', 'api'], after: [`WI-${first.id}`], fields: { mock: { build: { outputs: { report: REPORT } } } } });
    const d = await asked(b, first.id, 'merge');
    const waiting = b.e.mustItem(next.id);
    assert.deepEqual([waiting.waits, waiting.workspace, waiting.repos.map((r) => r.named)], [1, null, ['web', 'api']]);
    b.e.decide(d.id, 'approve');
    const at = await until(() => (b.e.mustItem(next.id).workspace ? b.e.mustItem(next.id) : null), 40_000, 'the next one starts');
    assert.equal(b.e.mustItem(first.id).status, 'done');
    assert.deepEqual(at.repos.map((r) => r.name), ['web', 'api']);
  } finally {
    await b.close();
  }
});

test('v3: a merged repository rebased onto its base still counts as merged', async () => {
  const h = several({ state: { mergeFor: { 'me/web': ['conflict', 'refuse', 'refuse', 'refuse', 'refuse'] } } });
  const b = await h.boot();
  try {
    const it = create(b, ['shop', 'web']);
    const back = await sentBack(b, it.id);
    h.change(['web']);
    // what a rebase leaves once the base has the squashed change: no commits of its own, another head
    git(join(back.workspace as string, 'shop'), 'reset', '-q', '--hard', 'origin/main');
    const { prs } = h.state();
    for (const p of prs) p.mergeable = 'MERGEABLE';
    h.set({ prs });
    const at = await settled(b, it.id);
    assert.match(stuck(b, it.id), /Merged: shop \(\S+me\/shop\/pull\/\d+\)\. Not merged: web \(/);
    assert.deepEqual(shown(b, at), [['shop', 'merged'], ['web', 'open']]);
    b.e.decide((await asked(b, it.id, 'your call')).id, 'try_again');
    const end = await until(() => (b.e.mustItem(it.id).status === 'done' ? b.e.mustItem(it.id) : null), 40_000, 'done');
    assert.deepEqual(h.state().mergeOrder, ['me/shop', 'me/web']);
    assert.deepEqual(shown(b, end), [['shop', 'merged'], ['web', 'merged']]);
    assert.equal(b.store.events(it.id).filter((e) => e.type === 'pull_request' && (e.data as { repo: string }).repo === 'shop').length, 1);
  } finally {
    await b.close();
  }
});

test('v3: skipped checks in several repositories merge only after the person approves', async () => {
  const h = several({ state: { checksFor: { 'me/web': RED } } });
  const f = join(h.home, 'workflow.yaml');
  writeFileSync(f, readFileSync(f, 'utf8').replace('    on_fail: build\n', ''));
  const b = await h.boot();
  try {
    const it = create(b, ['shop', 'web']);
    b.e.decide((await asked(b, it.id, 'your call')).id, 'skip');
    const d = await asked(b, it.id, 'merge');
    assert.match(d.prompt ?? '', /^You skipped the checks for web \w{7}, so Towercab is about to merge the pull requests without passing checks\./);
    assert.equal(h.state().mergeOrder, undefined);
    b.e.decide(d.id, 'approve');
    await until(() => b.e.mustItem(it.id).status === 'done', 40_000, 'done');
    assert.deepEqual(h.state().mergeOrder, ['me/shop', 'me/web']);
  } finally {
    await b.close();
  }
});

test('v3: a script step runs once per repository', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'tcb-each-')), 'log');
  const h = several({
    steps: `      - name: lint
        script: |
          echo "$TCB_REPO_NAME $TCB_REPO_CHANGED $(basename "$PWD") $(git branch --show-current)" >> ${log}
          if [ "$TCB_REPO_NAME" = web ] && [ ! -e ${log}.ok ]; then echo "fail: too long"; else echo pass; fi
        each_repository: true
      - name: wait
        script: |
          echo "$TCB_REPO_NAME" >> ${log}.wait
          if [ "$(grep -c "^$TCB_REPO_NAME$" ${log}.wait)" -ge 2 ]; then echo pass; else echo not yet; fi
        repeat_every: 10s
        each_repository: true
`,
  });
  h.change(['shop']);
  const b = await h.boot();
  try {
    const it = create(b, ['shop', 'web']);
    const back = await sentBack(b, it.id);
    writeFileSync(`${log}.ok`, '');
    assert.equal(back.carried.feedback, 'The step "lint" sent this back: web: too long');
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').slice(0, 2), [`shop true shop ${back.branch}`, `web false web ${back.branch}`]);
    const end = await settled(b, it.id);
    assert.equal(end.status, 'done', end.blocked_reason ?? '');
    assert.deepEqual(readFileSync(`${log}.wait`, 'utf8').trim().split('\n'), ['shop', 'shop', 'web', 'web'], 'each is waited for in turn');
    // with one repository it runs once, as any script
    writeFileSync(log, '');
    const one = create(b, 'shop');
    await until(() => readFileSync(log, 'utf8').trim(), 40_000, 'the script ran');
    assert.match(readFileSync(log, 'utf8'), /^ {2}WI-\d+ /);
    assert.deepEqual(b.e.mustItem(one.id).repos, []);
  } finally {
    await b.close();
  }
});
