// Shared helpers for the example scripts (DEL-5): they only write local JSONL records, and in mock
// mode they print fixture values instead of asking a real system.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const home = process.env.TCB_HOME ?? process.cwd();
export const mode = process.env.TCB_MODE ?? 'real';
export const item = process.env.TCB_ITEM ?? 'WI-0';
export const fields = JSON.parse(process.env.TCB_ITEM_FIELDS ?? '{}');

export function record(name, data) {
  const dir = join(home, 'run', 'records');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, `${name}.jsonl`), `${JSON.stringify({ ts: new Date().toISOString(), item, ...data })}\n`);
}

export function lastRecord(name, pred = () => true) {
  const f = join(home, 'run', 'records', `${name}.jsonl`);
  if (!existsSync(f)) return undefined;
  return readFileSync(f, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => r.item === item && pred(r))
    .at(-1);
}

/** A fixture value: fields.mock_<name>, a list consumed one entry per call, or a default. */
export function fixture(name, fallback) {
  const v = fields[`mock_${name}`];
  if (Array.isArray(v)) {
    const n = (lastRecord(`${name}-calls`)?.n ?? 0) + 1;
    record(`${name}-calls`, { n });
    return v[Math.min(n, v.length) - 1];
  }
  return v ?? fallback;
}
