// ENG-56: a pull request merged or closed on GitHub while its item waits. GitHub is the fake one over a JSON
// file and local bare repositories; a script stands for the agent's commits.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { GhCli } from '../src/github.ts';
import type { Item } from '../src/store.ts';
import { boot, gitRepo, until, type Booted } from './helpers.ts';

const PASS = [{ __typename: 'CheckRun', workflowName: 'CI', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/me/x/actions/runs/1/job/11' }];
const OTHER = 'b'.repeat(40);

interface Home {
  boot(o?: { mock?: boolean }): Promise<Booted>;
  state(): Record<string, any>;
  set(patch: Record<string, unknown>): void;
  /** what a person does with a pull request on GitHub; merged at the branch's own commit unless `head` says another */
  person(repo: string, state: 'MERGED' | 'CLOSED' | 'OPEN', head?: string): void;
  /** how often GitHub was asked how pull requests stand */
  asked(): number;
}

/** Its script `day` says "not yet" for ever, like one that waits for a publishing day. */
function flow(ask: string): Home {
  const root = mkdtempSync(join(tmpdir(), 'tcb-merged-'));
  const home = join(root, 'flow');
  const files: Record<string, string> = {
    'code.sh': `cd "$TCB_WORKSPACE"
work() { date +%N >> made.txt; git add made.txt; git -c user.name=t -c user.email=t@example.invalid commit -qm made; }
if [ -e .git ]; then work; else for d in */; do (cd $d; work); done; fi
echo pass
`,
    'agents/builder.md': '---\nruns_on: mock\nsandbox: false\n---\nBuild {{item.title}}. {{feedback}}\n',
    'settings.yaml': 'sources:\n  build now:\n    title: Build now\n    description: Build it.\n',
    'workflow.yaml': `version: 3
name: t
autonomy:
  normal:
    default: true
    ask_me_before: [${ask}]
flows:
  ship:
    starts_from: [build now]
    steps:
      - name: build
        agent: builder
      - name: code
        script: sh ${home}/code.sh
      - name: open pull request
        github: open_pull_request
      - name: checks
        github: wait_for_checks
      - name: day
        script: ${ask.includes('day') ? 'echo waiting until Thursday' : 'echo pass'}
        repeat_every: 1h
        give_up_after: 100d
      - name: merge
        github: merge
      - name: announce
        script: echo pass
    on_fail: build
`,
  };
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(home, p)), { recursive: true });
    writeFileSync(join(home, p), c);
  }
  const remotes = join(root, 'remotes');
  mkdirSync(join(remotes, 'me'), { recursive: true });
  for (const name of ['me/shop', 'me/web']) execFileSync('git', ['clone', '-q', '--bare', gitRepo(join(root, 'src', name)), join(remotes, `${name}.git`)]);
  const file = join(root, 'github.json');
  writeFileSync(file, JSON.stringify({ remotes, repos: ['shop', 'web'].map((n) => ({ name: `me/${n}`, base: 'main' })), checks: PASS, workflows: true }));
  const h: Home = {
    boot(o = {}) {
      process.env.FAKE_GH_STATE = file;
      return boot(home, { mock: o.mock, engine: { github: new GhCli([process.execPath, resolve('tests/fake-gh.mjs')]), githubUrl: `file://${remotes}` } });
    },
    state: () => JSON.parse(readFileSync(file, 'utf8')),
    set: (patch) => writeFileSync(file, JSON.stringify({ ...h.state(), ...patch })),
    person(repo, state, head) {
      const prs = h.state().prs;
      const pr = prs.findLast((p: { repo: string }) => p.repo === `me/${repo}`);
      pr.state = state;
      if (state === 'MERGED') pr.mergedHead = head ?? execFileSync('git', ['--git-dir', join(remotes, `me/${repo}.git`), 'rev-parse', `refs/heads/${pr.head}`], { encoding: 'utf8' }).trim();
      h.set({ prs });
    },
    asked: () => (h.state().asked ?? []).length,
  };
  return h;
}

const REPORT = { summary: 'Done.', title: 'feat: mine', body: 'Changes it.' };
const create = (b: Booted, repo: string | string[] = 'shop'): Item => b.e.create({ title: 'Mine', source: 'build now', repo, fields: { mock: { build: { outputs: { report: REPORT } } } } });
const asks = (b: Booted, id: number, ref: string) => until(() => b.store.openDecisions(id).find((d) => d.kind === 'approval' && d.ref === ref), 40_000, `the approval before ${ref}`);
const ended = (b: Booted, id: number, status = 'done') => until(() => (b.e.mustItem(id).status === status ? b.e.mustItem(id) : null), 40_000, status);
const card = (b: Booted, id: number) => {
  const a = b.hub.describe(b.e.mustItem(id)).attention;
  return { why: a?.why ?? '', choices: a?.choices.map((c) => c.id) ?? [] };
};
const history = (b: Booted, id: number) => (b.hub.describe(b.e.mustItem(id)).activity ?? []).map((a) => a.text);
const onGitHub = (b: Booted, id: number) => history(b, id).filter((t) => t.includes('merged on GitHub'));

