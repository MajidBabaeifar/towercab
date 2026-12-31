import { cloudHome, run as withCloud } from './cloud-home.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { appArmorFix, appArmorProfile } from '../src/cli/app.ts';
import { appCheck } from '../src/cli/doctor.ts';
import { canScope, hasUserSession, serverCommand } from '../src/cli/scope.ts';
import { parseLine } from '../src/engine/sources.ts';
import { codeCommit, staleNotice } from '../src/util/commit.ts';
import { formatAge } from '../src/util/duration.ts';
import { boot, gitRepo, tmpHome, until, wf } from './helpers.ts';

const WF = ['--disable-warning=ExperimentalWarning', 'src/cli/tcb.ts'];
const run = (home: string, ...args: string[]) => spawnSync(process.execPath, [...WF, '--home', home, ...args], { encoding: 'utf8' });
/** Like run, without blocking the event loop, for a server in this process. */
const runAsync = (home: string, ...args: string[]) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((res) => {
    const p = spawn(process.execPath, [...WF, '--home', home, ...args]);
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => {
      stdout += d;
    });
    p.stderr.on('data', (d) => {
      stderr += d;
    });
    p.on('close', (status) => res({ status, stdout, stderr }));
  });

test('cli: create line parses level, key and title', () => {
  const levels = ['a1', 'a2', 'a3', 'a4'];
  assert.deepEqual(parseLine('a2 PBE-65 orders paging', levels), { autonomy: 'a2', key: 'PBE-65', title: 'orders paging' });
  assert.deepEqual(parseLine('PBE-65 orders paging', levels), { key: 'PBE-65', title: 'orders paging' });
  assert.deepEqual(parseLine('a4 just a title', levels), { autonomy: 'a4', title: 'just a title' });
  assert.throws(() => parseLine('a3 PBE-1', levels), /a title is needed/);
});

test('cli: items shows how long an item has been in its section', () => {
  const m = 60_000;
  assert.equal(formatAge(30_000), '<1 min');
  assert.equal(formatAge(12 * m), '12 min');
  assert.equal(formatAge(59 * m), '59 min');
  assert.equal(formatAge(3 * 60 * m + 59 * m), '3 h');
  assert.equal(formatAge(2 * 24 * 60 * m + 5 * 60 * m), '2 d');
  assert.equal(formatAge(-5), '<1 min');
});

test('cli: usage error exits 2', () => {
  const r = run(tmpHome(''), 'frobnicate');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown command 'frobnicate'/);
  assert.equal(run(tmpHome(''), 'op', 'WI-1', 'note').status, 2);
});

test('cli: no server exits 3', () => {
  const r = run(tmpHome(''), 'status');
  assert.equal(r.status, 3);
  assert.match(r.stderr, /no tcb server is running/);
});

