// WF-42, ENG-48, UI-54: the files a step made for the person. Scripts stand for the agents that make them.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { findArtifacts, MAX_ARTIFACT } from '../src/artifacts.ts';
import { loadWorkflowFile } from '../src/config/load.ts';
import { activityOf } from '../src/engine/explain.ts';
import { FINAL } from '../src/store.ts';
import { readHash } from '../ui/src/address.ts';
import { exactText, startOf } from '../ui/src/exact.ts';
import { type Block, fileBlocks, type Inline } from '../ui/src/markdown.ts';
import { boot, gitRepo, until, type Booted } from './helpers.ts';

/** A version 3 flow of these steps; `limits` is a line of settings.yaml. */
function flow(steps: string, o: { limits?: string; ask?: string; more?: string } = {}): string {
  const home = mkdtempSync(join(tmpdir(), 'tcb-artifacts-'));
  const files: Record<string, string> = {
    'settings.yaml': `sources:\n  now:\n    title: Now\n    ask_for: [autonomy]\n${o.limits ? `limits:\n  ${o.limits}\n` : ''}`,
    'agents/writer.md': '---\nruns_on: mock\nsandbox: false\n---\nWrite.\n',
    'workflow.yaml': `version: 3
name: t
autonomy:
  free:
    default: true
    ask_me_before: [${o.ask ?? ''}]
flows:
  write:
    starts_from: [now]
    steps:
${steps}${o.more ?? ''}`,
  };
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(home, p)), { recursive: true });
    writeFileSync(join(home, p), c);
  }
  return home;
}

const script = (name: string, run: string, artifacts?: string) => `      - name: ${name}\n        script: ${JSON.stringify(`cd "$TCB_WORKSPACE" && ${run}`)}\n${artifacts ? `        artifacts: ${artifacts}\n` : ''}`;
const make = (b: Booted, more: Record<string, unknown> = {}) => b.e.create({ title: 'An article', source: 'now', ...more } as never);
const ended = (b: Booted, id: number) =>
  until(
    () => {
      const it = b.e.mustItem(id);
      assert.notEqual(it.status, 'blocked', it.blocked_reason ?? '');
      return FINAL.includes(it.status) ? it : null;
    },
    30_000,
    'the item to finish',
  );
const waits = (b: Booted, id: number) => until(() => b.store.openDecisions(id).find((d) => d.kind === 'approval'), 30_000, 'an approval');
const get = (b: Booted, path: string) => fetch(`http://127.0.0.1:${b.srv.port}${path}`, { headers: { authorization: `Bearer ${b.srv.token}` } });
const list = async (b: Booted, id: number) => (await (await get(b, `/api/items/WI-${id}/artifacts`)).json()) as { artifacts: { id: string; name: string; repo: string; step: string; kind: string; size: string }[]; left_out: { name: string; why: string }[]; removed: boolean };
const history = (b: Booted, id: number) => activityOf(b.e.flow(b.e.mustItem(id).version_id), b.store.events(id), (s) => s).map((a) => `${a.who === 'tcb' ? '' : `${a.who} `}${a.text}${a.detail ? `\n${a.detail}` : ''}`);
const copies = (b: Booted, id: number) => {
  const dir = join(b.e.runDir, 'artifacts', `WI-${id}`);
  return existsSync(dir) ? readdirSync(dir).length : 0;
};

