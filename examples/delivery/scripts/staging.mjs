// Staging watch: prints pass, failed or running.
import { fixture, lastRecord, mode, record } from './lib.mjs';

const s = mode === 'mock' ? fixture('staging', 'pass') : (lastRecord('staging')?.status ?? 'running');
record('staging', { status: s, polled: true });
console.log(s);
