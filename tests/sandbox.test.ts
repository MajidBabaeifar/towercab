import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { doctor } from '../src/cli/doctor.ts';
import { loadWorkflowText } from '../src/config/load.ts';
import type { AgentActor } from '../src/config/types.ts';
import { reachNote } from '../src/engine/engine.ts';
import { CLAUDE_PROTECTED, expandPath, findBwrap, NO_BWRAP, NOT_LINUX, planSandbox, probeSandbox, sandboxArgv } from '../src/sandbox.ts';
import { boot, gitRepo, tmpHome, until, wf } from './helpers.ts';

/** Whether this machine can run the real sandbox; where it cannot, the tests that need it are skipped. */
const real = probeSandbox().ok;
/** Real folders for the sandbox must not be under /tmp, which the sandbox replaces. */
const scratch = () => {
  mkdirSync(join(homedir(), '.cache'), { recursive: true });
  return mkdtempSync(join(homedir(), '.cache', 'tcb-test-sb-'));
};
const STAGES = `stages: [{ id: a, steps: [{ id: s, actor: agent, prompt: prompts/p.md, output: { report: schemas/report.json } }] }]\n`;
const agentOf = (yaml: string, id = 'agent') => loadWorkflowText(yaml, tmpHome('')).workflow?.actors[id] as AgentActor;

test('sandbox: the flow file turns it on for every agent or for one', () => {
  assert.equal(agentOf(wf(`actors:\n  agent: { adapter: mock }\n${STAGES}`)).sandbox, false);
  const all = wf(`security: { sandbox: { agents: true, write: ["~/.cargo"], hide: [private] } }\nactors:\n  agent: { adapter: mock }\n  open: { adapter: mock, sandbox: false }\n${STAGES}`);
  assert.equal(agentOf(all).sandbox, true);
  assert.equal(agentOf(all, 'open').sandbox, false);
  assert.deepEqual(loadWorkflowText(all, tmpHome('')).workflow?.security.sandbox, { agents: true, write: ['~/.cargo'], hide: ['private'] });
  assert.equal(agentOf(wf(`actors:\n  agent: { adapter: mock, sandbox: true }\n${STAGES}`)).sandbox, true);
  const bad = loadWorkflowText(wf(`security: { sandbox: { agents: yes-please, nope: 1 } }\nactors:\n  agent: { adapter: mock }\n${STAGES}`), tmpHome(''));
  assert.ok(bad.diagnostics.some((d) => d.severity === 'error' && /true or false/.test(d.message)));
  assert.ok(bad.diagnostics.some((d) => /nope/.test(d.message)));
  assert.match(reachNote(agentOf(all)), /You run in a sandbox/);
  assert.doesNotMatch(reachNote(agentOf(all, 'open')), /sandbox/);
});

