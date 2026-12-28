// MET-80..MET-85, WF-37, SAF-9: the figures of the Observability tab for a collector such as Prometheus.

import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadWorkflowText } from '../src/config/load.ts';
import { METRICS } from '../src/metrics.ts';
import { observe } from '../src/observe.ts';
import { OfferedMetrics, SAME_ANSWER_MS, SERIES_LIMIT } from '../src/prometheus.ts';
import { boot, FakeClock, tmpHome, until, wf } from './helpers.ts';
import { DAY, flowJson, NOW, type StepSpec, TestStore } from './task-store.ts';

const YAML = wf(`actors:
  agent: { adapter: mock }
stages:
  - { id: a, gate: [{ approval: { id: G1 } }] }
`);
const ON = `${YAML}offer_metrics: true\n`;
const MIN = 60_000;

function get(port: number, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; type: string; body: string }> {
  return new Promise((res, rej) => {
    const r = request({ host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (resp) => {
      let body = '';
      resp.setEncoding('utf8').on('data', (d) => (body += d)).on('end', () => res({ status: resp.statusCode ?? 0, type: String(resp.headers['content-type'] ?? ''), body }));
    });
    r.on('error', rej);
    r.end();
  });
}

/** Reads the text format strictly: every series once, after the HELP and TYPE of its name. */
function parse(text: string): { series: Map<string, number>; types: Map<string, string> } {
  assert.ok(text.endsWith('\n'));
  const series = new Map<string, number>();
  const types = new Map<string, string>();
  let name = '';
  for (const line of text.trimEnd().split('\n')) {
    const about = /^# (HELP|TYPE) ([a-z_][a-z0-9_]*) (.+)$/.exec(line);
    if (about) {
      if (about[1] === 'HELP') name = about[2];
      else {
        assert.equal(about[2], name);
        assert.ok(!types.has(name), `${name} comes twice`);
        types.set(name, about[3]);
      }
      continue;
    }
    const m = /^([a-z_][a-z0-9_]*)(?:\{((?:[a-z_]+="(?:[^"\\]|\\["\\n])*",?)+)\})? (-?[\d.]+(?:e[+-]?\d+)?)$/.exec(line);
    assert.ok(m, `not the text format: ${line}`);
    assert.equal(m[1], name, line);
    const id = line.slice(0, line.lastIndexOf(' '));
    assert.ok(!series.has(id), `${id} comes twice`);
    series.set(id, Number(m[3]));
  }
  return { series, types };
}

const read = (o: OfferedMetrics, now = NOW) => parse(o.read(now)).series;
/** the sum of a metric's series that carry all these labels */
const sum = (s: Map<string, number>, name: string, ...labels: string[]) => [...s].filter(([id]) => (id === name || id.startsWith(`${name}{`)) && labels.every((l) => id.includes(l))).reduce((n, [, v]) => n + v, 0);

function harvest(b: TestStore, v: number, at: number, back = false, o: { level?: string; repo?: string; pick?: Partial<StepSpec> } = {}) {
  const steps: StepSpec[] = [{ step: 'sow', to: 'pick', tokens: { written: 100 } }];
  if (back) steps.push({ step: 'pick', to: 'sow', why: 'SECRET REASON' }, { step: 'sow', to: 'pick' });
  steps.push({ step: 'pick', to: 'weigh', ...o.pick }, { step: 'weigh', to: 'done', approval: { ms: 20 * MIN } });
  return b.task({ flow: 'harvest', version: v, at, level: o.level, repo: o.repo, steps, end: 'done' });
}

test('offered: off until the flow switches it on', async () => {
  const home = tmpHome(YAML);
  const b = await boot(home);
  try {
    const key = join(b.e.runDir, 'metrics.key');
    const off = await get(b.srv.port, '/metrics', { authorization: `Bearer ${b.srv.token}` });
    assert.equal(off.status, 404);
    assert.match(off.body, /Set `offer_metrics: true`/);
    assert.equal(existsSync(key), false);
    // switched on without a restart, and the key is there before anybody reads
    writeFileSync(join(home, 'workflow.yaml'), ON);
    assert.ok(b.e.reload().ok);
    const auth = { authorization: `Bearer ${readFileSync(key, 'utf8')}` };
    assert.equal(b.store.meta('metrics_offered'), undefined, 'nothing is worked out before somebody reads');
    assert.equal((await get(b.srv.port, '/metrics', auth)).status, 200);
    writeFileSync(join(home, 'workflow.yaml'), YAML);
    assert.ok(b.e.reload().ok);
    assert.equal((await get(b.srv.port, '/metrics', auth)).status, 404);
  } finally {
    await b.close();
  }
});

test('workflow: offer_metrics is read and checked', () => {
  const home = tmpHome('');
  assert.equal(loadWorkflowText(ON, home).workflow?.offer_metrics, true);
  // off leaves no trace, so an update alone makes no new version of a flow
  for (const y of [YAML, `${YAML}offer_metrics: false\n`]) assert.ok(!('offer_metrics' in (loadWorkflowText(y, home).workflow ?? { offer_metrics: 1 })));
  assert.ok(loadWorkflowText(`${YAML}offer_metrics: sometimes\n`, home).diagnostics.some((d) => d.severity === 'error'));
});

test('offered: a collector reads the figures of a running flow', async () => {
  const b = await boot(tmpHome(ON));
  try {
    const it = b.e.create({ title: 'PRIVATE TITLE' });
    await until(() => b.store.openDecisions(it.id).length);
    const r = await get(b.srv.port, '/metrics', { authorization: `Bearer ${readFileSync(join(b.e.runDir, 'metrics.key'), 'utf8')}` });
    assert.equal(r.status, 200);
    assert.equal(r.type, 'text/plain; version=0.0.4; charset=utf-8');
    assert.equal(sum(parse(r.body).series, 'towercab_tasks_in_step', 'step="a"'), 1);
    assert.doesNotMatch(r.body, /PRIVATE|WI-1/);
  } finally {
    await b.close();
  }
});

test('offered: only with its own key, which opens nothing else', async () => {
  const b = await boot(tmpHome(ON));
  try {
    const file = join(b.e.runDir, 'metrics.key');
    const key = readFileSync(file, 'utf8');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const auth = { authorization: `Bearer ${key}` };
    const status = async (path: string, headers: Record<string, string> = {}, method = 'GET') => (await get(b.srv.port, path, headers, method)).status;
    assert.equal(await status('/metrics', auth), 200);
    assert.equal(await status('/metrics'), 401);
    // not in an address, where it could end up in a log, and not the token of the page
    assert.equal(await status(`/metrics?token=${key}`), 401);
    assert.equal(await status('/metrics', { authorization: `Bearer ${b.srv.token}` }), 401);
    assert.equal(await status('/metrics', auth, 'POST'), 405);
    for (const path of ['/', '/api/status', '/api/stats']) assert.equal(await status(path, auth), 401);
    // other computers' names and web pages, as everywhere (SAF-1)
    assert.equal(await status('/metrics', { ...auth, host: 'evil.example' }), 403);
    assert.equal(await status('/metrics', { ...auth, origin: 'http://evil.example' }), 403);
    // opened up by hand, it is closed again; deleted, there is a new one and the old one is worth nothing
    chmodSync(file, 0o644);
    assert.equal(await status('/metrics', auth), 200);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    rmSync(file);
    assert.equal(await status('/metrics', auth), 401);
    assert.notEqual(readFileSync(file, 'utf8'), key);
  } finally {
    await b.close();
  }
});

test('offered: a deleted key comes back before anybody reads', async () => {
  const b = await boot(tmpHome(ON));
  try {
    const file = join(b.e.runDir, 'metrics.key');
    const key = readFileSync(file, 'utf8');
    rmSync(file);
    assert.ok(b.e.reload().ok);
    assert.ok(existsSync(file), 'a reload of the unchanged flow makes it');
    rmSync(file);
    // and nothing at all has to happen
    await until(() => existsSync(file) && readFileSync(file, 'utf8').length === key.length, 5000, 'the key');
    assert.notEqual(readFileSync(file, 'utf8'), key);
  } finally {
    await b.close();
  }
});

test('offered: every metric of the tab, with its figures and labels', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'], other: ['x'] }));
  for (let i = 0; i < 6; i++) harvest(b, v, NOW - (3 + i) * DAY, i < 2, { repo: 'github:me/farm', pick: { numbers: { bruised: i } } });
  // too old for the last 30 days, and in the running totals all the same
  harvest(b, v, NOW - 50 * DAY, true, { level: 'careful', pick: { ms: 40 * MIN } });
  b.task({ flow: 'other', version: v, at: NOW - 2 * DAY, steps: [{ step: 'x', to: 'done', ms: 7 * MIN }], end: 'done' });
  b.task({ flow: 'harvest', version: v, at: NOW - 60 * MIN, steps: [{ step: 'sow' }] });
  const { series: s, types } = parse(new OfferedMetrics(b.store).read(NOW));

  assert.equal(s.get('towercab_step_sent_back_total{flow="harvest",level="normal",repository="me/farm",step="pick"}'), 2);
  assert.equal(s.get('towercab_step_sent_back_of_total{flow="harvest",level="normal",repository="me/farm",step="pick"}'), 6);
  assert.equal(s.get('towercab_step_sent_back_total{flow="harvest",level="careful",step="pick"}'), 1);
  assert.equal(sum(s, 'towercab_sent_back_to_total', 'step="pick"', 'to="sow"'), 3);
  assert.equal(sum(s, 'towercab_agent_tokens_total'), 700);
  assert.equal(types.get('towercab_agent_tokens_total'), 'counter');
  assert.equal(sum(s, 'towercab_tasks_in_step', 'step="sow"'), 1);
  assert.equal(s.get('towercab_tasks_in_step{flow="harvest",step="pick"}'), 0);

  // the ready-made figures are the tab's for that flow and the last 30 days
  const tab = observe(b.store, { now: NOW, flow: 'harvest' }).panels.flatMap((p) => p.figures);
  let compared = 0;
  for (const f of tab)
    for (const r of f.rows.length ? f.rows : [{ keys: [] as string[], value: f.value }]) {
      const x = r.value;
      const want = x?.kind === 'time' ? { median: x.median, low: x.low, high: x.high, slowest: x.slowest } : x?.kind === 'average' ? { average: x.mean } : x?.kind === 'amount' ? { median: x.median, latest: x.latest } : {};
      const labels = f.by.map((l, i) => `,${l}="${r.keys[i]?.split('\0').at(-1)}"`).join('');
      for (const [stat, n] of Object.entries(want)) {
        const id = `towercab_${f.name}_30d${f.unit === 'ms' ? '_seconds' : ''}{flow="harvest"${labels},stat="${stat}"}`;
        assert.equal(s.get(id), f.unit === 'ms' ? n / 1000 : n, id);
        compared++;
      }
    }
  assert.ok(compared > 40, `${compared} compared`);
  // whatever has happened here is offered, straight from the one list
  for (const m of METRICS) if (tab.find((f) => f.name === m.name)?.value) assert.ok([...types.keys()].some((n) => n.startsWith(`towercab_${m.name}`)), m.name);
});

