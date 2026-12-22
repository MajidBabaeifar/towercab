// Record that the item restarts from a fresh view of the base branch. tcb never fetches or commits.
import { item, record } from './lib.mjs';

record('rebranch', { branch: process.env.TCB_BRANCH, base: process.env.TCB_BASE_BRANCH });
console.log(`${item}: rebranch recorded`);
