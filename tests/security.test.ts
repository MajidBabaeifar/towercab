import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadWorkflowText } from '../src/config/load.ts';
import { filterEnv } from '../src/sessions.ts';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildLaunch } from '../src/adapters.ts';
import type { AgentActor } from '../src/config/types.ts';
import type { SessionRow } from '../src/store.ts';
import { boot, gitRepo, tmpHome, wf } from './helpers.ts';

test('security: env deny filters secrets', () => {
  const out = filterEnv({ PATH: '/bin', GITHUB_TOKEN: 'x', MY_SECRET: 'y', DB_PASSWORD: 'z', OPENAI_API_KEY: 'k', AWS_REGION: 'eu', HOME: '/h' }, ['*TOKEN*', '*SECRET*', '*PASSWORD*', '*_KEY', 'AWS_*']);
  assert.deepEqual(Object.keys(out).sort(), ['HOME', 'PATH']);
});

test('security: unsafe agent args are refused', () => {
  const y = wf(`actors:
  agent: { adapter: claude, args: [--dangerously-skip-permissions] }
stages: [{ id: a }]
`);
  const r = loadWorkflowText(y, tmpHome(''));
  assert.ok(r.diagnostics.some((d) => d.code === 'E109'));
  const allowed = loadWorkflowText(y.replace('defaults:', 'security: { unsafe_agent_args: allow }\ndefaults:'), tmpHome(''));
  assert.ok(!allowed.diagnostics.some((d) => d.code === 'E109'));
});

test('security: claude sessions start in pre-trusted workspaces', async () => {
  const { mkdtempSync, readFileSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ownedByWf, trustFolder } = await import('../src/claude-trust.ts');
  const { boot, until } = await import('./helpers.ts');
  const cfgDir = mkdtempSync(join(tmpdir(), 'tcb-claude-cfg-'));
  const file = join(cfgDir, '.claude.json');
  writeFileSync(file, JSON.stringify({ theme: 'dark', projects: { '/elsewhere': { hasTrustDialogAccepted: false, lastCost: 1 } } }));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfgDir;
  // a stand-in for the claude CLI: `sh -c "sleep 30"` ignores the flags tcb adds
  const home = tmpHome(
    wf(`actors:
  agent: { adapter: claude, command: [sh, -c, "sleep 30"] }
stages: [{ id: a, gate: [{ approval: { id: G } }] }]
`),
  );
  const b = await boot(home, { mock: false });
  try {
    const it = b.e.create({ title: 'trusted' });
    await until(() => (JSON.parse(readFileSync(file, 'utf8')).projects[it.workspace as string] ?? {}).hasTrustDialogAccepted === true, 8000, 'trust entry');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(cfg.theme, 'dark');
    assert.deepEqual(cfg.projects['/elsewhere'], { hasTrustDialogAccepted: false, lastCost: 1 });
    // another Claude session rewrites the config from its own copy: the entry comes back while the session starts
    writeFileSync(file, JSON.stringify({ theme: 'dark', projects: { '/elsewhere': { hasTrustDialogAccepted: false, lastCost: 1 } } }));
    await until(() => (JSON.parse(readFileSync(file, 'utf8')).projects[it.workspace as string] ?? {}).hasTrustDialogAccepted === true, 2000, 'trust entry back');
  } finally {
    await b.close();
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
  }
  assert.equal(ownedByWf(home, join(home, 'run', 'ws', 'WI-1')), true);
  assert.equal(ownedByWf(home, '/home/someone/project'), false);
  assert.equal(ownedByWf(home, join(home, 'run', 'ws')), false);
  // an unreadable config is never overwritten
  writeFileSync(file, '{ broken');
  assert.equal(trustFolder('/x', file), false);
  assert.equal(readFileSync(file, 'utf8'), '{ broken');
});

