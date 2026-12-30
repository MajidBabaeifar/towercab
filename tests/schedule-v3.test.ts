import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadWorkflowFile } from '../src/config/load.ts';
import { runOp } from '../src/engine/ops.ts';
import { meanToStop, offText, Uptime } from '../src/engine/uptime.ts';
import { loadSource } from '../src/engine/sources.ts';
import { FINAL } from '../src/store.ts';
import { latestOf, nextOf, plainWhen, readEvery, type Times, WEEKDAYS } from '../src/util/schedule.ts';
import { type Booted, boot, FakeClock, until } from './helpers.ts';

// WF-30, ENG-31, UI-29: schedules in a version 3 flow. Every test drives a fake clock and ticks the
// scheduler itself; the flow is examples/plain with its schedule changed as each test needs.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Monday 21 December 2026, 09:00 local time */
const MON = new Date(2026, 11, 21, 9, 0).getTime();

/** examples/plain in a temp folder, with `schedule` as the settings of its schedule 'every monday'. */
function plainHome(schedule: string): string {
  const home = join(mkdtempSync(join(tmpdir(), 'tcb-sched-')), 'flow');
  cpSync(resolve('examples/plain'), home, { recursive: true });
  const f = join(home, 'settings.yaml');
  const text = readFileSync(f, 'utf8');
  writeFileSync(f, text.replace(/ {2}every monday:\n(?: {4}.*\n)+/, `  every monday:\n${schedule.replace(/^/gm, '    ')}\n`));
  return home;
}

const SCHEDULE = "every: monday 09:00\ntask: Tidy up, {date}\nacceptance: tidy on {date}\nautonomy: hands_off";
const scheduled = (b: Booted) => b.store.items().filter((i) => i.source === 'every monday');

