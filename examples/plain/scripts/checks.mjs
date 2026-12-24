// The flow's checks: the last line says pass, or fail with the reason (WF-21).
// A real flow runs the project's tests here; this one checks that the workspace exists.
import { existsSync } from 'node:fs';

const ws = process.env.TCB_WORKSPACE;
console.log(ws && existsSync(ws) ? 'pass' : 'fail: the task has no workspace');
