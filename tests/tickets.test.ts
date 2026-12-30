import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadWorkflowFile } from '../src/config/load.ts';
import { runOp } from '../src/engine/ops.ts';
import { loadSource } from '../src/engine/sources.ts';
import { openTickets } from '../src/engine/order.ts';
import { scrub } from '../src/engine/scrub.ts';
import { reasonOf } from '../src/engine/tickets.ts';
import { type Booted, boot, stagesOf, tmpHome, until, wf } from './helpers.ts';

type T = Record<string, unknown> & { id: string };

// each item stops at an approval in `a`, so a test decides when it finishes
const flow = (source = '') =>
  wf(`limits: { max_running_sessions: 3 }
autonomy: { levels: [a1, a2, a3], default: a1 }
actors:
  agent: { adapter: mock }
  s: { run: "true" }
stages:
  - { id: a, steps: [{ id: x, actor: s }], gate: [{ approval: { id: G, choices: [approve] } }] }
`).replace('  manual: { kind: manual }\n', `  manual: { kind: manual }\n  tr: { kind: plugin, module: tickets.mjs, autonomy_from: { field: autonomy }${source} }\n`);

/** The example plugin of the docs, with these tickets. */
function exampleHome(tickets: T[], source = ''): string {
  const home = tmpHome(flow(source));
  cpSync(resolve('examples/plugin/tickets.mjs'), join(home, 'tickets.mjs'));
  writeTickets(home, tickets);
  return home;
}
const writeTickets = (home: string, tickets: T[]) => writeFileSync(join(home, 'tickets.json'), JSON.stringify(tickets));
const tickets = (home: string) => JSON.parse(readFileSync(join(home, 'tickets.json'), 'utf8')) as T[];
const ticket = (home: string, id = 'T-1') => tickets(home).find((t) => t.id === id) as T;
const setTicket = (home: string, id: string, patch: Record<string, unknown>) => writeTickets(home, tickets(home).map((t) => (t.id === id ? { ...t, ...patch } : t)));