test('v3: agent and script steps name their artifacts, and a pattern stays in the workspace', () => {
  const agent = '      - name: write\n        agent: writer\n        artifacts: [social/**, "*.md"]\n';
  const ok = loadWorkflowFile(flow(agent + script('draw', 'true', '[img]') + script('plain', 'true'), { limits: 'keep_artifacts_of: 2' })).workflow!;
  assert.deepEqual(['write', 'draw', 'plain'].map((s) => ok.stages[s].steps[0].artifacts), [['social/**', '*.md'], ['img'], undefined]);
  assert.equal(ok.limits.keep_artifacts_of, 2);
  // nothing new in a flow that does not use it, so an update alone makes no new version
  const plain = JSON.stringify(loadWorkflowFile(flow(script('plain', 'true'))).workflow);
  assert.doesNotMatch(plain, /artifacts/);

  const errors = (home: string) => loadWorkflowFile(home).diagnostics.map((d) => d.message).join('\n');
  assert.match(errors(flow(script('a', 'true', '[../secret, /etc/passwd]'))), /'\.\.\/secret' leaves the workspace.*\n.*'\/etc\/passwd' leaves the workspace/);
  assert.match(errors(flow(script('a', 'true', 'social/**'))), /artifacts of 'a' must be a list/);
  assert.match(errors(flow('      - name: m\n        github: merge\n        artifacts: [a]\n')), /has 'artifacts', which Towercab does not know/);
  assert.match(errors(flow(script('a', 'true'), { limits: 'keep_artifacts_of: some' })), /keep_artifacts_of must be a whole number, 0 or more/);
});

test('artifacts: patterns find files, and no link leads out of the workspace', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tcb-find-'));
  const ws = join(root, 'ws');
  for (const f of ['ws/a.md', 'ws/social/x.png', 'ws/social/deep/y.png', 'ws/social/.hidden', 'ws/node_modules/p/z.png', 'ws/[b].txt', 'secret/key']) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), 'x');
  }
  symlinkSync('../../secret/key', join(ws, 'social', 'key'));
  symlinkSync(join(root, 'secret'), join(ws, 'out'));
  symlinkSync('../a.md', join(ws, 'social', 'same.md'));
  symlinkSync('.', join(ws, 'social', 'circle'));
  const find = async (...p: string[]) => {
    const f = await findArtifacts(ws, ws, p);
    return { files: [...f.files.keys()].sort(), outside: [...f.outside], none: f.none };
  };
  assert.deepEqual(await find('social/**'), { files: ['social/deep/y.png', 'social/same.md', 'social/x.png'], outside: ['social/key'], none: [] });
  assert.deepEqual(await find('social'), await find('social/**'));
  assert.deepEqual((await find('**/*.png')).files, ['social/deep/y.png', 'social/x.png']);
  assert.deepEqual((await find('*.{md,txt}', 'social/?.png')).files, ['[b].txt', 'a.md', 'social/x.png']);
  assert.deepEqual((await find('[b].txt', 'social/.hidden')).files, ['[b].txt', 'social/.hidden']);
  assert.deepEqual(await find('out/key', 'nothing/*'), { files: [], outside: ['out'], none: ['out/key', 'nothing/*'] });
});

test('engine: artifacts are kept after the item ends, and a new run of the step replaces them', async () => {
  const home = flow(
    script('draw', 'mkdir -p social && if [ -e again ]; then echo two > social/b.md; rm social/a.md; else echo one > social/a.md; echo first > social/b.md; fi; echo pass', '[social/**, "*.pdf"]') +
      script('check', 'if [ -e again ]; then echo pass; else touch again; echo fail: once more; fi', '[again, social/b.md]'),
    { more: '    on_fail: draw\n' },
  );
  const b = await boot(home);
  try {
    const it = await ended(b, make(b).id);
    const got = await list(b, it.id);
    // the second step kept the same b.md, so it is still the first one's
    assert.deepEqual(got.artifacts.map((a) => [a.name, a.step, a.kind]), [['social/b.md', 'draw', 'markdown'], ['again', 'check', 'text']]);
    assert.equal(got.removed, false);
    assert.equal(copies(b, it.id), 2);
    assert.equal(await (await get(b, `/api/items/WI-${it.id}/artifacts/${got.artifacts[0].id}`)).text(), 'two\n');
    const h = history(b, it.id);
    assert.ok(h.includes('draw made 2 artifacts') && h.includes('draw made 1 artifact'), h.join('\n'));
    assert.ok(h.includes('Found no artifacts of draw: no file matches *.pdf'), h.join('\n'));
  } finally {
    await b.close();
  }
});

