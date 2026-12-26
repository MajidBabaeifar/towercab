import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { credentialArgs, DEFAULT_HOSTS, resolveRepo, syncRepo, type ResolvedRepo } from '../src/repos.ts';
import { boot, gitRepo, tmpHome, until, wf } from './helpers.ts';

const commit = (dir: string, file: string, text: string) => {
  writeFileSync(join(dir, file), text);
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: dir, stdio: 'ignore' });
  g('add', '.');
  g('commit', '-q', '-m', file);
};

/** A "host" on disk: <root>/octo/shop.git, fed from a working repo. Returns the working repo and the url. */
function localHost(): { root: string; work: string; url: string } {
  const root = mkdtempSync(join(tmpdir(), 'tcb-host-'));
  const work = gitRepo(join(root, 'work'));
  execFileSync('git', ['clone', '-q', '--bare', work, join(root, 'octo', 'shop.git')]);
  execFileSync('git', ['remote', 'add', 'origin', join(root, 'octo', 'shop.git')], { cwd: work });
  return { root, work, url: `file://${root}` };
}

/** The cache entry for `<url>/octo/shop` in a fresh run folder. */
function remote(url: string): Extract<ResolvedRepo, { kind: 'remote' }> {
  const run = mkdtempSync(join(tmpdir(), 'tcb-run-'));
  const r = resolveRepo('disk:octo/shop', { repos: {}, hosts: { disk: { id: 'disk', kind: 'github', url } } }, run, run);
  assert.equal(r.kind, 'remote');
  return r as Extract<ResolvedRepo, { kind: 'remote' }>;
}

const flow = (url: string, steps: string) =>
  wf(`hosts:
  disk: { kind: github, url: "${url}" }
repos:
  shop: { remote: "disk:octo/shop", base_branch: main }
actors:
  agent: { adapter: mock }
  run: { run: [sh, -c, "${steps}"] }
stages: [{ id: a, steps: [{ id: x, actor: run }] }]
`).replace('workspace: none', 'workspace: worktree');

test('repos: a name, a remote and a folder resolve', () => {
  const cfg = { repos: { shop: { id: 'shop', remote: 'github:octo/shop', base_branch: 'trunk' }, here: { id: 'here', path: 'checkouts/here' } }, hosts: {} };
  const named = resolveRepo('shop', cfg, '/h', '/h/run');
  assert.equal(named.kind, 'remote');
  assert.deepEqual(named.kind === 'remote' && [named.url, named.cache, named.base_branch], ['https://github.com/octo/shop.git', '/h/run/repos/github/octo/shop.git', 'trunk']);
  const direct = resolveRepo('github:octo/web.git', cfg, '/h', '/h/run');
  assert.equal(direct.kind === 'remote' && direct.name, 'octo/web');
  assert.deepEqual(resolveRepo('here', cfg, '/h', '/h/run'), { kind: 'local', path: '/h/checkouts/here', base_branch: undefined });
  assert.deepEqual(resolveRepo('demo-repo', cfg, '/h', '/h/run'), { kind: 'local', path: '/h/demo-repo' });
});

test('repos: a github host uses the gh sign-in for https', () => {
  assert.equal(DEFAULT_HOSTS.github.url, 'https://github.com');
  assert.deepEqual(credentialArgs('https://github.com/octo/shop.git'), ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential']);
  assert.deepEqual(credentialArgs('file:///tmp/octo/shop.git'), []);
});

test('repos: the first item clones and later items fetch', async () => {
  const h = localHost();
  const home = tmpHome(flow(h.url, 'sleep 30'));
  const b = await boot(home);
  try {
    const one = b.e.create({ title: 'one', repo: 'shop' });
    await until(() => b.e.mustItem(one.id).workspace, 10_000, 'first workspace');
    const types = (id: number) => b.store.events(id).map((e) => e.type);
    assert.ok(types(one.id).includes('repo_cloned'));
    assert.ok(existsSync(join(home, 'run', 'repos', 'disk', 'octo', 'shop.git', 'HEAD')));
    commit(h.work, 'new.txt', 'fresh\n');
    execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: h.work });
    const two = b.e.create({ title: 'two', repo: 'shop' });
    await until(() => b.e.mustItem(two.id).workspace, 10_000, 'second workspace');
    assert.ok(types(two.id).includes('repo_fetched'));
  } finally {
    await b.close();
  }
});

test('repos: the worktree starts from the fetched base', async () => {
  const h = localHost();
  const home = tmpHome(flow(h.url, 'sleep 30'));
  const b = await boot(home);
  try {
    const one = b.e.create({ title: 'one', repo: 'shop' });
    await until(() => b.e.mustItem(one.id).workspace, 10_000, 'first workspace');
    commit(h.work, 'new.txt', 'fresh\n');
    execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: h.work });
    const two = b.e.create({ title: 'two', repo: 'disk:octo/shop' });
    const ws = await until(() => b.e.mustItem(two.id).workspace, 10_000, 'second workspace');
    assert.equal(readFileSync(join(ws, 'new.txt'), 'utf8'), 'fresh\n');
    assert.ok(!existsSync(join(b.e.mustItem(one.id).workspace as string, 'new.txt')), 'the first item keeps its own base');
  } finally {
    await b.close();
  }
});

test("repos: a finished item's worktree is removed and its diff still shows", async () => {
  const h = localHost();
  const work = 'echo hi > made.txt && git add made.txt && git -c user.name=t -c user.email=t@example.invalid commit -qm made';
  const b = await boot(tmpHome(flow(h.url, work)));
  try {
    const it = b.e.create({ title: 'one', repo: 'shop' });
    const ws = await until(() => b.e.mustItem(it.id).workspace, 10_000, 'workspace');
    await until(() => b.e.mustItem(it.id).status === 'done', 10_000, 'done');
    const done = b.e.mustItem(it.id);
    assert.equal(done.workspace, null);
    assert.ok(!existsSync(ws));
    assert.match(b.e.diffOf(done, false, true), /made\.txt/);
  } finally {
    await b.close();
  }
});

