// AGT-20, WF-47: agents start without the person's own Claude Code setup, unless the flow asks for it.

import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { buildLaunch } from '../src/adapters.ts';
import { claudeTranscript } from '../src/claude-trust.ts';
import { INTERVIEW_STAGE, loadWorkflowFile } from '../src/config/load.ts';
import type { AgentActor } from '../src/config/types.ts';
import { cloudTask } from '../src/engine/cloud-text.ts';
import { boot, tmpHome, until, wf } from './helpers.ts';

const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
/** A person's home with a setup of their own, whose CLAUDE.md is a link, and a workspace below it. */
function person(settings: unknown = {}) {
  const home = mkdtempSync(join(tmpdir(), 'tcb-person-'));
  write(join(home, 'rules/CLAUDE.md'), 'my own rules');
  mkdirSync(join(home, '.claude'));
  symlinkSync(join(home, 'rules/CLAUDE.md'), join(home, '.claude/CLAUDE.md'));
  write(join(home, '.claude/settings.json'), typeof settings === 'string' ? settings : JSON.stringify(settings));
  return { home, cwd: join(home, 'flow/run/ws/WI-1') };
}
const actor = (o: Partial<AgentActor> = {}): AgentActor => ({ id: 'a', kind: 'agent', adapter: 'claude', permissions: 'edit', args: [], per_level: {}, env: {}, push: false, network: false, secrets: false, keep_env: [], sandbox: false, ...o });
function launch(p: { home: string; cwd: string }, o: Partial<AgentActor> = {}, resume: string | null = null) {
  const l = buildLaunch({ actor: actor(o), adapter: 'claude', level: 'n', prompt: 'do it', home: '/h', cwd: p.cwd, env: { HOME: p.home }, disallowed: [], role: 'step', resume });
  return { ...l, settings: JSON.parse(l.argv[l.argv.indexOf('--settings') + 1]) };
}
const sources = (argv: string[]) => (argv.includes('--setting-sources') ? argv[argv.indexOf('--setting-sources') + 1] : null);

test("setup: an agent starts without the person's instructions, skills, hooks and memory", () => {
  const p = person({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'mine' }] }] }, model: 'opus', enabledPlugins: { mine: true } });
  for (const resume of [null, 'abc']) {
    const l = launch(p, {}, resume);
    assert.equal(sources(l.argv), 'project,local');
    assert.equal(l.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
    const out: string[] = l.settings.claudeMdExcludes;
    // the file, and the one its link leads to, which is the one Claude Code goes by
    for (const f of ['.claude/CLAUDE.md', 'rules/CLAUDE.md', '.claude/AGENTS.md', '.claude/rules/**', 'CLAUDE.md', 'flow/CLAUDE.md', 'flow/run/ws/CLAUDE.md']) assert.ok(out.includes(join(p.home, f)), f);
    assert.ok(!out.some((f) => f.startsWith(p.cwd)), "the workspace's own files stay");
    assert.deepEqual(Object.keys(l.settings.hooks), ['PreToolUse'], "only Towercab's check");
    assert.deepEqual([l.settings.model, l.settings.enabledPlugins], [undefined, undefined]);
  }
});

test("setup: what the person's settings refuse stays refused, and what they allow is not taken over", () => {
  const p = person({
    permissions: { allow: ['Bash(npm publish:*)'], deny: ['Bash(wc:*)', 'Read(/notes.txt)', 'Read(~/private/**)'], ask: ['Bash(make:*)'], denyInsteadOfPrompting: true },
    autoMode: { allow: ['anything'], hard_deny: ['$defaults', 'no deploys'] },
    apiKeyHelper: '/bin/key',
    cleanupPeriodDays: 365,
    env: { ANTHROPIC_BASE_URL: 'http://proxy', MY_OWN: '1' },
  });
  const l = launch(p);
  const { deny, allow, ask, denyInsteadOfPrompting } = l.settings.permissions;
  for (const r of ['Bash(wc:*)', 'Read(~/private/**)', `Read(/${join(p.home, '.claude/notes.txt')})`, 'Bash(gh:*)']) assert.ok(deny.includes(r), r);
  assert.ok(!allow.includes('Bash(npm publish:*)'));
  assert.deepEqual([ask, denyInsteadOfPrompting], [['Bash(make:*)'], true]);
  assert.deepEqual(l.settings.autoMode, { hard_deny: ['$defaults', 'no deploys'] });
  // how they sign in, and how long conversations are kept
  assert.deepEqual([l.settings.apiKeyHelper, l.settings.cleanupPeriodDays, l.env.ANTHROPIC_BASE_URL, l.env.MY_OWN], ['/bin/key', 365, 'http://proxy', undefined]);
  // rules that cannot be read are not taken for none
  assert.throws(() => launch(person('{ not json')), /cannot be read, so Towercab does not know which commands they refuse/);
});

