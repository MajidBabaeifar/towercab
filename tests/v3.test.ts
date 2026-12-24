// WF-19..WF-23, WF-26..WF-29, ENG-28..ENG-30, AGT-13, SAF-8: the plain flow format, version 3.
// The agreed files are in tests/fixtures/v3 exactly as written; GitHub is a fake gh over a JSON file
// and local bare repositories.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { buildLaunch } from '../src/adapters.ts';
import { V3_ALLOWED, HARMLESS, needsPerson } from '../src/commands.ts';
import { loadWorkflowFile } from '../src/config/load.ts';
import type { AgentActor } from '../src/config/types.ts';
import { ASK_STAGE } from '../src/config/v3.ts';
import { runOp } from '../src/engine/ops.ts';
import { GhCli } from '../src/github.ts';
import { FINAL, type Item } from '../src/store.ts';
import { boot, gitRepo, until, type Booted } from './helpers.ts';

const FIXTURE = resolve('tests/fixtures/v3');
const FAKE_GH = resolve('tests/fake-gh.mjs');
const PASS = [{ __typename: 'CheckRun', workflowName: 'CI', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/me/shop/actions/runs/1/job/11' }];
const RED = [
  { __typename: 'CheckRun', workflowName: 'CI', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://github.com/me/shop/actions/runs/1/job/12' },
  { __typename: 'StatusContext', context: 'lint', state: 'SUCCESS', targetUrl: 'https://ci.example/1' },
];
const PENDING = [{ __typename: 'CheckRun', workflowName: 'CI', name: 'test', status: 'IN_PROGRESS', conclusion: '', detailsUrl: '' }];

interface Home {
  home: string;
  remotes: string;
  engine: { github: GhCli; githubUrl: string };
  state(): Record<string, any>;
  set(patch: Record<string, unknown>): void;
  /** a commit on the remote's main branch, as another merge would make */
  advanceMain(): string;
}

/** A flow home with the agreed files, a fake GitHub that reaches me/shop and me/intents, and their remotes. */
function v3Home(files: Record<string, string> = {}, state: Record<string, unknown> = {}): Home {
  const root = mkdtempSync(join(tmpdir(), 'tcb-v3-'));
  const home = join(root, 'flow');
  cpSync(FIXTURE, home, { recursive: true });
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(home, p)), { recursive: true });
    if (c === '') rmSync(join(home, p), { force: true });
    else writeFileSync(join(home, p), c);
  }
  const remotes = join(root, 'remotes');
  for (const name of ['me/shop', 'me/intents', 'other/shop']) {
    const src = gitRepo(join(root, 'src', name));
    mkdirSync(dirname(join(remotes, name)), { recursive: true });
    execFileSync('git', ['clone', '-q', '--bare', src, join(remotes, `${name}.git`)]);
  }
  const file = join(root, 'gh.json');
  writeFileSync(file, JSON.stringify({ repos: [{ name: 'me/shop', base: 'main' }, { name: 'me/intents', base: 'main' }], checks: PASS, workflows: true, logs: { 12: '2026-01-01T00:00:00.0Z Run tests\n##[error]expected 2, got 3\ncleanup' }, ...state }));
  process.env.FAKE_GH_STATE = file;
  return {
    home,
    remotes,
    engine: { github: new GhCli(FAKE_GH), githubUrl: `file://${remotes}` },
    state: () => JSON.parse(readFileSync(file, 'utf8')),
    set(patch) {
      writeFileSync(file, JSON.stringify({ ...this.state(), ...patch }));
    },
    advanceMain() {
      const w = join(root, 'other-work');
      rmSync(w, { recursive: true, force: true });
      execFileSync('git', ['clone', '-q', join(remotes, 'me/shop.git'), w]);
      writeFileSync(join(w, 'other.txt'), `${Date.now()}\n`);
      execFileSync('git', ['add', '.'], { cwd: w });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'other'], { cwd: w });
      execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: w });
      return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: w, encoding: 'utf8' }).trim();
    },
  };
}

/** Boots Towercab on the flow with mock agents and the fake GitHub. The agents run outside the
 * sandbox here: it needs bubblewrap, which a test machine may not have, and has tests of its own. */
async function start(h: Home): Promise<Booted> {
  for (const a of ['builder', 'reviewer', 'coordinator']) {
    const f = join(h.home, 'agents', `${a}.md`);
    writeFileSync(f, readFileSync(f, 'utf8').replace(/^---\n/, '---\nsandbox: false\n'));
  }
  return boot(h.home, { engine: h.engine });
}

const BUILT = { outputs: { report: { summary: 'Built the widget.', title: 'feat: widget', body: 'Adds the widget, because people asked.' } } };
const OK_REVIEW = { outputs: { report: { summary: 'Looked fine.' }, verdict: { verdict: 'pass', notes: '' } } };

function create(b: Booted, o: { level?: string; mock?: Record<string, unknown>; repo?: string; fields?: Record<string, unknown> } = {}): Item {
  return b.e.create({
    title: 'Add a widget',
    source: 'build now',
    repo: o.repo ?? 'shop',
    ...(o.level !== undefined ? { autonomy: o.level } : {}),
    fields: { acceptance: 'the widget works', mock: { build: BUILT, review: OK_REVIEW, ...o.mock }, ...o.fields },
  });
}

/** Approves every approval as it opens, until the item is final or `stop` says so. */
async function drive(b: Booted, id: number, stop: (it: Item) => boolean = () => false, onStage: (it: Item) => void = () => {}): Promise<{ item: Item; asked: string[] }> {
  const asked: string[] = [];
  const item = await until(
    () => {
      const it = b.e.mustItem(id);
      onStage(it);
      if (stop(it)) return it;
      for (const d of b.store.openDecisions(id))
        if (d.kind === 'approval') {
          asked.push(d.ref);
          b.e.decide(d.id, 'approve');
        }
      return FINAL.includes(it.status) || it.status === 'blocked' ? it : null;
    },
    30_000,
    'the item to finish',
  );
  return { item, asked };
}

const stageIs = (s: string) => (it: Item) => it.stage === s;

// ------------------------------------------------------------ loading (WF-19..WF-23, WF-26..WF-28)

