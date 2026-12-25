// The mock adapter (AGT-2): a scripted fake agent that talks to tcb through the same tools a real
// agent uses. Its script comes from the actor's `mock` file, the item's `mock.<step>` field, or a
// default that submits a minimal valid output.

import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const url = process.env.TCB_URL ?? '';
const token = process.env.TCB_TOKEN ?? '';
const session = process.env.TCB_SESSION ?? '';
const role = process.env.TCB_MOCK_ROLE ?? 'step';

async function tool(name: string, args: unknown = {}): Promise<Record<string, unknown>> {
  const r = await fetch(`${url}/api/agent/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-tcb-session': session },
    body: JSON.stringify(args),
  });
  return (await r.json()) as Record<string, unknown>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const scale = Number(process.env.TCB_TIME_SCALE ?? '1');

type Action =
  | { say: string }
  | { work: number }
  | { sleep: number }
  | { submit?: Record<string, unknown>; outcome?: string }
  | { ask: string }
  | { exit: number };

function schemaExample(s: Record<string, unknown> | undefined): unknown {
  if (!s) return {};
  if (s.const !== undefined) return s.const;
  if (Array.isArray(s.enum)) return s.enum.includes('pass') ? 'pass' : s.enum[0];
  if (s.default !== undefined) return s.default;
  const t = Array.isArray(s.type) ? s.type[0] : s.type;
  if (t === 'object' || s.properties) {
    const out: Record<string, unknown> = {};
    const props = (s.properties ?? {}) as Record<string, Record<string, unknown>>;
    for (const k of (s.required as string[] | undefined) ?? Object.keys(props)) out[k] = schemaExample(props[k]);
    return out;
  }
  if (t === 'array') return [];
  if (t === 'number' || t === 'integer') return (s.minimum as number) ?? 0;
  if (t === 'boolean') return true;
  return 'mock';
}

async function lines(onLine: (l: string) => Promise<void> | void) {
  process.stdin.setEncoding('utf8');
  let buf = '';
  for await (const chunk of process.stdin) {
    buf += chunk;
    let i = buf.search(/[\r\n]/);
    while (i >= 0) {
      const l = buf.slice(0, i);
      buf = buf.slice(i + 1);
      process.stdout.write('\r\n');
      if (l.trim()) await onLine(l.trim());
      i = buf.search(/[\r\n]/);
    }
    if (buf && !/[\r\n]/.test(buf)) process.stdout.write(chunk.replace(/[\r\n]/g, ''));
  }
}

async function host() {
  const who = role === 'global' ? 'global agent' : role === 'helper' ? 'helper' : 'coordinator';
  console.log(`[mock ${who}] ready. Type to talk; informs from tcb appear here.\r`);
  await lines(async (l) => {
    console.log(`[mock ${who}] noted: ${l.slice(0, 200)}\r`);
    if (role === 'coordinator' && /interview/i.test(l)) await interview();
  });
}

/** ENG-18: a mock coordinator answers the interview from the item's mock.interview, else with examples. */
async function interview() {
  const ctx = (await tool('tcb_context')) as { item?: { fields?: Record<string, unknown> }; interview?: { output: { fields: Record<string, unknown> } } };
  if (!ctx.interview) return;
  const m = (ctx.item?.fields?.mock as Record<string, { outputs?: Record<string, unknown> }> | undefined)?.interview;
  const fields = { ...(schemaExample(ctx.interview.output.fields) as Record<string, unknown>), ...((m?.outputs?.fields as Record<string, unknown> | undefined) ?? {}) };
  const r = await tool('tcb_submit', { outputs: { fields } });
  console.log(`[mock coordinator] interview: ${String(r.message ?? r.error ?? '')}\r`);
}

async function step() {
  const ctx = (await tool('tcb_context')) as {
    item?: { name?: string; fields?: Record<string, unknown> };
    stage?: string;
    step?: string;
    outputs?: Record<string, Record<string, unknown>>;
    outcomes?: string[];
    mock?: Action[] | Record<string, unknown>;
  };
  console.log(`[mock agent] ${ctx.item?.name ?? ''} · ${ctx.stage}/${ctx.step}\r`);
  let script: Action[] | undefined;
  if (process.argv[2]) {
    const all = parse(readFileSync(process.argv[2], 'utf8')) as Record<string, Action[]> | Action[];
    script = Array.isArray(all) ? all : (all[ctx.step ?? ''] ?? all.default);
  }
  // the item can steer the mock: fields.mock.<step> = {outcome, outputs} or a list of actions
  const m = ctx.mock;
  if (Array.isArray(m)) script = m;
  else if (m && typeof m === 'object') script = [{ say: 'working (item mock)' }, { sleep: 300 }, { submit: m.outputs as Record<string, unknown>, outcome: m.outcome as string }];
  script ??= [{ say: 'working' }, { sleep: 300 }, {}];
  for (const a of script) {
    if ('say' in a) console.log(`[mock agent] ${a.say}\r`);
    else if ('work' in a) {
      // like Claude Code's spinner line, gone once the work is done
      process.stdout.write('[mock agent] working (esc to interrupt)');
      await sleep(a.work / scale);
      process.stdout.write('\r\x1b[2K');
    }
    else if ('sleep' in a) await sleep(a.sleep / scale);
    else if ('ask' in a) console.log(`[mock agent] asked: ${JSON.stringify(await tool('tcb_ask', { question: a.ask }))}\r`);
    else if ('exit' in a) process.exit(a.exit);
    else {
      const outputs: Record<string, unknown> = {};
      for (const [k, s] of Object.entries(ctx.outputs ?? {})) outputs[k] = schemaExample(s);
      for (const [k, v] of Object.entries(a.submit ?? {})) outputs[k] = v;
      for (let i = 0; i < 20; i++) {
        const r = await tool('tcb_submit', { outputs, outcome: a.outcome });
        console.log(`[mock agent] submit: ${String(r.message ?? r.error ?? '')}\r`);
        if (r.retry_after_ms) {
          await sleep(Number(r.retry_after_ms));
          continue;
        }
        break;
      }
    }
  }
  // stay available until tcb stops the session
  await lines((l) => {
    console.log(`[mock agent] heard: ${l}\r`);
  });
}

(role === 'step' ? step() : host()).catch((e) => {
  console.error(`[mock agent] ${(e as Error).message}\r`);
  process.exit(1);
});