test('sandbox: an agent of a task with several repositories can commit in each of them', () => {
  const root = mkdtempSync(join(tmpdir(), 'tcb-test-sb-'));
  try {
    const ws = join(root, 'ws');
    const repos = ['shop', 'web'].map((n) => {
      const repo = gitRepo(join(root, n));
      execFileSync('git', ['worktree', 'add', '-q', '-b', 'item', join(ws, n)], { cwd: repo });
      return repo;
    });
    const plan = planSandbox({ bwrap: '/usr/bin/bwrap', cwd: ws, checkouts: [join(ws, 'shop'), join(ws, 'web')], adapter: 'claude', push: false, secrets: false, write: [], hide: [], flowHome: root, cache: join(root, 'cache'), env: {}, home: join(root, 'home') });
    const argv = sandboxArgv(plan, ['x']);
    const has = (...seq: string[]) => argv.some((_, i) => seq.every((s, j) => argv[i + j] === s));
    assert.ok(has('--bind', ws, ws) && has('--chdir', ws));
    for (const r of repos) {
      assert.ok(has('--bind', join(r, '.git'), join(r, '.git')), `${r} takes commits`);
      for (const p of ['hooks', 'config']) assert.ok(has('--ro-bind', join(r, '.git', p), join(r, '.git', p)), `${r}'s ${p} stay read-only`);
      assert.ok(!has('--bind', r, r), 'the repository itself is not writable');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sandbox: secrets are hidden, and git hooks and Claude settings stay read-only', () => {
  const root = mkdtempSync(join(tmpdir(), 'tcb-test-sb-')); // only the command line is checked, nothing runs
  try {
    const home = join(root, 'home');
    const flowHome = join(root, 'flow');
    for (const d of ['.ssh', '.aws', '.config/gh', '.claude/skills', 'extra', 'private']) mkdirSync(join(home, d), { recursive: true });
    mkdirSync(join(flowHome, 'vault'), { recursive: true });
    for (const f of ['.netrc', '.npmrc', '.claude.json', '.claude/settings.json']) writeFileSync(join(home, f), '{}');
    const repo = gitRepo(join(root, 'repo'));
    const ws = join(root, 'ws');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'item', ws], { cwd: repo });
    const input = { bwrap: '/usr/bin/bwrap', cwd: ws, adapter: 'claude', push: false, secrets: false, write: ['~/extra'], hide: ['~/private', 'vault'], flowHome, cache: join(root, 'cache'), env: { SSH_AUTH_SOCK: '/run/user/0/ssh' }, home };
    const argv = sandboxArgv(planSandbox(input), ['claude', '--x']);
    const has = (...seq: string[]) => argv.some((_, i) => seq.every((s, j) => argv[i + j] === s));
    assert.deepEqual(argv.slice(-3), ['--', 'claude', '--x']);
    assert.ok(has('--ro-bind', '/', '/') && has('--tmpfs', '/tmp') && has('--unshare-pid') && has('--chdir', ws));
    for (const d of ['.ssh', '.aws', '.config/gh', 'private']) assert.ok(has('--tmpfs', join(home, d)), `${d} is hidden`);
    assert.ok(has('--tmpfs', join(flowHome, 'vault')), 'a relative hide entry is under the flow home');
    for (const f of ['.netrc', '.npmrc']) assert.ok(has('--ro-bind', '/dev/null', join(home, f)), `${f} is hidden`);
    for (const p of [ws, join(home, 'extra'), join(home, '.claude'), join(repo, '.git')]) assert.ok(has('--bind', p, p), `${p} is writable`);
    assert.ok(!has('--bind', join(root, 'cache'), join(root, 'cache')), 'a path that does not exist is left out');
    for (const p of [join(repo, '.git', 'hooks'), join(repo, '.git', 'config'), join(home, '.claude', 'settings.json'), join(home, '.claude', 'skills'), join(home, '.claude.json')]) assert.ok(has('--ro-bind', p, p), `${p} is read-only`);
    assert.ok(CLAUDE_PROTECTED.includes('hooks') && has('--unsetenv', 'SSH_AUTH_SOCK') && has('--unsetenv', 'DBUS_SESSION_BUS_ADDRESS'));
    // an actor that may push keeps what git and gh sign in with; one with secrets keeps every secret place
    const push = sandboxArgv(planSandbox({ ...input, push: true }), ['x']);
    const hid = (a: string[], p: string) => a.some((s, i) => (s === '--tmpfs' && a[i + 1] === p) || (s === '/dev/null' && a[i + 1] === p));
    assert.ok(!hid(push, join(home, '.ssh')) && !hid(push, join(home, '.config/gh')) && !hid(push, join(home, '.netrc')));
    assert.ok(hid(push, join(home, '.aws')) && hid(push, join(home, 'private')) && !push.includes('SSH_AUTH_SOCK'));
    const secrets = sandboxArgv(planSandbox({ ...input, secrets: true }), ['x']);
    assert.ok(!hid(secrets, join(home, '.aws')) && hid(secrets, join(home, 'private')));
    // a shell agent has no Claude state to write
    assert.ok(!sandboxArgv(planSandbox({ ...input, adapter: 'shell' }), ['x']).includes(join(home, '.claude')));
    assert.equal(expandPath('~/a', '/h', '/f'), '/h/a');
    assert.equal(expandPath('/abs', '/h', '/f'), '/abs');
    assert.equal(expandPath('rel', '/h', '/f'), '/f/rel');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sandbox: inside it a secret cannot be read and nothing outside the workspace can be written', { skip: !real && 'bubblewrap cannot start a sandbox on this machine' }, () => {
  assert.deepEqual(probeSandbox(), { ok: true, why: 'held' });
  const root = scratch();
  try {
    const home = join(root, 'home');
    mkdirSync(join(home, '.ssh'), { recursive: true });
    mkdirSync(join(home, 'extra'));
    writeFileSync(join(home, '.ssh', 'id'), 'the-key');
    writeFileSync(join(home, '.netrc'), 'the-password');
    const repo = gitRepo(join(root, 'repo'));
    const ws = join(root, 'ws');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'item', ws], { cwd: repo });
    const plan = planSandbox({ bwrap: findBwrap() as string, cwd: ws, adapter: 'shell', push: false, secrets: false, write: ['~/extra'], hide: [], flowHome: root, cache: join(root, 'cache'), env: {}, home });
    const sh = (script: string) => spawnSync(plan.bwrap, sandboxArgv(plan, ['/bin/sh', '-c', script]).slice(1), { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: home } });
    const r = sh(
      [
        `cat ${home}/.ssh/id ${home}/.netrc`,
        `echo x > ${home}/outside; echo x > ${repo}/README.md; echo x > ${repo}/.git/hooks/pre-commit; echo 'x' >> ${repo}/.git/config`,
        `echo in > new.txt && echo y > ${home}/extra/ok && echo t > /tmp/scratch`,
        `git add new.txt && git -c user.name=t -c user.email=t@example.invalid commit -q -m work && echo committed`,
        `ps -e | wc -l`,
      ].join('\n'),
    );
    assert.doesNotMatch(r.stdout, /the-key|the-password/);
    assert.match(r.stdout, /committed/, r.stderr);
    assert.ok(Number(r.stdout.trim().split('\n').at(-1)) < 8, 'the processes of the machine are not visible');
    assert.equal(existsSync(join(home, 'outside')), false);
    assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), 'hello\n');
    assert.equal(existsSync(join(repo, '.git', 'hooks', 'pre-commit')), false);
    assert.doesNotMatch(readFileSync(join(repo, '.git', 'config'), 'utf8'), /^x$/m);
    assert.equal(readFileSync(join(ws, 'new.txt'), 'utf8'), 'in\n');
    assert.equal(readFileSync(join(home, 'extra', 'ok'), 'utf8'), 'y\n');
    assert.equal(execFileSync('git', ['log', '-1', '--format=%s', 'item'], { cwd: repo, encoding: 'utf8' }).trim(), 'work');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sandbox: a sandboxed agent works with tcb as before', { skip: !real && 'bubblewrap cannot start a sandbox on this machine' }, async () => {
  const b = await boot(tmpHome(wf(`security: { sandbox: { agents: true } }\nactors:\n  agent: { adapter: mock }\n${STAGES}`)));
  try {
    const it = b.e.create({ title: 'boxed' });
    await until(() => b.e.mustItem(it.id).status === 'done', 15_000, 'the item to finish');
    const s = b.store.sessions(it.id).find((x) => x.role === 'step');
    assert.equal(s?.flags.sandbox, true);
    assert.equal(b.store.stepRuns(it.id)[0].status, 'passed');
  } finally {
    await b.close();
  }
});

