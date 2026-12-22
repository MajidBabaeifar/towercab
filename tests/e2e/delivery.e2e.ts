// Mock-agent scenarios on a copy of the delivery example: load all fixtures and play the owner
// until every item is final, then check where each one ended.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadSource } from '../../src/engine/sources.ts';
import { FINAL } from '../../src/store.ts';
import { boot, until } from '../helpers.ts';

const EXAMPLE = resolve('examples/delivery');

test('e2e: every delivery fixture reaches its end with mock agents', { timeout: 180_000 }, async () => {
  const home = join(mkdtempSync(join(tmpdir(), 'tcb-e2e-')), 'delivery');
  cpSync(EXAMPLE, home, { recursive: true, filter: (s) => !/\/(run|demo-repo)(\/|$)/.test(s.slice(EXAMPLE.length)) });
  execFileSync(process.execPath, [join(home, 'tools', 'make-demo-repo.mjs')], { stdio: 'ignore' });
  // 200× real time: a 20-minute script limit is still 6 s, so a busy CI runner never times out a check
  const b = await boot(home, { scale: 200 });
  try {
    const r = await loadSource(b.e, 'tracker');
    assert.equal(r.created.length, 19);
    const byKey = new Map(b.store.items().map((i) => [i.key, i.id]));
    // the owner: approve every gate; at the owner stage drop the item that asked a question, finish the rest
    await until(
      () => {
        for (const d of b.store.openDecisions()) {
          const it = b.e.mustItem(d.item_id);
          if (d.kind === 'approval') b.e.decide(d.id, 'approve');
          else if (d.kind === 'person') b.e.decide(d.id, it.key === 'PBE-71' ? 'dropped' : 'done');
          else if (d.kind === 'held' || d.kind === 'complete') b.e.decide(d.id, 'done');
        }
        return b.store.items().every((i) => FINAL.includes(i.status));
      },
      150_000,
      'all items final',
    );
    const status = (k: string) => b.e.mustItem(byKey.get(k) as number).status;
    const stages = (k: string) => b.store.trail(byKey.get(k) as number).map((t) => t.stage);
    for (const k of ['PBE-60', 'PBE-61', 'PBE-62', 'PBE-63', 'PBE-64', 'PBE-66', 'PBE-67', 'PBE-68', 'PBE-69', 'PBE-70', 'PBE-72', 'PBE-73', 'PBE-77', 'PBE-78'])
      assert.equal(status(k), 'done', k);
    assert.equal(status('PBE-71'), 'dropped');
    assert.ok(stages('PBE-71').includes('owner'), 'a builder question goes to the owner');
    assert.ok(stages('PBE-76').includes('owner'), 'a closed MR goes to the owner');
    assert.equal(stages('PBE-66').filter((s) => s === 'build').length, 2, 'a failed review loops back to build once');
    assert.equal(stages('PBE-68').filter((s) => s === 'build').length, 2, 'a red pipeline goes back to build');
    assert.equal(stages('PBE-69').filter((s) => s === 'build').length, 2, 'MR comments go back to build');
    assert.ok(stages('PBE-70').includes('fix'), 'a failed staging check gets one fix');
    assert.ok(stages('PBE-61').includes('g1') && stages('PBE-61').includes('g2'), 'a1 passes G1 and G2');
    assert.ok(!stages('PBE-62').includes('g1') && stages('PBE-62').includes('g2'), 'a2 skips G1');
  } finally {
    await b.close();
  }
});
