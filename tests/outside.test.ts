// ENG-40..ENG-42, WF-36: waits with their start and end, what GitHub says about the pull requests
// Towercab opened, and facts from plugins. GitHub is tests/fake-gh.mjs.

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadWorkflowFile } from '../src/config/load.ts';
import { takesBack } from '../src/engine/github-watch.ts';
import { GhCli } from '../src/github.ts';
import { observe } from '../src/observe.ts';
import { Store } from '../src/store.ts';
import { type Booted, boot, tmpHome, until, wf } from './helpers.ts';

const HOUR = 3_600_000;
const iso = (ts: number) => new Date(ts).toISOString();
const HOLD = 'actors:\n  agent: { adapter: mock }\n  hold: { run: "sleep 30" }\nstages:\n  - { id: a, steps: [{ id: x, actor: hold }] }\n';

test('engine: a run that waits for a free slot keeps when the wait began and ended', async () => {
  const home = tmpHome(wf('limits: { max_running_sessions: 1, max_live_coordinators: 1 }\nactors:\n  agent: { adapter: mock }\nstages:\n  - { id: a, steps: [{ id: x, actor: agent, prompt: prompts/p.md }] }\n'));
  const b = await boot(home, { hub: false });
  let closed = false;
  try {
    assert.ok(Number(b.store.meta('waits_since')) > 0, 'since when waits are recorded');
    const mock = { x: [{ delay: 'PT5M' }] };
    const [one, two] = [b.e.create({ title: 'one', fields: { mock } }), b.e.create({ title: 'two', fields: { mock } })];
    const wait = await until(() => b.store.waits()[0], 10_000, 'the second to queue');
    assert.deepEqual([wait.kind, [one.id, two.id].includes(wait.item_id), wait.ended_at], ['queue', true, null]);
    await until(() => [one.id, two.id].every((id) => b.e.mustItem(id).status === 'done'), 20_000, 'both done');
    const [w] = b.store.waits();
    assert.ok((w.ended_at as number) > w.started_at);
    assert.ok(b.store.db.prepare('SELECT 1 AS n FROM step_runs WHERE id = ? AND item_id = ?').get(w.step_run, w.item_id));
    // Towercab stops while something waits: the wait ends then, not when it starts again
    b.store.openWait(one.id, 99, 'prompt', b.e.now());
    await b.close();
    closed = true;
    const after = new Store(join(home, 'run', 'tcb.db'));
    assert.ok(after.waits().every((x) => x.ended_at !== null));
    after.close();
  } finally {
    if (!closed) await b.close();
  }
});

test('engine: a wait left open by a crash ends when Towercab last showed a sign of life', async () => {
  const home = tmpHome(wf(HOLD));
  const first = await boot(home, { hub: false, scale: 1 });
  const it = first.e.create({ title: 'one' });
  await first.close();
  const s = new Store(join(home, 'run', 'tcb.db'));
  const t = Date.now() - 5 * HOUR;
  s.db.exec('DELETE FROM readings');
  s.addReading({ part: 'own', ts: t + HOUR, n: 1, cpu_avg: 0, cpu_mid: 0, cpu_max: 0, mem_avg: 1, mem_mid: 1, mem_max: 1 });
  s.openWait(it.id, 1, 'queue', t);
  s.close();
  const b = await boot(home, { hub: false, scale: 1 });
  try {
    assert.equal(b.store.waits().at(-1)?.ended_at, t + HOUR);
  } finally {
    await b.close();
  }
});

test('engine: a command refused to an agent is counted, never written down', async () => {
  const b = await boot(tmpHome(wf(HOLD)), { scale: 1 });
  try {
    const it = b.e.create({ title: 'one' });
    const id = await until(() => b.store.sessions(it.id).find((s) => s.role === 'coordinator')?.id, 5000, 'the coordinator');
    const ask = (command: string) => b.hub.tool(id, 'tcb_can_edit', { tool: 'Bash', command });
    assert.equal(((await ask('ls')) as { allow: boolean }).allow, true);
    const no = (await ask('git push https://x:SECRET@example.invalid/a')) as { allow: boolean };
    assert.equal(no.allow, false);
    assert.deepEqual(Object.keys(no).sort(), ['allow', 'reason']);
    const rows = b.store.db.prepare("SELECT data FROM events WHERE type = 'refused'").all() as { data: string }[];
    assert.equal(rows.length, 1);
    assert.doesNotMatch(rows[0].data, /SECRET|push/);
  } finally {
    await b.close();
  }
});

