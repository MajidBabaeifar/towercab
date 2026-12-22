import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSource } from '../src/engine/sources.ts';
import { type Booted, boot, FakeClock, tmpHome } from './helpers.ts';

// WF-18, ENG-23: every test drives a fake clock and ticks the scheduler itself

const DAY = 24 * 60 * 60 * 1000;

const flow = (schedule: string, extra = '') => `version: 2
name: t
sources:
  manual: { kind: manual }
  weekly:
    kind: schedule
${schedule}
    item: { title: 'Roundup {date}', repo: towercab, labels: [roundup], autonomy: a3, fields: { scope: week } }
${extra}actors:
  agent: { adapter: mock }
defaults: { session: { context: fresh }, workspace: none }
coordinator: { actor: agent }
stages: [{ id: a }]
`;

const scheduled = (b: Booted) => b.store.items().filter((i) => i.source === 'weekly');

/** The events tcb wrote without an item. */
function events(b: Booted, type: string): Record<string, unknown>[] {
  const rows = b.store.db.prepare('SELECT data FROM events WHERE item_id IS NULL AND type = ? ORDER BY id').all(type) as { data: string }[];
  return rows.map((r) => JSON.parse(r.data));
}

test('schedule: an interval source creates one item per due time', async () => {
  const t0 = new Date(2026, 11, 21, 9, 0).getTime();
  const clock = new FakeClock(t0);
  const b = await boot(tmpHome(flow('    every: P7D')), { hub: false, clock });
  try {
    // the first run is when tcb first sees the schedule
    assert.equal(scheduled(b).length, 1);
    const it = scheduled(b)[0];
    assert.equal(it.title, 'Roundup 2026-12-21');
    assert.equal(it.repo, 'towercab');
    assert.deepEqual(it.labels, ['roundup']);
    assert.equal(it.autonomy, 'a3');
    assert.equal(it.fields.scope, 'week');
    assert.equal(it.source_ref, new Date(t0).toISOString());
    b.e.scheduler.tick();
    clock.t = t0 + 3 * DAY;
    b.e.scheduler.tick();
    assert.equal(scheduled(b).length, 1);
    clock.t = t0 + 7 * DAY;
    b.e.scheduler.tick();
    b.e.scheduler.tick();
    assert.deepEqual(scheduled(b).map((i) => i.title), ['Roundup 2026-12-21', 'Roundup 2026-12-28']);
    assert.deepEqual(events(b, 'scheduled').map((x) => x.due), [new Date(t0).toISOString(), new Date(t0 + 7 * DAY).toISOString()]);
    await assert.rejects(loadSource(b.e, 'weekly'), /schedule source/);
  } finally {
    await b.close();
  }
});

test('schedule: weekdays and a time of day', async () => {
  // Tuesday 22 December 2026, 10:00: Monday's run was before tcb saw the schedule, so it is not made
  const clock = new FakeClock(new Date(2026, 11, 22, 10, 0).getTime());
  const b = await boot(tmpHome(flow("    days: [mon, thu]\n    at: '09:00'")), { hub: false, clock });
  try {
    assert.equal(scheduled(b).length, 0);
    assert.equal(b.e.scheduler.view()[0].next_at, new Date(2026, 11, 24, 9, 0).getTime());
    clock.t = new Date(2026, 11, 24, 8, 59).getTime();
    b.e.scheduler.tick();
    assert.equal(scheduled(b).length, 0);
    clock.t = new Date(2026, 11, 24, 9, 0).getTime();
    b.e.scheduler.tick();
    clock.t = new Date(2026, 11, 24, 17, 0).getTime();
    b.e.scheduler.tick();
    assert.deepEqual(scheduled(b).map((i) => i.title), ['Roundup 2026-12-24']);
    assert.equal(b.e.scheduler.view()[0].next_at, new Date(2026, 11, 28, 9, 0).getTime());
  } finally {
    await b.close();
  }
});

test('schedule: a restart neither repeats a run nor catches up more than one interval', async () => {
  const t0 = new Date(2026, 11, 21, 9, 0).getTime();
  const home = tmpHome(flow('    every: P1D'));
  const clock = new FakeClock(t0);
  let b = await boot(home, { hub: false, clock });
  await b.close();
  // the same due time after a restart: no second item
  clock.t = t0 + 3 * 60 * 60 * 1000;
  b = await boot(home, { hub: false, clock });
  try {
    assert.equal(scheduled(b).length, 1);
  } finally {
    await b.close();
  }
  // down for three and a half days: only the latest missed run is made, the older ones are not
  clock.t = t0 + 3.5 * DAY;
  b = await boot(home, { hub: false, clock });
  try {
    b.e.scheduler.tick();
    assert.deepEqual(scheduled(b).map((i) => i.source_ref), [new Date(t0).toISOString(), new Date(t0 + 3 * DAY).toISOString()]);
    assert.equal(b.e.scheduler.view()[0].next_at, t0 + 4 * DAY);
  } finally {
    await b.close();
  }
});

test('schedule: a refused run is noted once and tried again', async () => {
  const clock = new FakeClock(new Date(2026, 11, 21, 9, 0).getTime());
  const b = await boot(tmpHome(flow('    every: P7D', "    accept: \"item.scope == 'month'\"\n    accept_reason: only monthly\n")), { hub: false, clock });
  try {
    assert.equal(scheduled(b).length, 0);
    const v = b.e.scheduler.view()[0];
    assert.equal(v.error, 'only monthly');
    assert.equal(v.next_at, clock.t + 60_000);
    clock.t += 60_000;
    b.e.scheduler.tick();
    assert.deepEqual(events(b, 'schedule_failed').map((x) => x.error), ['only monthly']);
  } finally {
    await b.close();
  }
});

test('schedule: tcb status shows the next run', async () => {
  const t0 = new Date(2026, 11, 21, 9, 0).getTime();
  const b = await boot(tmpHome(flow('    every: P7D')), { hub: false, clock: new FakeClock(t0) });
  try {
    const res = await fetch(`http://127.0.0.1:${b.srv.port}/api/status`, { headers: { authorization: `Bearer ${b.srv.token}` } });
    const s = (await res.json()) as { schedules: Record<string, unknown>[] };
    assert.deepEqual(s.schedules, [
      { source: 'weekly', schedule: 'every P7D', last_at: t0, next_at: t0 + 7 * DAY, next: '2026-12-28 09:00 mon', error: null },
    ]);
  } finally {
    await b.close();
  }
});
