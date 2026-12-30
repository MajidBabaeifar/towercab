import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runOp, sectionOf } from '../src/engine/ops.ts';
import { afterOf, openTickets } from '../src/engine/order.ts';
import { loadSource } from '../src/engine/sources.ts';
import { type Booted, boot, tmpHome, until } from './helpers.ts';

const YAML = `version: 2
name: t
sources:
  manual: { kind: manual, autonomy_from: { label: '^ai-(a[1-4])$' } }
  fx:
    kind: mock
    path: fx/*.yaml
    autonomy_from: { field: level }
    require_autonomy: true
    accept: "item.state == 'ready'"
    accept_reason: only ready items
    defaults: { labels: [from-fx], priority: 2 }
actors:
  agent: { adapter: mock }
  hold: { run: "sleep 30" }
defaults: { session: { context: fresh }, workspace: none }
coordinator: { actor: agent }
stages: [{ id: a, steps: [{ id: x, actor: hold }] }]
`;
const FILES = {
  'fx/1.yaml': 'ref: T-1\ntitle: first\nstate: ready\nlevel: a2\n',
  'fx/2.yaml': '- { ref: T-2, title: second, state: ready, level: a4 }\n- { ref: T-3, title: third, state: draft, level: a1 }\n- { ref: T-4, title: fourth, state: ready }\n',
};

test('sources: mock source loads fixtures', async () => {
  const b = await boot(tmpHome(YAML, FILES), { hub: false });
  try {
    const r = await loadSource(b.e, 'fx');
    assert.deepEqual(r.created.map((c) => c.name), ['first (T-1)', 'second (T-2)']);
    const it = b.e.mustItem(r.created[0].id);
    assert.equal(it.source_ref, 'T-1');
    assert.deepEqual(it.labels, ['from-fx']);
    assert.equal(it.fields.priority, 2);
    assert.equal(it.fields.state, 'ready');
    await assert.rejects(loadSource(b.e, 'manual'), /manual source/);
  } finally {
    await b.close();
  }
});

test('sources: a finished ticket is not loaded again', async () => {
  const b = await boot(tmpHome(YAML, FILES), { hub: false });
  try {
    const r = await loadSource(b.e, 'fx');
    b.e.finish(r.created[0].id, 'done', 'test');
    const again = await loadSource(b.e, 'fx');
    assert.equal(again.created.length, 0);
    assert.deepEqual(again.skipped.map((s) => s.ref).sort(), ['T-1', 'T-2']);
  } finally {
    await b.close();
  }
});

test('sources: accept refuses with the reason', async () => {
  const b = await boot(tmpHome(YAML, FILES), { hub: false });
  try {
    const r = await loadSource(b.e, 'fx');
    assert.deepEqual(r.refused, [
      { ref: 'T-3', reason: 'only ready items' },
      { ref: 'T-4', reason: 'only ready items' },
    ]);
  } finally {
    await b.close();
  }
});

test('sources: autonomy from a label', async () => {
  const b = await boot(tmpHome(YAML, FILES), { hub: false });
  try {
    assert.equal(b.e.create({ title: 'x', labels: ['bug', 'ai-a3'] }).autonomy, 'a3');
    assert.equal(b.e.create({ title: 'y' }).autonomy, 'a1');
    const r = await loadSource(b.e, 'fx');
    assert.equal(b.e.mustItem(r.created[1].id).autonomy, 'a4');
  } finally {
    await b.close();
  }
});

// ENG-21: at --time-scale 1000 a PT1M poll comes every 60 ms
const POLLING = YAML.replace('    defaults: { labels: [from-fx], priority: 2 }\n', '    defaults: { labels: [from-fx], priority: 2 }\n    poll: PT1M\n');

/** Wait for `n` more finished polls of a source. */
async function polls(b: Booted, source: string, n = 1) {
  for (let i = 0; i < n; i++) {
    const last = b.e.poller.view().find((p) => p.source === source)?.last_at ?? null;
    await until(() => {
      const now = b.e.poller.view().find((p) => p.source === source)?.last_at ?? null;
      return now !== null && now !== last;
    }, 5000, `a poll of ${source}`);
  }
}