// ------------------------------------------------------------ ENG-41

interface Fake {
  b: Booted;
  set(patch: Record<string, unknown>): void;
  asked(): string[];
}

async function withGitHub(prs: object[], more: object, fn: (f: Fake) => Promise<void>) {
  const home = tmpHome(wf(HOLD));
  const file = join(home, 'state.json');
  writeFileSync(file, JSON.stringify({ prs, ...more }));
  process.env.FAKE_GH_STATE = file;
  const b = await boot(home, { hub: false, scale: 1, engine: { github: new GhCli([process.execPath, resolve('tests/fake-gh.mjs')]) } });
  const state = () => JSON.parse(readFileSync(file, 'utf8'));
  try {
    await fn({ b, set: (patch) => writeFileSync(file, JSON.stringify({ ...state(), ...patch })), asked: () => state().asked ?? [] });
  } finally {
    await b.close();
  }
}
const pr = (n: number, at: number, more: object = {}) => ({
  number: n,
  repo: 'me/farm',
  url: `https://github.com/me/farm/pull/${n}`,
  state: 'MERGED',
  createdAt: iso(at),
  mergedAt: iso(at + HOUR),
  closedAt: iso(at + HOUR),
  mergeCommit: `abc${n}${'0'.repeat(36)}`,
  ...more,
});

test('engine: what became of the pull requests Towercab opened is read from GitHub', async () => {
  const now = Date.now();
  const at = now - 48 * HOUR;
  const prs = [
    pr(1, at, { reviews: [{ at: iso(at + 60_000), by: 'Bot' }, { at: iso(at + 30 * 60_000), by: 'User' }], added: ['specs/harvest.md', 'src/a.ts'] }),
    pr(2, at),
    pr(3, at),
    pr(4, at, { state: 'CLOSED', mergedAt: null, mergeCommit: null }),
    pr(5, now - HOUR, { state: 'OPEN', mergedAt: null, closedAt: null, mergeCommit: null }),
  ];
  const later = iso(now - 10 * HOUR);
  const commits = [
    { repo: 'me/farm', sha: 'r1', at: later, message: 'Revert "feat: two (#2)" (#9)\n\nReverts me/farm#2' },
    { repo: 'me/farm', sha: 'r2', at: later, message: `Revert "three"\n\nThis reverts commit abc3${'0'.repeat(36)}.` },
    { repo: 'me/farm', sha: 'r3', at: later, message: 'fix: like #1 but better', paths: ['src/a.ts'] },
  ];
  const deployments = [{ repo: 'me/farm', id: 7, environment: 'production', sha: 'r3', at: later, state: 'SUCCESS' }];
  await withGitHub(prs, { commits, deployments }, async ({ b, set, asked }) => {
    const items = prs.map((p, i) => {
      const it = b.e.create({ title: `t${i + 1}` });
      b.store.addEvent(it.id, 'pull_request', { url: p.url }, Date.parse(p.createdAt));
      return it;
    });
    // GitHub no longer has this one; the others are read all the same
    b.store.addEvent(items[0].id, 'pull_request', { url: 'https://github.com/me/farm/pull/99' }, at);
    await b.e.watch.take();
    const rows = b.store.pullRequests();
    assert.deepEqual(b.e.watch.view().map((v) => [v.name, v.at !== null, v.error]), [['me/farm', true, null]]);
    assert.deepEqual(rows.map((r) => [r.number, r.state, r.reverted_at !== null]), [[1, 'MERGED', false], [2, 'MERGED', true], [3, 'MERGED', true], [4, 'CLOSED', false], [5, 'OPEN', false]]);
    assert.equal(rows[0].reviewed_at, Date.parse(iso(at + 30 * 60_000)), 'the first review by a person, not by a bot');
    assert.deepEqual(rows[0].added, ['specs/harvest.md', 'src/a.ts']);
    assert.deepEqual(b.store.deployments().map((d) => [d.repo, d.id, d.environment, d.state]), [['me/farm', '7', 'production', 'SUCCESS']]);

    // asked again only after the pause, and then only about what can still change
    const n = asked().length;
    await b.e.watch.take();
    assert.equal(asked().length, n);

    // a task whose ticket is a file that the first task's pull request added
    const next = b.e.create({ title: 'build it', fields: { url: 'https://github.com/me/farm/blob/main/specs/harvest.md' } });
    b.e.create({ title: 'something else', fields: { acceptance: 'like specs/harvest.md says, but shorter' } });
    await b.e.watch.take(true);
    assert.deepEqual(b.store.links().map((l) => ({ ...l })), [{ from_item: items[0].id, to_item: next.id, path: 'specs/harvest.md', changed_at: null }]);
    assert.doesNotMatch(asked().at(-1) as string, /number: 1\)/, 'a merged pull request is not asked about again');
    const changed = Date.now() + 1000;
    set({ commits: [...commits, { repo: 'me/farm', sha: 'c1', at: iso(changed), message: 'docs: other words', paths: ['specs/harvest.md'] }] });
    await b.e.watch.take(true);
    assert.equal(b.store.links()[0].changed_at, changed);
  });
});

