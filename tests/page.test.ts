// UI-41..UI-43, UI-48: what the page works out without a browser: its address and the shapes of its charts.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Row } from '../src/observe.ts';
import { readHash, viewHash } from '../ui/src/address.ts';
import { boxes, highest, lanes, scale, stack, stepSeries } from '../ui/src/plot.ts';

test('page: the time range and the filters are part of the address, and old links still work', () => {
  const view = { since: '7d', flow: 'ship a change/fix', level: 'a & b', repo: 'me/farm', agent: 'builder' };
  assert.deepEqual(readHash(`#${viewHash(view)}`), { page: 'observability', view });
  assert.equal(viewHash({}), '/observability');
  assert.equal(viewHash({ agent: 'x', since: 'change', flow: undefined }), '/observability?since=change&agent=x');
  // the page's address before it was called Observability
  assert.deepEqual(readHash('#/stats'), { page: 'observability', view: {} });
  assert.deepEqual(readHash('#/observability?since=soon&other=1'), { page: 'observability', view: {} });
  assert.deepEqual(readHash('#/WI-7/agents/s1'), { item: 'WI-7', tab: 'agents', session: 's1' });
  assert.deepEqual(readHash('#/'), {});
});

const row = (step: string, vs: (number | null)[]): Row => ({ keys: [step], title: step, value: null, text: '', before: null, items: [], points: vs.map((v, i) => ({ from: i, to: i + 1, v, text: '', items: v ? [i] : [] })) });

test('page: steps keep their color and place, and the eighth and later ones share a band', () => {
  const order = Array.from({ length: 9 }, (_, i) => `s${i}`);
  const all = stepSeries(order.map((s) => row(s, [1, 2])), order);
  assert.deepEqual(all.map((s) => s.color), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(all[7].title, 'Other steps (s7, s8)');
  assert.deepEqual(all[7].points.map((p) => p.v), [2, 4]);
  // fewer rows after a filter: the color stays with the step
  assert.deepEqual(stepSeries([row('s2', [1]), row('s5', [1])], order).map((s) => s.color), [3, 6]);
  assert.deepEqual(stack(all.slice(0, 2)), [[{ from: 0, to: 1 }, { from: 0, to: 2 }], [{ from: 1, to: 2 }, { from: 2, to: 4 }]]);
  assert.equal(highest(all, true), 18);
  assert.equal(highest(all, false), 4);
});

test('page: an axis ends at a round value above the highest', () => {
  assert.deepEqual(scale(0.3, 'share').marks.map((m) => m.text), ['0%', '50%', '100%']);
  assert.deepEqual(scale(3 * 3_600_000, 'ms').marks.map((m) => m.text), ['0', '2 h', '4 h']);
  assert.deepEqual(scale(0, 'tasks').marks.map((m) => m.text), ['0', '1', '2']);
  for (const max of [1, 3, 7, 11, 47, 130, 999]) {
    const { top, marks } = scale(max, 'tasks');
    assert.ok(top >= max && Number.isInteger(marks[1].v), `${max} → ${top}`);
  }
});

test('page: the steps stand side by side when they fit, and arrows back do not cross', () => {
  const wide = boxes(4, 900);
  assert.ok(wide && wide.every((b, i) => i === 0 || b.x > wide[i - 1].x + wide[i - 1].w));
  assert.ok((wide?.at(-1)?.x ?? 0) + (wide?.at(-1)?.w ?? 0) <= 900);
  assert.equal(boxes(4, 360), null);
  const a = lanes([{ from: 3, to: 0 }, { from: 1, to: 0 }, { from: 3, to: 2 }, { from: 2, to: 2 }]);
  assert.deepEqual(a.map((x) => [x.from, x.to]), [[3, 0], [1, 0], [3, 2], [2, 2]]);
  for (const x of a) for (const y of a) if (x !== y && x.lane === y.lane) assert.ok(Math.max(x.from, x.to) < Math.min(y.from, y.to) || Math.max(y.from, y.to) < Math.min(x.from, x.to));
});
