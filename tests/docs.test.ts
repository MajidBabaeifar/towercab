// DOC-1..DOC-5: the README and the documentation stay short, true and linked.

import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { test } from 'node:test';
import { loadWorkflowFile } from '../src/config/load.ts';
import { boot, until } from './helpers.ts';

const read = (p: string) => readFileSync(p, 'utf8');
const readme = read('README.md');
const PAGES = ['README.md', ...readdirSync('docs').filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`), 'docs/grafana/README.md'];

/** The text without code blocks, so a `#` or a link in code does not count. */
const prose = (md: string) => md.replace(/^ *```[\s\S]*?^ *```/gm, '');
const headings = (md: string) => [...prose(md).matchAll(/^#{1,6} (.+)$/gm)].map((m) => m[1]);
/** The address GitHub gives a heading. */
const anchor = (h: string) => h.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

function section(md: string, name: string): string {
  const from = md.indexOf(`\n## ${name}\n`);
  assert.ok(from >= 0, `no section ${name}`);
  const body = md.slice(from + name.length + 5);
  const to = body.search(/^## /m);
  return to < 0 ? body : body.slice(0, to);
}
const blocks = (md: string) => [...md.matchAll(/^( *)```(\w*)\n([\s\S]*?)^\1```/gm)].map((m) => ({ lang: m[2], text: m[3], at: m.index }));

interface Shot {
  page: string;
  light: string;
  dark: string;
  alt: string;
}
const shots = (page: string): Shot[] =>
  [...read(page).matchAll(/<picture>([\s\S]*?)<\/picture>/g)].map(([, x]) => {
    const file = (re: RegExp) => join(dirname(page), re.exec(x)?.[1] ?? '?');
    assert.match(x, /<source media="\(prefers-color-scheme: dark\)"/);
    return { page, light: file(/<img src="([^"]+)"/), dark: file(/srcset="([^"]+)"/), alt: /alt="([^"]*)"/.exec(x)?.[1] ?? '' };
  });

test('docs: the README is short and says things in order', () => {
  const words = readme.replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length;
  assert.ok(words <= 700, `the README has ${words} words; move what a new user does not need to docs/`);
  assert.deepEqual([...prose(readme).matchAll(/^## (.+)$/gm)].map((m) => m[1]), ['Your factory is code', 'How it works', 'Quickstart', 'Requirements', 'Safety', 'Status', 'Docs']);
  assert.deepEqual(shots('README.md').map((s) => s.light), ['docs/assets/overview-light.png']);
  assert.ok(readme.indexOf('<picture>') < readme.indexOf('\n## '), 'the picture comes before the first section');
});

test('docs: the factory in the README is valid', () => {
  const part = section(readme, 'Your factory is code');
  const files = blocks(part);
  assert.equal(files.length, 3);
  const home = mkdtempSync(join(tmpdir(), 'tcb-readme-'));
  for (const [i, name] of ['workflow.yaml', 'settings.yaml', 'agents/builder.md'].entries()) {
    const before = part.slice(0, files[i].at).trimEnd().split('\n').at(-1) ?? '';
    assert.ok(before.includes(`\`${name}\``), `the line before block ${i + 1} names ${name}`);
    mkdirSync(dirname(join(home, name)), { recursive: true });
    writeFileSync(join(home, name), files[i].text);
  }
  const r = loadWorkflowFile(home);
  assert.deepEqual(r.diagnostics.map((d) => d.message), []);
  assert.ok(r.workflow);
});

test('docs: the quickstart runs on mock agents', async () => {
  const part = section(readme, 'Quickstart');
  assert.equal(part.match(/^\d\. /gm)?.length, 3);
  assert.match(part, /cp -r examples\/plain /);
  assert.match(part, /`runs_on: claude`/);
  const home = join(mkdtempSync(join(tmpdir(), 'tcb-quickstart-')), 'my-factory');
  cpSync('examples/plain', home, { recursive: true });
  const b = await boot(home, { mock: false });
  try {
    const said = /`ok: (.+?) \((\d+) steps, 1 flow\)`/.exec(part);
    const flow = b.e.global();
    assert.deepEqual([said?.[1], Number(said?.[2])], [flow.name, flow.workflows[0].stages.length], 'step 2 shows what validate answers');
    for (const a of Object.values(flow.actors)) assert.equal(a.kind === 'agent' && a.adapter, 'mock');
    const it = b.e.create({ title: 'Add a greeting', source: 'try it', fields: { acceptance: 'the page says hello' } });
    const ask = await until(() => b.store.openDecisions(it.id).find((d) => d.kind === 'approval'), 20_000, 'the approval');
    assert.equal(ask.stage, 'checks', 'step 3: a card asks to approve the checks');
    b.e.decide(ask.id, 'approve');
    await until(() => b.e.mustItem(it.id).status === 'done', 20_000, 'the item to finish');
  } finally {
    await b.close();
  }
});

test('docs: every page is listed and every link leads somewhere', () => {
  const linksOf = (page: string) => [...prose(read(page)).matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((l) => !/^[a-z]+:/.test(l));
  for (const page of PAGES)
    for (const link of linksOf(page)) {
      const [path, hash] = link.split('#');
      const to = path ? normalize(join(dirname(page), path)) : page;
      assert.ok(existsSync(to), `${page} links to ${link}, which does not exist`);
      if (hash) assert.ok(headings(read(to)).map(anchor).includes(hash), `${page} links to ${link}, and no heading has that name`);
    }
  const listed = (page: string) => linksOf(page).map((l) => normalize(join(dirname(page), l.split('#')[0])));
  for (const page of PAGES.filter((p) => p.startsWith('docs/') && p !== 'docs/README.md')) {
    assert.ok(listed('README.md').includes(page), `the README does not link to ${page}`);
    if (page !== 'docs/grafana/README.md') assert.ok(listed('docs/README.md').includes(page), `docs/README.md does not list ${page}`);
  }
  assert.ok(listed('docs/observability.md').includes('docs/grafana/README.md'));
});

test('docs: every picture has a light and a dark version and a text', () => {
  const all = PAGES.flatMap(shots);
  const size = (f: string) => {
    const b = readFileSync(f);
    assert.equal(b.subarray(1, 4).toString(), 'PNG', f);
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  };
  for (const s of all) {
    assert.equal(s.dark, s.light.replace('-light.png', '-dark.png'));
    assert.deepEqual(size(s.light), size(s.dark));
    assert.ok(s.alt.length > 40, `${s.page}: ${s.light} needs a text that says what is on it`);
  }
  assert.deepEqual(readdirSync('docs/assets').sort(), [...new Set(all.flatMap((s) => [s.light, s.dark]))].map((f) => f.replace('docs/assets/', '')).sort(), 'every file is shown somewhere');
});

test('docs: the parts the website reads are there', () => {
  assert.match(section(readme, 'Your factory is code').trim(), /^[A-Z]/, 'it starts with a paragraph');
  assert.deepEqual(blocks(section(readme, 'Your factory is code')).map((b) => b.lang), ['yaml', 'yaml', 'markdown']);
  assert.deepEqual([...section(readme, 'How it works').matchAll(/^(\d)\. /gm)].map((m) => m[1]), ['1', '2', '3', '4']);
  assert.match(section(readme, 'Safety').trim(), /^[A-Z]/);
  assert.match(section(readme, 'Status'), /\b(cost|usage)\b/i);
  for (const s of ['Requirements', 'Quickstart', 'Docs']) assert.ok(section(readme, s).trim(), s);
  const names = (page: string) => shots(page).map((s) => s.light.replace(/^docs\/assets\/|-light\.png$/g, ''));
  assert.deepEqual(names('docs/page.md'), ['overview', 'item', 'question']);
  assert.deepEqual(names('docs/observability.md'), ['observability']);
  assert.match(read('docs/observability.md'), /^# Observability\n\n[A-Z]/);
});