test('v3: the agreed files load', () => {
  const h = v3Home();
  const r = loadWorkflowFile(h.home);
  assert.deepEqual(r.diagnostics.filter((d) => d.severity === 'error'), []);
  const wf = r.workflow!;
  assert.equal(wf.version, 3);
  assert.deepEqual(wf.workflows.map((w) => [w.id, w.stages]), [
    ['write an intent', ['shape the intent', 'open intent pull request']],
    ['ship a change', ['build', 'review', 'open pull request', 'checks', 'merge']],
  ]);
  assert.deepEqual(wf.autonomy.levels, ['careful', 'normal', 'hands_off']);
  assert.equal(wf.autonomy.default, 'normal');
  assert.equal(wf.stages.review.on_fail, 'build');
  assert.equal(wf.stages.merge.max_visits, 6);
  assert.equal(wf.sources.intents.kind, 'plugin');
  assert.equal(wf.sources.intents.poll, 'PT5M');
  assert.equal(wf.sources['build now'].workflow, 'ship a change');
  assert.deepEqual(wf.sources.brainstorm.choose, []);
  assert.equal(wf.sources.brainstorm.defaults.repo, 'intents');
  assert.equal(wf.limits.max_running_sessions, 6);
  assert.equal(wf.limits.max_live_coordinators, 8);
  assert.deepEqual(wf.stages.build.needs, { repo: 'the GitHub repository to change, like github:MajidBabaeifar/<name>', acceptance: 'what must be true when this is done' });
});

test('v3: owner words may have spaces; an unknown key is an error that names it', () => {
  const h = v3Home({
    'workflow.yaml': readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8').replace('    max_tries: 6', '    max_tries: 6\n    retries: 2').replace('        method: squash', '        method: squash\n        when: true'),
    'settings.yaml': `${readFileSync(join(FIXTURE, 'settings.yaml'), 'utf8')}\nnotify: me\n`,
    'agents/reviewer.md': readFileSync(join(FIXTURE, 'agents/reviewer.md'), 'utf8').replace('model: sonnet', 'model: sonnet\npermissions: auto'),
  });
  const r = loadWorkflowFile(h.home);
  assert.equal(r.workflow, undefined);
  const msgs = r.diagnostics.map((d) => `${d.file.split('/').pop()}:${d.line} ${d.message}`);
  assert.ok(msgs.some((m) => /^workflow\.yaml:\d+ The flow 'ship a change' has 'retries', which Towercab does not know\. Use one of:/.test(m)), msgs.join('\n'));
  assert.ok(msgs.some((m) => /The step 'merge' has 'when', which Towercab does not know/.test(m)), msgs.join('\n'));
  assert.ok(msgs.some((m) => /^settings\.yaml:\d+ settings\.yaml has 'notify'/.test(m)), msgs.join('\n'));
  // the agent file's line numbers count the --- line
  assert.ok(msgs.some((m) => m === "reviewer.md:4 The agent 'reviewer' has 'permissions', which Towercab does not know. Use one of: runs_on, model, remembers, caches, read_only, talks_to_me, network, sandbox, keep_env, allowed_commands, may_push."), msgs.join('\n'));
});