test('engine: a main branch longer than one answer is read on until its first revert is found', async () => {
  const now = Date.now();
  const at = now - 60 * 24 * HOUR;
  // the revert is the oldest of 1250 commits; one answer holds the newest 1000
  const commits = [{ repo: 'me/farm', sha: 'old', at: iso(at + 2 * HOUR), message: 'Revert "one (#1)" (#2)' }];
  for (let i = 1; i < 1250; i++) commits.push({ repo: 'me/farm', sha: `s${i}`, at: iso(at + 3 * HOUR + i * 60_000), message: `chore: ${i}` });
  await withGitHub([pr(1, at)], { commits }, async ({ b, set, asked }) => {
    const it = b.e.create({ title: 'one' });
    b.store.addEvent(it.id, 'pull_request', { url: 'https://github.com/me/farm/pull/1' }, at);
    const says = () => observe(b.store, { now: b.e.now(), github: b.e.watch.view() }).panels.at(-1)?.notes.join(' ') ?? '';
    const reverted = () => b.store.pullRequests()[0].reverted_at;
    await b.e.watch.take();
    assert.equal(reverted(), null);
    assert.match(says(), /older commits of the main branch are still being read, so a revert among them can be missing\./);
    // a rewritten branch: GitHub does not know the place, so that part is read from its start
    set({ commits: commits.filter((c) => c.sha !== 's250') });
    await b.e.watch.take(true);
    assert.match(b.e.watch.view()[0].error ?? '', /valid cursor/);
    await b.e.watch.take(true);
    assert.equal(reverted(), null);
    await b.e.watch.take(true);
    assert.equal(reverted(), at + 2 * HOUR);
    assert.doesNotMatch(says(), /still being read/);
    const n = asked().length;
    await b.e.watch.take(true);
    assert.equal(asked().length, n + 1, 'once all is read, one question is enough');
  });
});

test('engine: when GitHub does not answer, the figures stay and the panel says how old they are', async () => {
  const at = Date.now() - 48 * HOUR;
  await withGitHub([pr(1, at)], {}, async ({ b, set }) => {
    const it = b.e.create({ title: 'one' });
    b.store.addEvent(it.id, 'pull_request', { url: 'https://github.com/me/farm/pull/1' }, at);
    await b.e.watch.take();
    const read = b.e.watch.view()[0].at;
    assert.ok(read);
    set({ down: 1 });
    await b.e.watch.take(true);
    const [v] = b.e.watch.view();
    assert.equal(v.at, read);
    assert.match(v.error ?? '', /error connecting to api\.github\.com/);
    assert.equal(b.store.pullRequests()[0].state, 'MERGED');
    assert.equal(b.e.mustItem(it.id).status, 'active');
    const r = observe(b.store, { now: b.e.now(), github: b.e.watch.view() });
    assert.match(r.panels.at(-1)?.notes[0] ?? '', /^GitHub \(me\/farm\) last answered just now, so its figures are that old\. The last try failed: /);
  });
});

test('engine: a commit that takes a pull request back is told from one that brings it back', () => {
  const back = (m: string) => takesBack(m, 'me/farm');
  assert.deepEqual(back('Revert "feat: x (#12)" (#13)'), { numbers: [12], shas: [] });
  assert.deepEqual(back('Undo it\n\nReverts #12'), { numbers: [12], shas: [] });
  assert.deepEqual(back('x\n\nReverts other/repo#12').numbers, []);
  assert.deepEqual(back('Revert "Revert "feat: x (#12)" (#13)" (#14)\n\nReverts me/farm#13').numbers, []);
  assert.deepEqual(back('Revert "x"\n\nThis reverts commit 0123456789.').shas, ['0123456789']);
  assert.deepEqual(back('fix: see #12'), { numbers: [], shas: [] });
});