test('security: agents do not inherit a parent Claude Code session', async () => {
  const { dropParentClaudeEnv } = await import('../src/engine/engine.ts');
  const inside = dropParentClaudeEnv({ CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_MESSAGING_SOCKET: '/s', CLAUDE_PID: '9', CLAUDE_CONFIG_DIR: '/c', CLAUDE_CODE_USE_BEDROCK: '1', PATH: '/bin' });
  assert.deepEqual(Object.keys(inside).sort(), ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CONFIG_DIR', 'PATH']);
  const outside = dropParentClaudeEnv({ CLAUDE_CODE_MAX_OUTPUT_TOKENS: '9', PATH: '/bin' });
  assert.deepEqual(Object.keys(outside).sort(), ['CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'PATH']);
});

const claudeActor = (push: boolean, network = false): AgentActor => ({ id: 'a', kind: 'agent', adapter: 'claude', permissions: 'edit', args: [], per_level: {}, env: {}, push, network, secrets: false, keep_env: [], sandbox: false });
const denyOf = (push: boolean, network = false): string[] => {
  const l = buildLaunch({ actor: claudeActor(push, network), adapter: 'claude', level: 'a1', prompt: 'p', home: '/h', cwd: '/h', env: { HOME: '/h' }, disallowed: [], role: 'step', push, network });
  return JSON.parse(l.argv[l.argv.indexOf('--settings') + 1]).permissions.deny;
};
const sessionRow = (push: boolean, network = false) => ({ id: 's', item_id: 1, role: 'step', name: 'build', flags: { permissions: 'edit', push, network } }) as unknown as SessionRow;

/** a repo with a bare remote; returns whether `git push` with this env reached it */
function pushes(env: Record<string, string>): boolean {
  const root = mkdtempSync(join(tmpdir(), 'tcb-push-'));
  const remote = join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  const repo = gitRepo(join(root, 'repo'));
  execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: repo });
  spawnSync('git', ['push', '-q', 'origin', 'main'], { cwd: repo, env, encoding: 'utf8' });
  return spawnSync('git', ['rev-parse', '--verify', '-q', 'refs/heads/main'], { cwd: remote }).status === 0;
}

test('security: a push actor can push and use gh', async () => {
  const b = await boot(tmpHome(wf(`actors:\n  agent: { adapter: mock }\nstages: [{ id: a }]\n`)));
  const prev = process.env.GH_TOKEN;
  process.env.GH_TOKEN = 'secret-for-gh';
  try {
    assert.equal(pushes(b.e.baseEnv(null, 's', true, { push: true })), true);
    assert.equal(b.e.baseEnv(null, 's', true, { push: true, keep: ['GH_TOKEN'] }).GH_TOKEN, 'secret-for-gh');
    const deny = denyOf(true);
    assert.ok(!deny.includes('Bash(gh:*)') && !deny.includes('Bash(git push:*)'));
    assert.ok(deny.includes('Bash(curl:*)') && deny.includes('Bash(git clone:*)'));
    assert.equal(b.hub.canEdit(sessionRow(true), { tool: 'Bash', command: 'git push -u origin HEAD && gh pr create --fill' }).allow, true);
    assert.equal(b.hub.canEdit(sessionRow(true), { tool: 'Bash', command: 'curl https://example.invalid' }).allow, false);
  } finally {
    if (prev === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = prev;
    await b.close();
  }
});

test('security: other actors still cannot push', async () => {
  const b = await boot(tmpHome(wf(`actors:\n  agent: { adapter: mock }\nstages: [{ id: a }]\n`)));
  const prev = process.env.GH_TOKEN;
  process.env.GH_TOKEN = 'secret-for-gh';
  try {
    assert.equal(pushes(b.e.baseEnv(null, 's', true)), false);
    assert.equal(b.e.baseEnv(null, 's', true).GH_TOKEN, undefined);
    const deny = denyOf(false);
    assert.ok(deny.includes('Bash(gh:*)') && deny.includes('Bash(git push:*)'));
    assert.equal(b.hub.canEdit(sessionRow(false), { tool: 'Bash', command: 'gh pr create' }).allow, false);
    assert.match(b.hub.canEdit(sessionRow(false), { tool: 'Bash', command: 'git push origin HEAD' }).reason ?? '', /push: true/);
  } finally {
    if (prev === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = prev;
    await b.close();
  }
});

test('security: a network actor can use remote tools', async () => {
  const b = await boot(tmpHome(wf(`actors:\n  agent: { adapter: mock }\nstages: [{ id: a }]\n`)));
  try {
    const deny = denyOf(false, true);
    assert.ok(!deny.includes('Bash(curl:*)') && !deny.includes('WebFetch') && !deny.includes('Bash(git clone:*)'));
    assert.ok(deny.includes('Bash(git push:*)'), 'pushing still needs push');
    assert.equal(b.hub.canEdit(sessionRow(false, true), { tool: 'Bash', command: 'curl -s https://example.invalid && git clone x && git fetch' }).allow, true);
    assert.match(b.hub.canEdit(sessionRow(false, true), { tool: 'Bash', command: 'git push origin HEAD' }).reason ?? '', /push: true/);
  } finally {
    await b.close();
  }
});

test('security: agent_access opens every actor', async () => {
  const r = loadWorkflowText(
    wf(`security: { agent_access: { push: true, network: true, secrets: true } }\nactors:\n  agent: { adapter: mock }\n  b: { adapter: mock, network: false }\n  s: { run: [echo] }\nstages: [{ id: a }]\n`),
    tmpHome(''),
  );
  assert.deepEqual(r.diagnostics.filter((d) => d.severity === 'error'), []);
  const a = r.workflow?.actors.agent as AgentActor;
  const bb = r.workflow?.actors.b as AgentActor;
  assert.deepEqual([a.push, a.network, a.secrets], [true, true, true]);
  assert.deepEqual([bb.push, bb.network, bb.secrets], [true, false, true]);
  assert.equal((r.workflow?.actors.s as { network: boolean }).network, true);
});

test('security: a secrets actor sees secret variables', async () => {
  const b = await boot(tmpHome(wf(`actors:\n  agent: { adapter: mock }\nstages: [{ id: a }]\n`)));
  const prev = process.env.MY_API_TOKEN;
  process.env.MY_API_TOKEN = 'shh';
  try {
    assert.equal(b.e.baseEnv(null, 's', true).MY_API_TOKEN, undefined);
    assert.equal(b.e.baseEnv(null, 's', true, { secrets: true }).MY_API_TOKEN, 'shh');
  } finally {
    if (prev === undefined) delete process.env.MY_API_TOKEN;
    else process.env.MY_API_TOKEN = prev;
    await b.close();
  }
});

test('security: only a saved conversation is resumed', async () => {
  const { mkdirSync, mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { canResume, claudeTranscript } = await import('../src/claude-trust.ts');
  const env = { CLAUDE_CONFIG_DIR: mkdtempSync(join(tmpdir(), 'tcb-claude-cfg-')) };
  const file = claudeTranscript('/h/run/ws/WI-4', 'abc', env);
  assert.equal(file, join(env.CLAUDE_CONFIG_DIR, 'projects', '-h-run-ws-WI-4', 'abc.jsonl'));
  assert.equal(canResume('/h/run/ws/WI-4', 'abc', env), false);
  mkdirSync(join(env.CLAUDE_CONFIG_DIR, 'projects', '-h-run-ws-WI-4'), { recursive: true });
  writeFileSync(file, '{}\n');
  assert.equal(canResume('/h/run/ws/WI-4', 'abc', env), true);
});
