import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadWorkflowText } from '../src/config/load.ts';
import type { AgentActor, ScriptActor } from '../src/config/types.ts';
import { computeName } from '../src/engine/context.ts';
import { parseDuration } from '../src/util/duration.ts';
import { tmpHome, wf } from './helpers.ts';

const ACTORS = `actors:
  agent: { adapter: mock }
  sh: { run: "true" }
`;
const load = (yaml: string, home = tmpHome('')) => loadWorkflowText(yaml, home, 'workflow.yaml');
const codes = (yaml: string) => load(yaml).diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);
const msgs = (yaml: string) => load(yaml).diagnostics.map((d) => `${d.code} ${d.message}`).join('\n');

test('workflow: required keys are reported', () => {
  const r = load('description: nothing\n');
  const m = r.diagnostics.map((d) => d.message).join('\n');
  for (const k of ['version', 'name', 'actors', 'sources', 'stages']) assert.match(m, new RegExp(`^${k}`, 'm'));
  assert.match(msgs(`version: 2\nname: x\nsources: { m: { kind: manual } }\n${ACTORS}stages: [{ id: a, steps: [{ id: s, actor: sh }] }]\n`), /coordinator: is required in version 2/);
});

test('workflow: unknown top-level key is an error', () => {
  assert.match(msgs(wf(`${ACTORS}stages: [{ id: a }]\nfrobnicate: 1\n`)), /E101 frobnicate: unknown top-level key/);
});

test('workflow: autonomy levels carry descriptions and passes', () => {
  const y = wf(`${ACTORS}autonomy:\n  levels:\n    a1: { description: owner approves }\n    a2: { passes: [G1] }\n    a3: { passes: '*' }\nstages: [{ id: a, gate: [{ approval: { id: G1 } }] }]\n`);
  const w = load(y).workflow;
  assert.deepEqual(w?.autonomy.levels, ['a1', 'a2', 'a3']);
  assert.equal(w?.autonomy.defs.a1.description, 'owner approves');
  assert.deepEqual(w?.autonomy.defs.a2.passes, ['G1']);
  assert.equal(w?.autonomy.defs.a3.passes, '*');
  assert.deepEqual(load(wf(`${ACTORS}autonomy: { levels: [x, y] }\nstages: [{ id: a }]\n`)).workflow?.autonomy.defs.y, { passes: [] });
  assert.match(msgs(y.replace('passes: [G1]', 'passes: [G9]')), /E104 .*'G9' is not an approval id/);
});

test('workflow: global key points to the CLI', () => {
  assert.match(msgs(wf(`${ACTORS}stages: [{ id: a }]\nglobal: { actor: agent }\n`)), /E101 global: the global agent was removed.*tcb guide/);
});

test('workflow: version 1 file loads through the shim', () => {
  const r = load(`version: 1\nname: old\nsources: { m: { kind: manual } }\n${ACTORS}stages:\n  - id: a\n    steps: [{ id: s, actor: agent, prompt: prompts/p.md }]\n`);
  assert.ok(r.workflow, msgs(''));
  assert.equal(r.workflow.coordinator?.actor, 'agent');
  assert.equal(r.workflow.stages.a.steps[0].session?.context, 'fresh');
});

test('workflow: durations parse as ISO 8601', () => {
  assert.equal(parseDuration('PT30M'), 30 * 60_000);
  assert.equal(parseDuration('P2D'), 2 * 86_400_000);
  assert.equal(parseDuration('PT1.5S'), 1500);
  assert.throws(() => parseDuration('30m'), /not an ISO 8601 duration/);
  assert.match(msgs(wf(`${ACTORS}stages: [{ id: a, steps: [{ id: s, actor: sh, timeout: 10min }] }]\n`)), /E105/);
});

test('workflow: path leaving the home is an error', () => {
  assert.match(msgs(wf(`${ACTORS}stages:\n  - id: a\n    steps: [{ id: s, actor: agent, prompt: ../../etc/passwd }]\n`)), /E106 .*leaves the home/);
});

test('workflow: extends merges a template under local keys', () => {
  const r = load(wf(`${ACTORS}templates:\n  loop: { max_visits: 3, title: From template, on_exhausted: done }\nstages:\n  - { id: a, extends: loop, title: Mine, steps: [{ id: s, actor: sh }] }\n`));
  assert.ok(r.workflow, msgs(''));
  assert.equal(r.workflow.stages.a.max_visits, 3);
  assert.equal(r.workflow.stages.a.title, 'Mine');
});