/** The events tcb wrote without an item. */
function events(b: Booted, type: string): Record<string, unknown>[] {
  const rows = b.store.db.prepare('SELECT data FROM events WHERE item_id IS NULL AND type = ? ORDER BY id').all(type) as { data: string }[];
  return rows.map((r) => JSON.parse(r.data));
}

test('sources: a polling source picks up new tickets on its own', async () => {
  const home = tmpHome(POLLING, FILES);
  const b = await boot(home, { hub: false });
  try {
    const refs = () => b.store.items().map((i) => i.source_ref).sort();
    await until(() => refs().length === 2, 5000, 'the first poll');
    assert.deepEqual(refs(), ['T-1', 'T-2']);
    writeFileSync(join(home, 'fx/3.yaml'), 'ref: T-5\ntitle: fifth\nstate: ready\nlevel: a2\n');
    await until(() => refs().includes('T-5'), 5000, 'the new ticket');
    const it = b.store.items().find((i) => i.source_ref === 'T-5');
    assert.equal(it?.autonomy, 'a2');
    assert.deepEqual(it?.labels, ['from-fx']);
    // a cancelled item does not come back on the next poll, nor on tcb load (reopen it instead)
    const t1 = b.store.items().find((i) => i.source_ref === 'T-1');
    await runOp(b.e, t1?.id as number, { action: 'cancel', reason: 'not now' });
    await polls(b, 'fx', 2);
    assert.equal(b.store.items().filter((i) => i.source_ref === 'T-1').length, 1);
    const r = await loadSource(b.e, 'fx');
    assert.deepEqual(r.created, []);
    const view = b.e.poller.view();
    assert.deepEqual(view.map((p) => [p.source, p.every, p.error]), [['fx', 'PT1M', null]]);
  } finally {
    await b.close();
  }
});

test('sources: a poll notes only new refusals', async () => {
  const home = tmpHome(POLLING, FILES);
  let b = await boot(home, { hub: false });
  try {
    await polls(b, 'fx', 3);
    assert.deepEqual(events(b, 'polled'), [
      {
        source: 'fx',
        created: ['first (T-1)', 'second (T-2)'],
        refused: [
          { ref: 'T-3', reason: 'only ready items' },
          { ref: 'T-4', reason: 'only ready items' },
        ],
      },
    ]);
    writeFileSync(join(home, 'fx/3.yaml'), 'ref: T-6\ntitle: sixth\nstate: draft\nlevel: a2\n');
    await until(() => events(b, 'polled').length === 2, 5000, 'the new refusal');
    assert.deepEqual(events(b, 'polled')[1], { source: 'fx', created: [], refused: [{ ref: 'T-6', reason: 'only ready items' }] });
    // a restart remembers what was already noted
    await b.close();
    b = await boot(home, { hub: false });
    await polls(b, 'fx', 2);
    assert.equal(events(b, 'polled').length, 2);
  } finally {
    await b.close();
  }
});

test('sources: a failing poll is noted and retried', async () => {
  const yaml = YAML.replace(/ {2}fx:\n {4}kind: mock\n {4}path: fx\/\*\.yaml\n/, '  fx:\n    kind: plugin\n    module: plugin.mjs\n    poll: PT1M\n');
  const plugin = `import { existsSync } from 'node:fs';
import { join } from 'node:path';
export function load(_o, ctx) {
  if (existsSync(join(ctx.home, 'offline'))) throw new Error('no network');
  return [{ ref: 'T-7', title: 'seventh', state: 'ready', level: 'a2' }];
}
`;
  const home = tmpHome(yaml, { 'plugin.mjs': plugin, offline: '' });
  const b = await boot(home, { hub: false });
  try {
    await polls(b, 'fx', 3);
    assert.deepEqual(events(b, 'poll_failed'), [{ source: 'fx', error: 'no network' }]);
    assert.equal(b.e.poller.view()[0].error, 'no network');
    assert.equal(b.store.items().length, 0);
    rmSync(join(home, 'offline'));
    await until(() => b.store.items().length === 1, 5000, 'the retried poll');
    await polls(b, 'fx');
    assert.equal(b.e.poller.view()[0].error, null);
  } finally {
    await b.close();
  }
});