test('engine: a link out of the workspace and a file over the limit are not kept, and both are said', async () => {
  const home = flow(
    script('draw', `ln -s "$TCB_HOME/settings.yaml" leak.txt; head -c ${MAX_ARTIFACT + 1} /dev/zero > big.bin; for i in 1 2 3 4 5 6; do head -c ${MAX_ARTIFACT - 1} /dev/zero > f$i.bin; done; echo pass`, '["*.txt", "*.bin"]'),
  );
  const b = await boot(home);
  try {
    const it = await ended(b, make(b).id);
    const got = await list(b, it.id);
    assert.deepEqual(got.artifacts.map((a) => a.name), ['f1.bin', 'f2.bin', 'f3.bin', 'f4.bin', 'f5.bin']);
    assert.deepEqual(got.left_out.map((a) => [a.name, a.why]), [
      ['big.bin', 'it is 20 MB, and an artifact can be at most 20 MB'],
      ['f6.bin', 'it is 20 MB, and all artifacts of an item can be at most 100 MB together'],
    ]);
    const h = history(b, it.id).join('\n');
    assert.match(h, /Did not keep a link of draw, because it points outside the workspace\n- leak\.txt/);
    assert.match(h, /Did not keep 2 files of draw/);
  } finally {
    await b.close();
  }
});

test('engine: only the last finished items of a flow keep their artifacts', async () => {
  const home = flow(script('draw', 'echo a > a.txt', '[a.txt]') + script('end', 'true'), { limits: 'keep_artifacts_of: 1', ask: 'end' });
  const b = await boot(home);
  try {
    const items = [make(b), make(b), make(b)];
    for (const it of items) await waits(b, it.id);
    const finish = async (id: number) => {
      b.e.decide((await waits(b, id)).id, 'approve');
      await ended(b, id);
    };
    await finish(items[1].id);
    await finish(items[0].id);
    // the first to finish goes, whatever its number; the open one is not counted and keeps its own
    assert.deepEqual(items.map((i) => copies(b, i.id)), [1, 0, 1]);
    assert.deepEqual(b.hub.describe(b.e.mustItem(items[1].id)).artifacts, { kept: 0, removed: true });
    assert.deepEqual(await list(b, items[1].id), { artifacts: [], left_out: [], removed: true });
    assert.ok(history(b, items[1].id).includes('Removed its artifacts, because only the last finished item of a flow keeps them'));
    // a lower number counts from the next load, and purge removes them at once
    b.e.purge(items[0].id);
    assert.equal(copies(b, items[0].id), 0);
    await finish(items[2].id);
    assert.equal(copies(b, items[2].id), 1);
    writeFileSync(join(home, 'settings.yaml'), readFileSync(join(home, 'settings.yaml'), 'utf8').replace('keep_artifacts_of: 1', 'keep_artifacts_of: 0'));
    assert.equal(b.e.reload().ok, true);
    assert.equal(copies(b, items[2].id), 0);
  } finally {
    await b.close();
  }
});

test('engine: an item with several repositories keeps the artifacts of each', async () => {
  const home = flow(script('draw', 'for r in *; do echo $r > $r/out.txt; done; echo x > shop/only.md; echo pass', '[out.txt, only.md]'));
  const root = mkdtempSync(join(tmpdir(), 'tcb-repos-'));
  const b = await boot(home);
  try {
    const it = await ended(b, make(b, { repo: [gitRepo(join(root, 'shop')), gitRepo(join(root, 'web'))] }).id);
    const got = await list(b, it.id);
    assert.deepEqual(got.artifacts.map((a) => [a.repo, a.name]), [['shop', 'only.md'], ['shop', 'out.txt'], ['web', 'out.txt']]);
    assert.ok(!history(b, it.id).some((x) => x.startsWith('Found no artifacts')));
  } finally {
    await b.close();
  }
});