// ------------------------------------------------------------ ENG-42, WF-36

const PLUGIN = `import { readFileSync } from 'node:fs';
export function facts(options, ctx) {
  const list = JSON.parse(readFileSync(ctx.home + '/' + options.file, 'utf8'));
  if (list === 'down') throw new Error('the alert service did not answer');
  return list;
}
`;

test('engine: a plugin brings in incidents and findings, checked at intervals', async () => {
  const home = tmpHome(wf(`facts:\n  alerts: { title: Alerts, module: plugins/alerts.mjs, poll: PT1M, options: { file: alerts.json } }\n${HOLD}`), {
    'plugins/alerts.mjs': PLUGIN,
    'alerts.json': JSON.stringify([
      { ref: 'INC-1', kind: 'incident', at: '2026-12-20T10:00:00Z', repo: 'github:me/farm', task: 'WI-1', title: 'It fell over', type: 'crash' },
      { ref: 'X-1', kind: 'birthday', at: '2026-12-20' },
      { kind: 'incident', at: '2026-12-20' },
    ]),
  });
  // a plugin is asked again every 600 ms at this scale
  const b = await boot(home, { hub: false, scale: 100 });
  try {
    const it = b.e.create({ title: 'one' });
    const [f] = await until(() => (b.store.outsideFacts().length ? b.store.outsideFacts() : null), 5000, 'the facts');
    assert.deepEqual([f.source, f.ref, f.kind, f.ts, f.type], ['alerts', 'INC-1', 'incident', Date.parse('2026-12-20T10:00:00Z'), 'crash']);
    assert.match(b.e.facts.view()[0].error ?? '', /^2 left out: X-1 has the kind 'birthday'; it must be incident or finding$/);
    // the same fact again is updated, not doubled
    writeFileSync(join(home, 'alerts.json'), JSON.stringify([{ ref: 'INC-1', kind: 'incident', at: '2026-12-20T10:00:00Z', task: 'WI-1', resolved_at: '2026-12-20T11:00:00Z' }]));
    await until(() => b.store.outsideFacts()[0].resolved_at, 5000, 'the end of the incident');
    assert.equal(b.store.outsideFacts().length, 1);
    writeFileSync(join(home, 'alerts.json'), '"down"');
    await until(() => b.e.facts.view()[0].error, 5000, 'the plugin to fail');
    assert.deepEqual([b.e.facts.view()[0].name, b.e.facts.view()[0].error], ['Alerts', 'the alert service did not answer']);
    assert.ok(b.e.facts.view()[0].at, 'when it last answered is kept');
    assert.equal(b.store.outsideFacts().length, 1);
    assert.equal(b.e.mustItem(it.id).status, 'active');
  } finally {
    await b.close();
  }
});

test('workflow: facts plugins and what a number stands for are read and checked', () => {
  const body = 'actors:\n  agent: { adapter: mock }\nstages:\n  - { id: a, steps: [{ id: x, actor: agent, prompt: prompts/p.md }] }\n';
  const ok = loadWorkflowFile(tmpHome(wf(`facts:\n  alerts: { module: plugins/a.mjs }\nnumbers: { a.score: plan_match, evals: eval_pass_rate }\n${body}`)));
  assert.deepEqual(ok.workflow?.facts, { alerts: { id: 'alerts', title: undefined, module: 'plugins/a.mjs', options: undefined, every: 'PT15M' } });
  assert.deepEqual({ ...ok.workflow?.stands_for }, { 'a.score': 'plan_match', evals: 'eval_pass_rate' });
  const bad = loadWorkflowFile(tmpHome(wf(`facts:\n  one: { module: ../out.mjs }\n  two: { module: p.mjs, poll: PT5S }\n  three: { poll: PT1H }\nnumbers: { evals: happiness }\n${body}`)));
  const said = bad.diagnostics.map((d) => d.message).join('\n');
  for (const m of [/leaves the home folder/, /poll must be at least PT1M/, /facts need the module/, /'happiness' is not one of plan_match, policy_findings, eval_pass_rate, findings_per_scan/]) assert.match(said, m);
});