async function run(ask: string, fn: (h: Home, b: Booted) => Promise<void>, o: { mock?: boolean } = {}) {
  const h = flow(ask);
  const b = await h.boot(o);
  try {
    await fn(h, b);
  } finally {
    await b.close();
  }
}

test('merged: a merge on GitHub at the pushed commit approves the steps up to the merge, and no later one', () =>
  run('checks, merge, announce', async (h, b) => {
    const it = create(b);
    await asks(b, it.id, 'checks');
    await b.e.merged.take();
    assert.equal(b.store.openDecisions(it.id).length, 1, 'an open pull request approves nothing');
    h.person('shop', 'MERGED');
    await b.e.merged.take();
    const later = await asks(b, it.id, 'announce');
    assert.deepEqual(onGitHub(b, it.id), ['The pull request was merged on GitHub, which counts as your approval']);
    const merge = b.store.stepRuns(it.id).find((r) => r.stage === 'merge');
    assert.equal(merge?.status, 'passed');
    assert.equal(merge?.outputs.merged, h.state().prs[0].mergedHead);
    const n = h.asked();
    await b.e.merged.take();
    assert.equal(h.asked(), n, 'after the merge there is nothing to ask');
    assert.equal(b.store.decision(later.id)?.status, 'open');
    b.e.decide(later.id, 'approve');
    await ended(b, it.id);
  }));

test('merged: the card says that other commits were merged, and approving goes on after the merge', () =>
  run('merge', async (h, b) => {
    const it = create(b);
    const d = await asks(b, it.id, 'merge');
    const rev = b.e.mustItem(it.id).rev;
    h.person('shop', 'MERGED', OTHER);
    await b.e.merged.take();
    const { why, choices } = card(b, it.id);
    assert.match(why, /^The pull request was merged on GitHub with the commit bbbbbbb, but Towercab pushed [0-9a-f]{7}\./);
    assert.match(why, /If it is right, approve it, and the item goes on after its merge step\./);
    assert.deepEqual(choices, ['approve', 'send_back']);
    assert.ok(b.e.mustItem(it.id).rev > rev, 'an answer to the old card is refused');
    const now = b.e.mustItem(it.id).rev;
    await b.e.merged.take();
    assert.equal(b.e.mustItem(it.id).rev, now, 'the same news changes nothing');
    b.e.decide(d.id, 'approve');
    await ended(b, it.id);
    assert.deepEqual(b.store.stepRuns(it.id).filter((r) => r.stage === 'merge'), []);
    assert.equal(b.store.visits(it.id, 'announce'), 1);
  }));

test('merged: a pull request closed on GitHub approves nothing, and the card offers to drop the item', () =>
  run('merge', async (h, b) => {
    const it = create(b);
    await asks(b, it.id, 'merge');
    const before = card(b, it.id);
    h.person('shop', 'CLOSED');
    await b.e.merged.take();
    assert.match(card(b, it.id).why, /was closed on GitHub without being merged\.\n\nTo go on, reopen it there first and then approve\./);
    assert.deepEqual(card(b, it.id).choices, ['approve', 'send_back', 'drop']);
    h.person('shop', 'OPEN');
    await b.e.merged.take();
    assert.deepEqual(card(b, it.id), before, 'reopened: the card is as it was');
    h.person('shop', 'CLOSED');
    await b.e.merged.take();
    b.e.decide((await asks(b, it.id, 'merge')).id, 'drop');
    await ended(b, it.id, 'dropped');
  }));

test('merged: a merge of work that came back does not approve the new work', () =>
  run('build, merge', async (h, b) => {
    const it = create(b);
    b.e.decide((await asks(b, it.id, 'build')).id, 'approve');
    b.e.decide((await asks(b, it.id, 'merge')).id, 'send_back', 'Add a total.');
    const d = await asks(b, it.id, 'build');
    h.person('shop', 'MERGED');
    await b.e.merged.take();
    assert.equal(b.store.decision(d.id)?.status, 'open');
    assert.match(card(b, it.id).why, /was merged on GitHub before the work here was finished\. Approve to go on; Towercab then opens a new pull request/);
    assert.deepEqual(card(b, it.id).choices, ['approve', 'send_back', 'drop']);
  }));

