import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { request } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { runOp } from '../src/engine/ops.ts';
import { smallest } from '../src/server/server.ts';
import { Sessions } from '../src/sessions.ts';
import { boot, tmpHome, until, wf } from './helpers.ts';

const YAML = wf(`actors:
  agent: { adapter: mock }
stages:
  - { id: a, gate: [{ approval: { id: G1 } }] }
`);

function raw(port: number, path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((res, rej) => {
    const r = request({ host: '127.0.0.1', port, path, headers }, (resp) => {
      resp.resume();
      res(resp.statusCode ?? 0);
    });
    r.on('error', rej);
    r.end();
  });
}

test('server: wrong token is 401', async () => {
  const b = await boot(tmpHome(YAML));
  try {
    const host = `127.0.0.1:${b.srv.port}`;
    assert.equal(await raw(b.srv.port, '/api/status', { host }), 401);
    assert.equal(await raw(b.srv.port, '/api/status?token=nope', { host }), 401);
    assert.equal(await raw(b.srv.port, '/api/status', { host, authorization: `Bearer ${b.srv.token}` }), 200);
    assert.equal(readFileSync(join(b.e.runDir, 'server.token'), 'utf8'), b.srv.token);
  } finally {
    await b.close();
  }
});

test('server: a restart keeps the token', async () => {
  const home = tmpHome(YAML);
  const first = await boot(home);
  const token = first.srv.token;
  await first.close();
  const second = await boot(home);
  try {
    assert.equal(second.srv.token, token);
  } finally {
    await second.close();
  }
  writeFileSync(join(home, 'run', 'server.token'), 'short');
  const third = await boot(home);
  try {
    assert.notEqual(third.srv.token, 'short');
  } finally {
    await third.close();
  }
});

test('server: a terminal open twice fits the smaller viewer', () => {
  assert.deepEqual(smallest([{ cols: 180, rows: 50 }, { cols: 80, rows: 60 }]), { cols: 80, rows: 50 });
  assert.deepEqual(smallest([undefined, { cols: 120, rows: 40 }]), { cols: 120, rows: 40 });
  assert.equal(smallest([undefined]), null);
});

test('server: foreign host or origin is 403', async () => {
  const b = await boot(tmpHome(YAML));
  try {
    const auth = `Bearer ${b.srv.token}`;
    assert.equal(await raw(b.srv.port, '/api/status', { host: 'evil.example', authorization: auth }), 403);
    assert.equal(await raw(b.srv.port, '/api/status', { host: `127.0.0.1:${b.srv.port}`, origin: 'http://evil.example', authorization: auth }), 403);
    assert.equal(await raw(b.srv.port, '/api/status', { host: `localhost:${b.srv.port}`, origin: `http://localhost:${b.srv.port}`, authorization: auth }), 200);
    assert.equal(b.srv.http.address() && (b.srv.http.address() as { address: string }).address, '127.0.0.1');
  } finally {
    await b.close();
  }
});

test('api: state lists sections and invalid banner', async () => {
  const home = tmpHome(YAML);
  const b = await boot(home);
  try {
    const it = b.e.create({ title: 'shown' });
    await until(() => b.store.openDecisions(it.id).length);
    let s = b.srv.state();
    assert.deepEqual(
      s.sections.map((x) => x.title),
      ['Needs you', 'Working', 'Waiting', 'Done'],
    );
    assert.equal(s.sections[0].items[0].reason, 'waits for your approval (G1)');
    assert.equal(s.sections[0].items[0].stage_title, 'a');
    assert.equal(s.your_move, 1);
    assert.equal(s.invalid, null);
    writeFileSync(join(home, 'workflow.yaml'), 'version: 2\nname: broken\n');
    assert.equal(b.e.reload().ok, false);
    s = b.srv.state();
    assert.ok(s.invalid?.some((l) => l.includes('E102')));
    // the last valid version keeps running
    assert.equal(s.workflow?.name, 't');
  } finally {
    await b.close();
  }
});