test('workflow: variables are substituted', () => {
  const r = load(wf(`${ACTORS}variables: { n: 4, who: me }\nstages:\n  - { id: a, title: "for \${var.who}", max_visits: "\${var.n}", steps: [{ id: s, actor: sh }] }\n`));
  assert.ok(r.workflow);
  assert.equal(r.workflow.stages.a.title, 'for me');
  assert.equal(r.workflow.stages.a.max_visits, 4);
  assert.match(msgs(wf(`${ACTORS}stages: [{ id: a, title: "\${var.nope}" }]\n`)), /unknown variable var.nope/);
});

test('workflow: actor kind follows its keys', () => {
  const r = load(wf(`actors:\n  agent: { adapter: mock }\n  sh: { run: [echo, hi] }\n  me: { human: true }\nstages: [{ id: a, steps: [{ id: s, actor: sh }] }]\n`));
  assert.ok(r.workflow);
  assert.deepEqual(Object.values(r.workflow.actors).map((a) => a.kind), ['agent', 'script', 'human']);
  assert.match(msgs(wf(`actors:\n  agent: { adapter: mock }\n  odd: { description: x }\nstages: [{ id: a }]\n`)), /cannot tell the actor kind/);
});

test('workflow: security allow_push points to actor push', () => {
  assert.match(msgs(wf(`${ACTORS}security: { allow_push: true }\nstages: [{ id: a, steps: [{ id: s, actor: sh }] }]\n`)), /E108 .*push: true/);
  const w = load(wf(`actors:\n  agent: { adapter: mock, push: true, keep_env: [GH_TOKEN] }\n  sh: { run: "true", push: true }\nstages: [{ id: a }]\n`)).workflow;
  assert.equal((w?.actors.agent as AgentActor).push, true);
  assert.deepEqual((w?.actors.agent as AgentActor).keep_env, ['GH_TOKEN']);
  assert.equal((w?.actors.sh as ScriptActor).push, true);
});

test('workflow: defaults fill limits', () => {
  const r = load(wf(`${ACTORS}stages: [{ id: a, steps: [{ id: s, actor: sh }] }]\n`));
  assert.deepEqual(r.workflow?.limits, { max_running_sessions: 4, max_live_coordinators: 8, finishing_slots: 1 });
  assert.equal(r.workflow?.defaults.person_quiet, 'PT60S');
  assert.equal(r.workflow?.defaults.output_nudges, 2);
});

test('workflow: last route must have no when', () => {
  assert.match(msgs(wf(`${ACTORS}workflows:\n  - { id: x, when: "true", stages: [a] }\nstages: [{ id: a, steps: [{ id: s, actor: sh }] }]\n`)), /E113/);
});

test('workflow: route naming an unknown stage is an error', () => {
  assert.match(msgs(wf(`${ACTORS}workflows:\n  - { id: x, stages: [a, ghost] }\nstages: [{ id: a, steps: [{ id: s, actor: sh }] }]\n`)), /unknown stage 'ghost'/);
});

test('workflow: step needs exactly one runner', () => {
  assert.match(msgs(wf(`${ACTORS}stages: [{ id: a, steps: [{ id: s, actor: sh, actors: [sh] }] }]\n`)), /E110/);
  assert.match(msgs(wf(`${ACTORS}stages: [{ id: a, steps: [{ id: s }] }]\n`)), /E110/);
});

test('workflow: agent step needs a session context', () => {
  const y = `version: 2\nname: t\nsources: { m: { kind: manual } }\n${ACTORS}coordinator: { actor: agent }\nstages:\n  - id: a\n    steps: [{ id: s, actor: agent, prompt: prompts/p.md }]\n`;
  assert.match(msgs(y), /needs session.context/);
  assert.ok(load(y.replace('prompt: prompts/p.md', 'prompt: prompts/p.md, session: { context: continue }')).workflow);
});

test('workflow: wait every below PT10S is an error', () => {
  assert.match(msgs(wf(`${ACTORS}stages: [{ id: a, steps: [{ id: w, wait: { until: "echo ok", every: PT5S, outcomes: [ok] } }] }]\n`)), /E111/);
});

