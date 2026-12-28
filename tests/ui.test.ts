// The page's own rules (UI-33..UI-35), read from its source and from the sentences the server writes for it.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { METRICS } from '../src/metrics.ts';
import { besideStage, findItems, parseHash, readFilter, writeFilter } from '../ui/src/api.ts';

const SRC = 'ui/src';
const css = readFileSync(join(SRC, 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const pages = readdirSync(SRC)
  .filter((f) => f.endsWith('.tsx'))
  .map((f) => ({ f, text: readFileSync(join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '') }));

test('ui: the page has no capitals, movement, gradients or coloured left borders', () => {
  for (const [what, re] of [
    ['capitals', /text-transform|font-variant:\s*small-caps/],
    ['movement', /animation|@keyframes/],
    ['a gradient', /gradient\(/],
    ['a halo', /box-shadow:(?!\s*var\(--shadow\))/],
    ['a thick left border', /border-left(-width)?:\s*[2-9]/],
  ] as const)
    assert.doesNotMatch(css, re, `style.css has ${what}`);
  // a closed drawer throws no shadow into the page
  assert.doesNotMatch(css, /\.rail \{[^}]*box-shadow/);
  // nothing takes another place or size under the mouse
  for (const [rule] of css.matchAll(/[^{}]*:hover[^{}]*\{[^}]*\}/g)) assert.doesNotMatch(rule, /transform|margin|padding|width|height|font-|border(-width)?:/, rule.trim());
});

test('ui: facts are not joined by a dot, and an item is called an item', () => {
  for (const { f, text } of pages) {
    assert.ok(!text.includes('·'), `${f} joins facts with ·`);
    assert.doesNotMatch(text, /[>'"`][^<>'"`{}=]*\b(tasks?|things?)\b[^<>'"`{}=]*[<'"`]/i, `${f} calls an item something else`);
    assert.doesNotMatch(text, /How it's going/, f);
  }
  for (const m of METRICS) assert.doesNotMatch(`${m.title} ${m.text}`, /·|\btasks?\b|\.\./i, m.name);
  // a stage and the reason beside it name the stage once
  assert.equal(besideStage('Build', 'build running'), 'running');
  assert.equal(besideStage('build', 'builder running'), 'builder running');
  assert.equal(besideStage('Merge', 'waits for your approval (merge)'), 'waits for your approval');
  assert.equal(besideStage('merge', 'waits for your approval (before merge)'), 'waits for your approval (before merge)');
  assert.equal(besideStage('Plan', 'talk to plan: it waits for your reply in its terminal'), 'talk: it waits for your reply in its terminal');
  assert.equal(besideStage('plan', 'talk to planner: it waits for your reply in its terminal'), 'talk to planner: it waits for your reply in its terminal');
  assert.equal(besideStage(null, 'waits for a free slot'), 'waits for a free slot');
});

test('ui: the item filter is read from the address and kept in it', () => {
  const had = { location: Object.getOwnPropertyDescriptor(globalThis, 'location'), history: Object.getOwnPropertyDescriptor(globalThis, 'history') };
  let url = new URL('http://127.0.0.1:7430/?filter=two%20words#/observability?since=7d&flow=ship');
  Object.defineProperty(globalThis, 'location', { configurable: true, get: () => url });
  Object.defineProperty(globalThis, 'history', { configurable: true, value: { replaceState: (_: unknown, __: string, to: string | URL) => void (url = new URL(to, url)) } });
  try {
    assert.equal(readFilter(), 'two words');
    assert.deepEqual(parseHash(), { page: 'observability', view: { since: '7d', flow: 'ship' } });
    // the filter stays while another item opens, and the older links still work
    url = new URL('#/WI-3/outputs', url);
    assert.equal(readFilter(), 'two words');
    assert.deepEqual(parseHash(), { item: 'WI-3', tab: 'overview' });
    // Back to an address with another filter fires popstate and no hashchange
    const main = pages.find((p) => p.f === 'main.tsx')?.text ?? '';
    assert.ok(main.includes("addEventListener('popstate', onHash)") && main.includes('writeFilter(filter), [filter, route]'));
    // Back returns to an address from before the filter: writing it again keeps the page there
    url = new URL('http://127.0.0.1:7430/#/');
    writeFilter('invoice');
    assert.equal(url.href, 'http://127.0.0.1:7430/?filter=invoice#/');
    url = new URL('#/WI-3/outputs', url);
    writeFilter('');
    assert.equal(url.href, 'http://127.0.0.1:7430/#/WI-3/outputs');
  } finally {
    for (const k of ['location', 'history'] as const) {
      const d = had[k];
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  }
});

test('ui: typing in Run after finds items by title or number', () => {
  const row = (id: number, title: string, ext_key: string | null = null) => ({ id, key: `WI-${id}`, ext_key, title });
  const rows = [row(76, 'Read the full titles'), row(70, 'Export invoices as PDF', 'SHOP-9'), row(7, 'Sort invoices by date')];
  const ids = (q: string) => findItems(rows, q).map((r) => r.id);
  assert.deepEqual(ids(' '), [76, 70, 7]);
  assert.deepEqual(ids('INVOICES'), [70, 7]);
  assert.deepEqual(ids('date invoices'), [7]);
  assert.deepEqual(ids('7'), [7, 76, 70], 'the item with that number comes first');
  assert.deepEqual(ids('wi-70'), [70]);
  assert.deepEqual(ids('shop-9'), [70]);
  assert.deepEqual(ids('nothing like it'), []);
});

test("ui: Change its level opens on the item's level", () => {
  const item = pages.find((p) => p.f === 'item.tsx')?.text ?? '';
  assert.ok(item.includes("value: levels.includes(d.autonomy) ? d.autonomy : ''"));
  assert.ok(item.includes("useState(spec.arg?.value ?? spec.arg?.options?.[0]?.id ?? '')"));
});
