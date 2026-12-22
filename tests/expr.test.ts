import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evalExpr, type ExprEnv } from '../src/expr.ts';

const env = (vals: Record<string, unknown>, visits: Record<string, number> = {}): ExprEnv => ({
  levels: ['a1', 'a2', 'a3', 'a4'],
  visits: (s) => visits[s] ?? 0,
  lookup: (p) => {
    let cur: unknown = vals;
    for (const k of p) cur = cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[k] : undefined;
    return cur as never;
  },
});

test('expr: operators and precedence', () => {
  const e = env({ item: { n: 3, labels: ['a', 'type-docs'], title: 'x' }, var: { max: 5 } });
  assert.equal(evalExpr('item.n < var.max && item.n >= 3', e), true);
  assert.equal(evalExpr('false || true && false', e), false);
  assert.equal(evalExpr('!(item.n == 3) || item.title != "x"', e), false);
  assert.equal(evalExpr("'type-docs' in item.labels", e), true);
  assert.equal(evalExpr("item.n in [1, 2, 3]", e), true);
  assert.equal(evalExpr('item.missing == null', e), false);
  assert.throws(() => evalExpr('item.n <', e), /unexpected/);
});

test('expr: autonomy compares by level order', () => {
  assert.equal(evalExpr("autonomy < 'a4'", env({ autonomy: 'a3' })), true);
  assert.equal(evalExpr("autonomy >= 'a2'", env({ autonomy: 'a2' })), true);
  // by level order, not string order: a2 < a10 would be false as strings
  const ten: ExprEnv = { ...env({ autonomy: 'a10' }), levels: ['a2', 'a10'] };
  assert.equal(evalExpr("autonomy > 'a2'", ten), true);
  assert.equal(evalExpr("autonomy > 'a1'", env({ autonomy: 'a2' })), true);
  assert.throws(() => evalExpr("autonomy > 'zz'", env({ autonomy: 'a2' })), /unknown autonomy level/);
});

test('expr: exists and visits', () => {
  const e = env({ item: { key: 'K-1' } }, { build: 2 });
  assert.equal(evalExpr('exists(item.key)', e), true);
  assert.equal(evalExpr('exists(item.nope)', e), false);
  assert.equal(evalExpr("visits('build') > 1", e), true);
  assert.equal(evalExpr("visits('spec') == 0", e), true);
});