test("setup: the person's sandbox and permission settings can make an agent stricter, never less strict", () => {
  const given = (settings: unknown) => {
    const p = person(settings);
    return { home: p.home, ...launch(p).settings };
  };
  // these would outrank a repository that turns its sandbox on
  const loose = given({
    permissions: { denyInsteadOfPrompting: false, blockReadsOutsideWorkingDirectories: false },
    sandbox: {
      enabled: false,
      failIfUnavailable: false,
      allowUnsandboxedCommands: true,
      autoAllowBashIfSandboxed: true,
      excludedCommands: ['docker'],
      enableWeakerNestedSandbox: true,
      filesystem: { allowWrite: ['/'], allowRead: ['~/.ssh'], disabled: true },
      network: { allowedDomains: ['*'], allowLocalBinding: true, strictAllowlist: false },
      credentials: { preset: 'none', envVars: [{ name: 'KEY', mode: 'allow' }] },
    },
  });
  assert.equal(loose.sandbox, undefined);
  assert.deepEqual([loose.permissions.denyInsteadOfPrompting, loose.permissions.blockReadsOutsideWorkingDirectories], [undefined, undefined]);

  const strict = given({
    permissions: { blockReadsOutsideWorkingDirectories: true },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: false,
      excludedCommands: ['docker'],
      filesystem: { denyRead: ['~/private', 'notes'], denyWrite: ['/etc'], allowWrite: ['/tmp'] },
      network: { deniedDomains: ['example.com'], allowedDomains: ['*'], strictAllowlist: true },
      credentials: { preset: 'standard', files: [{ path: '~/.key', mode: 'deny' }], envVars: [{ name: 'KEY', mode: 'mask', injectHosts: ['example.com'] }] },
    },
  });
  assert.equal(strict.permissions.blockReadsOutsideWorkingDirectories, true);
  assert.deepEqual(strict.sandbox, {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: false,
    filesystem: { denyRead: ['~/private', 'notes', join(strict.home, '.claude/notes')], denyWrite: ['/etc'] },
    network: { strictAllowlist: true, deniedDomains: ['example.com'] },
    credentials: { preset: 'standard', files: [{ path: '~/.key', mode: 'deny' }], envVars: [{ name: 'KEY', mode: 'deny' }] },
  });
});