test('offered: a running total never goes down, and a new one starts at 0', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  for (let i = 0; i < 4; i++) harvest(b, v, NOW - (3 + i) * DAY);
  const done = 'towercab_finished_total{flow="harvest",level="normal"}';
  // the past before the first reading is in the total from the start
  assert.equal(read(new OfferedMetrics(b.store)).get(done), 4);
  // an item moves to another level: the total stays, and what comes after counts, also after a restart
  b.store.patchItem(1, { autonomy: 'careful' }, NOW);
  const o = new OfferedMetrics(b.store);
  const moved = read(o, NOW + MIN);
  assert.equal(moved.get(done), 4);
  const careful = 'towercab_finished_total{flow="harvest",level="careful"}';
  assert.equal(moved.get(careful), 0);
  harvest(b, v, NOW - DAY);
  harvest(b, v, NOW - DAY);
  const next = read(o, NOW + 2 * MIN);
  assert.equal(next.get(done), 6);
  assert.equal(next.get(careful), 0);
});

test('offered: an item that moves to another level or repository is counted once', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  for (let i = 0; i < 4; i++) harvest(b, v, NOW - (3 + i) * DAY, i < 2);
  const o = new OfferedMetrics(b.store);
  let now = NOW;
  const next = () => read(o, (now += MIN));
  const names = ['towercab_finished_total', 'towercab_sent_back_to_total', 'towercab_agent_tokens_total', 'towercab_step_sent_back_of_total'];
  const sums = (s: Map<string, number>) => names.map((n) => sum(s, n));
  assert.deepEqual(sums(next()), [4, 2, 400, 12]);
  // to a series that is new, then to one that is known, and back again; nothing happened, so no sum moves
  for (const to of [{ autonomy: 'careful' }, { repo: 'github:me/farm' }, { autonomy: 'normal' }, { repo: null }]) {
    b.store.patchItem(1, to, now);
    assert.deepEqual(sums(next()), [4, 2, 400, 12]);
    assert.deepEqual(sums(next()), [4, 2, 400, 12]);
  }
  // a move and new work at the same reading: only the work is an increase
  b.store.patchItem(2, { autonomy: 'careful' }, now);
  harvest(b, v, NOW - DAY, false, { level: 'careful' });
  next();
  const s = next();
  assert.deepEqual(sums(s), [5, 2, 500, 15]);
  assert.equal(sum(s, 'towercab_finished_total', 'level="careful"'), 1);

  // a finding has no place, so no labels, until the item that repairs it is made
  const findings = 'towercab_findings_by_origin_total';
  b.store.putOutsideFact({ source: 'alerts', ref: 'F-1', kind: 'finding', ts: NOW - 2 * DAY, repo: null, task: null, fixed_by: 'WI-6', title: null, url: null, type: null, found_by: null, resolved_at: null });
  next();
  assert.equal(next().get(findings), 1);
  assert.equal(harvest(b, v, NOW - DAY).id, 6);
  for (let i = 0; i < 2; i++) {
    const after = next();
    assert.ok(after.has(`${findings}{flow="harvest",level="normal"}`), 'it has a place now');
    assert.equal(sum(after, findings), 1);
  }
});