test('api: items leaves out cancelled items older than a day unless asked', async () => {
  const b = await boot(tmpHome(YAML));
  try {
    const DAY = 24 * 3600_000;
    const open = b.e.create({ title: 'open' });
    const end = async (title: string, action: 'cancel' | 'drop', ago: number) => {
      const it = b.e.create({ title });
      if (action === 'cancel') await runOp(b.e, it.id, { action: 'cancel', args: [], reason: 'duplicate' });
      else b.e.finish(it.id, 'dropped', 'not needed');
      b.hub.section(b.e.mustItem(it.id));
      b.store.setItemSection(it.id, 'done', Date.now() - ago);
      return `WI-${it.id}`;
    };
    const oldCancelled = await end('old cancelled', 'cancel', DAY + 60_000);
    const oldDropped = await end('old dropped', 'drop', 2 * DAY);
    const newCancelled = await end('new cancelled', 'cancel', 3600_000);
    const done = b.e.create({ title: 'old done' });
    b.e.finish(done.id, 'done', 'shipped');
    b.hub.section(b.e.mustItem(done.id));
    b.store.setItemSection(done.id, 'done', Date.now() - 3 * DAY);
    const keys = (rows: { key: string }[]) => rows.map((r) => r.key).sort();
    // by default the older cancelled and dropped items are out of the list; done items stay
    assert.deepEqual(keys(b.srv.items()), keys([{ key: `WI-${open.id}` }, { key: newCancelled }, { key: `WI-${done.id}` }]));
    // all=1, or asking for the status, brings them back; nothing is deleted
    assert.equal(b.srv.items(null, null, null, true).length, 5);
    assert.deepEqual(keys(b.srv.items(null, null, 'cancelled')), [oldCancelled, newCancelled].sort());
    assert.equal(b.store.items().length, 5);
    // the UI gets every Done item, each saying whether it is older
    const doneSec = b.srv.state().sections.find((x) => x.id === 'done');
    assert.deepEqual(doneSec?.items.filter((r) => r.old).map((r) => r.key).sort(), [oldCancelled, oldDropped].sort());
    assert.equal(doneSec?.items.length, 4);
  } finally {
    await b.close();
  }
});

test('mcp: tools listed by role', async () => {
  const b = await boot(tmpHome(YAML));
  try {
    const it = b.e.create({ title: 'mcp' });
    const coord = b.hub.coordId(it.id);
    await until(() => b.store.session(coord));
    const list = async (session: string, entry: string[]) => {
      const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...entry], {
        env: { ...process.env, TCB_URL: `http://127.0.0.1:${b.srv.port}`, TCB_TOKEN: b.srv.token, TCB_SESSION: session },
      });
      let out = '';
      p.stdout.on('data', (d) => {
        out += d;
      });
      p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })}\n`);
      p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
      p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'tcb_item', arguments: {} } })}\n`);
      await until(() => out.split('\n').filter(Boolean).length >= 3, 8000, 'mcp replies');
      p.kill();
      return out
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
    };
    const [init, tools, call] = await list(coord, ['src/cli/mcp.mjs']);
    assert.equal(init.result.serverInfo.name, 'tcb');
    // agents already running have the command in their settings
    const [, viaCommand] = await list(coord, ['src/cli/tcb.ts', 'mcp']);
    assert.deepEqual(viaCommand, tools);
    const names = tools.result.tools.map((t: { name: string }) => t.name);
    assert.ok(names.includes('tcb_op') && names.includes('tcb_spawn') && !names.includes('tcb_create'));
    assert.match(call.result.content[0].text, /"id": "WI-1"/);
  } finally {
    await b.close();
  }
});

test('sessions: output is captured and replayable', async () => {
  const b = await boot(tmpHome(wf(`actors:\n  agent: { adapter: mock }\n  s: { run: "echo hello-from-script" }\nstages: [{ id: a, steps: [{ id: x, actor: s }] }]\n`)));
  try {
    const it = b.e.create({ title: 'replay' });
    await until(() => b.e.mustItem(it.id).status === 'done');
    const row = b.store.sessions(it.id).find((s) => s.role === 'script');
    assert.ok(row);
    assert.match(b.e.sessions.replay(row.log), /hello-from-script/);
    assert.equal(row.exit_code, 0);
  } finally {
    await b.close();
  }
});

test('sessions: a typed line gets its Enter as a separate keystroke', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tcb-type-'));
  const s = new Sessions();
  // a tiny terminal program that reports every chunk of input it reads, as hex
  const live = s.spawn({ id: 't', argv: ['node', '-e', "process.stdin.setRawMode(true);process.stdin.on('data',d=>{console.log('<'+d.toString('hex')+'>');if(d.includes(13))process.exit(0)})"], cwd: dir, env: process.env as Record<string, string>, log: join(dir, 't.log') });
  await until(() => live.pid > 0);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(s.type('t', 'hello'), true);
  await live.exited;
  const chunks = [...live.tail.matchAll(/<([0-9a-f]+)>/g)].map((m) => m[1]);
  assert.deepEqual(chunks, ['68656c6c6f', '0d'], 'the text, then Enter on its own');
  assert.equal(s.type('gone', 'x'), false);
});