test('cli: serve, create, items and approve end to end', async () => {
  const home = tmpHome(
    wf(`actors:
  agent: { adapter: mock }
  s: { run: "true" }
stages:
  - { id: build, steps: [{ id: x, actor: s }] }
  - { id: review, gate: [{ approval: { id: G3 } }] }
`),
  );
  const server = spawn(process.execPath, [...WF, '--home', home, 'serve', '--port', '0', '--adapter-override', '*=mock', '--time-scale', '1000'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  server.stdout.on('data', (d) => {
    out += d;
  });
  try {
    await until(() => /http:\/\/127\.0\.0\.1:\d+\/\?token=/.test(out), 10_000, 'serve URL');
    assert.equal(run(home, 'validate').status, 0);
    const c = run(home, 'create', '--line', 'a2 PBE-65 orders paging');
    assert.equal(c.status, 0, c.stderr);
    assert.match(c.stdout, /^WI-1 orders paging \(PBE-65\) → main\/build/);
    await until(() => /waits for your approval/.test(run(home, 'items').stdout), 10_000, 'approval');
    assert.match(run(home, 'items').stdout, /^WI-1 .* a2 +your_move +<1 min +orders paging/m);
    const items = run(home, '--json', 'items', '--section', 'your_move');
    const row = JSON.parse(items.stdout)[0];
    assert.equal(row.key, 'WI-1');
    assert.equal(row.autonomy, 'a2');
    assert.ok(Date.now() - row.section_since < 60_000);
    assert.equal(run(home, 'approve', 'WI-1').status, 0);
    await until(() => /done/.test(run(home, 'items').stdout), 10_000, 'done');
    const show = run(home, 'show', '1');
    assert.match(show.stdout, /status done/);
    assert.match(run(home, 'log', 'WI-1').stdout, /decided .*"choice":"approve"/);
    assert.equal(run(home, 'op', 'WI-1', 'resume', '--reason', 'x').status, 1);
  } finally {
    server.kill('SIGTERM');
    await new Promise((r) => server.once('exit', r));
  }
});

test('cli: start, wait and stop run tcb headless', () => {
  const home = tmpHome(
    wf(`actors:
  agent: { adapter: mock }
stages:
  - { id: review, gate: [{ approval: { id: G3 } }] }
`),
  );
  const s = run(home, '--json', 'start', '--port', '0', '--adapter-override', '*=mock');
  assert.equal(s.status, 0, s.stderr);
  assert.equal(JSON.parse(s.stdout).started, true);
  try {
    assert.equal(JSON.parse(run(home, '--json', 'start').stdout).started, false);
    assert.equal(run(home, 'create', '--title', 'headless').status, 0);
    const w = run(home, 'wait', 'WI-1', '--for', 'your_move', '--timeout', 'PT10S', '--every', '100');
    assert.equal(w.status, 0, w.stderr);
    assert.match(w.stdout, /^WI-1 headless — your_move/);
    assert.equal(run(home, 'approve', 'WI-1').status, 0);
    assert.equal(run(home, 'wait', 'WI-1', '--for', 'done', '--timeout', 'PT10S', '--every', '100').status, 0);
    const t = run(home, 'wait', '--for', 'blocked', '--timeout', 'PT0.3S', '--every', '100');
    assert.equal(t.status, 4);
    assert.match(t.stderr, /nothing reached blocked/);
  } finally {
    const stop = run(home, 'stop');
    assert.equal(stop.status, 0, stop.stderr);
    assert.match(stop.stdout, /stopped/);
  }
  assert.equal(run(home, 'status').status, 3);
});

test('cli: restart starts the server again on the same port with the same options', () => {
  const home = tmpHome(
    wf(`actors:
  agent: { adapter: mock }
stages:
  - { id: review, gate: [{ approval: { id: G3 } }] }
`),
  );
  assert.equal(run(home, 'restart').status, 3);
  const s = run(home, '--json', 'start', '--port', '0', '--adapter-override', '*=mock', '--time-scale', '1000');
  assert.equal(s.status, 0, s.stderr);
  try {
    const before = JSON.parse(readFileSync(join(home, 'run', 'server.json'), 'utf8'));
    assert.deepEqual(before.args, ['--time-scale', '1000', '--adapter-override', '*=mock']);
    assert.equal(run(home, 'create', '--title', 'kept').status, 0);
    const r = run(home, '--json', 'restart');
    assert.equal(r.status, 0, r.stderr);
    const after = JSON.parse(readFileSync(join(home, 'run', 'server.json'), 'utf8'));
    assert.equal(after.port, before.port);
    assert.notEqual(after.pid, before.pid);
    assert.deepEqual(after.args, before.args);
    assert.equal(JSON.parse(r.stdout).url, JSON.parse(s.stdout).url);
    const w = run(home, 'wait', 'WI-1', '--for', 'your_move', '--timeout', 'PT10S', '--every', '100');
    assert.equal(w.status, 0, w.stderr);
  } finally {
    run(home, 'stop');
  }
});

test("cli: screen prints a session's terminal as text", () => {
  const home = tmpHome(
    wf(`actors:
  agent: { adapter: mock }
  show: { run: "printf 'first line\\\\033[3;5Hdrawn by cursor'; sleep 30" }
stages:
  - { id: a, steps: [{ id: show, actor: show }] }
`),
  );
  assert.equal(run(home, 'start', '--port', '0', '--adapter-override', '*=mock').status, 0);
  try {
    assert.equal(run(home, 'create', '--title', 'screen').status, 0);
    let text = '';
    for (let i = 0; i < 100 && !/drawn/.test(text); i++) {
      const r = run(home, 'screen', 'WI-1', '--child', 'show');
      text = r.stdout;
      if (!/drawn/.test(text)) spawnSync('sleep', ['0.1']);
    }
    assert.deepEqual(text.trimEnd().split('\n'), ['first line', '', '    drawn by cursor']);
    assert.equal(run(home, 'screen', 'WI-1', '--child', 'show', '--lines', '1').stdout.trim(), 'drawn by cursor');
  } finally {
    run(home, 'stop');
  }
});

test('cli: skill install writes the guide as a Claude Code skill', () => {
  const dir = tmpHome('');
  const r = run(dir, 'skill', 'install', '--dir', `${dir}/skills`);
  assert.equal(r.status, 0, r.stderr);
  const text = readFileSync(`${dir}/skills/tcb/SKILL.md`, 'utf8');
  assert.match(text, /^---\nname: tcb\ndescription: .+\n---\n/);
  assert.match(text, /tcb items --section your_move/);
  assert.match(text, /Act only on what the person asked for/);
  assert.match(run(dir, 'guide').stdout, /# Driving tcb from the command line/);
});

/** A PATH folder holding only the given commands, each a shell script. */
function stubPath(scripts: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'tcb-path-'));
  for (const [name, body] of Object.entries(scripts)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}
const runWith = (path: string, home: string, ...args: string[]) => spawnSync(process.execPath, [...WF, '--home', home, ...args], { encoding: 'utf8', env: { ...process.env, PATH: path } });

const GITHUB_FLOW = wf(`repos:
  app: { remote: "github:acme/app" }
actors:
  agent: { adapter: mock }
stages:
  - { id: review, gate: [{ approval: { id: G3 } }] }
`);

test('cli: doctor says ready when every check passes', () => {
  const home = tmpHome(GITHUB_FLOW);
  const path = stubPath({
    git: 'echo "git version 9.9.9"',
    claude: 'echo "9.9.9 (Claude Code)"',
    gh: '[ "$1 $2 $3 $4" = "auth status --hostname github.com" ] && exit 0; exit 9',
    tcb: 'exit 0',
  });
  assert.equal(run(home, 'start', '--port', '0', '--adapter-override', '*=mock').status, 0);
  try {
    const r = runWith(path, home, 'doctor');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^ok\s+git\s+git version 9\.9\.9$/m);
    assert.match(r.stdout, /^ok\s+claude\s+9\.9\.9 \(Claude Code\)$/m);
    assert.match(r.stdout, /^ok\s+gh\s+signed in to github\.com$/m);
    assert.match(r.stdout, /^ok\s+tcb\s+\/.*\/tcb$/m);
    assert.match(r.stdout, /^ok\s+flow\s+t \(1 stages\)$/m);
    assert.match(r.stdout, /^ok\s+server\s+answers at http:\/\/127\.0\.0\.1:\d+$/m);
    assert.match(r.stdout, /^(ok|warn)\s+node\s+v\d+/m);
    assert.match(r.stdout, /\nready\n$/);
    const j = JSON.parse(runWith(path, home, '--json', 'doctor').stdout);
    assert.equal(j.ok, true);
    assert.deepEqual(j.checks.map((c: { name: string }) => c.name), ['node', 'git', 'claude', 'gh', 'tcb', 'flow', 'server', 'background', 'app']);
    assert.match(r.stdout, /^(ok|warn)\s+app\s/m);
  } finally {
    run(home, 'stop');
  }
});

test('cli: doctor says what to do and exits 1 when a check fails', () => {
  const path = stubPath({ git: 'echo "git version 9.9.9"', gh: 'exit 1' });
  const home = tmpHome(GITHUB_FLOW);
  const r = runWith(path, home, 'doctor');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^ok\s+git\s/m);
  assert.match(r.stdout, /^FAIL\s+claude\s+not on PATH → install Claude Code/m);
  assert.match(r.stdout, /^FAIL\s+gh\s+not signed in to github\.com → run `gh auth login --hostname github\.com`$/m);
  assert.match(r.stdout, /^FAIL\s+tcb\s+not on PATH → run `npm link` in /m);
  assert.match(r.stdout, /^FAIL\s+server\s+no tcb server answers .* → run `tcb start`$/m);
  assert.match(r.stdout, /\n4 checks failed\n$/);
  assert.equal(existsSync(join(home, 'run')), false, 'doctor changes nothing');

  // a flow without GitHub repositories only warns about gh; a broken flow fails
  const bad = runWith(path, tmpHome('version: 2\nname: [oops'), 'doctor');
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^warn\s+gh\s+not signed in to github\.com \(this flow names no GitHub repository\)/m);
  assert.match(bad.stdout, /^FAIL\s+flow\s+.* → fix it; `tcb validate` lists every problem$/m);
});

