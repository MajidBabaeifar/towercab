// Tracker state: `set <state...>` records the item's ticket state.
import { item, record } from './lib.mjs';

const [cmd, ...rest] = process.argv.slice(2);
if (cmd !== 'set' || !rest.length) {
  console.error('usage: tracker.mjs set <state>');
  process.exit(2);
}
record('tracker', { state: rest.join(' ') });
console.log(`${item}: ${rest.join(' ')}`);