test('offered: worked out only when read, and once for readings close together', async () => {
  const clock = new FakeClock(NOW);
  const b = await boot(tmpHome(ON), { clock });
  try {
    assert.equal(b.store.meta('metrics_offered'), undefined);
    const auth = { authorization: `Bearer ${readFileSync(join(b.e.runDir, 'metrics.key'), 'utf8')}` };
    const at = async (t: number) => {
      clock.t = t;
      return (await get(b.srv.port, '/metrics', auth)).body;
    };
    const first = await at(NOW);
    b.e.create({ title: 'one more' });
    assert.equal(await at(NOW + SAME_ANSWER_MS - 1), first);
    const later = await at(NOW + SAME_ANSWER_MS);
    assert.equal(sum(parse(later).series, 'towercab_tasks_in_step'), 1);
  } finally {
    await b.close();
  }
});

test('offered: few series, with a limit that says what is left out', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  harvest(b, v, NOW - 3 * DAY, true);
  const all = read(new OfferedMetrics(b.store));
  assert.equal(all.get('towercab_series_left_out'), 0);
  assert.equal(all.get('towercab_series_limit'), SERIES_LIMIT);

  const limit = all.size;
  const o = new OfferedMetrics(b.store, limit);
  assert.equal(read(o).get('towercab_series_left_out'), 0);
  // a second repository brings new series: the known ones stay, and the figure says how many are missing
  harvest(b, v, NOW - 2 * DAY, false, { repo: 'github:me/farm' });
  const full = read(o, NOW + MIN);
  assert.equal(full.size, limit);
  assert.deepEqual([...full.keys()].filter((k) => !all.has(k)), []);
  assert.ok((full.get('towercab_series_left_out') ?? 0) > 0);
});

