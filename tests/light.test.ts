import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Engine } from '../src/engine/engine.ts';
import { Hub } from '../src/engine/hub.ts';
import { runOp } from '../src/engine/ops.ts';
import { WfServer } from '../src/server/server.ts';
import { Store } from '../src/store.ts';
import { countReads, pretendLive, type Reads, seeded, T0 } from './seed.ts';

const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;

/** Runs a command of tcb with this input; what it printed, and how it ended. */
async function run(args: string[], input: string, env: Record<string, string>) {
  const p = spawn(process.execPath, args, { env: { ...process.env, ...env } });
  let out = '';
  let err = '';
  p.stdout.on('data', (d) => {
    out += d;
  });
  p.stderr.on('data', (d) => {
    err += d;
  });
  p.stdin.end(input);
  const code = await new Promise((r) => p.on('close', r));
  return { code, out, err };
}

test('light: the hook and the mcp helper load only their own small files', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'tcb-loads-')), 'loads');
  const loads = async (name: string, args: string[]) => {
    const file = `${log}-${name}`;
    const r = await run(['--import', './tests/fixtures/log-loads.mjs', ...args], '', { LOADS: file, TCB_URL: '' });
    assert.deepEqual(r, { code: 0, out: '', err: '' });
    return readFileSync(file, 'utf8').trim().split('\n').map((u) => relative(process.cwd(), fileURLToPath(u))).sort();
  };
  const own = ['src/cli/ask-server.mjs', 'src/cli/hook.mjs'];
  assert.deepEqual(await loads('hook', ['src/cli/hook.mjs']), own);
  assert.deepEqual(await loads('hook-command', ['src/cli/tcb.ts', 'hook', 'pretool']), [...own, 'src/cli/tcb.ts']);
  const mcp = ['src/cli/ask-server.mjs', 'src/cli/mcp.mjs'];
  assert.deepEqual(await loads('mcp', ['src/cli/mcp.mjs']), mcp);
  assert.deepEqual(await loads('mcp-command', ['src/cli/tcb.ts', 'mcp']), [...mcp, 'src/cli/tcb.ts']);
});

test('light: the hook allows, refuses and asks, and lets Claude Code decide when no server answers', async () => {
  let answer = '';
  let asked: { path?: string; session?: unknown; auth?: string; body: unknown } | null = null;
  const srv = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => {
      body += d;
    });
    req.on('end', () => {
      asked = { path: req.url, session: req.headers['x-tcb-session'], auth: req.headers.authorization, body: JSON.parse(body) };
      res.writeHead(answer.includes('error') ? 403 : 200).end(answer);
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const env = { TCB_URL: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, TCB_TOKEN: 'tok', TCB_SESSION: 's1' };
  const call = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'echo "é"' } });
  const says = (decision: string, why: string) => `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: why } })}\n`;
  const quiet = { code: 0, out: '', err: '' };
  try {
    for (const entry of [['src/cli/hook.mjs'], ['src/cli/tcb.ts', 'hook', 'pretool']]) {
      const hook = (a: unknown, input = call, e = env) => {
        answer = typeof a === 'string' ? a : JSON.stringify(a);
        return run(entry, input, e);
      };
      assert.deepEqual(await hook({ allow: true, decision: 'allow' }), { ...quiet, out: says('allow', 'tcb: allowed by the command mode') });
      assert.deepEqual(asked, { path: '/api/agent/tcb_can_edit', session: 's1', auth: 'Bearer tok', body: { tool: 'Bash', command: 'echo "é"' } });
      assert.deepEqual(await hook({ allow: true, decision: 'ask' }), { ...quiet, out: says('ask', 'tcb: this flow has no command modes, so Claude Code asks') });
      assert.deepEqual(await hook({ allow: true }), quiet);
      assert.deepEqual(await hook({ allow: false, reason: 'tcb: no' }), { code: 2, out: '', err: 'tcb: no\n' });
      assert.deepEqual(await hook({ allow: false }), { code: 2, out: '', err: 'tcb: not allowed\n' });
      // an error, an answer that is no JSON, no server at all, or no session of tcb: Claude Code decides
      assert.deepEqual(await hook({ error: 'unknown session' }), quiet);
      assert.deepEqual(await hook('not json'), quiet);
      assert.deepEqual(await hook('', call, { ...env, TCB_URL: 'http://127.0.0.1:1' }), quiet);
      assert.deepEqual(await hook('', call, { ...env, TCB_URL: '' }), quiet);
      const broken = await hook('', '{');
      assert.equal(broken.code, 1);
      assert.match(broken.err, /^tcb: .*JSON/);
    }
  } finally {
    srv.close();
  }
});