test('merged: an item with several repositories goes on once all its pull requests are merged', () =>
  run('merge', async (h, b) => {
    const it = create(b, ['shop', 'web']);
    const d = await asks(b, it.id, 'merge');
    h.person('web', 'MERGED');
    await b.e.merged.take();
    assert.equal(b.store.decision(d.id)?.status, 'open');
    assert.match(card(b, it.id).why, /^Merged on GitHub: web\. Not merged yet: shop\.\n\nOnce all of them are merged on GitHub, the item goes on by itself\. Approve to have Towercab merge the rest now, or send the work back/);
    h.person('shop', 'MERGED');
    await b.e.merged.take();
    await ended(b, it.id);
    assert.deepEqual(onGitHub(b, it.id), ['The pull requests were merged on GitHub, which counts as your approval']);
    assert.equal(h.state().mergeOrder, undefined, 'Towercab merged nothing itself');
  }));

test('merged: with other commits in one repository, approving waits until the rest is merged', () =>
  run('merge', async (h, b) => {
    const it = create(b, ['shop', 'web']);
    const d = await asks(b, it.id, 'merge');
    h.person('shop', 'MERGED', OTHER);
    await b.e.merged.take();
    assert.match(card(b, it.id).why, /^Not merged yet: web\. The pull request in shop was merged on GitHub with the commit bbbbbbb, .*merge web on GitHub too; then you can approve here\./s);
    assert.deepEqual(card(b, it.id).choices, ['send_back']);
    assert.throws(() => b.e.decide(d.id, 'approve'), /not one of send_back/);
    h.person('web', 'CLOSED');
    await b.e.merged.take();
    assert.match(card(b, it.id).why, /reopen the pull request in web and merge web on GitHub too/);
    assert.deepEqual(card(b, it.id).choices, ['send_back', 'drop']);
    h.person('web', 'MERGED');
    await b.e.merged.take();
    assert.deepEqual(card(b, it.id).choices, ['approve', 'send_back']);
    b.e.decide(d.id, 'approve');
    await ended(b, it.id);
    assert.equal(b.store.visits(it.id, 'announce'), 1);
    assert.deepEqual(b.store.stepRuns(it.id).filter((r) => r.stage === 'merge'), []);
  }));

test('merged: a wait before the merge ends when the pull request is merged on GitHub', () =>
  run('day', async (h, b) => {
    const waits = (id: number) => until(() => b.store.stepRuns(id).find((r) => r.stage === 'day' && r.outputs.last), 40_000, 'the wait');
    // merged while it waits, after an approval in Towercab
    const one = create(b);
    b.e.decide((await asks(b, one.id, 'day')).id, 'approve');
    await waits(one.id);
    h.person('shop', 'MERGED');
    await until(async () => (await b.e.merged.take(), b.e.mustItem(one.id).status === 'done'), 20_000, 'the first');
    assert.deepEqual(onGitHub(b, one.id), ['The pull request was merged on GitHub, so day does not wait any longer']);
    // merged before the approval
    const two = create(b, 'web');
    await asks(b, two.id, 'day');
    h.person('web', 'MERGED');
    await b.e.merged.take();
    await ended(b, two.id);
    assert.deepEqual(onGitHub(b, two.id), ['The pull request was merged on GitHub, which counts as your approval']);
  }));

test('merged: one question per repository, fewer after errors, and none when nothing waits', () =>
  run('merge', async (h, b) => {
    await b.e.merged.take();
    assert.equal(h.asked(), 0);
    const items = [create(b), create(b), create(b, 'web')];
    for (const it of items) await asks(b, it.id, 'merge');
    await b.e.merged.take();
    assert.equal(h.asked(), 2, 'three items in two repositories');
    h.set({ down: 2 });
    await b.e.merged.take();
    assert.equal(h.state().down, 0);
    for (const it of items) assert.equal(b.store.openDecisions(it.id).length, 1);
    h.person('web', 'MERGED');
    await b.e.merged.take();
    assert.equal(h.asked(), 2, 'a round is left out after an error');
    await b.e.merged.take();
    assert.equal(h.asked(), 4);
    await ended(b, items[2].id);
  }));

test('merged: Towercab looks by itself while an item waits', () =>
  run(
    'merge',
    async (h, b) => {
      const it = create(b);
      await asks(b, it.id, 'merge');
      await until(() => h.asked() > 0, 20_000, 'the first question');
      // no question is under way while the state file changes
      await b.e.merged.take();
      h.person('shop', 'MERGED');
      await ended(b, it.id);
    },
    { mock: false },
  ));

test('merged: what GitHub said survives a restart', async () => {
  const h = flow('merge');
  const first = await h.boot();
  const it = create(first);
  await asks(first, it.id, 'merge');
  h.person('shop', 'MERGED', OTHER);
  await first.e.merged.take();
  await first.close();
  const b = await h.boot();
  try {
    const d = await asks(b, it.id, 'merge');
    assert.match(card(b, it.id).why, /but Towercab pushed/);
    b.e.decide(d.id, 'approve');
    await ended(b, it.id);
  } finally {
    await b.close();
  }
});
