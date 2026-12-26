import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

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
