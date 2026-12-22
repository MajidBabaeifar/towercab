import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const titles = new Set<string>();
for (const dir of ['tests', 'tests/e2e'])
  for (const f of readdirSync(dir).filter((x) => /\.(test|e2e)\.ts$/.test(x)))
    for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/\btest\((?:'([^']+)'|"([^"]+)")/g)) titles.add(m[1] ?? m[2]);

test('specs: every live row names tests that exist', () => {
  const missing: string[] = [];
  for (const f of readdirSync('specs').filter((x) => x.endsWith('.md') && x !== 'README.md')) {
    const text = readFileSync(join('specs', f), 'utf8');
    const status = /^Status: (.*)$/m.exec(text)?.[1] ?? '';
    if (!status.startsWith('Live')) continue;
    // a Verified by bullet and its indented continuation lines
    const blocks = text.match(/^- Verified by:.*(?:\n {2}\S.*)*/gm) ?? [];
    for (const line of blocks) {
      for (const m of line.matchAll(/`([^`]+)`/g)) {
        const name = m[1];
        if (name.startsWith('manual:') || name.startsWith('npm ') || name.startsWith('tcb ')) continue;
        if (!titles.has(name)) missing.push(`${f}: ${name}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});
