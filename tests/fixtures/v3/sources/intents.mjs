// A stand-in for the owner's intents plugin: tickets come from tickets.json next to the flow, so a
// test can say what the intents repository holds.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function load(_options, ctx) {
  const f = join(ctx.home, 'tickets.json');
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : [];
}
