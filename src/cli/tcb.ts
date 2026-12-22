#!/usr/bin/env node
// Entry point: hides Node's SQLite ExperimentalWarning, then runs the CLI.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
  if (String(typeof w === 'string' ? w : w.message).includes('SQLite')) return;
  (emit as (...a: unknown[]) => void)(w, ...rest);
}) as typeof process.emitWarning;
await import('./main.ts');