/** No statement may walk a whole table that history fills. */
function assertNoScans(store: Store, r: Reads) {
  for (const sql of r.sql)
    for (const step of store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
      assert.doesNotMatch(step.detail, /^SCAN (items|sessions|events|trail|step_runs|decisions|visits)\b/, sql);
}

/** What one more idle tick and one more page refresh read, with this many finished items and two agents running. */
function idleReads(finished: number) {
  const s = seeded(finished);
  try {
    pretendLive(s.e, 'wi4-build-1');
    pretendLive(s.e, 'wi4-coordinator');
    // the last item's coordinator ended with a message still waiting for it
    s.hub.queue(`wi${4 + finished}-coordinator`, 'finished', false, 4 + finished);
    const tick = () => {
      // a second later, so the tick looks at the sections too
      s.clock.t += 1000;
      (s.hub as unknown as { tick(): void }).tick();
    };
    tick();
    s.srv.state();
    const r = { tick: countReads(tick), state: countReads(() => void s.srv.state()) };
    assertNoScans(s.store, r.tick);
    assertNoScans(s.store, r.state);
    return r;
  } finally {
    s.close();
  }
}

test('light: an idle tick and a page refresh read no more with hundreds of finished items', () => {
  const few = idleReads(10);
  const many = idleReads(400);
  assert.ok(few.tick.calls > 0 && few.state.calls > 0);
  assert.equal(many.tick.calls, few.tick.calls);
  assert.equal(many.tick.rows, few.tick.rows);
  assert.equal(many.state.calls, few.state.calls);
  // the one thing a refresh reads about finished items is the list of their ids
  assert.equal(many.state.rows - few.state.rows, 390);
  assert.equal(many.tick.prepared + many.state.prepared, 0);
});

test('light: the page gets the same answer about open and finished items as before', () => {
  const s = seeded(15);
  try {
    // tests/fixtures/state.json is what the server answered for this store before finished items were kept
    const before = JSON.parse(readFileSync('tests/fixtures/state.json', 'utf8')) as unknown;
    assert.deepEqual(plain(s.srv.state()), before);
    assert.deepEqual(plain(s.srv.state()), before, 'and again, from what was kept');
  } finally {
    s.close();
  }
});

test('light: whatever changes about a finished item shows at the next refresh', async () => {
  const s = seeded(9);
  /** The answer of a server that has kept nothing. */
  const fresh = () => {
    const store = new Store(join(s.home, 'run', 'tcb.db'));
    const e = new Engine({ home: s.home, store, clock: s.clock, sessions: s.e.sessions });
    e.latest = s.e.latest;
    try {
      return plain(new WfServer(e, new Hub(e)).state());
    } finally {
      store.close();
    }
  };
  const id = 5; // finished 0, in the feed and among the last finished
  let last = plain(s.srv.state());
  const changed = async (what: string, change: () => unknown) => {
    await change();
    const now = plain(s.srv.state());
    assert.deepEqual(now, fresh(), what);
    assert.notDeepEqual(now, last, `${what}: the page shows it`);
    last = now;
  };
  try {
    const run = s.store.stepRuns(id)[0];
    await changed('renamed', () => runOp(s.e, id, { action: 'name', args: ['better name'], reason: 'clearer' }));
    await changed('a late report', () => s.store.patchStepRun(run.id, { outputs: { report: { summary: 'Merged it: https://example.com/x' } } }));
    await changed('an event', () => s.e.event(id, 'proposal_failed', { error: 'too late' }));
    await changed('its section', () => s.store.setItemSection(id, 'done', T0 - 3 * 3600_000));
    await changed('its coordinator runs', () => pretendLive(s.e, `wi${id}-coordinator`));
    await changed('and writes', () => {
      s.clock.t += 60_000;
    });
    await changed('and stops', () => s.e.sessions.live.delete(`wi${id}-coordinator`));
    await changed('a cancelled one grows old', () => {
      s.clock.t += 20 * 3600_000;
    });
    await changed('visited again', () => {
      s.store.setVisits(id, 'b', 3);
      s.store.addTrail(id, 'done', 0, 'again', s.clock.t);
    });
    await changed('open again', () => s.store.patchItem(id, { status: 'blocked', blocked_reason: 'reopened' }, s.clock.t));
    await changed('finished for good', () => s.store.patchItem(id, { status: 'done' }, s.clock.t));
  } finally {
    s.close();
  }
});