test('sandbox: an agent that must be sandboxed does not start without one', async () => {
  assert.equal(probeSandbox(null).ok && process.platform === 'linux', false);
  if (process.platform === 'linux') assert.equal(probeSandbox(null).why, NO_BWRAP);
  assert.equal(probeSandbox('/usr/bin/bwrap', 'darwin').why, NOT_LINUX);
  const prev = process.env.TCB_BWRAP;
  process.env.TCB_BWRAP = '/nonexistent/bwrap';
  const b = await boot(tmpHome(wf(`actors:\n  agent: { adapter: mock, sandbox: true }\n${STAGES}`)));
  try {
    const it = b.e.create({ title: 'no box' });
    const run = await until(() => b.store.stepRuns(it.id).find((r) => r.status === 'failed'), 10_000, 'the step to fail');
    assert.match(run.error ?? '', /must run in the sandbox, and the sandbox cannot start/);
    assert.match(run.error ?? '', process.platform === 'linux' ? /bubblewrap \(bwrap\) is not installed.*sandbox: false/ : /needs Linux/);
    assert.equal(b.store.sessions(it.id).filter((s) => s.role === 'step').length, 0, 'nothing ran outside the sandbox');
  } finally {
    await b.close();
    if (prev === undefined) delete process.env.TCB_BWRAP;
    else process.env.TCB_BWRAP = prev;
  }
});

test('sandbox: a home folder that cannot be written fails the test with a sentence', () => {
  const prev = process.env.HOME;
  process.env.HOME = '/nonexistent/home';
  try {
    const p = probeSandbox('/usr/bin/bwrap', 'linux');
    assert.equal(p.ok, false);
    assert.match(p.why, /cannot make a folder under your home folder/);
  } finally {
    process.env.HOME = prev;
  }
});

test('sandbox: doctor checks it only for a flow that uses it', async () => {
  const names = async (yaml: string) => (await doctor(tmpHome(yaml))).map((c) => c.name);
  assert.ok(!(await names(wf(`actors:\n  agent: { adapter: mock }\n${STAGES}`))).includes('sandbox'));
  const prev = process.env.TCB_BWRAP;
  process.env.TCB_BWRAP = '/nonexistent/bwrap';
  try {
    const c = (await doctor(tmpHome(wf(`security: { sandbox: { agents: true } }\nactors:\n  agent: { adapter: mock }\n${STAGES}`)))).find((x) => x.name === 'sandbox');
    assert.equal(c?.state, 'fail');
    assert.match(c?.fix ?? '', /bubblewrap|Linux/);
  } finally {
    if (prev === undefined) delete process.env.TCB_BWRAP;
    else process.env.TCB_BWRAP = prev;
  }
});