test('repos: an unknown repo blocks the item with the reason', async () => {
  const h = localHost();
  const home = tmpHome(flow(h.url, 'sleep 30'));
  const b = await boot(home);
  try {
    const it = b.e.create({ title: 'lost', repo: 'nowhere' });
    await until(() => b.e.mustItem(it.id).status === 'blocked', 10_000, 'blocked');
    assert.match(b.e.mustItem(it.id).blocked_reason ?? '', /could not get repository nowhere: 'nowhere' is not one of the flow's repos/);
    assert.ok(b.store.events(it.id).some((e) => e.type === 'created'));
  } finally {
    await b.close();
  }
});

const withSetup = (url: string, setup: string) =>
  flow(url, 'sleep 30').replace('shop: { remote: "disk:octo/shop", base_branch: main }', `shop: { remote: "disk:octo/shop", base_branch: main, setup: [sh, -c, "${setup}"] }`);

test('repos: setup runs in each new workspace', async () => {
  const h = localHost();
  const b = await boot(tmpHome(withSetup(h.url, 'echo ready > .setup-done')));
  try {
    const it = b.e.create({ title: 'deps', repo: 'shop' });
    await until(() => b.store.activeStepRuns(it.id).some((r) => r.step === 'x'), 10_000, 'first step');
    const ws = b.e.mustItem(it.id).workspace as string;
    assert.equal(readFileSync(join(ws, '.setup-done'), 'utf8').trim(), 'ready');
    assert.ok(b.store.events(it.id).some((e) => e.type === 'setup'));
  } finally {
    await b.close();
  }
});

test('repos: a failing setup blocks the item', async () => {
  const h = localHost();
  const b = await boot(tmpHome(withSetup(h.url, 'echo no deps; exit 3')));
  try {
    const it = b.e.create({ title: 'broken deps', repo: 'shop' });
    await until(() => b.e.mustItem(it.id).status === 'blocked', 10_000, 'blocked');
    assert.match(b.e.mustItem(it.id).blocked_reason ?? '', /setup `sh -c echo no deps; exit 3` failed \(exit 3\)/);
  } finally {
    await b.close();
  }
});

test('repos: cancelling a task that waits behind another download of the same repository answers at once', async () => {
  const { createServer } = await import('node:net');
  const sockets = new Set<import('node:net').Socket>();
  // accepts the connection and never answers, so the first download never ends
  const server = createServer((sock) => {
    sockets.add(sock);
    sock.on('error', () => {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const r = remote(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  const first = new AbortController();
  const second = new AbortController();
  try {
    const one = syncRepo(r, { signal: first.signal, timeoutMs: 60_000 }).catch((e: unknown) => e);
    const two = syncRepo(r, { signal: second.signal, timeoutMs: 60_000 }).catch((e: unknown) => e);
    await new Promise((ok) => setTimeout(ok, 200));
    const t0 = Date.now();
    second.abort(new Error('cancelled'));
    const late = new Promise((ok) => setTimeout(() => ok('still waiting'), 3000));
    const res = await Promise.race([two, late]);
    assert.notEqual(res, 'still waiting', 'the cancelled task waited for the other download');
    assert.match(String(res), /cancelled/);
    assert.ok(Date.now() - t0 < 1000, `cancel took ${Date.now() - t0} ms`);
    first.abort(new Error('done'));
    await one;
  } finally {
    first.abort();
    for (const x of sockets) x.destroy();
    server.close();
  }
});

test('repos: a lock file left by a stopped fetch is removed, one that may be in use is kept', async () => {
  const h = localHost();
  const r = remote(h.url);
  assert.equal(await syncRepo(r), 'cloned');
  commit(h.work, 'new.txt', 'fresh\n');
  execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: h.work });
  await new Promise((ok) => setTimeout(ok, 20));
  // made after tcb's last git process in the clone ended: someone may hold it, so it stays
  const lock = join(r.cache, 'refs', 'remotes', 'origin', 'main.lock');
  writeFileSync(lock, '');
  await assert.rejects(syncRepo(r), (e: Error) => /^error: .*refs\/remotes\/origin\/main/.test(e.message));
  assert.ok(existsSync(lock));
  // tcb's fetch above has ended since, so nothing of tcb's can be holding it any more
  assert.equal(await syncRepo(r), 'fetched');
  assert.equal(existsSync(lock), false);
  const head = (dir: string, ref: string) => execFileSync('git', ['rev-parse', ref], { cwd: dir, encoding: 'utf8' }).trim();
  assert.equal(head(r.cache, 'origin/main'), head(h.work, 'main'));
});

test('repos: a slow clone that keeps making progress is not cut off', async () => {
  const h = localHost();
  const r = remote(h.url);
  // a git that takes longer than the limit, reporting progress all along when asked to
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = mkdtempSync(join(tmpdir(), 'tcb-slowgit-'));
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh
case " $* " in *" clone "*|*" fetch "*)
  for i in 1 2 3 4 5 6 7 8; do
    case " $* " in *" --progress "*) printf 'Receiving objects: %d%% (%d/8)\\r' $((i*12)) $i >&2 ;; esac
    sleep 0.1
  done ;;
esac
exec "${real}" "$@"
`,
  );
  chmodSync(join(bin, 'git'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    assert.equal(await syncRepo(r, { timeoutMs: 400 }), 'cloned');
    assert.equal(await syncRepo(r, { timeoutMs: 400 }), 'fetched');
  } finally {
    process.env.PATH = path;
  }
});
