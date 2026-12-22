// Create the throwaway git repository the delivery example works on: examples/delivery/demo-repo.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const home = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = process.argv[2] ?? join(home, 'demo-repo');
if (existsSync(repo)) rmSync(repo, { recursive: true, force: true });
mkdirSync(join(repo, 'src'), { recursive: true });
mkdirSync(join(repo, 'tests'), { recursive: true });
writeFileSync(join(repo, 'README.md'), '# Demo shop\n\nA tiny repo for the tcb delivery example.\n');
writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'demo-shop', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2));
writeFileSync(join(repo, 'src', 'orders.js'), 'export function page(list, n, size = 10) {\n  return list.slice(n * size, (n + 1) * size);\n}\n');
writeFileSync(
  join(repo, 'tests', 'orders.test.js'),
  "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { page } from '../src/orders.js';\n\ntest('first page', () => assert.deepEqual(page([1, 2, 3], 0, 2), [1, 2]));\n",
);
const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
git('init', '-q', '-b', 'main');
git('-c', 'user.name=tcb demo', '-c', 'user.email=demo@example.invalid', 'add', '.');
git('-c', 'user.name=tcb demo', '-c', 'user.email=demo@example.invalid', 'commit', '-q', '-m', 'demo shop');
console.log(`demo repo ready at ${repo}`);
