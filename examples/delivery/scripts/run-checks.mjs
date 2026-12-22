// Run the workspace's checks (npm test when there is a package.json). Mock: fixture mock_checks.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, mode, record } from './lib.mjs';

const ws = process.env.TCB_WORKSPACE ?? process.cwd();
let ok;
if (mode === 'mock') ok = fixture('checks', 'pass') === 'pass';
else if (existsSync(join(ws, 'package.json'))) ok = spawnSync('npm', ['test', '--silent'], { cwd: ws, stdio: 'inherit' }).status === 0;
else ok = true;
record('checks', { ok });
console.log(ok ? 'checks: pass' : 'checks: fail');
process.exit(ok ? 0 : 1);
