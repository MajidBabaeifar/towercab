import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkspace, diff, git, headCommit, noPushEnv } from '../src/workspace.ts';
import { boot, gitRepo, tmpHome, wf } from './helpers.ts';

test('workspace: worktree on the item branch', async () => {
  const home = tmpHome(
    wf(`actors:
  agent: { adapter: mock }
  hold: { run: "sleep 30" }
stages: [{ id: a, steps: [{ id: x, actor: hold }] }]
`).replace('workspace: none', 'workspace: worktree'),
  );
  gitRepo(join(home, 'repo'));
  const b = await boot(home);
  try {
    const it = b.e.create({ title: 'Orders Paging!', repo: 'repo' });
    assert.equal(it.branch, `tcb/${it.id}-orders-paging`);
    assert.equal(git(it.workspace as string, ['branch', '--show-current']), it.branch);
    assert.equal(it.workspace, join(home, 'run', 'ws', `WI-${it.id}`));
  } finally {
    await b.close();
  }
});

test('workspace: diff per item and per attempt', () => {
  const root = mkdtempSync(join(tmpdir(), 'tcb-ws-'));
  const repo = gitRepo(join(root, 'repo'));
  const ws = createWorkspace({ kind: 'worktree', repo, baseBranch: 'main', branch: 'tcb/1-x', dir: join(root, 'ws') });
  writeFileSync(join(ws.dir, 'a.txt'), 'one\n');
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: ws.dir, stdio: 'ignore' });
  g('add', '.');
  g('commit', '-q', '-m', 'one');
  const attemptBase = headCommit(ws.dir) as string;
  writeFileSync(join(ws.dir, 'b.txt'), 'two\n');
  const whole = diff(ws.dir, 'main');
  const attempt = diff(ws.dir, attemptBase);
  assert.match(whole, /a\.txt/);
  assert.match(whole, /\?\? b\.txt/);
  assert.doesNotMatch(attempt, /a\.txt/);
  assert.match(attempt, /\?\? b\.txt/);
  assert.match(diff(ws.dir, 'main', true), /a\.txt \| 1 \+/);
});

test('workspace: push is blocked', () => {
  const root = mkdtempSync(join(tmpdir(), 'tcb-push-'));
  const remote = join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  const repo = gitRepo(join(root, 'repo'));
  execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: repo });
  const env = { ...process.env, ...noPushEnv(join(root, 'run')) };
  const r = spawnSync('git', ['push', 'origin', 'main'], { cwd: repo, env, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  // nothing reached the remote
  assert.equal(spawnSync('git', ['rev-parse', '--verify', '-q', 'refs/heads/main'], { cwd: remote }).status, 1);
  // the hook refuses even an explicit push URL
  const r2 = spawnSync('git', ['push', remote, 'main'], { cwd: repo, env, encoding: 'utf8' });
  assert.notEqual(r2.status, 0);
});