test('workflow: poll must be at least a minute', () => {
  const src = (poll: string, kind = 'kind: mock, path: fx/*.yaml') => wf(`${ACTORS}stages: [{ id: a }]\n`).replace('  manual: { kind: manual }', `  fx: { ${kind}, poll: ${poll} }`);
  assert.equal(load(src('PT5M')).workflow?.sources.fx.poll, 'PT5M');
  assert.match(msgs(src('PT30S')), /E111 sources.fx.poll: poll must be at least PT1M/);
  assert.match(msgs(src('soon')), /E105/);
  assert.match(msgs(src('PT5M', 'kind: manual')), /E103 sources.fx.poll: a manual source has nothing to poll/);
});

test('workflow: a schedule source is read', () => {
  const src = (keys: string, item = "item: { title: Roundup, repo: towercab, labels: [roundup], autonomy: a2 }") =>
    wf(`${ACTORS}stages: [{ id: a }]\n`).replace('  manual: { kind: manual }', `  weekly: { kind: schedule, ${keys}${item ? `, ${item}` : ''} }`);
  const w = load(src("days: [mon, thu], at: '09:00'")).workflow;
  assert.deepEqual(w?.sources.weekly.schedule, {
    every: undefined,
    start: undefined,
    days: ['mon', 'thu'],
    at: '09:00',
    item: { title: 'Roundup', repo: 'towercab', base_branch: undefined, labels: ['roundup'], autonomy: 'a2', fields: {} },
  });
  assert.equal(load(src('every: P7D, start: 2026-01-05T09:00')).workflow?.sources.weekly.schedule?.every, 'P7D');
  assert.match(msgs(src('every: PT30S')), /E111 sources.weekly.every: every must be at least PT1M/);
  assert.match(msgs(src("every: P7D, days: [mon], at: '09:00'")), /E103 sources.weekly: a schedule has either every or days and at, not both/);
  assert.match(msgs(src('days: [mon]')), /E102 sources.weekly: a schedule source needs every, or days and at/);
  assert.match(msgs(src("days: [monday], at: '09:00'")), /E103 sources.weekly.days: 'monday' is not a weekday/);
  assert.match(msgs(src("days: [mon], at: '9am'")), /E103 sources.weekly.at: '9am' is not a time like 09:00/);
  assert.match(msgs(src('every: P7D, start: next week')), /E103 sources.weekly.start/);
  assert.match(msgs(src('every: P7D, poll: PT5M')), /E103 sources.weekly.poll: a schedule source has nothing to poll/);
  assert.match(msgs(src('every: P7D', 'item: { title: Roundup, autonomy: a9 }')), /E104 sources.weekly.item.autonomy: 'a9' is not an autonomy level/);
  assert.match(msgs(src('every: P7D', '')), /E102 sources.weekly.item: a schedule source needs the item to create/);
  assert.match(msgs(src('every: P7D', 'item: { repo: x }')), /E102 sources.weekly.item.title: is required/);
  assert.match(msgs(wf(`${ACTORS}stages: [{ id: a }]\n`).replace('  manual: { kind: manual }', '  manual: { kind: manual, every: P7D }')), /E103 sources.manual.every: only a schedule source has 'every'/);
});

test('workflow: errors carry line and column', () => {
  const r = load(wf(`${ACTORS}stages:\n  - id: a\n    steps:\n      - { id: s, actor: ghost }\n`));
  const d = r.diagnostics.find((x) => x.message.includes("unknown actor 'ghost'"));
  assert.ok(d);
  const lines = wf(`${ACTORS}stages:\n  - id: a\n    steps:\n      - { id: s, actor: ghost }\n`).split('\n');
  assert.equal(lines[d.line - 1].includes('ghost'), true);
  assert.ok(d.col > 1);
});

test('workflow: lint warning can be switched off', () => {
  const body = `${ACTORS}stages:\n  - { id: a, steps: [{ id: s, actor: sh }] }\n  - { id: orphan, steps: [{ id: s, actor: sh }] }\nworkflows: [{ id: w, stages: [a] }]\n`;
  assert.match(msgs(wf(body)), /W:unused-stage/);
  assert.doesNotMatch(msgs(wf(body).replace('workspace: none', 'workspace: none\n  lint: { unused-stage: off }')), /W:unused-stage/);
  assert.ok(load(wf(body)).workflow, 'warnings do not make the file invalid');
});

test('workflow: reserved key is E900', () => {
  assert.deepEqual(codes(wf(`${ACTORS}hooks: {}\nstages: [{ id: a, steps: [{ id: s, actor: sh }] }]\n`)), ['E900']);
});