test('server: an artifact is served as it is, and nothing in it can run', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>fetch("/api/state")</script></svg>';
  const html = '<script>alert(1)</script>';
  const home = flow(script('draw', 'mkdir -p o && cp "$TCB_HOME"/made/* o/', '[o]') + script('end', 'true'), { ask: 'end' });
  const made: Record<string, string | Buffer> = { 'a.svg': svg, 'b.html': html, 'c.md': '\uFEFF# Hi\r\n', 'd.bin': Buffer.from([0, 1, 2]), "e'ä (1).txt": 'x' };
  mkdirSync(join(home, 'made'));
  for (const [n, c] of Object.entries(made)) writeFileSync(join(home, 'made', n), c);
  const b = await boot(home);
  try {
    const it = make(b);
    await waits(b, it.id);
    // the card's link shows while the item waits for an approval
    assert.deepEqual(b.hub.describe(b.e.mustItem(it.id)).artifacts, { kept: 5, removed: false });
    const all = (await list(b, it.id)).artifacts;
    assert.deepEqual(all.map((a) => [a.name, a.kind]), [['o/a.svg', 'image'], ['o/b.html', 'text'], ['o/c.md', 'markdown'], ['o/d.bin', 'file'], ["o/e'ä (1).txt", 'text']]);
    assert.equal(all[3].size, '3 bytes');
    const types: (string | null)[] = [];
    for (const a of all) {
      const url = `/api/items/WI-${it.id}/artifacts/${a.id}`;
      const r = await get(b, url);
      types.push(r.headers.get('content-type'));
      assert.match(r.headers.get('content-security-policy') ?? '', /default-src 'none'.*sandbox$/);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await r.arrayBuffer()), Buffer.from(made[a.name.slice(2)]));
      assert.match((await get(b, `${url}?download=1`)).headers.get('content-disposition') ?? '', /^attachment; filename\*=UTF-8''/);
      assert.equal((await fetch(`http://127.0.0.1:${b.srv.port}${url}`)).status, 401);
    }
    assert.deepEqual(types, ['image/svg+xml', 'text/plain; charset=utf-8', 'text/plain; charset=utf-8', 'application/octet-stream', 'text/plain; charset=utf-8']);
    const other = make(b);
    assert.equal((await get(b, `/api/items/WI-${other.id}/artifacts/${all[0].id}`)).status, 404);
    assert.equal((await get(b, `/api/items/WI-${it.id}/artifacts/..%2F..%2Fserver.token`)).status, 404);
  } finally {
    await b.close();
  }
});

test('page: the artifacts have an address, and Copy gives the text exactly', () => {
  assert.deepEqual(readHash('#/WI-7/artifacts'), { item: 'WI-7', tab: 'artifacts', session: undefined });
  const text = '\uFEFF# Title\r\n\ttab  \n\n';
  assert.equal(exactText(Buffer.from(text)), text);
  assert.equal(startOf('one\ntwo\nthree', 9), 'one\ntwo\n');
  assert.equal(startOf('short', 9), 'short');
  assert.equal(startOf('a\nb\nc\nd', 99, 2), 'a\nb\n');
  assert.equal(startOf('a\nb', 99, 2), 'a\nb');
  assert.equal(startOf('ab😀cd', 3), 'ab');
  // no picture, text or Markdown of an agent becomes part of the page
  assert.doesNotMatch(readFileSync('ui/src/artifacts.tsx', 'utf8'), /dangerouslySetInnerHTML|innerHTML|<iframe|<object|<embed/);
});