test('setup: a flow turns the personal setup on for one agent or for all, and a wrong value is refused', () => {
  const on = launch(person({ permissions: { deny: ['Bash(wc:*)'] } }), { personal_setup: true });
  assert.equal(sources(on.argv), null);
  assert.deepEqual([on.settings.claudeMdExcludes, on.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY], [undefined, undefined]);

  const v3 = (all: string, one: string) => {
    const home = mkdtempSync(join(tmpdir(), 'tcb-setup-'));
    cpSync(resolve('tests/fixtures/v3'), home, { recursive: true });
    const edit = (f: string, how: (s: string) => string) => writeFileSync(join(home, f), how(readFileSync(join(home, f), 'utf8')));
    if (all) edit('settings.yaml', (s) => `personal_setup: ${all}\n${s}`);
    if (one) edit('agents/builder.md', (s) => s.replace(/^---\n/, `---\npersonal_setup: ${one}\n`));
    const r = loadWorkflowFile(home);
    return { got: ['builder', 'reviewer'].map((a) => !!(r.workflow?.actors[a] as AgentActor | undefined)?.personal_setup), said: r.diagnostics.map((d) => d.message).join('\n'), r };
  };
  assert.deepEqual(v3('', '').got, [false, false]);
  assert.ok(!JSON.stringify(v3('', '').r.workflow).includes('personal_setup'), 'an update alone makes no new version of the flow');
  assert.deepEqual(v3('', 'true').got, [true, false]);
  assert.deepEqual(v3('true', '').got, [true, true]);
  assert.deepEqual(v3('true', 'false').got, [false, true]);
  assert.match(v3('', 'mine').said, /The agent 'builder': personal_setup must be true or false\./);
  assert.match(v3('sometimes', '').said, /settings\.yaml: personal_setup must be true or false\./);

  const v2 = (security: string, one: string) => loadWorkflowFile(tmpHome(wf(`${security}actors:\n  agent: { adapter: mock${one} }\n  other: { adapter: mock }\nstages:\n  - { id: a, steps: [{ id: x, actor: agent, prompt: prompts/p.md }] }\n`)));
  const is = (r: ReturnType<typeof v2>) => ['agent', 'other'].map((a) => !!(r.workflow?.actors[a] as AgentActor).personal_setup);
  assert.deepEqual(is(v2('', ', personal_setup: true')), [true, false]);
  assert.deepEqual(is(v2('security: { personal_setup: true }\n', ', personal_setup: false')), [false, true]);
  assert.match(v2('', ', personal_setup: mine').diagnostics.map((d) => d.message).join('\n'), /personal_setup.*must be true or false/);
});

interface Started {
  session: string;
  argv: string[];
  memory?: string;
}
/** Runs an engine whose `claude` only writes down how it was started and stays open. */
async function recorded(yaml: string, fn: (b: Awaited<ReturnType<typeof boot>>, started: () => Started[]) => Promise<void>) {
  const prev = process.env.CLAUDE_CONFIG_DIR;
  const root = mkdtempSync(join(tmpdir(), 'tcb-started-'));
  process.env.CLAUDE_CONFIG_DIR = join(root, 'config');
  const log = join(root, 'log');
  mkdirSync(log);
  const fake = join(root, 'claude.mjs');
  writeFileSync(
    fake,
    `#!${process.execPath}
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(log)} + '/' + Date.now() + '-' + process.pid + '.json', JSON.stringify({ session: process.env.TCB_SESSION, argv: process.argv.slice(2), memory: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY }));
setTimeout(() => {}, 60_000);
`,
  );
  chmodSync(fake, 0o755);
  const b = await boot(tmpHome(yaml.replaceAll('FAKE', JSON.stringify([fake]))), { mock: false });
  const started = () =>
    readdirSync(log)
      .sort()
      .flatMap((f) => {
        try {
          return [JSON.parse(readFileSync(join(log, f), 'utf8')) as Started];
        } catch {
          return []; // still being written
        }
      });
  try {
    await fn(b, started);
  } finally {
    await b.close();
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
  }
}
const bare = (s: Started) => sources(s.argv) === 'project,local' && s.memory === '1' && JSON.parse(s.argv[s.argv.indexOf('--settings') + 1]).claudeMdExcludes.length > 0;
const YAML = wf('actors:\n  agent: { adapter: claude, command: FAKE }\nstages:\n  - { id: a, steps: [{ id: x, actor: agent, prompt: prompts/p.md }] }\n');

