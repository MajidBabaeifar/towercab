import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadWorkflowFile } from '../src/config/load.ts';
import { loadSource } from '../src/engine/sources.ts';
import { boot, until } from './helpers.ts';

const EXAMPLE = resolve('examples/delivery');

/** A copy of the example with its own demo repo. */
function exampleHome(): string {
  const home = join(mkdtempSync(join(tmpdir(), 'tcb-delivery-')), 'delivery');
  cpSync(EXAMPLE, home, { recursive: true, filter: (s) => !/\/(run|demo-repo)(\/|$)/.test(s.slice(EXAMPLE.length)) });
  execFileSync(process.execPath, [join(home, 'tools', 'make-demo-repo.mjs')], { stdio: 'ignore' });
  return home;
}

test('delivery: example validates', () => {
  const r = loadWorkflowFile(EXAMPLE);
  assert.ok(r.workflow, r.diagnostics.map((d) => d.message).join('\n'));
  assert.deepEqual(r.diagnostics, []);
  assert.deepEqual(
    r.workflow.workflows.map((w) => w.id),
    ['docs', 'full', 'combined', 'direct'],
  );
});

test('delivery: direct route reaches done with mocks', async () => {
  const b = await boot(exampleHome());
  try {
    const it = b.e.create({ title: 'fix rounding', key: 'PBE-63', source: 'manual', labels: ['ai-a4'] });
    assert.equal(it.route, 'direct');
    await until(() => b.e.mustItem(it.id).status === 'done', 20_000, 'done');
    assert.deepEqual(
      b.store.trail(it.id).map((t) => t.stage),
      ['build', 'verify', 'g3', 'merge', 'staging', 'done'],
    );
    // at a4 on a clean pass, G3 was skipped
    assert.equal(b.store.findDecision(it.id, 'approval', b.store.stepRuns(it.id).find((r) => r.stage === 'g3')?.entry ?? -1, 'G3'), undefined);
  } finally {
    await b.close();
  }
});

test('delivery: fixtures load and refusals carry a reason', async () => {
  const b = await boot(exampleHome(), { hub: false });
  try {
    const r = await loadSource(b.e, 'tracker');
    assert.equal(r.created.length, 19);
    assert.deepEqual(
      r.refused.map((x) => x.ref),
      ['PBE-79', 'PBE-80', 'PBE-81', 'PBE-82'],
    );
    assert.ok(r.refused.every((x) => x.reason === "items must be 'Ready to Start' and AI-compliant"));
    const again = await loadSource(b.e, 'tracker');
    assert.equal(again.skipped.length, 19);
  } finally {
    await b.close();
  }
});

test('delivery: routes by label and autonomy', async () => {
  const b = await boot(exampleHome(), { hub: false });
  try {
    const route = (labels: string[]) => b.e.create({ title: labels.join(' '), source: 'manual', labels }).route;
    assert.equal(route(['ai-a1']), 'full');
    assert.equal(route(['ai-a2']), 'combined');
    assert.equal(route(['ai-a3']), 'direct');
    assert.equal(route(['ai-a4']), 'direct');
    assert.equal(route(['ai-a1', 'type-docs']), 'docs');
  } finally {
    await b.close();
  }
});

test('delivery: scope_grew restarts the route', async () => {
  const b = await boot(exampleHome());
  try {
    const it = b.e.create({
      title: 'merge carts',
      source: 'manual',
      labels: ['ai-a4'],
      fields: { mock: { make: [{ outcome: 'scope_grew', outputs: { report: { summary: 'bigger' } } }, {}] } },
    });
    await until(() => b.e.mustItem(it.id).status === 'done', 20_000, 'done');
    const trail = b.store.trail(it.id);
    assert.equal(trail[1].stage, 'build');
    assert.match(trail[1].reason, /build: scope_grew → @start \(direct\)/);
  } finally {
    await b.close();
  }
});

test('delivery: scripts write jsonl records', () => {
  const home = exampleHome();
  const env = { ...process.env, TCB_HOME: home, TCB_ITEM: 'WI-9', TCB_MODE: 'mock', TCB_ITEM_FIELDS: JSON.stringify({ mock_pipeline: ['red', 'pass'] }) };
  const node = (script: string, ...args: string[]) => execFileSync(process.execPath, [join(home, 'scripts', script), ...args], { env, encoding: 'utf8' }).trim();
  assert.equal(node('tracker.mjs', 'set', 'In', 'Review'), 'WI-9: In Review');
  assert.equal(node('pipeline.mjs'), 'red');
  assert.equal(node('pipeline.mjs'), 'pass');
  const tracker = readFileSync(join(home, 'run', 'records', 'tracker.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(tracker[0].item, 'WI-9');
  assert.equal(tracker[0].state, 'In Review');
});

test('explain: a decision says why the item is there and where each choice leads', async () => {
  const b = await boot(exampleHome());
  try {
    const it = b.e.create({
      title: 'tax rules',
      source: 'manual',
      labels: ['ai-a3'],
      fields: { mock: { make: { outcome: 'question', outputs: { report: { summary: 'Which VAT table applies to B2B?' } } } } },
    });
    await until(() => b.store.openDecisions(it.id).some((d) => d.kind === 'person'), 20_000, 'owner decision');
    const { sectionOf } = await import('../src/engine/ops.ts');
    assert.deepEqual(sectionOf(b.e, b.e.mustItem(it.id)), { section: 'your_move', reason: 'Build asks: Which VAT table applies to B2B?' });
    const d = b.hub.describe(b.e.mustItem(it.id));
    assert.equal(d.stage_title, 'Owner decides');
    assert.equal(d.context.text, 'Which VAT table applies to B2B?');
    assert.deepEqual(d.open[0].labels, { build: 'Build', plan: 'Write plan', spec: 'Write spec', start: 'Start over', done: 'Done', dropped: 'Dropped' });
  } finally {
    await b.close();
  }
});