test('naming: hint, type and key make the name', () => {
  const r = load(wf(`${ACTORS}naming:\n  key: { field: key }\n  type: { labels: '^type-(\\w+)$', default: feature }\n  hint: { field: title }\nstages: [{ id: a, steps: [{ id: s, actor: sh }] }]\n`));
  assert.ok(r.workflow, msgs(''));
  assert.equal(computeName(r.workflow, { title: 'orders paging', key: 'PBE-65', labels: ['ai-a2'], fields: {} }), 'orders paging - feature(PBE-65)');
  assert.equal(computeName(r.workflow, { title: 'api docs', key: 'PBE-1', labels: ['type-docs'], fields: {} }), 'api docs - docs(PBE-1)');
});

test('workflow: repos and hosts are read', () => {
  const w = load(wf(`${ACTORS}hosts:\n  ghe: { kind: github, url: "https://git.example.invalid" }\nrepos:\n  shop: { remote: "ghe:octo/shop", base_branch: trunk }\n  here: { path: checkouts/here }\nstages: [{ id: a }]\n`)).workflow;
  assert.deepEqual(w?.hosts.ghe, { id: 'ghe', kind: 'github', url: 'https://git.example.invalid' });
  assert.deepEqual(w?.repos.shop, { id: 'shop', remote: 'ghe:octo/shop', path: undefined, base_branch: 'trunk' });
  assert.equal(w?.repos.here.path, 'checkouts/here');
  assert.match(msgs(wf(`${ACTORS}repos:\n  shop: { remote: "nowhere:octo/shop" }\nstages: [{ id: a }]\n`)), /E104 repos.shop.remote: unknown host 'nowhere'/);
  assert.match(msgs(wf(`${ACTORS}repos:\n  shop: { remote: "github:octo/shop", path: x }\nstages: [{ id: a }]\n`)), /E102 repos.shop: needs exactly one of remote or path/);
});

test('workflow: unknown host kind is refused', () => {
  assert.match(msgs(wf(`${ACTORS}hosts:\n  lab: { kind: gitlab, url: "https://gitlab.com" }\nstages: [{ id: a }]\n`)), /E111 hosts.lab.kind: host kind 'gitlab' is not supported yet/);
});

test('workflow: needs without an interview actor is an error', () => {
  const body = `${ACTORS}stages: [{ id: a, needs: { repo: the repository to change } }]\n`;
  assert.match(msgs(wf(body, { coordinator: false })), /E102 interview: stage 'a' has needs, so an interview actor is required/);
  const w = load(wf(body)).workflow;
  assert.equal(w?.interview?.actor, 'agent', 'the coordinator actor is the default');
  assert.ok(w?.stages['@interview']);
  assert.equal(load(wf(`${ACTORS}stages: [{ id: a }]\n`)).workflow?.interview, undefined);
});

test('workflow: a manual source says how New item offers it', () => {
  const y = (src: string) => loadWorkflowText(`version: 2\nname: t\nsources:\n  manual: ${src}\ncoordinator: { actor: agent, prompt: prompts/p.md }\ndefaults: { session: { context: fresh } }\nactors: { agent: { adapter: mock } }\nstages: [{ id: a }]\n`, tmpHome(''));
  const plain = y('{ kind: manual }').workflow?.sources.manual;
  assert.deepEqual([plain?.title, plain?.choose], [undefined, ['repo', 'autonomy']]);
  const named = y('{ kind: manual, title: Brainstorm, description: Talk it through., choose: [] }').workflow?.sources.manual;
  assert.deepEqual([named?.title, named?.description, named?.choose], ['Brainstorm', 'Talk it through.', []]);
  assert.ok(y('{ kind: manual, choose: [colour] }').diagnostics.some((d) => /'colour' is not repo or autonomy/.test(d.message)));
});

test('workflow: waiting_agents is read and checked, and left out when not given', () => {
  const of = (limits: string) => load(wf(`${ACTORS}limits: { ${limits} }\nstages: [{ id: a, steps: [{ id: s, actor: sh }] }]\n`));
  assert.equal(of('waiting_agents: 0').workflow?.limits.waiting_agents, 0);
  assert.ok(!('waiting_agents' in (of('max_running_sessions: 2').workflow?.limits ?? {})));
  for (const bad of ['-1', '1.5', 'many']) assert.match(of(`waiting_agents: ${bad}`).diagnostics.map((d) => d.message).join(), /whole number, 0 or more/);
});