async function api<T>(b: Booted, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${b.srv.port}${path}`, {
    method,
    headers: { authorization: `Bearer ${b.srv.token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (await res.json()) as T;
}

const errors = (home: string) => loadWorkflowFile(home).diagnostics.filter((d) => d.severity === 'error').map((d) => d.message);

test('schedule: a version 3 schedule is a source with every and task', () => {
  const home = plainHome("every:\n  - monday 09:00\n  - 6h\ntask: Tidy up, {date}\nrepo: personal-blog\nacceptance: tidy\nautonomy: careful\npaused: true");
  const r = loadWorkflowFile(home);
  assert.deepEqual(errors(home), []);
  const s = r.workflow?.sources['every monday'];
  assert.equal(s?.kind, 'schedule');
  assert.equal(s?.workflow, 'try a change');
  assert.deepEqual(s?.schedule?.plain?.map((t) => t.text), ['monday 09:00', '6h']);
  assert.equal(s?.schedule?.paused, true);
  assert.deepEqual(s?.schedule?.item, { title: 'Tidy up, {date}', repo: 'personal-blog', labels: [], autonomy: 'careful', fields: { acceptance: 'tidy' } });
  // task is required; a level the flow does not have and a key that is no field the flow needs are errors
  assert.match(errors(plainHome('every: day 09:00')).join('\n'), /The schedule 'every monday' needs task/);
  assert.match(errors(plainHome('every: day 09:00\ntask: t\nautonomy: reckless')).join('\n'), /level 'reckless', which workflow\.yaml does not have/);
  assert.match(errors(plainHome('every: day 09:00\ntask: t\nlabels: [x]')).join('\n'), /has 'labels', which Towercab does not know\. Use one of: every, task, repo, autonomy, paused, acceptance/);
  assert.match(errors(plainHome('task: t')).join('\n'), /needs every: when it runs/);
});

test('schedule: every is read as a person writes it, and an unknown form shows the forms it knows', () => {
  assert.deepEqual(readEvery('30m'), { text: '30m', every: 'PT30M' });
  assert.deepEqual(readEvery('6h'), { text: '6h', every: 'PT6H' });
  assert.deepEqual(readEvery('day 9:00'), { text: 'day 9:00', days: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'], at: '09:00' });
  assert.deepEqual(readEvery('weekday 09:00'), { text: 'weekday 09:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], at: '09:00' });
  assert.deepEqual(readEvery('Monday 09:00'), { text: 'Monday 09:00', days: ['mon'], at: '09:00' });
  assert.deepEqual(readEvery('thu 17:30'), { text: 'thu 17:30', days: ['thu'], at: '17:30' });
  // a list: any one of them is a due time
  const list = [readEvery('monday 09:00'), readEvery('thursday 17:00')].map((t) => (t && 'days' in t ? { days: t.days.map((d) => WEEKDAYS.indexOf(d)), hour: Number(t.at.slice(0, 2)), minute: Number(t.at.slice(3)) } : null)) as Times[];
  assert.equal(latestOf(list, MON + 2 * DAY), MON);
  assert.equal(nextOf(list, MON + 2 * DAY), MON + 3 * DAY + 8 * HOUR);
  assert.equal(latestOf(list, MON + 3 * DAY + 9 * HOUR), MON + 3 * DAY + 8 * HOUR);
  for (const bad of ['0 9 * * 1', 'mondays', 'monday 25:00', 'P1D', '0m', 'someday 09:00']) assert.equal(readEvery(bad), undefined, bad);
  const msg = errors(plainHome('every: 0 9 * * 1\ntask: t')).join('\n');
  assert.match(msg, /runs every '0 9 \* \* 1', which Towercab cannot read\. Write it like one of: 30m, 6h, day 09:00, weekday 09:00, monday 09:00, or a list of these\./);
  assert.match(errors(plainHome('every: [day 09:00, 30s]\ntask: t')).join('\n'), /every must be at least 1m/);
});

test('schedule: a version 3 schedule keeps its local time through a clock change', async () => {
  // Amsterdam moves its clocks forward on Sunday 28 March 2027 and back on Sunday 31 October 2027
  const tz = process.env.TZ;
  process.env.TZ = 'Europe/Amsterdam';
  try {
    assert.notEqual(new Date(2027, 2, 27, 9).getTimezoneOffset(), new Date(2027, 2, 29, 9).getTimezoneOffset(), 'the time zone has no clock change');
    const t0 = new Date(2027, 2, 26, 10, 0).getTime();
    const clock = new FakeClock(t0);
    const b = await boot(plainHome(SCHEDULE.replace('monday 09:00', 'day 09:00')), { mock: false, hub: false, clock });
    try {
      for (const [m, d] of [[2, 27], [2, 28], [2, 29], [9, 30], [9, 31], [10, 1]]) {
        clock.t = new Date(2027, m, d, 9, 0).getTime();
        assert.equal(b.e.scheduler.view()[0].next_at, clock.t, `${d}/${m + 1}`);
        b.e.scheduler.tick();
        for (const it of scheduled(b)) if (!FINAL.includes(it.status)) await runOp(b.e, it.id, { action: 'cancel', reason: 'next' });
      }
      const hours = scheduled(b).map((i) => new Date(String(i.fields.scheduled_for)).getHours());
      assert.deepEqual(hours, [9, 9, 9, 9, 9, 9]);
      assert.deepEqual(scheduled(b).map((i) => i.title.slice(-10)), ['2027-03-27', '2027-03-28', '2027-03-29', '2027-10-30', '2027-10-31', '2027-11-01']);
    } finally {
      await b.close();
    }
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});

test('schedule: paused stops a schedule without deleting it', async () => {
  const home = plainHome(`${SCHEDULE}\npaused: true`);
  const clock = new FakeClock(MON);
  const b = await boot(home, { mock: false, hub: false, clock });
  try {
    clock.t = MON + 7 * DAY + HOUR;
    b.e.scheduler.tick();
    assert.equal(scheduled(b).length, 0);
    assert.equal(b.e.scheduler.view()[0].paused, true);
    // taking the line out lets it run from the next due time on, without making up the paused ones
    writeFileSync(join(home, 'settings.yaml'), readFileSync(join(home, 'settings.yaml'), 'utf8').replace(/\n {4}paused: true/, ''));
    assert.equal(b.e.reload().ok, true);
    b.e.scheduler.tick();
    assert.equal(scheduled(b).length, 0);
    clock.t = MON + 14 * DAY;
    b.e.scheduler.tick();
    assert.deepEqual(scheduled(b).map((i) => i.title), ['Tidy up, 2027-01-04']);
  } finally {
    await b.close();
  }
});

test('schedule: a scheduled task goes through its flow like any other', async () => {
  const clock = new FakeClock(MON + HOUR);
  const b = await boot(plainHome(SCHEDULE.replace('hands_off', 'normal')), { mock: false, clock });
  try {
    clock.t = MON + 7 * DAY;
    b.e.scheduler.tick();
    const [it] = scheduled(b);
    assert.equal(it.title, 'Tidy up, 2026-12-28');
    assert.equal(it.fields.acceptance, 'tidy on 2026-12-28');
    assert.equal(it.autonomy, 'normal');
    assert.equal(it.route, 'try a change');
    const asked: string[] = [];
    const done = await until(
      () => {
        for (const d of b.store.openDecisions(it.id)) if (d.kind === 'approval') (asked.push(d.ref), b.e.decide(d.id, 'approve'));
        const x = b.e.mustItem(it.id);
        return FINAL.includes(x.status) || x.status === 'blocked' ? x : null;
      },
      30_000,
      'the item to finish',
    );
    assert.equal(done.status, 'done', done.blocked_reason ?? '');
    // the level of the schedule's task asks where it asks for any task
    assert.deepEqual(asked, ['checks']);
  } finally {
    await b.close();
  }
});

test('schedule: a field the schedule does not give is asked for like for any task', async () => {
  const clock = new FakeClock(MON + HOUR);
  const b = await boot(plainHome('every: monday 09:00\ntask: Tidy up, {date}'), { mock: false, hub: false, clock });
  try {
    clock.t = MON + 7 * DAY;
    b.e.scheduler.tick();
    const [it] = scheduled(b);
    assert.equal(it.stage, '@interview');
    assert.deepEqual(b.store.events(it.id).find((e) => e.type === 'interview')?.data, { missing: ['acceptance'] });
    // and without a level it has the flow's default, as any task
    assert.equal(it.autonomy, 'normal');
  } finally {
    await b.close();
  }
});

test('schedule: a new due time starts no second task while the last one is unfinished', async () => {
  const clock = new FakeClock(MON + HOUR);
  const b = await boot(plainHome(SCHEDULE), { mock: false, hub: false, clock });
  try {
    clock.t = MON + 7 * DAY;
    b.e.scheduler.tick();
    const [first] = scheduled(b);
    clock.t = MON + 14 * DAY;
    b.e.scheduler.tick();
    b.e.scheduler.tick();
    assert.equal(scheduled(b).length, 1);
    // the history of the unfinished task and the page say so
    const skipped = b.store.events(first.id).filter((e) => e.type === 'schedule_skipped');
    assert.deepEqual(skipped.map((e) => e.data), [{ source: 'every monday', due: new Date(MON + 14 * DAY).toISOString() }]);
    const d = b.hub.describe(b.e.mustItem(first.id));
    assert.ok(d.activity.some((a) => a.text === 'The schedule every monday came due again (Today 09:00) and started no second item, because this one is not finished'));
    assert.deepEqual(b.e.scheduler.view()[0].skipped, { at: MON + 14 * DAY, item: `WI-${first.id}`, text: `Skipped Today 09:00: WI-${first.id} was not finished yet` });
    // the skipped due time is not made up later; once the task is finished the next one starts again
    await runOp(b.e, first.id, { action: 'cancel', reason: 'done by hand' });
    b.e.scheduler.tick();
    assert.equal(scheduled(b).length, 1);
    clock.t = MON + 21 * DAY;
    b.e.scheduler.tick();
    assert.deepEqual(scheduled(b).map((i) => i.title), ['Tidy up, 2026-12-28', 'Tidy up, 2027-01-11']);
    assert.equal(b.e.scheduler.view()[0].skipped, null);
  } finally {
    await b.close();
  }
});

test('schedule: Start now makes the task at once, and tcb load does the same', async () => {
  const clock = new FakeClock(MON + HOUR);
  const b = await boot(plainHome(`${SCHEDULE}\npaused: true`), { mock: false, hub: false, clock });
  try {
    const r = await api<{ created: { id: number }[] }>(b, 'POST', '/api/load', { source: 'every monday' });
    assert.equal(r.created.length, 1);
    const it = b.e.mustItem(r.created[0].id);
    assert.equal(it.title, 'Tidy up, 2026-12-21');
    assert.equal(it.stage, 'build');
    // the person asked, so a second one starts too, and the schedule's own times stay as they were
    clock.t += 1000;
    const again = await loadSource(b.e, 'every monday');
    assert.equal(again.created.length, 1);
    assert.equal(scheduled(b).length, 2);
    assert.equal(b.e.scheduler.view()[0].last_at, null);
  } finally {
    await b.close();
  }
});

test('schedule: the page shows the next run in words and who started a task', async () => {
  // Tuesday 22 December 2026, 10:00
  const now = MON + DAY + HOUR;
  assert.equal(plainWhen(MON + DAY + 4 * HOUR, now), 'Today 13:00');
  assert.equal(plainWhen(MON + 2 * DAY, now), 'Tomorrow 09:00');
  assert.equal(plainWhen(MON + 7 * DAY, now), 'Monday 09:00');
  assert.equal(plainWhen(MON + 14 * DAY, now), 'Monday 4 January 09:00');
  const clock = new FakeClock(now);
  const b = await boot(plainHome(SCHEDULE), { mock: false, hub: false, clock });
  try {
    const s = await api<{ system: { schedules: Record<string, unknown>[] } }>(b, 'GET', '/api/state');
    assert.deepEqual(s.system.schedules, [
      { source: 'every monday', schedule: 'monday 09:00', last_at: null, next_at: MON + 7 * DAY, next: '2026-12-28 09:00 mon', error: null, paused: false, next_words: 'Monday 09:00', skipped: null },
    ]);
    const it = b.e.scheduler.startNow('every monday');
    const d = b.hub.describe(it);
    assert.equal(d.started_by, 'every monday');
    assert.equal(d.activity[0].text, 'Started by the schedule every monday');
    // a task from New item says nothing of the kind
    const other = b.hub.describe(b.e.create({ title: 'By hand', source: 'try it', fields: { acceptance: 'x' } }));
    assert.equal(other.started_by, null);
    assert.equal(other.activity[0].text, 'Created from try it');
  } finally {
    await b.close();
  }
});

test('schedule: after an unexpected stop the page says since when Towercab was off and what was due', async () => {
  const home = plainHome(SCHEDULE);
  const clock = new FakeClock(MON - 5 * HOUR);
  const b = await boot(home, { clock });
  type Off = { off: { from: number; until: number; due: { source: string; at: number }[]; text: string }[] };
  try {
    // the first start ever, and a start after `tcb stop`, say nothing
    const first = new Uptime(b.e, 1);
    first.start();
    meanToStop(b.e.runDir, 1);
    first.stop();
    clock.t += HOUR;
    const second = new Uptime(b.e, 2);
    second.start();
    assert.deepEqual((await api<Off>(b, 'GET', '/api/state')).off, []);
    // Ctrl+C in its own terminal is the person too
    second.stop(true);
    const third = new Uptime(b.e, 3);
    third.start();
    assert.deepEqual((await api<Off>(b, 'GET', '/api/state')).off, []);
    // stopped by a signal from elsewhere at 05:00, started again at 13:20
    third.stop();
    clock.t = MON + 4 * HOUR + 20 * 60_000;
    new Uptime(b.e, 4).start();
    const text = 'Towercab was off unexpectedly from today 05:00 until 13:20. Due in that time: every monday (09:00).';
    const [off] = (await api<Off>(b, 'GET', '/api/state')).off;
    assert.deepEqual(off, { from: MON - 4 * HOUR, until: clock.t, due: [{ source: 'every monday', at: MON }], text });
    assert.equal((await api<Off>(b, 'GET', '/api/status')).off[0].text, text);
    // killed soon after: both stops are said, and nothing was due in the second
    b.e.scheduler.tick();
    clock.t += HOUR;
    new Uptime(b.e, 5).start();
    assert.deepEqual((await api<Off>(b, 'GET', '/api/state')).off.map((o) => o.due.length), [1, 0]);
    await api(b, 'POST', '/api/off/dismiss');
    assert.deepEqual((await api<Off>(b, 'GET', '/api/state')).off, []);
  } finally {
    await b.close();
  }
  // over a night, and read the next day
  const o = { from: MON - 10 * HOUR, until: MON + HOUR, due: [{ source: 'signals', at: MON }] };
  assert.equal(offText(o, MON + HOUR), 'Towercab was off unexpectedly from Sunday 20 December 23:00 until today 10:00. Due in that time: signals (today 09:00).');
});