test('sources: a refused ticket gives its own reason', async () => {
  const yaml = YAML.replace('accept_reason: only ready items', `accept_reason: "not ready: {item.refuse_reason}"`);
  const files = {
    'fx/1.yaml': '- { ref: T-1, title: first, state: ready, level: a2 }\n- { ref: T-2, title: second, state: parked, level: a2, refuse_reason: it is parked }\n- { ref: T-3, title: third, state: draft, level: a2 }\n- { ref: T-4, title: fourth, state: ready, refuse_reason: no level yet }\n',
  };
  const b = await boot(tmpHome(yaml, files), { hub: false });
  try {
    const r = await loadSource(b.e, 'fx');
    assert.deepEqual(r.created.map((c) => c.name), ['first (T-1)']);
    assert.deepEqual(r.refused, [
      { ref: 'T-2', reason: 'not ready: it is parked' },
      { ref: 'T-3', reason: 'does not match fx.accept' },
      { ref: 'T-4', reason: 'not ready: no level yet' },
    ]);
  } finally {
    await b.close();
  }
});

test("sources: --repo loads only that repo's tickets", async () => {
  const yaml = `version: 2
name: t
sources:
  fx: { kind: mock, path: fx/*.yaml, defaults: { repo: canary } }
repos:
  canary: { remote: "github:me/canary" }
  other: { remote: "github:me/other" }
actors:
  agent: { adapter: mock }
  hold: { run: "sleep 30" }
defaults: { session: { context: fresh }, workspace: none }
coordinator: { actor: agent }
stages: [{ id: a, steps: [{ id: x, actor: hold }] }]
`;
  const files = {
    'fx/1.yaml': `- { ref: T-1, title: by name, repo: canary }
- { ref: T-2, title: by remote, repo: "github:me/canary" }
- { ref: T-3, title: from the default }
- { ref: T-4, title: elsewhere, repo: other }
- { ref: T-5, title: elsewhere too, repo: "github:me/else" }
`,
  };
  const b = await boot(tmpHome(yaml, files), { hub: false });
  try {
    const r = await loadSource(b.e, 'fx', { repo: 'canary' });
    assert.deepEqual(r.created.map((c) => c.name), ['by name (T-1)', 'by remote (T-2)', 'from the default (T-3)']);
    assert.deepEqual([r.refused, r.skipped, r.other_repos], [[], [], 2]);
    assert.equal(b.e.mustItem(r.created[1].id).repo, 'github:me/canary');
    const all = await loadSource(b.e, 'fx');
    assert.deepEqual(all.created.map((c) => c.name), ['elsewhere (T-4)', 'elsewhere too (T-5)']);
    assert.equal(all.other_repos, 0);
  } finally {
    await b.close();
  }
});

test('sources: a changed plugin and its helper are loaded again, after a reload too', async () => {
  const yaml = YAML.replace(/ {2}fx:\n {4}kind: mock\n {4}path: fx\/\*\.yaml\n/, '  fx:\n    kind: plugin\n    module: plugin.mjs\n');
  const plugin = (prefix: string) => `import { appendFileSync } from 'node:fs';
import { word } from './lib/word.mjs';
export function load() {
  return [{ ref: '${prefix}-' + word, title: '${prefix} ' + word, state: 'ready', level: 'a2' }];
}
appendFileSync(new URL('imports', import.meta.url), 'x');
`;
  const helper = (w: string) => `export const word = '${w}';\n`;
  const home = tmpHome(yaml, { 'plugin.mjs': plugin('old'), 'lib/word.mjs': helper('one') });
  const b = await boot(home, { hub: false });
  const titles = async () => (await loadSource(b.e, 'fx')).created.map((c) => c.name);
  const imports = () => readFileSync(join(home, 'imports'), 'utf8').length;
  try {
    assert.deepEqual(await titles(), ['old one (old-one)']);
    assert.deepEqual(await titles(), [], 'unchanged: the same ticket is skipped');
    assert.equal(imports(), 1, 'an unchanged plugin is not imported again');
    writeFileSync(join(home, 'lib/word.mjs'), helper('two'));
    assert.deepEqual(await titles(), ['old two (old-two)']);
    writeFileSync(join(home, 'plugin.mjs'), plugin('new'));
    assert.equal(b.e.reload().ok, true);
    assert.deepEqual(await titles(), ['new two (new-two)']);
    assert.equal(imports(), 3);
    writeFileSync(join(home, 'lib/word.mjs'), 'export const word = ;\n');
    await assert.rejects(loadSource(b.e, 'fx'), SyntaxError);
    await assert.rejects(loadSource(b.e, 'fx'), SyntaxError, 'a broken helper fails every check, never the old code');
    writeFileSync(join(home, 'lib/word.mjs'), helper('three'));
    assert.deepEqual(await titles(), ['new three (new-three)']);
    assert.equal(imports(), 4);
  } finally {
    await b.close();
  }
});

