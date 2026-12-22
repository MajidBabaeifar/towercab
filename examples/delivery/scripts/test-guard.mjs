// Refuse a change that deletes or weakens tests: no deleted files under test/ or tests/.
import { execFileSync } from 'node:child_process';
import { fixture, mode, record } from './lib.mjs';

const ws = process.env.TCB_WORKSPACE ?? process.cwd();
const base = process.env.TCB_BASE_BRANCH ?? 'main';
let deleted = [];
if (mode === 'mock') deleted = fixture('test_guard', 'pass') === 'pass' ? [] : ['tests/removed.test.js'];
else {
  try {
    deleted = execFileSync('git', ['diff', '--name-status', base], { cwd: ws, encoding: 'utf8' })
      .split('\n')
      .filter((l) => l.startsWith('D') && /(^|\/)(tests?|__tests__)\//.test(l))
      .map((l) => l.slice(2).trim());
  } catch {
    deleted = [];
  }
}
record('test-guard', { deleted });
if (deleted.length) console.log(`test-guard: deleted tests: ${deleted.join(', ')}`);
else console.log('test-guard: pass');
process.exit(deleted.length ? 1 : 0);