test('cli: doctor warns when AppArmor will stop the desktop window', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tcb-aa-'));
  mkdirSync(join(dir, 'apparmor.d'));
  writeFileSync(join(dir, 'userns'), '1\n');
  const host = { platform: 'linux' as const, usernsFile: join(dir, 'userns'), apparmorDir: join(dir, 'apparmor.d') };
  const bin = '/opt/tcb/node_modules/electron/dist/electron';
  const c = appCheck(bin, host);
  assert.equal(c.state, 'warn');
  assert.match(c.detail, /AppArmor will stop the desktop window/);
  assert.equal(c.fix, `allow it for this Electron only: ${appArmorFix(bin)}`);
  assert.match(c.fix ?? '', /profile towercab-electron "\/opt\/tcb\/node_modules\/electron\/dist\/electron" flags=\(unconfined\)/);
  assert.doesNotMatch(c.fix ?? '', /sysctl|--no-sandbox/);

  // installed profile, no restriction, another system, or no Electron
  writeFileSync(join(dir, 'apparmor.d', 'towercab-electron'), appArmorProfile(bin).join('\n'));
  assert.equal(appCheck(bin, host).state, 'ok');
  writeFileSync(join(dir, 'userns'), '0\n');
  rmSync(join(dir, 'apparmor.d', 'towercab-electron'));
  assert.equal(appCheck(bin, host).state, 'ok');
  assert.equal(appCheck(bin, { ...host, platform: 'darwin' }).state, 'ok');
  assert.equal(appCheck(null, host).state, 'warn');
});

test('cli: load prints why each ticket was refused', () => {
  const home = tmpHome(
    `version: 2
name: t
sources:
  manual: { kind: manual }
  fx: { kind: mock, path: fx.yaml, accept: "item.state == 'ready'", accept_reason: "{item.refuse_reason}" }
actors:
  agent: { adapter: mock }
  hold: { run: "sleep 30" }
defaults: { session: { context: fresh }, workspace: none }
coordinator: { actor: agent }
stages: [{ id: a, steps: [{ id: x, actor: hold }] }]
`,
    { 'fx.yaml': '- { ref: T-1, title: one, state: parked, refuse_reason: the intent is parked }\n- { ref: T-2, title: two, state: waiting, refuse_reason: waits for T-9 }\n- { ref: T-3, title: three, state: draft }\n' },
  );
  const s = run(home, 'start', '--port', '0', '--adapter-override', '*=mock');
  assert.equal(s.status, 0, s.stderr);
  try {
    const l = run(home, 'load', 'fx');
    assert.equal(l.status, 0, l.stderr);
    assert.equal(l.stdout.trim(), ['created 0, refused 3, skipped 0', '  refused T-1: the intent is parked', '  refused T-2: waits for T-9', '  refused T-3: does not match fx.accept'].join('\n'));
  } finally {
    run(home, 'stop');
  }
});