// WF-34: `fx/` tickets with an order; `state: parked` is refused by accept
const ORDERED = YAML.replace('    require_autonomy: true\n', '');
const reasons = (b: Booted) => Object.fromEntries(b.store.items().filter((i) => i.waits).map((i) => [i.source_ref, sectionOf(b.e, i).reason]));

test('sources: a ticket brings its order', async () => {
  const home = tmpHome(ORDERED, {
    'fx/1.yaml': '- { ref: 7, title: screen, state: ready, after: [T-1, gone] }\n- { ref: T-1, title: feature, state: ready }\n- { ref: T-3, title: free, state: ready, after: [gone] }\n- { ref: T-4, title: a word, state: ready, after: lunch }\n- { ref: T-5, title: odd, state: ready, after: [{ id: T-1 }] }\n- { ref: T-6, title: last, state: ready, after: [7] }\n',
  });
  const b = await boot(home, { hub: false });
  try {
    const r = await loadSource(b.e, 'fx');
    // only a list is an order; a ticket that is nowhere any more counts as finished
    assert.deepEqual(r.refused, [{ ref: 'T-5', reason: "the ticket's `after` must be a list of ticket ids" }]);
    const id = (ref: string) => b.store.itemForRef('fx', ref)?.id as number;
    assert.deepEqual(reasons(b), { 7: `waits for WI-${id('T-1')}: feature`, 'T-6': `waits for WI-${id('7')}: screen` });
    assert.deepEqual(b.e.mustItem(id('7')).fields.after, ['T-1', 'gone']);
    // no longer listed, but its item is not finished
    writeFileSync(join(home, 'fx/1.yaml'), '[]');
    await loadSource(b.e, 'fx');
    assert.equal(b.e.mustItem(id('7')).waits, 1);
    b.e.finish(id('T-1'), 'done', 'test');
    assert.equal(b.e.mustItem(id('7')).waits, 0);
  } finally {
    await b.close();
  }
});

test('sources: a listed ticket without an item keeps the other waiting', async () => {
  const waits = '- { ref: T-2, title: second, state: ready, after: [T-1] }\n';
  const home = tmpHome(ORDERED, { 'fx/1.yaml': `- { ref: T-1, title: first, state: parked }\n${waits}` });
  let b = await boot(home, { hub: false });
  try {
    await loadSource(b.e, 'fx');
    assert.deepEqual(reasons(b), { 'T-2': "waits for 'first', which is not in Towercab yet: only ready items" });
    // a source that cannot be read, or a restart, starts nothing early
    writeFileSync(join(home, 'fx/1.yaml'), 'a: [');
    await assert.rejects(loadSource(b.e, 'fx'));
    await b.close();
    b = await boot(home, { hub: false });
    assert.deepEqual(reasons(b), { 'T-2': "waits for 'first', which is not in Towercab yet: only ready items" });
    // the ticket's own id keeps it in the list when the order is changed by hand
    await runOp(b.e, 1, { action: 'run_after', args: ['T-1'], reason: 'same' });
    assert.deepEqual(b.e.mustItem(1).run_after, [{ ref: 'T-1' }]);
    writeFileSync(join(home, 'fx/1.yaml'), waits);
    await loadSource(b.e, 'fx');
    assert.equal(b.e.mustItem(1).waits, 0);
  } finally {
    await b.close();
  }
});