/** A tracker that does what `says.json` tells it, and writes down every change it gets. */
const TOLD = `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const says = (home) => JSON.parse(readFileSync(join(home, 'says.json'), 'utf8'));
export const handles = ['started', 'finished', 'closed', 'reopened', 'level_changed', 'order_changed'];
export function load(options, { home, open }) {
  writeFileSync(join(home, 'open.json'), JSON.stringify(open));
  return says(home).tickets;
}
export async function update(options, change, { home, signal }) {
  const s = says(home);
  appendFileSync(join(home, 'told.jsonl'), JSON.stringify(change) + '\\n');
  if (s.throws) throw new Error(s.throws);
  if (s.hangs) await new Promise((r) => signal.addEventListener('abort', r));
  if (s.never) await new Promise((r) => setTimeout(r, s.never));
  return s.answer ?? 'done';
}
`;
function toldHome(says: Record<string, unknown>, source = '', plugin = TOLD): string {
  const home = tmpHome(flow(source), { 'tickets.mjs': plugin });
  say(home, says);
  return home;
}
const ONE = [{ ref: 'T-1', title: 'one', autonomy: 'a1', after: [] }];
const say = (home: string, says: Record<string, unknown>) => writeFileSync(join(home, 'says.json'), JSON.stringify({ tickets: ONE, ...says }));
interface Told {
  id: string;
  what: string;
  reason: string;
  asked_again: number;
  ticket: Record<string, unknown>;
  item: { id: string; title: string; level: string; after: unknown[]; pull_requests: string[] };
}
const told = (home: string): Told[] =>
  existsSync(join(home, 'told.jsonl'))
    ? readFileSync(join(home, 'told.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : [];

const start = (home: string, o: Parameters<typeof boot>[1] = {}) => boot(home, { mock: false, ...o });
const load = (b: Booted) => loadSource(b.e, 'tr');
const op = (b: Booted, id: number, action: string, ...args: string[]) => runOp(b.e, id, { action: action as never, args, reason: 'I said so' });
const view = (b: Booted, id: number) => b.e.tickets.view(b.e.mustItem(id));
const settled = (b: Booted) => until(() => b.store.unsettledChanges('tr').length === 0, 10_000, 'every change to be settled');
async function finish(b: Booted, id: number) {
  const d = await until(() => b.store.openDecisions(id).find((x) => x.kind === 'approval'), 10_000, `the approval of WI-${id}`);
  b.e.decide(d.id, 'approve');
  await until(() => b.e.mustItem(id).status === 'done', 10_000, `WI-${id} done`);
}
const working = (b: Booted, id: number) => until(() => b.store.openDecisions(id).some((d) => d.kind === 'approval'), 10_000, `WI-${id} at work`);

test('tickets: the example plugin takes back every change', async () => {
  const home = exampleHome([
    { id: 'T-1', title: 'one', status: 'open' },
    { id: 'T-2', title: 'two', status: 'open', after: ['T-1'], level: 'a1' },
    { id: 'T-3', title: 'three', status: 'open' },
  ]);
  const b = await start(home);
  try {
    await load(b);
    await until(() => ticket(home).status === 'in progress', 10_000, 'T-1 started');
    assert.equal(ticket(home, 'T-2').status, 'open', 'nothing about work that waits');
    await op(b, 2, 'set_autonomy', 'a3');
    await op(b, 2, 'run_after', 'T-1', 'T-3');
    await until(() => ticket(home, 'T-2').level === 'a3' && (ticket(home, 'T-2').after as string[]).length === 2, 10_000, 'level and order');
    await finish(b, 1);
    await op(b, 3, 'cancel');
    await until(() => ticket(home).status === 'done' && ticket(home, 'T-3').status === 'dropped', 10_000, 'T-1 and T-3 closed');
    assert.equal(ticket(home).reason, 'It reached the end of its flow.');
    assert.equal(ticket(home, 'T-3').reason, 'I said so');
    await settled(b);
    assert.equal(view(b, 1)?.text, 'The ticket is up to date');
    // its own changes come back as no news
    const before = JSON.stringify(b.store.items());
    const r = await load(b);
    assert.deepEqual([r.created.length, r.closed], [0, 2]);
    assert.equal(JSON.stringify(b.store.items()), before);
    assert.deepEqual(b.store.ticket('tr', 'T-1')?.differs, []);
    await op(b, 3, 'reopen', 'a');
    await until(() => ticket(home, 'T-3').status === 'in progress', 10_000, 'T-3 open again');
    assert.equal(ticket(home, 'T-3').reason, undefined);
    await load(b);
    assert.deepEqual(b.store.openDecisions(3).filter((d) => d.kind === 'ticket'), []);
    assert.equal(view(b, 3)?.state, 'up_to_date');
  } finally {
    await b.close();
  }
});

test('tickets: a change says what, why and for which item', async () => {
  const home = toldHome({ tickets: [{ ref: 'T-1', title: 'one', autonomy: 'a1', extra: 7 }] });
  const b = await start(home);
  try {
    await load(b);
    await working(b, 1);
    b.e.event(1, 'pull_request', { url: 'https://example.invalid/o/r/pull/3' });
    await op(b, 1, 'cancel');
    await settled(b);
    const last = told(home).at(-1) as Told;
    assert.equal(last.what, 'closed');
    assert.equal(last.reason, 'I said so');
    assert.deepEqual(last.ticket, { ref: 'T-1', title: 'one', autonomy: 'a1', extra: 7, closed: null });
    assert.deepEqual(last.item, { id: 'WI-1', title: 'one', level: 'a1', after: [], pull_requests: ['https://example.invalid/o/r/pull/3'] });
    assert.equal(reasonOf('finished', 'goto done: ship: pass'), 'It reached the end of its flow.');
    assert.equal(reasonOf('finished', 'released by hand'), 'released by hand');
  } finally {
    await b.close();
  }
});

test('tickets: changes that follow each other quickly are no conflict', async () => {
  const home = exampleHome([{ id: 'T-1', title: 'one', status: 'open' }]);
  const b = await start(home);
  try {
    await load(b);
    await working(b, 1);
    for (const lv of ['a2', 'a3']) {
      await op(b, 1, 'set_autonomy', lv);
      await settled(b);
    }
    await op(b, 1, 'cancel');
    await settled(b);
    await op(b, 1, 'reopen', 'a');
    await settled(b);
    // no reading in between
    assert.deepEqual([ticket(home).level, ticket(home).status, view(b, 1)?.state], ['a3', 'in progress', 'up_to_date']);
  } finally {
    await b.close();
  }
});

test('tickets: a plugin says which changes it handles, and one without update works as before', async () => {
  const home = toldHome({}, '', TOLD.replace(/handles = .*/, "handles = ['finished'];"));
  const b = await start(home);
  try {
    await load(b);
    await working(b, 1);
    await op(b, 1, 'set_autonomy', 'a2');
    assert.equal(view(b, 1)?.on_cancel, 'stays_open');
    await finish(b, 1);
    await settled(b);
    assert.deepEqual(told(home).map((t) => t.what), ['finished']);
    writeFileSync(join(home, 'tickets.mjs'), TOLD.replace(/handles = .*/, "handles = ['done'];"));
    await assert.rejects(load(b), /handles 'done', which Towercab does not report\. The changes are started, /);
    writeFileSync(join(home, 'tickets.mjs'), TOLD.replace('export async function update', 'async function update'));
    // `closed` with a word of its own is only a field there
    say(home, { tickets: [...ONE, { ref: 'T-2', title: 'two', closed: 'yesterday' }] });
    assert.equal((await load(b)).created.length, 1);
    assert.equal(b.e.mustItem(2).fields.closed, 'yesterday');
    assert.equal(view(b, 2)?.text, null);
    await op(b, 2, 'cancel');
    assert.deepEqual(b.store.unsettledChanges('tr'), []);
  } finally {
    await b.close();
  }
});

test('tickets: Start now leaves the order of the ticket alone', async () => {
  const home = toldHome({ tickets: [{ ref: 'T-1', title: 'one' }, { ref: 'T-2', title: 'two', after: ['T-1'] }] });
  const b = await start(home);
  try {
    await load(b);
    await op(b, 2, 'start_now');
    await working(b, 2);
    await op(b, 2, 'cancel');
    await settled(b);
    const two = told(home).filter((t) => t.ticket.ref === 'T-2');
    assert.deepEqual(two.map((t) => t.what), ['started', 'closed']);
    assert.deepEqual(two[1].item.after, [{ ref: 'T-1', item: 'WI-1', title: 'one' }]);
  } finally {
    await b.close();
  }
});

test('tickets: a closed ticket makes no item, and only a finished one lets later work start', async () => {
  const home = toldHome({
    tickets: [
      { ref: 'F', title: 'f', closed: 'finished' },
      { ref: 'D', title: 'd', closed: 'dropped' },
      { ref: 'U', title: 'u', closed: 'some day' },
      { ref: 'A', title: 'after finished', after: ['F'] },
      { ref: 'B', title: 'after dropped', after: ['D'] },
      { ref: 'C', title: 'after unknown', after: ['U'] },
    ],
  });
  const b = await start(home);
  try {
    const r = await load(b);
    assert.deepEqual([r.created.map((c) => c.name.split(' ')[0]).length, r.closed], [3, 3]);
    await working(b, 1);
    assert.equal(b.hub.section(b.e.mustItem(2)).reason, "waits for 'd', which was dropped");
    assert.equal(b.hub.section(b.e.mustItem(3)).reason, "waits for 'u', which was closed without saying whether it was finished");
    assert.deepEqual(stagesOf(b.e, 2), []);
    // it stays so when the source stops listing the closed ones
    say(home, { tickets: [{ ref: 'B', title: 'after dropped', after: ['D'] }] });
    await load(b);
    assert.equal(b.hub.section(b.e.mustItem(2)).reason, "waits for 'd', which was dropped");
    assert.deepEqual(openTickets(b.store, ['tr']), []);
  } finally {
    await b.close();
  }
});

test('tickets: a ticket that an item wrote may be closed when it is first listed', async () => {
  const home = toldHome({ tickets: [] });
  const b = await start(home);
  try {
    const waitsFor = (ref: string) => {
      const wrote = b.e.create({ title: `writes ${ref}` });
      b.store.patchItem(wrote.id, { ticket: { source: 'tr', ref } }, b.e.now());
      return { wrote: wrote.id, later: b.e.create({ title: 'later', after: [`WI-${wrote.id}`] }).id };
    };
    const [f, d] = [waitsFor('F'), waitsFor('K-1')];
    await finish(b, f.wrote);
    await finish(b, d.wrote);
    assert.match(b.hub.section(b.e.mustItem(f.later)).reason, /which wrote a ticket that tr does not list yet/);
    say(home, { tickets: [{ ref: 'F', title: 'f', closed: 'finished' }, { ref: 'D', key: 'K-1', title: 'd', closed: 'dropped' }] });
    await load(b);
    await working(b, f.later);
    assert.equal(b.hub.section(b.e.mustItem(d.later)).reason, `waits for WI-${d.wrote}, which wrote 'd', which was dropped`);
  } finally {
    await b.close();
  }
});

test('tickets: an order with a ticket of another source stays when the ticket changes', async () => {
  const home = toldHome({ tickets: [...ONE, { ref: 'T-2', title: 'two', after: ['T-1'] }] });
  writeFileSync(join(home, 'workflow.yaml'), readFileSync(join(home, 'workflow.yaml'), 'utf8').replace('  tr: {', '  other: { kind: mock, path: other.yaml }\n  tr: {'));
  writeFileSync(join(home, 'other.yaml'), '- { ref: O-1, title: elsewhere, not_ready: not merged yet }\n');
  const b = await start(home);
  try {
    await loadSource(b.e, 'other');
    await load(b);
    await op(b, 2, 'run_after', 'T-1', 'other:O-1');
    await until(() => told(home).some((t) => t.what === 'order_changed'), 10_000, 'the order told');
    assert.deepEqual(told(home).find((t) => t.what === 'order_changed')?.item.after, [{ ref: 'T-1', item: 'WI-1', title: 'one' }, { ref: null, item: null, title: 'elsewhere' }]);
    await settled(b);
    say(home, { tickets: [...ONE, { ref: 'T-2', title: 'two', after: [] }] });
    await load(b);
    assert.equal(b.e.mustItem(2).run_after.length, 2, 'both changed, so nothing is overwritten');
    assert.equal(view(b, 2)?.text, 'The ticket and this item differ in order');
  } finally {
    await b.close();
  }
});

test('tickets: load gets the open tickets, and a missing one closes nothing', async () => {
  const home = toldHome({ tickets: [...ONE, { ref: 'T-2', title: 'two' }] });
  const b = await start(home);
  try {
    await load(b);
    await working(b, 2);
    await op(b, 1, 'cancel');
    say(home, { tickets: [] });
    await load(b);
    assert.deepEqual((JSON.parse(readFileSync(join(home, 'open.json'), 'utf8')) as T[]).map((t) => [t.ref, t.title]), [['T-2', 'two']]);
    assert.equal(b.e.mustItem(2).status, 'active');
    assert.deepEqual(b.store.openDecisions(2).map((d) => d.kind), ['approval']);
  } finally {
    await b.close();
  }
});

test('tickets: a change survives an error and a restart with the same id', async () => {
  const home = toldHome({ throws: 'the tracker is down' });
  let b = await start(home, { scale: 1 });
  try {
    await load(b);
    await working(b, 1);
    await op(b, 1, 'cancel');
    await until(() => view(b, 1)?.state === 'failing', 10_000, 'the failure to show');
    assert.equal(view(b, 1)?.reason, 'the tracker is down');
    assert.equal(b.e.mustItem(1).status, 'cancelled', 'the item does not wait for its ticket');
    assert.ok(b.store.unsettledChanges('tr')[0].next_at > b.e.now() + 30_000, 'the next try comes later');
    const id = b.store.unsettledChanges('tr')[0].id;
    await b.close();
    say(home, {});
    b = await start(home, { scale: 1 });
    await settled(b);
    assert.equal(told(home).at(-1)?.id, id);
    assert.equal(view(b, 1)?.state, 'up_to_date');
  } finally {
    await b.close();
  }
});

test('tickets: only the newest state is kept to send', async () => {
  const home = toldHome({ throws: 'down' });
  const b = await start(home, { scale: 1 });
  try {
    await load(b);
    await working(b, 1);
    for (const lv of ['a2', 'a3', 'a2']) await op(b, 1, 'set_autonomy', lv);
    await op(b, 1, 'cancel');
    assert.deepEqual(b.store.unsettledChanges('tr').map((c) => c.what).sort(), ['closed', 'level_changed'], 'that work started says nothing any more');
    await op(b, 1, 'reopen', 'a');
    assert.deepEqual(b.store.unsettledChanges('tr').map((c) => c.what).sort(), ['level_changed', 'reopened', 'started']);
    say(home, {});
    await op(b, 1, 'update_ticket').catch(() => {});
    for (const c of b.store.unsettledChanges('tr')) b.store.patchTicketChange(c.id, { next_at: 0 });
    await settled(b);
    const sent = told(home).slice(-3);
    assert.equal(sent.find((t) => t.what === 'level_changed')?.item.level, 'a2');
  } finally {
    await b.close();
  }
});

test('tickets: a refusal waits for the person', async () => {
  const home = toldHome({ answer: { state: 'refused', reason: 'You may not close it.', link: 'javascript:alert(1)' } });
  const b = await start(home);
  try {
    await load(b);
    await working(b, 1);
    await op(b, 1, 'cancel');
    await until(() => view(b, 1)?.state === 'refused', 10_000, 'the refusal');
    assert.deepEqual([view(b, 1)?.text, view(b, 1)?.reason, view(b, 1)?.retry, view(b, 1)?.link], ['The ticket was not updated', 'You may not close it.', true, null]);
    const n = told(home).length;
    b.e.tickets.checked('tr');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(told(home).length, n, 'nobody asked to try again');
    say(home, {});
    await op(b, 1, 'update_ticket');
    await settled(b);
    assert.equal(told(home).at(-1)?.id, told(home)[n - 1].id);
    assert.equal(told(home).at(-1)?.asked_again, 1);
    assert.equal(view(b, 1)?.text, 'The ticket is up to date');
    await assert.rejects(op(b, 1, 'update_ticket'), /has no update to try again/);
  } finally {
    await b.close();
  }
});

test('tickets: a slow plugin holds up only its own source', async () => {
  const home = toldHome({ never: 3000 });
  const b = await start(home);
  try {
    b.e.tickets.limitMs = 300;
    await load(b);
    await until(() => told(home).length === 1, 10_000, 'the first call');
    const t0 = Date.now();
    const other = b.e.create({ title: 'something else' });
    await working(b, other.id);
    await op(b, 1, 'cancel');
    assert.ok(Date.now() - t0 < 2500, 'the other work did not wait');
    await until(() => /still busy|did not answer within/.test(String(b.store.ticketChanges('tr', 'T-1').map((c) => c.why))), 10_000, 'the time limit');
    await assert.rejects(load(b), /is still busy with an earlier call/);
    assert.equal(told(home).length, 1, 'never two calls at once');
    say(home, {});
    await until(() => b.store.unsettledChanges('tr').length === 0, 10_000, 'the change after all');
  } finally {
    await b.close();
  }
});

test('tickets: a plugin that hangs does not hold up a stop', async () => {
  const home = toldHome({ hangs: true });
  const b = await start(home);
  await load(b);
  await until(() => told(home).length === 1, 10_000, 'the call');
  const t0 = Date.now();
  await b.close();
  assert.ok(Date.now() - t0 < 5000);
});

test('tickets: a change on its way is asked about at each check until it is done', async () => {
  const home = toldHome({ answer: { state: 'on_its_way', link: 'https://github.com/o/r/pull/12' } }, ', poll: PT5M');
  const b = await start(home, { scale: 1 });
  try {
    await until(() => b.store.items().length === 1, 10_000, 'the item');
    await working(b, 1);
    await op(b, 1, 'cancel');
    await until(() => view(b, 1)?.link, 10_000, 'the link');
    assert.deepEqual([view(b, 1)?.state, view(b, 1)?.text, view(b, 1)?.link], ['on_its_way', 'The ticket update is on its way', { url: 'https://github.com/o/r/pull/12', label: 'Pull request #12' }]);
    const n = told(home).length;
    await new Promise((r) => setTimeout(r, 1300));
    assert.equal(told(home).length, n, 'not before the next check');
    await load(b);
    await until(() => told(home).length === n + 1, 10_000, 'the question');
    assert.equal(told(home)[n].id, told(home)[n - 1].id);
    say(home, {});
    await load(b);
    await settled(b);
    assert.equal(view(b, 1)?.state, 'up_to_date');
  } finally {
    await b.close();
  }
});

test('tickets: a waiting item follows its ticket', async () => {
  const T2 = { ref: 'T-2', title: 'two', description: 'old', autonomy: 'a1', after: ['T-1'] };
  const home = toldHome({ tickets: [...ONE, T2, { ref: 'T-3', title: 'three' }] });
  const b = await start(home);
  try {
    await load(b);
    await op(b, 2, 'note');
    say(home, { tickets: [...ONE, { ...T2, title: 'second', description: 'new', autonomy: 'a3', after: ['T-1', 'T-3'] }, { ref: 'T-3', title: 'three' }] });
    await load(b);
    const two = b.e.mustItem(2);
    assert.deepEqual([two.title, two.fields.description, two.autonomy, two.run_after], ['second', 'new', 'a3', [{ ref: 'T-1' }, { ref: 'T-3' }]]);
    assert.ok(told(home).every((t) => t.ticket.ref !== 'T-2'), 'following is no change of its own');
    assert.equal(view(b, 2)?.state, 'up_to_date');
    say(home, { tickets: [...ONE, { ...T2, closed: 'finished' }] });
    await load(b);
    assert.equal(b.e.mustItem(2).status, 'done');
    assert.ok(told(home).every((t) => t.ticket.ref !== 'T-2'));
  } finally {
    await b.close();
  }
});

test('tickets: when the ticket and its item both changed, nothing is overwritten', async () => {
  const T2 = { ref: 'T-2', title: 'two', autonomy: 'a1', after: ['T-1'] };
  const home = toldHome({ tickets: [...ONE, T2], throws: 'down' });
  const b = await start(home, { scale: 1 });
  try {
    await load(b);
    await op(b, 2, 'set_autonomy', 'a2');
    say(home, { tickets: [...ONE, { ...T2, autonomy: 'a3' }] });
    await load(b);
    assert.equal(b.e.mustItem(2).autonomy, 'a2');
    assert.deepEqual([view(b, 2)?.state, view(b, 2)?.text], ['differs', 'The ticket and this item differ in level']);
    const n = told(home).filter((t) => t.ticket.ref === 'T-2').length;
    await load(b);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(told(home).filter((t) => t.ticket.ref === 'T-2').length, n, 'it is not sent any more');
    // the ticket agrees again
    say(home, { tickets: [...ONE, { ...T2, autonomy: 'a2' }] });
    await load(b);
    assert.equal(view(b, 2)?.state, 'up_to_date');
    // or the person says that the item is right
    say(home, { tickets: [...ONE, { ...T2, autonomy: 'a1' }] });
    await load(b);
    assert.equal(view(b, 2)?.state, 'up_to_date', 'only the ticket changed, so the item followed');
    assert.equal(b.e.mustItem(2).autonomy, 'a1');
    // an item at work keeps its text and says so
    await working(b, 1);
    say(home, { tickets: [{ ...ONE[0], title: 'uno' }, { ...T2, autonomy: 'a1' }] });
    await load(b);
    assert.equal(b.e.mustItem(1).title, 'one');
    assert.equal(view(b, 1)?.text, 'The ticket and this item differ in title');
  } finally {
    await b.close();
  }
});

test('tickets: a ticket closed while its item is at work asks the person', async () => {
  const home = toldHome({});
  const b = await start(home);
  try {
    await load(b);
    await working(b, 1);
    say(home, { tickets: [{ ...ONE[0], closed: 'dropped' }] });
    await load(b);
    const asked = () => b.store.openDecisions(1).find((d) => d.kind === 'ticket');
    const a = b.hub.describe(b.e.mustItem(1)).attention as { what: string; why: string; choices: { id: string; label: string }[] };
    assert.equal(a.what, 'Its ticket was closed. Keep working?');
    assert.deepEqual(a.choices.map((c) => c.label), ['Keep working', 'Close item']);
    assert.equal(view(b, 1)?.on_cancel, 'closed_already');
    assert.equal(view(b, 1)?.text, null, 'the card says it');
    say(home, {});
    await load(b);
    assert.equal(asked(), undefined, 'open again, so nothing to ask');
    say(home, { tickets: [{ ...ONE[0], closed: 'dropped' }] });
    await load(b);
    b.e.decide((asked() as { id: number }).id, 'keep_working');
    await load(b);
    assert.equal(asked(), undefined, 'asked once');
    assert.equal(b.e.mustItem(1).status, 'active');
    assert.equal(view(b, 1)?.text, 'The ticket is closed');
    say(home, {});
    await load(b);
    say(home, { tickets: [{ ...ONE[0], closed: 'dropped' }] });
    await load(b);
    b.e.decide((asked() as { id: number }).id, 'close_item');
    await until(() => b.e.mustItem(1).status === 'cancelled', 10_000, 'the item closed');
    assert.deepEqual(told(home).map((t) => t.what), ['started']);
  } finally {
    await b.close();
  }
});

test('tickets: how somebody else closed a ticket is not overwritten when its item ends', async () => {
  const cases = [
    { closed: 'dropped', end: 'finish', text: 'The ticket was closed as dropped, unlike this item' },
    { closed: 'dropped', end: 'cancel', text: 'The ticket is up to date' },
    { closed: 'finished', end: 'cancel', text: 'The ticket was closed as finished, unlike this item' },
    { closed: 'finished', end: 'finish', text: 'The ticket is up to date' },
  ];
  for (const keep of [false, true])
    for (const c of cases) {
      const home = exampleHome([{ id: 'T-1', title: 'one', status: 'open' }]);
      const b = await start(home);
      try {
        await load(b);
        await working(b, 1);
        await settled(b);
        const status = c.closed === 'finished' ? 'done' : 'dropped';
        setTicket(home, 'T-1', { status, reason: 'theirs' });
        await load(b);
        const card = b.store.openDecisions(1).find((d) => d.kind === 'ticket');
        assert.ok(card);
        if (keep) b.e.decide(card.id, 'keep_working');
        if (c.end === 'finish') await finish(b, 1);
        else await op(b, 1, 'cancel');
        assert.deepEqual(b.store.unsettledChanges('tr'), []);
        await load(b);
        assert.deepEqual([ticket(home).status, ticket(home).reason, view(b, 1)?.text], [status, 'theirs', c.text], JSON.stringify({ keep, ...c }));
      } finally {
        await b.close();
      }
    }
});

test('tickets: Towercab may change how it closed a ticket itself', async () => {
  const home = exampleHome([{ id: 'T-1', title: 'one', status: 'open' }]);
  // its plugin cannot open a ticket again, so the ticket stays closed while the item goes on
  writeFileSync(join(home, 'tickets.mjs'), readFileSync(join(home, 'tickets.mjs'), 'utf8').replace(/handles = .*/, "handles = ['finished', 'closed'];"));
  const b = await start(home);
  try {
    await load(b);
    await working(b, 1);
    await op(b, 1, 'cancel');
    await settled(b);
    await load(b);
    await op(b, 1, 'reopen', 'a');
    await finish(b, 1);
    await settled(b);
    assert.deepEqual([ticket(home).status, view(b, 1)?.state], ['done', 'up_to_date']);
  } finally {
    await b.close();
  }
});

test('tickets: work that waited stays waiting when what it waited for was dropped', async () => {
  const home = exampleHome([{ id: 'T-1', title: 'one', status: 'open' }, { id: 'T-2', title: 'two', status: 'open', after: ['T-1'] }]);
  const b = await start(home);
  try {
    await load(b);
    await working(b, 1);
    await op(b, 1, 'cancel');
    await settled(b);
    assert.equal(ticket(home).status, 'dropped');
    await load(b);
    assert.deepEqual(stagesOf(b.e, 2), []);
    assert.match(b.hub.section(b.e.mustItem(2)).reason, /waits for WI-1, which was cancelled/);
  } finally {
    await b.close();
  }
});

test('tickets: one finished item makes the ticket finished, and an open one keeps it open', async () => {
  const home = exampleHome([{ id: 'T-1', title: 'one', status: 'open' }]);
  const b = await start(home);
  try {
    await load(b);
    await finish(b, 1);
    await settled(b);
    b.e.create({ title: 'one again', source: 'tr', source_ref: 'T-1' });
    await working(b, 2);
    await op(b, 2, 'cancel');
    await settled(b);
    assert.equal(ticket(home).status, 'done');
    assert.equal(view(b, 1), null, 'the line is on the newest item');
  } finally {
    await b.close();
  }
});

/** T-1 with two ended items, whose last change is on its way. */
async function twice(b: Booted, first: 'finish' | 'cancel', second: 'finish' | 'cancel') {
  const end = async (id: number, how: string) => {
    await working(b, id);
    if (how === 'finish') await finish(b, id);
    else await op(b, id, 'cancel');
  };
  await load(b);
  await end(1, first);
  b.e.create({ title: 'one again', source: 'tr', source_ref: 'T-1' });
  await end(2, second);
  await until(() => b.store.unsettledChanges('tr').every((c) => c.state === 'on_its_way'), 10_000, 'the change on its way');
}

test('tickets: a ticket with a finished item is read back as finished, whichever item is newer', async () => {
  const same = 'The ticket is up to date';
  const cases = [
    { items: ['finish', 'cancel'], closed: 'finished', text: same },
    { items: ['cancel', 'finish'], closed: 'finished', text: same },
    { items: ['finish', 'cancel'], closed: 'dropped', text: 'The ticket was closed as dropped, but WI-1 finished' },
    { items: ['cancel', 'finish'], closed: 'dropped', text: 'The ticket was closed as dropped, unlike this item' },
    { items: ['cancel', 'cancel'], closed: 'dropped', text: same },
    { items: ['cancel', 'cancel'], closed: 'finished', text: 'The ticket was closed as finished, unlike this item' },
  ] as const;
  for (const c of cases) {
    const home = toldHome({ answer: 'on_its_way' });
    const b = await start(home);
    try {
      await twice(b, c.items[0], c.items[1]);
      say(home, { answer: 'on_its_way', tickets: [{ ...ONE[0], closed: c.closed }] });
      await load(b);
      // Towercab may still be asking about its change, which then says the same as the ticket
      assert.equal(b.store.ticket('tr', 'T-1')?.differs.includes('end'), c.text !== same, JSON.stringify(c));
      if (c.text === same) {
        say(home, { tickets: [{ ...ONE[0], closed: c.closed }] });
        await load(b);
        await settled(b);
      }
      assert.equal(view(b, 2)?.text, c.text, JSON.stringify(c));
    } finally {
      await b.close();
    }
  }
});

test('tickets: a difference that is none settles at the next reading', async () => {
  for (const closed of ['finished', 'dropped']) {
    const home = toldHome({ answer: 'on_its_way' });
    const b = await start(home);
    try {
      await twice(b, 'finish', 'cancel');
      say(home, { answer: 'on_its_way', tickets: [{ ...ONE[0], closed }] });
      await load(b);
      // as an earlier version left it, which compared the ticket with the newest item only
      const t = b.store.ticket('tr', 'T-1');
      const change = b.store.ticketChanges('tr', 'T-1').find((c) => c.part === 'end');
      assert.ok(t && change);
      b.store.putTicket({ ...t, differs: ['end'] });
      b.store.patchTicketChange(change.id, { state: 'conflict' });
      assert.equal(view(b, 2)?.state, 'differs');
      const n = told(home).length;
      await load(b);
      assert.equal(view(b, 2)?.state, closed === 'finished' ? 'up_to_date' : 'differs', closed);
      assert.equal(told(home).length, n, 'nothing is sent for it');
    } finally {
      await b.close();
    }
  }
});

test('tickets: with mock agents nothing is written', async () => {
  const home = toldHome({});
  const b = await boot(home);
  try {
    await load(b);
    await working(b, 1);
    await op(b, 1, 'cancel');
    assert.deepEqual([b.store.unsettledChanges('tr'), told(home)], [[], []]);
    await assert.rejects(b.e.tickets.sync('tr'), /writes nothing to a tracker/);
  } finally {
    await b.close();
  }
});

test('tickets: a sign-in of a plugin is in no message or record', async () => {
  const secret = 'hunter2hunter2';
  const home = toldHome({ throws: `401 for https://me:${secret}@example.invalid/x?access_token=abc123 with ${secret}` }, `, options: { token: ${secret} }`);
  const b = await start(home, { scale: 1 });
  try {
    await load(b);
    await until(() => view(b, 1)?.state === 'failing', 10_000, 'the failure');
    assert.equal(view(b, 1)?.reason, '401 for https://example.invalid/x?access_token=[hidden] with [hidden]');
    assert.ok(!JSON.stringify(b.store.db.prepare('SELECT data FROM events').all()).includes(secret));
    assert.equal(scrub('Bearer abcdef123456 and ghp_abcdefghijkl', {}, []), 'Bearer [hidden] and [hidden]');
    assert.equal(scrub('token authentication failed', {}, []), 'token authentication failed');
  } finally {
    await b.close();
  }
});

test('cli: sync lists the open tickets of ended items, and changes them only after yes', async () => {
  const home = exampleHome([
    { id: 'T-1', title: 'one', status: 'open' },
    { id: 'T-2', title: 'two', status: 'open' },
    { id: 'T-3', title: 'three', status: 'open' },
  ]);
  // the plugin took nothing back when these ended
  const plugin = readFileSync(join(home, 'tickets.mjs'), 'utf8');
  writeFileSync(join(home, 'tickets.mjs'), plugin.replace('export async function update', 'async function update'));
  const b = await start(home);
  const sync = (...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((res) => {
      const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/cli/tcb.ts', '--home', home, 'sync', 'tr', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('close', (code) => res({ code, out }));
    });
  try {
    await load(b);
    await finish(b, 1);
    await op(b, 2, 'cancel');
    await working(b, 3);
    assert.match((await sync()).out, /takes no changes back/);
    writeFileSync(join(home, 'tickets.mjs'), plugin);
    await load(b);
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual([ticket(home).status, ticket(home, 'T-2').status], ['open', 'open'], 'turning it on sends nothing by itself');
    assert.equal(view(b, 1)?.text, 'The ticket is still open');
    const shown = await sync();
    assert.equal(shown.code, 0);
    assert.match(shown.out, /2 tickets in tr still open.*\n {2}T-1 {2}one \(WI-1\): finished\n {2}T-2 {2}two \(WI-2\): closed without finishing\nNothing was changed\./);
    assert.equal(ticket(home).status, 'open');
    assert.equal(b.store.items().length, 3, 'it makes no item');
    assert.match((await sync('--yes')).out, /telling tr about 2 tickets/);
    await until(() => ticket(home).status === 'done' && ticket(home, 'T-2').status === 'dropped', 10_000, 'both closed');
    await settled(b);
    assert.match((await sync()).out, /Every ticket in tr whose item ended is closed/);
  } finally {
    await b.close();
  }
});

test('tickets: a version 3 source gives its plugin options', () => {
  const check = (source: string) => {
    const home = mkdtempSync(join(tmpdir(), 'tcb-test-'));
    cpSync(resolve('examples/plain'), home, { recursive: true });
    cpSync(resolve('examples/plugin/tickets.mjs'), join(home, 'tickets.mjs'));
    const file = join(home, 'settings.yaml');
    const s = readFileSync(file, 'utf8');
    writeFileSync(file, s.replace(/^sources:\n/m, `sources:\n  tracker: ${source}\n`));
    const flow = join(home, 'workflow.yaml');
    writeFileSync(flow, readFileSync(flow, 'utf8').replace(/^( +)starts_from:\n/m, '$1starts_from:\n$1  - tracker\n'));
    return loadWorkflowFile(home);
  };
  const good = check('{ plugin: tickets.mjs, options: { file: my.json } }');
  assert.deepEqual(good.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message), []);
  assert.deepEqual(good.workflow?.sources.tracker.options, { file: 'my.json' });
  assert.match(check('{ plugin: tickets.mjs, options: my.json }').diagnostics.map((d) => d.message).join(), /options must be settings by name/);
  assert.match(check('{ title: Mine, options: { a: 1 } }').diagnostics.map((d) => d.message).join(), /has no plugin to give options to/);
});