test('offered: no item, reason or other free text is in it', () => {
  const b = new TestStore();
  const v = b.version(flowJson(3, { harvest: ['sow', 'pick', 'weigh'] }));
  const one = harvest(b, v, NOW - 3 * DAY, true, { repo: '/home/someone/secret-folder/farm.git' });
  b.store.putOutsideFact({ source: 'alerts', ref: 'INC-7', kind: 'finding', ts: NOW - DAY, repo: null, task: `WI-${one.id}`, fixed_by: null, title: 'SECRET TITLE', url: 'https://secret.example/7', type: 'SECRET TYPE', found_by: 'SECRET PERSON', resolved_at: null });
  const text = new OfferedMetrics(b.store).read(NOW);
  assert.equal(sum(parse(text).series, 'towercab_findings_by_origin_total'), 1);
  assert.doesNotMatch(text, /SECRET|secret|someone|WI-|INC-|"t1"/);
  const labels = new Set([...text.matchAll(/[{,]([a-z_]+)="/g)].map((m) => m[1]));
  const allowed = ['flow', 'level', 'repository', 'step', 'part', 'to', 'approval', 'agent', 'source', 'number', 'at_once', 'stat'];
  assert.deepEqual([...labels].filter((l) => !allowed.includes(l)), []);
});

test('offered: what Towercab itself uses, with all agents together', () => {
  const b = new TestStore();
  const part = (name: string, ts: number, cpu: number | null) => ({ part: name, ts, n: 1, cpu_avg: cpu, cpu_mid: cpu, cpu_max: cpu, mem_avg: 1000, mem_mid: 1000, mem_max: 1000 });
  for (const r of [part('own', NOW - MIN, 0.02), part('server', NOW - MIN, 0.02), part('agents', NOW - MIN, 1.5), part('agent:s1', NOW - MIN, 1.5)]) b.store.addReading(r);
  const s = read(new OfferedMetrics(b.store));
  assert.equal(s.get('towercab_self_cpu_cores{part="server"}'), 0.02);
  assert.equal(s.get('towercab_self_cpu_cores{part="agents"}'), 1.5);
  assert.equal(s.get('towercab_self_memory_bytes{part="helpers"}'), 0);
  assert.equal([...s.keys()].filter((k) => k.startsWith('towercab_self_cpu_cores')).length, 3);
  // an old reading is not "now"
  assert.equal(sum(read(new OfferedMetrics(b.store), NOW + 10 * MIN), 'towercab_self_memory_bytes'), 0);
});

test('offered: the dashboard asks only for figures that exist, and says which are of 30 days', () => {
  type Panel = { type: string; title: string; targets?: { expr: string }[]; fieldConfig?: { defaults: { displayName?: string } } };
  const d = JSON.parse(readFileSync('docs/grafana/towercab.json', 'utf8')) as { panels: Panel[] };
  assert.deepEqual(d.panels.filter((p) => p.type === 'row').map((p) => p.title), ['Where is it stuck?', 'Where does the time go?', 'Is work piling up?', 'Why does work come back?', 'Am I the bottleneck?', 'What happened after merge?', 'Towercab itself']);
  const names = new Set(['towercab_self_cpu_cores', 'towercab_self_memory_bytes', 'towercab_series_left_out']);
  for (const m of METRICS) {
    const n = `towercab_${m.name}`;
    if (m.stretches) names.add(n);
    else if (['count', 'per_week', 'share'].includes(m.kind)) for (const end of m.state ? [''] : ['_total']) (names.add(n + end), m.kind === 'share' && names.add(`${n}_of${end}`));
    else {
      names.add(`${n}_30d${m.unit === 'ms' ? '_seconds' : ''}`);
      if (m.unit === 'tokens') names.add(`${n}_total`);
    }
  }
  // Grafana leaves the name out of a bar gauge with a single bar, unless it is told
  for (const p of d.panels) if (p.type === 'bargauge') assert.equal(p.fieldConfig?.defaults.displayName, '${__series.name}', p.title);
  for (const p of d.panels)
    for (const t of p.targets ?? []) {
      for (const [n] of t.expr.matchAll(/towercab_\w+/g)) assert.ok(names.has(n), `${p.title}: ${n}`);
      assert.equal(/_30d/.test(t.expr), p.title.endsWith('last 30 days'), p.title);
    }
});