test('sources: a ticket that is not ready holds back later work and never becomes an item', async () => {
  const pr = 'https://github.com/me/intents/pull/7';
  const second = '- { ref: T-2, title: second, state: ready, after: [T-1] }\n';
  const home = tmpHome(ORDERED, { 'fx/1.yaml': `${second}- { ref: T-1, title: first, state: ready, not_ready: not merged yet, url: "${pr}" }\n- { ref: T-3, title: odd, state: ready, not_ready: true }\n` });
  let b = await boot(home, { hub: false });
  const load = async (yaml: string) => {
    writeFileSync(join(home, 'fx/1.yaml'), yaml);
    return loadSource(b.e, 'fx');
  };
  try {
    const r = await loadSource(b.e, 'fx');
    assert.deepEqual([r.created.map((c) => c.name), r.not_ready], [['second (T-2)'], [{ ref: 'T-1', reason: 'not merged yet' }]]);
    assert.deepEqual(r.refused, [{ ref: 'T-3', reason: "the ticket's `not_ready` must be words that say why, like: not merged yet" }]);
    assert.deepEqual(reasons(b), { 'T-2': "waits for 'first', which is not merged yet" });
    assert.equal(afterOf(b.store, b.e.mustItem(1))[0].url, pr);
    // the same answer again changes nothing, so the page is not told
    let told = 0;
    const changed = b.e.changed.bind(b.e);
    b.e.changed = () => void told++;
    await loadSource(b.e, 'fx', { poll: true });
    b.e.changed = changed;
    assert.equal(told, 0);
    await load(`${second}- { ref: T-1, title: first, not_ready: closed without merging, offer: false }\n`);
    assert.deepEqual(reasons(b), { 'T-2': "waits for 'first', which is closed without merging" });
    assert.deepEqual(openTickets(b.store, ['fx']), []);
    await b.close();
    b = await boot(home, { hub: false });
    assert.equal(b.e.mustItem(1).waits, 1);
    // ready at last: the same ticket becomes the item that is waited for
    const now = await load(`${second}- { ref: T-1, title: first, state: ready }\n`);
    assert.deepEqual(reasons(b), { 'T-2': `waits for WI-${now.created[0].id}: first` });
  } finally {
    await b.close();
  }
});

test('sources: a slower reading that began earlier starts nothing', async () => {
  const yaml = YAML.replace(/ {2}fx:\n {4}kind: mock\n {4}path: fx\/\*\.yaml\n/, '  fx:\n    kind: plugin\n    module: plugin.mjs\n').replace('    require_autonomy: true\n', '');
  const plugin = `let n = 0;
let busy = 0;
export async function load() {
  if (busy++) throw new Error('two readings at once');
  try {
    if (n++) return [{ ref: 'T-1', title: 'first', not_ready: 'not merged yet' }];
    await new Promise((r) => { globalThis.letGo = r; });
    return [];
  } finally {
    busy--;
  }
}
`;
  const b = await boot(tmpHome(yaml, { 'plugin.mjs': plugin }), { hub: false });
  const g = globalThis as { letGo?: () => void };
  try {
    const slow = loadSource(b.e, 'fx');
    await until(() => g.letGo, 5000, 'the first reading to begin');
    // the next reading begins when the slow one is through, so its answer is the one that stays
    const next = loadSource(b.e, 'fx');
    g.letGo?.();
    await Promise.all([slow, next]);
    const it = b.e.create({ title: 'later', after: ['T-1'] });
    assert.equal(b.e.mustItem(it.id).waits, 1);
  } finally {
    delete g.letGo;
    await b.close();
  }
});

test('sources: tickets in a circle are refused', async () => {
  const files = { 'fx/1.yaml': '- { ref: T-1, title: a, state: ready, after: [T-2] }\n- { ref: T-2, title: b, state: ready, after: [T-1] }\n- { ref: T-3, title: c, state: ready, after: [T-3] }\n' };
  const b = await boot(tmpHome(ORDERED, files), { hub: false });
  try {
    const r = await loadSource(b.e, 'fx');
    assert.deepEqual(r.refused, [
      { ref: 'T-2', reason: 'this order goes in a circle: T-2 would run after WI-1, which runs after T-2' },
      { ref: 'T-3', reason: 'T-3 cannot run after itself' },
    ]);
  } finally {
    await b.close();
  }
});
