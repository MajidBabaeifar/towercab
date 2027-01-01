import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RESTART_NOTE, buildLaunch } from '../src/adapters.ts';
import type { AgentActor } from '../src/config/types.ts';
import { boot, tmpHome, until, wf } from './helpers.ts';

const actor = (o: Partial<AgentActor> = {}): AgentActor => ({ id: 'a', kind: 'agent', adapter: 'claude', permissions: 'edit', args: [], per_level: {}, env: {}, push: false, network: false, secrets: false, keep_env: [], sandbox: false, ...o });
const base = { level: 'a2', prompt: 'do it', home: '/h', cwd: '/h/ws', env: { HOME: '/h', TCB_URL: 'http://127.0.0.1:1', TCB_TOKEN: 't', TCB_SESSION: 's1' }, disallowed: ['kubectl'], role: 'step' };

test('adapters: mock agent submits outputs', async () => {
  const b = await boot(
    tmpHome(
      wf(`actors:
  agent: { adapter: mock }
stages:
  - id: a
    steps: [{ id: x, actor: agent, prompt: prompts/p.md, output: { report: schemas/report.json } }]
`),
    ),
  );
  try {
    const it = b.e.create({ title: 'mock' });
    await until(() => b.e.mustItem(it.id).status === 'done');
    assert.deepEqual(b.store.stepRuns(it.id)[0].outputs, { report: { summary: 'mock' } });
  } finally {
    await b.close();
  }
});

test('adapters: codex refuses to launch', () => {
  assert.throws(() => buildLaunch({ ...base, actor: actor({ adapter: 'codex' }), adapter: 'codex' }), /declared but not built yet/);
  assert.throws(() => buildLaunch({ ...base, actor: actor({ adapter: 'opencode' }), adapter: 'opencode' }), /declared but not built yet/);
});

test('adapters: claude argv carries permission mode and mcp config', () => {
  const l = buildLaunch({ ...base, actor: actor({ model: 'opus', per_level: { a2: { permissions: 'auto' } } }), adapter: 'claude' });
  const at = (f: string) => l.argv[l.argv.indexOf(f) + 1];
  assert.equal(l.argv[0], 'claude');
  assert.equal(at('--model'), 'opus');
  assert.equal(at('--permission-mode'), 'auto');
  // review: auto mode, but no file edits
  const rv = buildLaunch({ ...base, actor: actor({ permissions: 'review' }), adapter: 'claude' });
  assert.equal(rv.argv[rv.argv.indexOf('--permission-mode') + 1], 'auto');
  assert.ok(JSON.parse(rv.argv[rv.argv.indexOf('--settings') + 1]).permissions.deny.includes('Edit'));
  const mcp = JSON.parse(at('--mcp-config'));
  assert.match(mcp.mcpServers.tcb.args.at(-1), /cli\/mcp\.mjs$/);
  assert.equal(mcp.mcpServers.tcb.env.TCB_SESSION, 's1');
  const settings = JSON.parse(at('--settings'));
  assert.equal(settings.permissions.allow[0], 'mcp__tcb');
  assert.ok(settings.permissions.deny.includes('Bash(gh:*)'));
  assert.ok(settings.permissions.deny.includes('Bash(kubectl:*)'));
  assert.ok(settings.permissions.deny.includes('Bash(git push:*)'));
  assert.equal(at('--session-id'), l.agentSession);
  assert.equal(l.argv.at(-1), 'do it');
  // resume continues the agent's own session and does not repeat the prompt
  const r = buildLaunch({ ...base, actor: actor(), adapter: 'claude', resume: 'abc', permissions: 'read_only' });
  assert.equal(r.argv[r.argv.indexOf('--resume') + 1], 'abc');
  assert.equal(r.argv[r.argv.indexOf('--permission-mode') + 1], 'default');
  const rs = JSON.parse(r.argv[r.argv.indexOf('--settings') + 1]);
  assert.ok(['Edit', 'Write', 'NotebookEdit'].every((t) => rs.permissions.deny.includes(t)));
  assert.ok(!settings.permissions.deny.includes('Edit'), 'an edit actor may edit');
  assert.ok(!r.argv.includes('do it'));
  // harmless commands need no OK (ENG-20); the flow adds its own; the deny list still wins
  const sa = buildLaunch({ ...base, actor: actor(), adapter: 'claude', allowed: ['npm test'] });
  const sset = JSON.parse(sa.argv[sa.argv.indexOf('--settings') + 1]);
  for (const c of ['Bash(git status:*)', 'Bash(git log:*)', 'Bash(cat:*)', 'Bash(npm test:*)']) assert.ok(sset.permissions.allow.includes(c), c);
  assert.ok(sset.permissions.deny.includes('Bash(git push:*)'));
  // resumed after a restart: a short note, not the prompt, so the agent carries on
  const rs2 = buildLaunch({ ...base, actor: actor(), adapter: 'claude', resume: 'abc', restarted: true });
  assert.equal(rs2.argv.at(-1), RESTART_NOTE);
  // a new try in an earlier conversation (context: continue) sends its prompt
  const c = buildLaunch({ ...base, actor: actor(), adapter: 'claude', resume: 'abc', continuing: true });
  assert.equal(c.argv[c.argv.indexOf('--resume') + 1], 'abc');
  assert.equal(c.argv.at(-1), 'do it');
});