test('setup: it holds for a step, the coordinator, its helpers and the interview, and when one is resumed', async () => {
  await recorded(YAML, async (b, started) => {
    const it = b.e.create({ title: 'all of them' });
    const coord = b.hub.coordId(it.id);
    const of = (sid: string) => started().filter((s) => s.session === sid);
    await until(() => of(coord).length === 1 && started().length === 2, 10_000, 'the step and the coordinator');
    const helper = (await b.hub.tool(coord, 'tcb_spawn', { prompt: 'look' })) as { session: string };
    await until(() => of(helper.session).length === 1, 10_000, 'the helper');
    // resumed: its conversation is there, and began without the setup
    const conversation = b.store.session(coord)?.agent_session as string;
    write(claudeTranscript(b.e.mustItem(it.id).workspace ?? b.e.home, conversation), '{}\n');
    await b.hub.hibernate(coord);
    await b.hub.wake(coord);
    const again = await until(() => of(coord)[1], 10_000, 'the coordinator again');
    assert.equal(again.argv[again.argv.indexOf('--resume') + 1], conversation);
    assert.equal(started().length, 4);
    assert.ok(started().every(bare));
  });
  // the coordinator holds the interview
  const interview = wf('actors:\n  agent: { adapter: claude, command: FAKE }\ninterview: { actor: agent }\nstages:\n  - { id: a, needs: { size: how big }, steps: [{ id: x, actor: agent, prompt: prompts/p.md }] }\n');
  await recorded(interview, async (b, started) => {
    const it = b.e.create({ title: 'asked first' });
    const s = await until(() => started()[0], 10_000, 'the interview');
    assert.deepEqual([b.e.mustItem(it.id).stage, s.session], [INTERVIEW_STAGE, b.hub.coordId(it.id)]);
    assert.ok(bare(s));
  });
});

test('setup: a conversation that began with the personal setup is not gone on with', async () => {
  await recorded(YAML, async (b, started) => {
    const it = b.e.create({ title: 'an old one' });
    const coord = b.hub.coordId(it.id);
    const of = () => started().filter((s) => s.session === coord);
    await until(() => of().length === 1, 10_000, 'the coordinator');
    const old = b.store.session(coord)?.agent_session as string;
    write(claudeTranscript(b.e.mustItem(it.id).workspace ?? b.e.home, old), '{}\n');
    await b.hub.hibernate(coord);
    // as Towercab wrote it before it left the setup out: no mark
    b.store.patchSession(coord, { flags: { ...b.store.session(coord)?.flags, personal_setup: undefined } });
    await b.hub.wake(coord);
    const again = await until(() => of()[1], 10_000, 'the coordinator again');
    assert.ok(!again.argv.includes('--resume'));
    assert.notEqual(b.store.session(coord)?.agent_session, old);
    assert.match(again.argv.at(-1) as string, /You coordinate/, 'it gets its instructions again');
    assert.equal(b.store.session(coord)?.flags.personal_setup, false);
  });
});

test("setup: Towercab's own text says how to report and ask, and no way of working", async () => {
  const b = await boot(tmpHome(YAML.replace('command: FAKE', 'command: [claude]')));
  try {
    const it = b.e.create({ title: 'words' });
    const item = b.e.mustItem(it.id);
    const stage = b.e.flow(item.version_id).stages.a;
    const step = { ...stage.steps[0], output: { report: '@pr', verdict: '@verdict' } };
    const row = { code: 'claude/x', task: 't', given: 'c', repo: 'me/app' };
    const texts = [
      b.e.agentPrompt(item, stage, step),
      b.e.agentPrompt(item, stage, { ...step, session: { context: 'fresh', talk: 'required' } }),
      b.e.interviewPrompt(item),
      cloudTask({ item, stage, step, row, instructions: '', notes: [], why: '', logs: '', from: null, merge: [], shape: b.e.reportHints(step) }, false),
      JSON.stringify(b.e.outputSchema('@pr', item)),
    ];
    for (const t of texts) assert.doesNotMatch(t, /conventional commits|one (short )?question at a time|one at a time|you recommend|you suggest|suggest an answer|what changed and why/i);
    assert.match(texts[0], /call tcb_submit with outputs report \{ summary, title, body \}/);
    assert.match(texts[0], /ask once with tcb_ask\. The owner sees only that text, on a card; choices in a numbered list become buttons\./);
    assert.match(texts[1], /Ask your questions here as plain text, then stop and wait/);
  } finally {
    await b.close();
  }
});