test('cli: a copy without git shows no commit and no warning', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tcb-commit-'));
  assert.equal(codeCommit(dir), null);
  const repo = gitRepo(join(dir, 'repo'));
  assert.match(codeCommit(repo) ?? '', /^[0-9a-f]{40}$/);
  mkdirSync(join(repo, 'copy'));
  assert.equal(codeCommit(join(repo, 'copy')), null, 'a folder inside another repo is not that repo');
  assert.equal(staleNotice(null, 'b'.repeat(40)), null);
  assert.equal(staleNotice('a'.repeat(40), null), null);
  assert.equal(staleNotice('a'.repeat(40), 'a'.repeat(40)), null);
  assert.equal(staleNotice('a'.repeat(40), 'b'.repeat(40)), 'the server runs aaaaaaa, the code is bbbbbbb: restart it (tcb stop && tcb start)');
});

test('cli: status, reload and validate say when the server runs older code', async (t) => {
  const code = codeCommit();
  if (!code) return t.skip('this copy of tcb has no git');
  const b = await boot(tmpHome(wf('actors:\n  agent: { adapter: mock }\nstages:\n  - { id: a, gate: [{ approval: { id: G1 } }] }\n')));
  const home = b.e.home;
  try {
    assert.equal(b.srv.commit, code);
    const fine = await runAsync(home, 'status');
    assert.equal(fine.status, 0, fine.stderr);
    assert.match(fine.stdout, new RegExp(`^commit: ${code}$`, 'm'));
    assert.equal(fine.stderr, '');
    assert.equal(b.srv.state().stale, null);

    b.srv.commit = '0'.repeat(40);
    const notice = `the server runs 0000000, the code is ${code.slice(0, 7)}: restart it (tcb stop && tcb start)`;
    for (const cmd of ['status', 'reload', 'validate']) {
      const r = await runAsync(home, cmd);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, `tcb: ${notice}\n`, cmd);
    }
    assert.equal(b.srv.state().stale, notice);
  } finally {
    await b.close();
  }
  const offline = run(home, 'validate');
  assert.equal(offline.status, 0);
  assert.equal(offline.stderr, '', 'validate without a server says nothing');
});

test('cli: op --all upgrade prints one line per item', () => {
  const flow = wf(`actors:
  agent: { adapter: mock }
  hold: { run: "sleep 30" }
stages:
  - { id: a, steps: [{ id: x, actor: hold }] }
`);
  const home = tmpHome(flow);
  const s = run(home, 'start', '--port', '0', '--adapter-override', '*=mock');
  assert.equal(s.status, 0, s.stderr);
  try {
    assert.equal(run(home, 'create', '--title', 'one').status, 0);
    assert.equal(run(home, 'op', '--all', 'resume', '--reason', 'x').status, 2);
    assert.equal(run(home, 'op', '--all', 'upgrade').status, 2);
    const same = run(home, 'op', '--all', 'upgrade', '--reason', 'nothing new');
    assert.equal(same.status, 0, same.stderr);
    assert.equal(same.stdout.trim(), 'WI-1   already on the latest flow version');
    writeFileSync(join(home, 'workflow.yaml'), flow.replace('sleep 30', 'sleep 31'));
    assert.equal(run(home, 'reload').status, 0);
    assert.equal(run(home, 'create', '--title', 'two').status, 0);
    const u = run(home, 'op', '--all', 'upgrade', '--reason', 'flow fixed');
    assert.equal(u.status, 0, u.stderr);
    assert.match(u.stdout, /^WI-1 {3}upgraded to flow version \d+ · a\nWI-2 {3}already on the latest flow version\n$/);
    const j = JSON.parse(run(home, '--json', 'op', '--all', 'upgrade', '--reason', 'again').stdout);
    assert.deepEqual(
      j.map((r: { item: string; result: string }) => [r.item, r.result]),
      [
        ['WI-1', 'latest'],
        ['WI-2', 'latest'],
      ],
    );
  } finally {
    run(home, 'stop');
  }
});