/** The blocks as short text: easy to compare, and nothing can hide in them. */
const said = (xs: Inline[]): string => xs.map((x) => (typeof x === 'string' ? x : x.t === 'br' ? '/' : x.t === 'code' ? `code(${x.text})` : x.t === 'a' ? `a(${x.href} ${said(x.of)})` : `${x.t}(${said(x.of)})`)).join('');
const seen = (bs: Block[]): unknown[] =>
  bs.map((b) => {
    if (b.t === 'p') return said(b.of);
    if (b.t === 'h') return `# ${said(b.of)}`;
    if (b.t === 'code') return { code: b.text };
    if (b.t === 'hr') return '---';
    if (b.t === 'quote') return { quote: seen(b.of) };
    if (b.t === 'list') return { [b.start === null ? 'ul' : `ol${b.start}`]: b.items.map(seen) };
    return { table: b.rows.map((r) => r.map(said)), align: b.align };
  });

test('page: a Markdown file keeps its tables, lists and quotes, and loses no text', () => {
  const md = (s: string) => seen(fileBlocks(s));
  assert.deepEqual(md('Before\n| Name | Count |\n|:-----|------:|\n| a \\| b | **1** |\n| c | 2 |\n\nAfter'), ['Before', { table: [['Name', 'Count'], ['a | b', 'b(1)'], ['c', '2']], align: ['left', 'right'] }, 'After']);
  // one list across blank lines; one that text interrupts goes on with its number
  assert.deepEqual(md('1. one\n\n2. two\n\n   more\n\n3. three\n\nText\n\n4. four'), [{ ol1: [['one'], ['two', 'more'], ['three']] }, 'Text', { ol4: [['four']] }]);
  // a wrapped line that starts with a short word, a letter or a year is text
  for (const s of ['We had to\ngo. We then left.', 'It was\nso. Next', 'Plan\nb) was better', 'It began in\n2019. It ended']) assert.deepEqual(md(s), [s.replaceAll('\n', ' ')]);
  assert.deepEqual(md('go. We left.'), ['go. We left.']);
  assert.deepEqual(md('- a\n  - b\n    1. c\n- d\nwrapped\n+ e'), [{ ul: [['a', { ul: [['b', { ol1: [['c']] }]] }], ['d wrapped'], ['e']] }]);
  assert.deepEqual(md('1. a\n  - b\n2) c\n\n   ```\n   x\n\n   y\n   ```'), [{ ol1: [['a', { ul: [['b']] }], ['c', { code: 'x\n\ny' }]] }]);
  assert.deepEqual(md('\uFEFF---\r\ntitle: T\r\ndate: D\r\n---\r\n# Hi #\r\n***\r\n> quoted\r\n> *line*\r\n>\r\n> - x'), [{ code: 'title: T\ndate: D' }, '# Hi', '---', { quote: ['quoted i(line)', { ul: [['x']] }] }]);
  assert.deepEqual(md('Title\n=====\nText  \nnext\n\n---\n\nEnd'), ['# Title', 'Text/next', '---', 'End']);
  assert.deepEqual(md('*i* **b *bi*** ***x*** snake_case_name 2 * 3 * 4 \\*no\\* ~~old~~ `a*b*`'), ['i(i) b(b i(bi)) b(i(x)) snake_case_name 2 * 3 * 4 *no* s(old) code(a*b*)']);
  // a picture is named and never loaded; only web addresses become links
  assert.deepEqual(md('![chart](card.png) ![far](https://x.test/p.png) [run](javascript:alert) [on](https://x.test/a_(b)) <img src=x>'), [
    'chart (card.png) a(https://x.test/p.png far) run (javascript:alert) a(https://x.test/a_(b) on) <img src=x>',
  ]);
  assert.doesNotMatch(readFileSync('ui/src/md.tsx', 'utf8'), /innerHTML|<img|<iframe/i);
  // nesting without end, and signs without a partner, do not hang the page
  const t0 = Date.now();
  for (const s of ['>', '- ', '*', '_', '[', '`', '**a ', '|', '1. ', '<https://', '![](']) assert.ok(md(s.repeat(8000)).length > 0, s);
  assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
});
