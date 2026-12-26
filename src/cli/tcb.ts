#!/usr/bin/env node
// Entry point: hides Node's SQLite ExperimentalWarning, then runs the CLI.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
  if (String(typeof w === 'string' ? w : w.message).includes('SQLite')) return;
  (emit as (...a: unknown[]) => void)(w, ...rest);
}) as typeof process.emitWarning;
// AGT-15: what agents start all the time goes straight to its own small file
const command = process.argv.slice(2).join(' ');
if (command === 'hook pretool') await import('./hook.mjs');
else if (command === 'mcp') await import('./mcp.mjs');
else await import('./main.ts');