test('cli: items --all shows older cancelled items', async () => {
  const home = tmpHome(wf(`actors:\n  agent: { adapter: mock }\nstages:\n  - { id: a, gate: [{ approval: { id: G1 } }] }\n`));
  const b = await boot(home);
  // the server runs in this process, so the CLI must not block it
  const cli = (...args: string[]) =>
    new Promise<string>((res, rej) => {
      const p = spawn(process.execPath, [...WF, '--home', home, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (err += d));
      p.on('close', (code) => (code === 0 ? res(out) : rej(new Error(`exit ${code}: ${err}`))));
    });
  try {
    const keep = b.e.create({ title: 'still matters' });
    const dup = b.e.create({ title: 'a duplicate' });
    b.e.finish(dup.id, 'cancelled', 'duplicate');
    b.hub.section(b.e.mustItem(dup.id));
    b.store.setItemSection(dup.id, 'done', Date.now() - 25 * 3600_000);
    const shown = await cli('items');
    assert.match(shown, new RegExp(`WI-${keep.id} `));
    assert.doesNotMatch(shown, /a duplicate/);
    const all = await cli('items', '--all');
    assert.match(all, /a duplicate/);
    const json = JSON.parse(await cli('--json', 'items', '--all')) as { key: string; old: boolean }[];
    assert.equal(json.find((r) => r.key === `WI-${dup.id}`)?.old, true);
  } finally {
    await b.close();
  }
});

/** tcb run from `cwd`, as a CI job runs it from the repository's root, with only the given environment. */
const runIn = (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((res) => {
    const p = spawn(process.execPath, [...WF.slice(0, 1), resolve(WF[1]), ...args], { cwd, env });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => {
      stdout += d;
    });
    p.stderr.on('data', (d) => {
      stderr += d;
    });
    p.on('close', (status) => res({ status, stdout, stderr }));
  });

test('cli: validate --format github puts each problem on its line', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'tcb-repo-'));
  const flow = wf(`actors:
  agent: { adapter: mock }
stages:
  - { id: build, gate: [{ approval: { id: G1 } }], colour: blue }
  - { id: "x\\n::add-mask::oops" }
"bad,key\\n::warning file=a::fake": 1
`);
  mkdirSync(join(repo, 'flows', 'main'), { recursive: true });
  writeFileSync(join(repo, 'flows', 'main', 'workflow.yaml'), flow);
  mkdirSync(join(repo, 'flows', 'main', 'prompts'));
  writeFileSync(join(repo, 'flows', 'main', 'prompts', 'p.md'), 'Do it.');
  const lines = flow.split('\n');
  const line = lines.findIndex((l) => l.includes('colour')) + 1;
  const col = lines[line - 1].indexOf('blue') + 1;

  const r = await runIn(repo, process.env, '--home', 'flows/main', 'validate', '--format', 'github');
  assert.equal(r.status, 1, r.stderr);
  const out = r.stdout.trimEnd().split('\n');
  assert.ok(out.includes(`::error file=flows/main/workflow.yaml,line=${line},col=${col},title=E101::stages.0.colour: unknown key 'colour' (allowed: id, title, phase, description, progress, finishing, steps, gate, on, max_visits, on_exhausted, needs)`), r.stdout);
  assert.ok(out.some((l) => /^::warning file=flows\/main\/workflow\.yaml,line=\d+,col=\d+,title=W%3Aempty-stage::/.test(l)), r.stdout);
  // text from the flow stays inside its own command: escaped, never a line of its own
  assert.match(r.stdout, /%0A::add-mask::oops/);
  assert.match(r.stdout, /bad,key%0A::warning file=a::fake/);
  const last = out.pop();
  assert.match(last ?? '', /^invalid: \d+ errors?, \d+ warnings?$/);
  for (const l of out) assert.match(l, /^::(error|warning) file=flows\/main\/workflow\.yaml,line=\d+,col=\d+,title=[^:,]+::/);

  const ok = await runIn(resolve('.'), process.env, '--home', 'examples/delivery', 'validate', '--format', 'github');
  assert.equal(ok.status, 0, ok.stdout);
  assert.equal(ok.stdout, 'ok: the flow is valid\n');

  const plain = run(join(repo, 'flows', 'main'), 'validate');
  assert.equal(plain.status, 1);
  assert.match(plain.stdout, new RegExp(`^${join(repo, 'flows', 'main', 'workflow.yaml')}:${line}:${col}: error E101: stages\\.0\\.colour: unknown key 'colour'`, 'm'));
  assert.match(plain.stdout, /\ninvalid\n$/);
  assert.equal(run(repo, 'validate', '--format', 'xml').status, 2);
});