test('v3: ask_me_before naming no step is an error naming the level', () => {
  const h = v3Home({ 'workflow.yaml': readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8').replace('      - open pull request\n      - merge', '      - open pull request\n      - deploy') });
  const r = loadWorkflowFile(h.home);
  const m = r.diagnostics.find((d) => d.message.includes('deploy'));
  assert.match(m?.message ?? '', /^The level 'careful' asks before 'deploy', but no flow has a step called 'deploy'\. Steps: /);
  assert.equal(m?.line, 9);
});

test('v3: two default levels are an error', () => {
  const h = v3Home({ 'workflow.yaml': readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8').replace('  hands_off:\n', '  hands_off:\n    default: true\n') });
  const r = loadWorkflowFile(h.home);
  assert.ok(r.diagnostics.some((d) => d.message === "Only one level can be the default, and 'normal' already is. Remove default: true from one of them."));
});

test('v3: a step is exactly one of agent, script or github', () => {
  const h = v3Home({
    'workflow.yaml': readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8').replace('      - name: review\n        agent: reviewer', '      - name: review\n        agent: reviewer\n        script: ./check.sh\n      - name: nothing'),
  });
  const msgs = loadWorkflowFile(h.home).diagnostics.map((d) => d.message);
  assert.ok(msgs.includes("The step 'review' needs exactly one of agent, script or github (it has agent and script)."), msgs.join('\n'));
  assert.ok(msgs.includes("The step 'nothing' needs exactly one of agent, script or github."), msgs.join('\n'));
});

test('v3: on_fail names a step of its flow', () => {
  const h = v3Home({ 'workflow.yaml': readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8').replace('    on_fail: build', '    on_fail: shape the intent') });
  assert.ok(loadWorkflowFile(h.home).diagnostics.some((d) => d.message.startsWith("on_fail of the flow 'ship a change' names 'shape the intent', which is no step of this flow.")));
});

test('v3: agents read their settings and instructions from agents/', () => {
  const wf = loadWorkflowFile(v3Home().home).workflow!;
  const builder = wf.actors.builder as AgentActor;
  const reviewer = wf.actors.reviewer as AgentActor;
  const writer = wf.actors['intent-writer'] as AgentActor;
  assert.equal(builder.model, 'opus');
  assert.equal(builder.permissions, 'auto');
  assert.equal(builder.sandbox, true);
  assert.equal(builder.push, false);
  assert.match(builder.instructions ?? '', /^Build \{\{item\.title\}\} in this workspace/);
  assert.equal(reviewer.permissions, 'review');
  assert.equal(writer.sandbox, false);
  assert.equal(writer.network, true);
  assert.deepEqual(writer.keep_env, ['GH_TOKEN']);
  assert.deepEqual(wf.stages.build.steps[0].session, { context: 'continue' });
  assert.deepEqual(wf.stages['shape the intent'].steps[0].session, { context: 'continue', talk: 'required' });
  assert.deepEqual(wf.stages.review.steps[0].session, { context: 'fresh' });
});

test('v3: read_only agents review and the rest work in auto mode', () => {
  const wf = loadWorkflowFile(v3Home().home).workflow!;
  const argv = (a: string) => buildLaunch({ actor: wf.actors[a] as AgentActor, adapter: 'claude', level: 'normal', prompt: 'p', home: '/h', env: {}, disallowed: [], role: 'step' }).argv;
  const mode = (a: string) => argv(a)[argv(a).indexOf('--permission-mode') + 1];
  assert.equal(mode('builder'), 'auto');
  assert.equal(mode('reviewer'), 'auto');
  const settings = (a: string) => JSON.parse(argv(a)[argv(a).indexOf('--settings') + 1]) as { permissions: { deny: string[] } };
  assert.ok(settings('reviewer').permissions.deny.includes('Edit'));
  assert.ok(!settings('builder').permissions.deny.includes('Edit'));
});

test('v3: caches get folders under run/sandbox-cache', () => {
  const h = v3Home();
  const builder = loadWorkflowFile(h.home).workflow!.actors.builder as AgentActor;
  const c = join(h.home, 'run', 'sandbox-cache');
  assert.deepEqual(builder.env, { CARGO_HOME: join(c, 'cargo'), GOCACHE: join(c, 'go-build'), GOMODCACHE: join(c, 'go-mod'), ZIG_GLOBAL_CACHE_DIR: join(c, 'zig') });
  const bad = v3Home({ 'agents/builder.md': readFileSync(join(FIXTURE, 'agents/builder.md'), 'utf8').replace('  - zig ', '  - maven ') });
  assert.ok(loadWorkflowFile(bad.home).diagnostics.some((d) => d.message === "The agent 'builder' has a cache for 'maven', which Towercab does not know. Use any of: cargo, go, zig."));
});

test('v3: agents need no schema files and report what their step needs', () => {
  const wf = loadWorkflowFile(v3Home().home).workflow!;
  assert.deepEqual(wf.stages.build.steps[0].output, { report: '@pr' });
  assert.deepEqual(wf.stages['shape the intent'].steps[0].output, { report: '@pr' });
  assert.deepEqual(wf.stages.review.steps[0].output, { report: '@report', verdict: '@verdict' });
  assert.equal(wf.stages['open pull request'].steps[0].github?.pr_from, 'build');
  assert.ok(!existsSync(join(v3Home().home, 'schemas')));
});

test('v3: the coordinator is the named agent, hears everything and never edits', () => {
  const wf = loadWorkflowFile(v3Home().home).workflow!;
  assert.equal(wf.coordinator?.actor, 'coordinator');
  assert.equal(wf.coordinator?.edits, 'never');
  assert.deepEqual(wf.coordinator?.inform, ['gate_opened', 'blocked', 'step_failed', 'verdict', 'child_question', 'talk_required', 'done']);
  assert.match(wf.coordinator?.prompt_text ?? '', /You help the owner with this task/);
});

test('v3: always allowed commands and allowed_commands', () => {
  const h = v3Home({ 'agents/reviewer.md': readFileSync(join(FIXTURE, 'agents/reviewer.md'), 'utf8').replace('read_only: true', 'read_only: true\nallowed_commands:\n  - make lint-all') });
  const wf = loadWorkflowFile(h.home).workflow!;
  assert.deepEqual(wf.security.agent_allowed_commands, [...V3_ALLOWED, './run test', 'specfork lint']);
  const policy = { allow: [] as string[], harmless: [...HARMLESS, ...wf.security.agent_allowed_commands], granted: [] as string[] };
  for (const c of ['npx vitest run', 'npx biome check .', 'gofmt -l .', 'mkdir -p x', 'git checkout -b fix', 'git switch main', 'git restore a.ts', 'git stash', 'git rebase origin/main', 'git merge origin/main', 'git cherry-pick abc', './run test', 'specfork lint'])
    assert.equal(needsPerson(c, policy), null, c);
  assert.equal(needsPerson('git push origin HEAD', policy), 'git push origin HEAD');
  assert.equal(needsPerson('make lint-all', policy), 'make lint-all');
  assert.deepEqual((wf.actors.reviewer as AgentActor).allowed_commands, ['make lint-all']);
});

test('v3: a changed settings or agent file is a new flow version', async () => {
  const h = v3Home();
  const b = await start(h);
  try {
    const v1 = b.e.latest!.id;
    assert.equal(b.e.reload().version, v1);
    writeFileSync(join(h.home, 'agents/reviewer.md'), readFileSync(join(h.home, 'agents/reviewer.md'), 'utf8').replace('Review', 'Read closely'));
    const v2 = b.e.reload().version!;
    assert.ok(v2 > v1);
    writeFileSync(join(h.home, 'settings.yaml'), readFileSync(join(h.home, 'settings.yaml'), 'utf8').replace('running_agents: 6', 'running_agents: 5'));
    assert.ok(b.e.reload().version! > v2);
    assert.equal(b.e.admission.max, 5);
  } finally {
    await b.close();
  }
});

test('v3: the page describes levels from ask_me_before', () => {
  const wf = loadWorkflowFile(v3Home().home).workflow!;
  assert.deepEqual(Object.fromEntries(Object.entries(wf.autonomy.defs).map(([k, d]) => [k, d.description])), {
    careful: 'Asks you before: open pull request and merge',
    normal: 'Asks you before: merge',
    hands_off: 'Never asks you before a step',
  });
});

// ------------------------------------------------------------ running (WF-20, WF-21, ENG-28..ENG-30)

test('v3: a task runs to merged at the careful level', async () => {
  const h = v3Home();
  const b = await start(h);
  try {
    const { item, asked } = await drive(b, create(b, { level: 'careful' }).id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.deepEqual(asked, ['open pull request', 'merge']);
    const pr = h.state().prs[0];
    assert.deepEqual([pr.state, pr.method, pr.deleted, pr.title, pr.body, pr.base], ['MERGED', '--squash', true, 'feat: widget', 'Adds the widget, because people asked.', 'main']);
    // the branch was pushed to the repository
    assert.ok(execFileSync('git', ['--git-dir', join(h.remotes, 'me/shop.git'), 'branch', '--list', item.branch as string], { encoding: 'utf8' }).trim());
  } finally {
    await b.close();
  }
});

test('v3: a task runs to merged at the normal level', async () => {
  const h = v3Home();
  const b = await start(h);
  try {
    // no level given: the default level
    const { item, asked } = await drive(b, create(b).id);
    assert.equal(item.autonomy, 'normal');
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.deepEqual(asked, ['merge']);
    assert.equal(h.state().prs[0].state, 'MERGED');
  } finally {
    await b.close();
  }
});

test('v3: a task runs to merged at the hands_off level', async () => {
  const h = v3Home();
  const b = await start(h);
  try {
    const { item, asked } = await drive(b, create(b, { level: 'hands_off' }).id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.deepEqual(asked, []);
    assert.equal(h.state().prs[0].state, 'MERGED');
  } finally {
    await b.close();
  }
});

test('v3: without a default level a task without one is asked before every step', async () => {
  const h = v3Home({ 'workflow.yaml': readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8').replace('    default: true\n', '') });
  const b = await start(h);
  try {
    const { item, asked } = await drive(b, create(b).id);
    assert.equal(item.autonomy, '');
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.deepEqual(asked, ['build', 'review', 'open pull request', 'checks', 'merge']);
  } finally {
    await b.close();
  }
});

test('v3: the approval asks again each time the task gets to the step', async () => {
  const h = v3Home();
  const b = await start(h);
  try {
    // checks fail once, so the task reaches merge's approval only after a second build
    h.set({ checks: PENDING });
    const it = create(b, { level: 'careful' });
    let red = false;
    const { item, asked } = await drive(b, it.id, undefined, (cur) => {
      if (cur.stage === 'checks' && !red && b.store.stepRuns(it.id).some((r) => r.stage === 'checks' && r.status === 'running')) {
        red = true;
        h.set({ checks: RED });
      }
      if (cur.stage === 'build' && red) h.set({ checks: PASS });
    });
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.deepEqual(asked, ['open pull request', 'open pull request', 'merge']);
  } finally {
    await b.close();
  }
});

test('v3: send back needs a comment and goes to on_fail with it', async () => {
  const h = v3Home();
  const b = await start(h);
  try {
    const it = create(b, { level: 'careful' });
    const d = await until(() => b.store.openDecisions(it.id).find((x) => x.kind === 'approval'), 20_000, 'the approval before open pull request');
    assert.deepEqual(d.choices, ['approve', 'send_back']);
    assert.throws(() => b.e.decide(d.id, 'send_back', ' '), /a comment is required/);
    b.e.decide(d.id, 'send_back', 'Name the widget in the title.');
    const back = await until(() => {
      const cur = b.e.mustItem(it.id);
      return cur.stage === 'build' && b.store.visits(it.id, 'build') === 2 ? cur : null;
    });
    assert.equal(back.carried.feedback, 'You sent this back before the step "open pull request": Name the widget in the title.');
    const prompt = b.e.agentPrompt(back, b.e.stageDef(back), b.e.stageDef(back).steps[0]);
    assert.match(prompt, /Why this came back to you, if it did: You sent this back before the step "open pull request": Name the widget in the title\./);
  } finally {
    await b.close();
  }
});

test('v3: a failed review goes back to build with its notes', async () => {
  const h = v3Home();
  const b = await start(h);
  try {
    const fail = { outputs: { report: { summary: 'Not yet.' }, verdict: { verdict: 'fail', notes: 'The widget has no tests.' } } };
    const it = create(b, { level: 'hands_off', mock: { review: [fail, OK_REVIEW] } });
    const back = await until(() => {
      const cur = b.e.mustItem(it.id);
      return b.store.visits(it.id, 'build') === 2 ? cur : null;
    }, 20_000);
    assert.equal(back.carried.feedback, 'The step "review" sent this back: The widget has no tests.');
    const { item } = await drive(b, it.id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.ok(b.store.events(it.id).some((e) => e.type === 'sent_back' && (e.data as { from: string }).from === 'review'));
  } finally {
    await b.close();
  }
});

test('v3: failed checks go back to build with the log tails in the workspace', async () => {
  const h = v3Home({}, { checks: PENDING });
  const b = await start(h);
  try {
    const it = create(b, { level: 'normal' });
    await until(() => b.store.stepRuns(it.id).some((r) => r.stage === 'checks' && r.status === 'running'), 20_000, 'checks');
    h.set({ checks: RED });
    const back = await until(() => (b.store.visits(it.id, 'build') === 2 ? b.e.mustItem(it.id) : null), 20_000, 'back to build');
    assert.match(back.carried.feedback as string, /^The step "checks" sent this back: These checks failed on https:\/\/github\.com\/me\/shop\/pull\/1: CI \/ test\. The failing jobs' log tails are in \.tcb\/ci-failure\.txt/);
    const file = readFileSync(join(back.workspace as string, '.tcb', 'ci-failure.txt'), 'utf8');
    assert.match(file, /^== CI \/ test: failure https:\/\/github\.com\/me\/shop\/actions\/runs\/1\/job\/12\nRun tests\n##\[error\]expected 2, got 3\ncleanup/);
    assert.equal(readFileSync(join(back.workspace as string, '.tcb', '.gitignore'), 'utf8'), '*\n');
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: back.workspace as string, encoding: 'utf8' }), '');
    h.set({ checks: PASS });
    // removed once checks pass (the task now waits before merge)
    await until(() => b.store.openDecisions(it.id).find((d) => d.ref === 'merge'), 20_000, 'the approval before merge');
    assert.ok(!existsSync(join(back.workspace as string, '.tcb', 'ci-failure.txt')));
    const { item } = await drive(b, it.id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
  } finally {
    await b.close();
  }
});

test('v3: a conflict at checks goes back to build with the base fetched', async () => {
  const h = v3Home({}, { checks: PENDING });
  const b = await start(h);
  try {
    const it = create(b, { level: 'hands_off' });
    await until(() => b.store.stepRuns(it.id).some((r) => r.stage === 'checks' && r.status === 'running'), 20_000, 'checks');
    const main = h.advanceMain();
    h.set({ prs: h.state().prs.map((p: Record<string, unknown>) => ({ ...p, mergeable: 'CONFLICTING' })) });
    const back = await until(() => (b.store.visits(it.id, 'build') === 2 ? b.e.mustItem(it.id) : null), 20_000, 'back to build');
    assert.match(back.carried.feedback as string, /^The step "checks" sent this back: https:\/\/github\.com\/me\/shop\/pull\/1 conflicts with main\. Rebase this branch onto origin\/main \(already fetched\)/);
    assert.equal(execFileSync('git', ['rev-parse', 'origin/main'], { cwd: back.workspace as string, encoding: 'utf8' }).trim(), main);
  } finally {
    await b.close();
  }
});

test('v3: a conflict at merge goes back to build with the base fetched', async () => {
  const h = v3Home({}, { merge: ['conflict'] });
  const b = await start(h);
  try {
    const it = create(b, { level: 'hands_off' });
    let main = '';
    const back = await until(
      () => {
        const cur = b.e.mustItem(it.id);
        if (!main && cur.stage === 'checks') main = h.advanceMain();
        return b.store.visits(it.id, 'build') === 2 ? cur : null;
      },
      20_000,
      'back to build',
    );
    assert.match(back.carried.feedback as string, /^The step "merge" sent this back: https:\/\/github\.com\/me\/shop\/pull\/1 conflicts with main\./);
    assert.equal(execFileSync('git', ['rev-parse', 'origin/main'], { cwd: back.workspace as string, encoding: 'utf8' }).trim(), main);
  } finally {
    await b.close();
  }
});

test('v3: a script that says fail goes back to on_fail with its reason', async () => {
  const flow = readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8').replace(
    '      - name: open pull request',
    "      - name: lint\n        script: \"if [ -e $TCB_WORKSPACE/linted ]; then echo pass; else touch $TCB_WORKSPACE/linted; echo 'fail: line 3 is too long'; fi\"\n      - name: open pull request",
  );
  const h = v3Home({ 'workflow.yaml': flow });
  const b = await start(h);
  try {
    const it = create(b, { level: 'hands_off' });
    const back = await until(() => (b.store.visits(it.id, 'build') === 2 ? b.e.mustItem(it.id) : null), 20_000, 'back to build');
    assert.equal(back.carried.feedback, 'The step "lint" sent this back: line 3 is too long');
    const { item } = await drive(b, it.id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
  } finally {
    await b.close();
  }
});

test('v3: a script with repeat_every waits until it says pass, and gives up as a technical problem', async () => {
  const flow = readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8')
    .replace('      - name: open pull request', '      - name: deploy wait\n        script: "test -e $TCB_WORKSPACE/ready && echo pass || echo not yet"\n        repeat_every: 10s\n        give_up_after: 2h\n      - name: open pull request')
    .replace('  normal:\n    default: true', '  normal:');
  const h = v3Home({ 'workflow.yaml': flow });
  const b = await start(h);
  try {
    const it = create(b, { level: 'hands_off' });
    await until(() => b.store.stepRuns(it.id).find((r) => r.stage === 'deploy wait' && r.outputs.last === 'not yet'), 20_000, 'polling');
    writeFileSync(join(b.e.mustItem(it.id).workspace as string, 'ready'), '');
    const { item } = await drive(b, it.id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
  } finally {
    await b.close();
  }
  const quick = readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8').replace('      - name: open pull request', '      - name: deploy wait\n        script: echo not yet\n        repeat_every: 10s\n        give_up_after: 30s\n      - name: open pull request');
  const h2 = v3Home({ 'workflow.yaml': quick });
  const b2 = await start(h2);
  try {
    const it = create(b2, { level: 'hands_off' });
    const asked = await until(() => (b2.e.mustItem(it.id).stage === ASK_STAGE ? b2.e.mustItem(it.id) : null), 20_000, 'asks the person');
    assert.match((asked.carried.stuck as { why: string }).why, /^"deploy wait" ran into a problem 4 times: no answer within PT30S/);
    assert.equal(b2.store.visits(it.id, 'build'), 1);
  } finally {
    await b2.close();
  }
});

test('v3: a technical problem retries with growing pauses, then asks the person, never on_fail', async () => {
  const h = v3Home({}, {});
  const b = await start(h);
  try {
    const it = create(b, { level: 'careful' });
    const d = await until(() => b.store.openDecisions(it.id).find((x) => x.kind === 'approval'), 20_000, 'the approval before open pull request');
    h.set({ down: 100 });
    b.e.decide(d.id, 'approve');
    const asked = await until(() => b.store.openDecisions(it.id).find((x) => x.kind === 'person' && x.ref === 'your call'), 20_000, 'asks the person');
    const runs = b.store.stepRuns(it.id).filter((r) => r.stage === 'open pull request');
    assert.equal(runs.length, 4);
    assert.ok(runs.every((r) => r.status === 'failed' && /error connecting to api\.github\.com/.test(r.error ?? '')));
    // 10s, 20s, 40s between tries (scaled down a thousand times)
    const gaps = runs.slice(1).map((r, i) => r.started_at - (runs[i].ended_at as number));
    assert.ok(gaps[0] >= 9 && gaps[1] >= 19 && gaps[2] >= 39, JSON.stringify(gaps));
    assert.deepEqual(asked.choices, ['try_again', 'skip', 'drop']);
    assert.match(asked.prompt ?? '', /^"open pull request" ran into a problem 4 times: gh pr view: error connecting to api\.github\.com/);
    assert.equal(b.store.visits(it.id, 'build'), 1);
    assert.equal(b.e.mustItem(it.id).carried.feedback, undefined);
    // GitHub is back: try again, and the step's approval is asked again
    h.set({ down: 0 });
    b.e.decide(asked.id, 'try_again');
    const { item, asked: approvals } = await drive(b, it.id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.deepEqual(approvals, ['open pull request', 'merge']);
  } finally {
    await b.close();
  }
});

test('v3: a closed pull request and checks past give_up_after are technical problems', async () => {
  const flow = readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8').replace('        give_up_after: 1h ', '        give_up_after: 1m ');
  const h = v3Home({ 'workflow.yaml': flow }, { checks: PENDING });
  const b = await start(h);
  try {
    const it = create(b, { level: 'hands_off' });
    const asked = await until(() => (b.e.mustItem(it.id).stage === ASK_STAGE ? b.e.mustItem(it.id) : null), 20_000, 'asks the person');
    assert.match((asked.carried.stuck as { why: string }).why, /^"checks" ran into a problem 4 times: the checks of https:\/\/github\.com\/me\/shop\/pull\/1 did not finish in time/);
    h.set({ prs: h.state().prs.map((p: Record<string, unknown>) => ({ ...p, state: 'CLOSED' })), checks: PASS });
    b.e.decide(b.store.openDecisions(it.id).find((x) => x.ref === 'your call')!.id, 'try_again');
    const again = await until(() => {
      const cur = b.e.mustItem(it.id);
      return cur.stage === ASK_STAGE && /was closed/.test((cur.carried.stuck as { why: string }).why) ? cur : null;
    }, 20_000);
    assert.equal(b.store.visits(it.id, 'build'), 1, again.name);
  } finally {
    await b.close();
  }
});

test('v3: max_tries asks the person to try again, skip or drop', async () => {
  const flow = readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8').replace('max_tries: 6 ', 'max_tries: 2 ');
  const fail = { outputs: { report: { summary: 'No.' }, verdict: { verdict: 'fail', notes: 'Still wrong.' } } };
  const h = v3Home({ 'workflow.yaml': flow });
  const b = await start(h);
  try {
    const it = create(b, { level: 'hands_off', mock: { review: [fail, fail, OK_REVIEW] } });
    const d = await until(() => b.store.openDecisions(it.id).find((x) => x.ref === 'your call'), 20_000, 'asks the person');
    assert.match(d.prompt ?? '', /^"build" has run 2 times, the most this flow allows \(max_tries\)\./);
    assert.deepEqual(d.choices, ['try_again', 'skip', 'drop']);
    // try again: build gets its tries back, and review is now over its own
    b.e.decide(d.id, 'try_again');
    const d2 = await until(() => b.store.openDecisions(it.id).find((x) => x.ref === 'your call' && x.id !== d.id), 20_000, 'asks again');
    assert.match(d2.prompt ?? '', /^"review" has run 2 times/);
    assert.equal(b.store.visits(it.id, 'build'), 1);
    // skip: on to the next step
    b.e.decide(d2.id, 'skip');
    const { item } = await drive(b, it.id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.equal(b.store.stepRuns(it.id).filter((r) => r.stage === 'review').length, 2);
  } finally {
    await b.close();
  }
  const h2 = v3Home({ 'workflow.yaml': flow });
  const b2 = await start(h2);
  try {
    const it2 = create(b2, { level: 'hands_off', mock: { review: [fail] } });
    const x = await until(() => b2.store.openDecisions(it2.id).find((y) => y.ref === 'your call'), 20_000, 'asks the person');
    b2.e.decide(x.id, 'drop');
    await until(() => b2.e.mustItem(it2.id).status === 'dropped');
  } finally {
    await b2.close();
  }
});

test('v3: without on_fail a no stops and asks the person', async () => {
  const flow = readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8').replace('    on_fail: build ', '   ');
  const h = v3Home({ 'workflow.yaml': flow });
  const b = await start(h);
  try {
    const fail = { outputs: { report: { summary: 'No.' }, verdict: { verdict: 'fail', notes: 'Wrong file.' } } };
    const it = create(b, { level: 'hands_off', mock: { review: [fail, OK_REVIEW] } });
    const d = await until(() => b.store.openDecisions(it.id).find((x) => x.ref === 'your call'), 20_000, 'asks the person');
    assert.match(d.prompt ?? '', /^"review" said no: Wrong file\./);
    b.e.decide(d.id, 'try_again');
    const { item } = await drive(b, it.id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
  } finally {
    await b.close();
  }
});

test('v3: open_pull_request reuses the open pull request and pushes a rebased branch with lease', async () => {
  const h = v3Home({}, { checks: PENDING });
  const b = await start(h);
  try {
    const it = create(b, { level: 'hands_off', mock: { build: BUILT } });
    await until(() => b.store.stepRuns(it.id).some((r) => r.stage === 'checks' && r.status === 'running'), 20_000, 'checks');
    const ws = b.e.mustItem(it.id).workspace as string;
    // the builder rewrote history (a rebase): the next push must replace the branch
    const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: ws, encoding: 'utf8' }).trim();
    writeFileSync(join(ws, 'a.txt'), 'one\n');
    g('add', '.');
    g('commit', '-q', '-m', 'one');
    h.set({ checks: RED });
    await until(() => b.store.visits(it.id, 'build') === 2, 20_000, 'back to build');
    g('commit', '-q', '--amend', '-m', 'one, again');
    h.set({ checks: PASS });
    const { item } = await drive(b, it.id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    const prs = h.state().prs;
    assert.equal(prs.length, 1);
    assert.ok(prs[0].edits >= 1);
    const remoteHead = execFileSync('git', ['--git-dir', join(h.remotes, 'me/shop.git'), 'log', '-1', '--format=%s', item.branch as string], { encoding: 'utf8' }).trim();
    assert.equal(remoteHead, 'one, again');
  } finally {
    await b.close();
  }
});

test('v3: a repository without checks passes after a minute', async () => {
  const h = v3Home({}, { checks: [], workflows: false });
  const b = await start(h);
  try {
    const { item } = await drive(b, create(b, { level: 'hands_off' }).id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    const run = b.store.stepRuns(item.id).find((r) => r.stage === 'checks' && r.status === 'passed');
    assert.match(JSON.stringify(run?.outputs), /has no checks to wait for/);
  } finally {
    await b.close();
  }
});

test('v3: merge tries again when the base just changed and passes only when merged', async () => {
  const flow = readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8').replace('method: squash', 'method: rebase');
  const h = v3Home({ 'workflow.yaml': flow }, { merge: ['base_modified', 'ok'] });
  const b = await start(h);
  try {
    const { item } = await drive(b, create(b, { level: 'hands_off' }).id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.equal(h.state().prs[0].method, '--rebase');
  } finally {
    await b.close();
  }
  const h2 = v3Home({}, { merge: ['refuse', 'refuse', 'refuse', 'refuse'] });
  const b2 = await start(h2);
  try {
    const it = create(b2, { level: 'hands_off' });
    const asked = await until(() => (b2.e.mustItem(it.id).stage === ASK_STAGE ? b2.e.mustItem(it.id) : null), 20_000, 'asks the person');
    assert.match((asked.carried.stuck as { why: string }).why, /^"merge" ran into a problem 4 times: GitHub refused the merge of https:\/\/github\.com\/me\/shop\/pull\/1: .*Required status check/);
    assert.equal(b2.store.visits(it.id, 'build'), 1);
  } finally {
    await b2.close();
  }
});

// ------------------------------------------------------------ levels and repositories (ENG-29, WF-27)

test('v3: a task naming a level the flow does not have is held until the person picks one', async () => {
  const h = v3Home();
  const b = await start(h);
  try {
    const it = create(b, { level: 'turbo' });
    const d = await until(() => b.store.openDecisions(it.id).find((x) => x.ref === 'level'), 10_000, 'asks for a level');
    assert.deepEqual(d.choices, ['careful', 'normal', 'hands_off']);
    assert.equal(b.store.stepRuns(it.id).length, 0);
    assert.equal(b.e.mustItem(it.id).autonomy, 'turbo');
    b.e.decide(d.id, 'hands_off');
    const { item, asked } = await drive(b, it.id);
    assert.equal(item.autonomy, 'hands_off');
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.deepEqual(asked, []);
  } finally {
    await b.close();
  }
});

test('v3: once work has started a level only changes to one that asks at least as much', async () => {
  const h = v3Home();
  const b = await start(h);
  try {
    const it = create(b, { level: 'normal', mock: { build: [[{ sleep: 600_000 }]] } });
    await until(() => b.store.stepRuns(it.id).length > 0, 10_000, 'work starts');
    await assert.rejects(runOp(b.e, it.id, { action: 'set_autonomy', args: ['hands_off'], reason: 't' }), /only change to one that asks you at least as much\. 'hands_off' does not ask before merge\./);
    await runOp(b.e, it.id, { action: 'set_autonomy', args: ['careful'], reason: 't' });
    assert.equal(b.e.mustItem(it.id).autonomy, 'careful');
    await assert.rejects(runOp(b.e, it.id, { action: 'set_autonomy', args: ['normal'], reason: 't' }), /does not ask before open pull request/);
  } finally {
    await b.close();
  }
});

test('v3: a bare repository name is looked up with the GitHub sign-in', async () => {
  const h = v3Home({}, { repos: [{ name: 'me/shop', base: 'trunk' }, { name: 'me/intents', base: 'main' }] });
  execFileSync('git', ['--git-dir', join(h.remotes, 'me/shop.git'), 'branch', 'trunk', 'main']);
  const b = await start(h);
  try {
    const { item } = await drive(b, create(b, { level: 'hands_off' }).id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.equal(item.base_branch, 'trunk');
    assert.equal(h.state().prs[0].base, 'trunk');
    assert.equal(h.state().prs[0].repo, 'me/shop');
  } finally {
    await b.close();
  }
});

test('v3: a bare name matching two repositories is asked, and one matching none says so', async () => {
  const h = v3Home({}, { repos: [{ name: 'me/shop', base: 'main' }, { name: 'other/shop', base: 'main' }] });
  const b = await start(h);
  try {
    const it = create(b, { level: 'hands_off' });
    const d = await until(() => b.store.openDecisions(it.id).find((x) => x.ref === 'repo'), 10_000, 'asks which repository');
    assert.deepEqual(d.choices, ['github:me/shop', 'github:other/shop']);
    b.e.decide(d.id, 'github:other/shop');
    const { item } = await drive(b, it.id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.equal(h.state().prs[0].repo, 'other/shop');
    const none = create(b, { level: 'hands_off', repo: 'nowhere' });
    const blocked = await until(() => (b.e.mustItem(none.id).status === 'blocked' ? b.e.mustItem(none.id) : null));
    assert.equal(blocked.blocked_reason, "No repository called 'nowhere' is among those your GitHub sign-in can reach. Give the task its repository as github:<owner>/<name>, then resume.");
  } finally {
    await b.close();
  }
});

test('v3: a full github name works without the lookup and gets its main branch from GitHub', async () => {
  const h = v3Home({}, { repos: [{ name: 'me/shop', base: 'main' }] });
  const b = await start(h);
  try {
    const { item } = await drive(b, create(b, { level: 'hands_off', repo: 'github:me/shop' }).id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.equal(item.base_branch, 'main');
  } finally {
    await b.close();
  }
});

// ------------------------------------------------------------ sources (WF-27)

test('v3: a plugin ticket carries its level and a refuse_reason keeps it out', async () => {
  const h = v3Home({
    'tickets.json': JSON.stringify([
      { ref: 'i-1', title: 'Ready one', repo: 'shop', acceptance: 'works', autonomy: 'careful', refuse_reason: '' },
      { ref: 'i-2', title: 'Not ready', repo: 'shop', acceptance: 'works', refuse_reason: 'it has no acceptance yet' },
    ]),
  });
  const b = await start(h);
  try {
    const { loadSource } = await import('../src/engine/sources.ts');
    // the source checks by itself when Towercab starts (ENG-21); a load now finds the same
    const r = await loadSource(b.e, 'intents');
    assert.deepEqual(r.refused, [{ ref: 'i-2', reason: 'it has no acceptance yet' }]);
    const it = await until(() => b.store.openItemForRef('intents', 'i-1'), 10_000, 'the ready ticket');
    assert.equal(b.store.openItemForRef('intents', 'i-2'), undefined);
    assert.equal(it.autonomy, 'careful');
    assert.equal(it.route, 'ship a change');
  } finally {
    await b.close();
  }
});

test('v3: a source starts the flow that names it, and New item asks what ask_for says', async () => {
  const h = v3Home();
  const b = await start(h);
  try {
    const it = b.e.create({ title: 'An idea', source: 'brainstorm' });
    assert.equal(it.route, 'write an intent');
    assert.equal(it.repo, 'intents');
    const by = Object.fromEntries(b.srv.state().system.sources.map((s) => [s.id, s]));
    assert.deepEqual(by.brainstorm.choose, []);
    assert.deepEqual(by['build now'].choose, ['repo', 'autonomy']);
    assert.equal(by['build now'].title, 'Build now');
  } finally {
    await b.close();
  }
});

test('v3: a flow with needs asks for what a task does not have', async () => {
  const h = v3Home();
  const b = await start(h);
  try {
    const it = b.e.create({ title: 'No acceptance', source: 'build now', repo: 'shop', autonomy: 'hands_off' });
    assert.equal(b.e.mustItem(it.id).stage, '@interview');
    assert.deepEqual(Object.keys(b.e.interviewMissing(b.e.mustItem(it.id))), ['acceptance']);
  } finally {
    await b.close();
  }
});

// ------------------------------------------------------------ agents (AGT-13, SAF-8)

test('v3: every agent can ask and reports what its step needs', async () => {
  const h = v3Home();
  const b = await start(h);
  try {
    const it = create(b, { level: 'hands_off', mock: { build: [[{ sleep: 600_000 }]] } });
    const s = await until(() => b.store.sessions(it.id).find((x) => x.role === 'step'), 10_000, 'the builder');
    const ctx = (await b.hub.tool(s.id, 'tcb_context', {})) as { outputs: Record<string, { required: string[] }>; prompt: string };
    assert.deepEqual(ctx.outputs.report.required, ['summary', 'title', 'body']);
    assert.match(ctx.prompt, /call tcb_submit with outputs report \{ summary, title, body \}/);
    assert.match(ctx.prompt, /If you need the owner .* ask once with tcb_ask/);
    const r = (await b.hub.tool(s.id, 'tcb_submit', { outputs: { report: { summary: 'x' } } })) as { ok: boolean; message: string };
    assert.equal(r.ok, false);
    assert.match(r.message, /title/);
    const asked = (await b.hub.tool(s.id, 'tcb_ask', { question: 'Which colour?' })) as { ok: boolean };
    assert.equal(asked.ok, true);
  } finally {
    await b.close();
  }
});

test('v3: a read-only agent must give notes with fail', async () => {
  const h = v3Home();
  const b = await start(h);
  try {
    const step = b.e.wf.stages.review.steps[0];
    assert.deepEqual(b.e.validateOutputs(step, { report: { summary: 's' }, verdict: { verdict: 'pass', notes: '' } }), []);
    assert.notDeepEqual(b.e.validateOutputs(step, { report: { summary: 's' }, verdict: { verdict: 'fail', notes: '' } }), []);
    assert.notDeepEqual(b.e.validateOutputs(step, { verdict: { verdict: 'pass', notes: '' } }), []);
  } finally {
    await b.close();
  }
});

test('v3: an agent sandbox is on unless sandbox: false', () => {
  const wf = loadWorkflowFile(v3Home().home).workflow!;
  assert.deepEqual(
    Object.values(wf.actors).map((a) => [a.id, (a as AgentActor).sandbox]),
    [
      ['builder', true],
      ['coordinator', true],
      ['intent-writer', false],
      ['reviewer', true],
    ],
  );
});

test('v3: parallel agents, conditions and person steps stay in version 2', () => {
  const flow = readFileSync(join(FIXTURE, 'workflow.yaml'), 'utf8').replace(
    '      - name: review\n        agent: reviewer',
    '      - name: review\n        agents: [reviewer, builder]\n      - name: decide\n        person: true\n      - name: docs\n        agent: builder\n        when: "item.docs"',
  );
  const msgs = loadWorkflowFile(v3Home({ 'workflow.yaml': flow }).home).diagnostics.map((d) => d.message);
  assert.ok(msgs.includes("The step 'review' has 'agents', which Towercab does not know. Use one of: name, agent, script, repeat_every, give_up_after, may_push, network, github, method."), msgs.join('\n'));
  assert.ok(msgs.some((m) => m.startsWith("The step 'decide' needs exactly one of agent, script or github")), msgs.join('\n'));
  assert.ok(msgs.some((m) => m.startsWith("The step 'docs' has 'when', which Towercab does not know.")), msgs.join('\n'));
});

test('v3: tcb validate and doctor read version 3', async () => {
  const h = v3Home();
  const out = execFileSync(process.execPath, ['src/cli/tcb.ts', '--home', h.home, 'validate'], { encoding: 'utf8' });
  assert.equal(out.trim(), 'ok: majid (7 steps, 2 flows)');
  const { githubHosts } = await import('../src/cli/doctor.ts');
  assert.deepEqual(githubHosts(loadWorkflowFile(h.home).workflow!, h.home), ['github.com']);
});

test('v3: the plain example runs with mock agents', async () => {
  const home = join(mkdtempSync(join(tmpdir(), 'tcb-plain-')), 'flow');
  cpSync(resolve('examples/plain'), home, { recursive: true });
  const b = await boot(home, { mock: false });
  try {
    const it = b.e.create({ title: 'Try a change', source: 'try it', autonomy: 'normal', fields: { acceptance: 'it works' } });
    const { item, asked } = await drive(b, it.id);
    assert.equal(item.status, 'done', item.blocked_reason ?? '');
    assert.deepEqual(asked, ['checks']);
  } finally {
    await b.close();
  }
});

// ------------------------------------------------------------ version 2 stays (WF-19)

test('v3: a version 2 flow still loads and runs as before', async () => {
  const { tmpHome, wf } = await import('./helpers.ts');
  const home = tmpHome(
    wf(`actors:
  agent: { adapter: claude }
stages:
  - id: build
    steps:
      - { id: make, actor: agent, prompt: prompts/p.md, output: { report: schemas/report.json } }
`),
  );
  const b = await boot(home);
  try {
    assert.equal(b.e.wf.version, 2);
    const it = b.e.create({ title: 't' });
    await until(() => b.e.mustItem(it.id).status === 'done', 10_000, 'done');
  } finally {
    await b.close();
  }
});
