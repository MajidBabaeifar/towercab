// CI pipeline state for the item's MR: prints pass, red or running.
import { fixture, lastRecord, mode, record } from './lib.mjs';

const s = mode === 'mock' ? fixture('pipeline', 'pass') : (lastRecord('pipeline')?.status ?? 'running');
record('pipeline', { status: s, polled: true });
console.log(s);