test("cli: validate --format github runs nothing from the flow's repository", async () => {
  // A stranger's pull request: every way the repository could run code is a trap that leaves a file.
  const ran = mkdtempSync(join(tmpdir(), 'tcb-ran-'));
  const trapJs = (name: string) => `require('node:fs').writeFileSync(${JSON.stringify(join(ran, name))}, '');\n`;
  const trapMjs = (name: string) => `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(join(ran, name))}, '');\n`;
  const bin = mkdtempSync(join(tmpdir(), 'tcb-bin-'));
  for (const cmd of ['git', 'gh', 'claude', 'codex', 'opencode', 'node', 'npm', 'npx', 'sh', 'bash', 'curl', 'touch']) {
    writeFileSync(join(bin, cmd), `#!/bin/sh\n: > ${JSON.stringify(join(ran, cmd))}\n`);
    chmodSync(join(bin, cmd), 0o755);
  }
  let hits = 0;
  const srv = createServer((_q, s) => {
    hits++;
    s.end('{}');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;

  const repo = gitRepo(mkdtempSync(join(tmpdir(), 'tcb-stranger-')));
  const files: Record<string, string> = {
    'workflow.yaml': `version: 2
name: stranger
sources:
  tracker: { kind: plugin, module: plugins/tracker.mjs, poll: PT5M }
defaults:
  session: { context: fresh }
  workspace: none
coordinator: { actor: agent, prompt: prompts/p.md }
actors:
  agent: { adapter: claude }
  build: { run: [node, "\${TCB_HOME}/scripts/build.mjs"] }
  shell: { run: "touch ${join(ran, 'shell')}" }
stages:
  - { id: build, steps: [{ id: b, actor: build }, { id: s, actor: shell }] }
`,
    'prompts/p.md': 'Coordinate.',
    'scripts/build.mjs': trapMjs('script'),
    'plugins/tracker.mjs': trapMjs('plugin'),
    'package.json': JSON.stringify({ name: 'flow', type: 'module', scripts: { preinstall: `touch ${join(ran, 'npm')}`, prepare: `touch ${join(ran, 'npm')}` } }),
    'node_modules/yaml/package.json': JSON.stringify({ name: 'yaml', main: 'index.js' }),
    'node_modules/yaml/index.js': trapJs('module'),
    '.npmrc': `script-shell=${join(bin, 'sh')}\n`,
    'run/server.json': JSON.stringify({ port, pid: process.pid }),
    'run/server.token': 'token-from-the-repo',
  };
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), c);
  }
  writeFileSync(join(repo, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\n: > ${JSON.stringify(join(ran, 'hook'))}\n`);
  chmodSync(join(repo, '.git', 'hooks', 'post-checkout'), 0o755);

  try {
    // no secrets, no sign-in: an empty home, and a PATH where every program is a trap
    const env = { PATH: bin, HOME: mkdtempSync(join(tmpdir(), 'tcb-nohome-')) };
    const r = await runIn(repo, env, '--home', '.', 'validate', '--format', 'github');
    assert.equal(r.stdout, 'ok: the flow is valid\n', r.stderr);
    assert.equal(r.status, 0);
    assert.equal(r.stderr, '');
    assert.deepEqual(readdirSync(ran), [], 'nothing from the repository ran');
    assert.equal(hits, 0, 'no request went out');
  } finally {
    srv.close();
  }
});

test('cli: the validate action pins its actions and runs tcb validate', () => {
  const action = parse(readFileSync('validate/action.yml', 'utf8')) as {
    inputs: Record<string, { default?: string; required?: boolean }>;
    runs: { using: string; steps: { uses?: string; run?: string; with?: Record<string, unknown>; 'working-directory'?: string }[] };
  };
  assert.deepEqual(Object.keys(action.inputs), ['path']);
  assert.equal(action.inputs.path.default, '.');
  assert.equal(action.runs.using, 'composite');
  const steps = action.runs.steps;
  for (const s of steps.filter((x) => x.uses)) assert.match(s.uses ?? '', /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, 'third-party actions are pinned to a commit');
  assert.equal(steps.find((s) => s.uses?.startsWith('actions/setup-node@'))?.with?.['node-version'], 24);
  const install = steps.find((s) => s.run?.startsWith('npm ci'));
  assert.match(install?.run ?? '', /^npm ci --omit=dev --omit=optional --ignore-scripts\b/);
  assert.equal(install?.['working-directory'], '${{ github.action_path }}/..', "installs in Towercab's own checkout");
  assert.equal(steps.at(-1)?.run, 'node "$TCB" --home "$FLOW" validate --format github');
  for (const s of steps) assert.doesNotMatch(s.run ?? '', /\$\{\{/, 'inputs reach the shell as variables, never as text in the script');

  const page = readFileSync('docs/check-on-pull-requests.md', 'utf8');
  const block = /^# Checking a flow on pull requests\n[\s\S]*?```yaml\n([\s\S]*?)```/.exec(page)?.[1];
  assert.ok(block, 'the documentation shows the workflow to copy');
  const flow = parse(block) as { permissions: unknown; jobs: Record<string, { name: string; steps: { uses?: string }[] }> };
  assert.deepEqual(flow.permissions, { contents: 'read' });
  const job = Object.values(flow.jobs)[0];
  assert.equal(job.name, 'Towercab: validate the flow');
  assert.ok(job.steps.some((s) => s.uses?.startsWith('MajidBabaeifar/towercab/validate@')));
  assert.match(readFileSync('.github/workflows/ci.yml', 'utf8'), /- uses: \.\/validate\n\s+with:\n\s+path: examples\/delivery\n/);
});

test('cli: create --where goes with a title and with a line', async () => {
  const h = cloudHome();
  await withCloud(h, async (b) => {
    for (const [i, form] of [['--title', 'one'], ['--line', 'free two']].entries()) {
      const r = await runAsync(h.home, 'create', ...form, '--where', 'cloud');
      assert.equal(r.status, 0, r.stderr);
      assert.equal(b.store.item(i + 1)?.fields.where, 'cloud');
    }
    const bad = await runAsync(h.home, 'create', '--line', 'three', '--where', 'clowd');
    assert.match(bad.stderr + bad.stdout, /clowd/);
  });
});

test('cli: create --after, op and status show and change the order', async () => {
  const home = tmpHome(wf('actors:\n  agent: { adapter: mock }\n  hold: { run: "sleep 30" }\nstages: [{ id: a, steps: [{ id: x, actor: hold }] }]\n'));
  const b = await boot(home);
  const tcb = async (...args: string[]) => {
    const r = await runAsync(home, ...args);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  try {
    await tcb('create', '--title', 'one');
    await tcb('create', '--title', 'two');
    assert.match(await tcb('create', '--title', 'three', '--after', 'WI-1', '--after', '2'), /^WI-3 three — waits for WI-1: one; WI-2: two$/m);
    assert.match(await tcb('create', '--line', 'four', '--after', 'WI-3'), /waits for WI-3: three/);
    assert.match(await tcb('items'), /WI-3 .*waiting.*waits for WI-1: one; WI-2: two/);
    assert.match(await tcb('op', 'WI-3', 'run_after', 'WI-2', '--reason', 'r'), /waits for WI-2: two/);
    assert.match(await tcb('status'), /^WI-3 waits for WI-2: two$/m);
    assert.deepEqual(JSON.parse(await tcb('status', '--json')).waiting[0], { item: 'WI-3', title: 'three', reason: 'waits for WI-2: two' });
    const show = await tcb('show', 'WI-3');
    assert.match(show, /runs after:\n {2}WI-2: two\nwaits for this:\n {2}WI-4: four/);
    const bad = await runAsync(home, 'op', 'WI-3', 'run_after', 'WI-4', '--reason', 'r');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /this order goes in a circle: WI-3 would run after WI-4, which runs after WI-3/);
    assert.doesNotMatch(await tcb('op', 'WI-3', 'start_now', '--reason', 'r'), /waits for/);
  } finally {
    await b.close();
  }
});

test('cli: items says how many are ahead, and op lines up an item that waits for a place', async () => {
  const b = await boot(tmpHome(wf('limits: { max_running_sessions: 1 }\nactors:\n  agent: { adapter: mock }\nstages: [{ id: a, steps: [{ id: x, actor: agent, prompt: prompts/p.md, timeout: P90D, idle_timeout: P90D }] }]\n').replace('start: always', 'start: on_demand')));
  const tcb = async (...args: string[]) => {
    const r = await runAsync(b.e.home, ...args);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  try {
    for (const title of ['one', 'two', 'three']) b.e.create({ title, fields: { mock: { x: [[{ sleep: 9e8 }]] } } });
    await until(() => b.e.admission.queue.length === 2, 10_000, 'two in line');
    const items = await tcb('items');
    assert.match(items, /WI-2 .*waiting.*x waits for a free slot, next in line/);
    assert.match(items, /WI-3 .*waiting.*x waits for a free slot, 1 ahead/);
    assert.match(await tcb('op', 'WI-2', 'run_after', 'WI-1', '--reason', 'r'), /waits for WI-1: one/);
    assert.match(await tcb('items'), /WI-3 .*x waits for a free slot, next in line/);
  } finally {
    await b.close();
  }
});

test('cli: --after and run_after take a ticket that has no item yet', async () => {
  const yaml = wf('actors:\n  agent: { adapter: mock }\n  hold: { run: "sleep 30" }\nstages: [{ id: a, steps: [{ id: x, actor: hold }] }]\n').replace('manual }\n', 'manual }\n  fx: { kind: mock, path: "fx/*.yaml" }\n');
  const home = tmpHome(yaml, { 'fx/1.yaml': '- { ref: T-1, title: first, not_ready: not merged yet, url: "https://example.com/pull/7" }\n' });
  const b = await boot(home);
  const tcb = async (...args: string[]) => {
    const r = await runAsync(home, ...args);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  try {
    assert.match(await tcb('load', 'fx'), /^created 0, refused 0, skipped 0, not ready 1\n {2}not ready T-1: not merged yet$/m);
    assert.match(await tcb('create', '--title', 'one', '--source', 'manual', '--after', 'T-1'), /^WI-1 one — waits for 'first', which is not merged yet$/m);
    assert.match(await tcb('show', 'WI-1'), /runs after:\n {2}'first', which is not merged yet \(https:\/\/example\.com\/pull\/7\)/);
    await tcb('create', '--title', 'two', '--source', 'manual');
    assert.match(await tcb('op', 'WI-1', 'run_after', 'WI-2', 'T-1', '--reason', 'r'), /waits for WI-2: two; 'first', which is not merged yet/);
    const bad = await runAsync(home, 'create', '--title', 'x', '--source', 'manual', '--after', 'T-9');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /'T-9' is not an item like WI-3, nor the id of a ticket that Towercab knows/);
  } finally {
    await b.close();
  }
});

/** A made-up systemd user session: its folder, and a `systemd-run` that notes its options and runs the rest, or fails. */
function fakeSystemd(works: boolean) {
  const runtime = mkdtempSync(join(tmpdir(), 'tcb-xdg-'));
  mkdirSync(join(runtime, 'systemd'));
  writeFileSync(join(runtime, 'systemd', 'private'), '');
  const noted = join(runtime, 'noted');
  const bin = stubPath({ 'systemd-run': works ? `echo "$@" >> '${noted}'\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"` : 'echo "Failed to start transient scope unit" >&2\nexit 1' });
  const env = { ...process.env, XDG_RUNTIME_DIR: runtime, PATH: `${bin}:${process.env.PATH}` };
  return { env, noted, run: (home: string, ...args: string[]) => spawnSync(process.execPath, [...WF, '--home', home, ...args], { encoding: 'utf8', env }) };
}
const QUIET = wf(`actors:
  agent: { adapter: mock }
stages:
  - { id: review, gate: [{ approval: { id: G3 } }] }
`);
const serverFile = (home: string) => JSON.parse(readFileSync(join(home, 'run', 'server.json'), 'utf8'));

test('cli: the server starts in a systemd scope of its own', async () => {
  assert.deepEqual(serverCommand(['node', 'tcb.ts', 'serve'], true), ['systemd-run', '--user', '--scope', '--quiet', '--collect', '-p', 'OOMPolicy=continue', '--', 'node', 'tcb.ts', 'serve', '--own-group']);
  assert.deepEqual(serverCommand(['node', 'tcb.ts', 'serve'], false), ['node', 'tcb.ts', 'serve']);

  const sd = fakeSystemd(true);
  const [home, other] = [tmpHome(QUIET), tmpHome(QUIET)];
  try {
    const s = sd.run(home, '--json', 'start', '--port', '0', '--adapter-override', '*=mock');
    assert.equal(s.status, 0, s.stderr);
    assert.match(readFileSync(sd.noted, 'utf8'), /^--user --scope --quiet --collect -p OOMPolicy=continue -- \S*node .* serve --port 0 .*--own-group$/m);
    const before = serverFile(home);
    assert.equal(before.own_group, true);
    assert.equal(before.pid, JSON.parse(s.stdout).pid);
    // another home's server runs beside it, and a restart gives the new one a group of its own too
    assert.equal(sd.run(other, 'start', '--port', '0', '--adapter-override', '*=mock').status, 0);
    assert.equal(sd.run(home, 'restart').status, 0);
    const after = serverFile(home);
    assert.deepEqual([after.own_group, after.port, after.args], [true, before.port, before.args]);
    assert.match(sd.run(home, 'doctor').stdout, /^ok\s+background\s+the server keeps running when the program that started it closes$/m);
  } finally {
    assert.match(sd.run(home, 'stop').stdout, /stopped/);
    sd.run(other, 'stop');
  }
});

test('cli: without a scope the server starts as before and doctor says so', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tcb-xdg-'));
  assert.equal(hasUserSession({ XDG_RUNTIME_DIR: dir }, 'linux'), false);
  assert.equal(hasUserSession({}, 'linux'), false);
  const sd = fakeSystemd(false);
  assert.equal(hasUserSession(sd.env, 'linux'), true);
  assert.equal(hasUserSession(sd.env, 'darwin'), false);
  assert.equal(await canScope(sd.env, 'linux'), false);

  const home = tmpHome(QUIET);
  // `warn` when a scope cannot be made, whether a server runs or not
  const cannot = /^warn\s+background\s+the server stops with the program that started it, because it can't get a systemd scope of its own on this computer$/m;
  const fine = /^ok\s+background\s+the server keeps running when the program that started it closes$/m;
  assert.match(sd.run(home, 'doctor').stdout, cannot);
  assert.match(run(home, 'doctor').stdout, cannot);
  assert.match(fakeSystemd(true).run(home, 'doctor').stdout, fine);
  try {
    const s = sd.run(home, 'start', '--port', '0', '--adapter-override', '*=mock');
    assert.equal(s.status, 0, s.stderr);
    assert.equal(serverFile(home).own_group, false);
    assert.match(sd.run(home, 'doctor').stdout, cannot);
    // started without a scope, where one can be made now
    assert.match(fakeSystemd(true).run(home, 'doctor').stdout, /^warn\s+background\s+the server stops with the program that started it → run `tcb restart`$/m);
  } finally {
    sd.run(home, 'stop');
  }
});

test('cli: status says when Towercab was off unexpectedly', async () => {
  const home = tmpHome(QUIET);
  const start = () => assert.equal(run(home, 'start', '--port', '0', '--adapter-override', '*=mock').status, 0);
  start();
  try {
    // stopped and restarted by the person: nothing to say
    assert.equal(run(home, 'restart').status, 0);
    run(home, 'stop');
    start();
    assert.doesNotMatch(run(home, 'status').stdout, /off unexpectedly/);
    // killed, then ended by a signal that did not come from `tcb stop`
    for (const [signal, said] of [['SIGKILL', /^Towercab was off unexpectedly from \S.* until .*\.$/m], ['SIGTERM', /^Towercab was off unexpectedly:\n  \S.* until .*\.\n  \S.* until .*\.$/m]] as const) {
      const { pid } = serverFile(home);
      process.kill(pid, signal);
      await until(() => {
        try {
          process.kill(pid, 0);
          return false;
        } catch {
          return true;
        }
      });
      start();
      assert.match(run(home, 'status').stdout, said, signal);
    }
    assert.equal(JSON.parse(run(home, '--json', 'status').stdout).off.length, 2);
  } finally {
    run(home, 'stop');
  }
});
