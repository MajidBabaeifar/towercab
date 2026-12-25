// Loading items from sources (WF-5): manual, mock fixtures, plugin modules, and starting a schedule now (ENG-31).

import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { resolveRepo } from '../repos.ts';
import type { CreateInput, Engine } from './engine.ts';

export interface LoadReport {
  created: { id: number; name: string }[];
  refused: { ref: string; reason: string }[];
  skipped: { ref: string; reason: string }[];
  /** Tickets left out because they are for another repo than `--repo` (CLI-6). */
  other_repos: number;
}

interface Fixture {
  ref?: string;
  key?: string;
  title: string;
  labels?: string[];
  repo?: string;
  base_branch?: string;
  [k: string]: unknown;
}

function toInput(f: Fixture, source: string): CreateInput {
  const { ref, key, title, labels, repo, base_branch, ...fields } = f;
  return { title, key: key ?? ref ?? null, source, source_ref: ref ?? key ?? null, labels: labels ?? [], fields, repo, base_branch };
}

/** CLI-6: the same repo as written, or both resolve to the same repository. */
function sameRepo(e: Engine, a: string, b: string): boolean {
  if (a === b) return true;
  const id = (v: string) => {
    try {
      const r = resolveRepo(v, e.global(), e.home, e.runDir);
      return r.kind === 'local' ? `local:${r.path}` : `${r.host.id}:${r.name}`;
    } catch {
      return `raw:${v}`;
    }
  };
  return id(a) === id(b);
}

/** `poll` (ENG-21): only tickets that never had an item, and no `loaded` event; the poller notes what is new. */
export async function loadSource(e: Engine, sourceId: string, opts: { repo?: string; poll?: boolean } = {}): Promise<LoadReport> {
  const src = e.global().sources[sourceId];
  if (!src) throw new Error(`unknown source '${sourceId}'`);
  let fixtures: Fixture[] = [];
  if (src.kind === 'manual') throw new Error(`${sourceId} is a manual source; create items with tcb create`);
  if (src.kind === 'schedule') {
    // ENG-31: a version 3 schedule starts its task now; a version 2 one keeps to its times
    if (!src.schedule?.plain) throw new Error(`${sourceId} is a schedule source; it creates its items on its own (tcb status shows the next run)`);
    const it = e.scheduler.startNow(sourceId);
    return { created: [{ id: it.id, name: it.name }], refused: [], skipped: [], other_repos: 0 };
  }
  if (src.kind === 'mock') {
    const files = globSync(src.path as string, { cwd: e.home }).sort();
    for (const f of files) {
      const data = parse(readFileSync(resolve(e.home, f), 'utf8')) as Fixture | Fixture[];
      fixtures.push(...(Array.isArray(data) ? data : [data]));
    }
  } else {
    const mod = (await import(pathToFileURL(resolve(e.home, src.module as string)).href)) as {
      load?: (options: unknown, ctx: { home: string; mode: string }) => Promise<Fixture[]> | Fixture[];
    };
    if (typeof mod.load !== 'function') throw new Error(`plugin ${src.module} has no load(options, ctx) export`);
    fixtures = await mod.load(src.options ?? {}, { home: e.home, mode: e.mode });
  }
  const report: LoadReport = { created: [], refused: [], skipped: [], other_repos: 0 };
  const wf = e.global();
  for (const f of fixtures) {
    const ref = String(f.ref ?? f.key ?? f.title);
    if (opts.repo) {
      const repo = f.repo ?? src.defaults.repo ?? wf.defaults.repo;
      if (!repo || !sameRepo(e, String(repo), opts.repo)) {
        report.other_repos++;
        continue;
      }
    }
    if (e.store.openItemForRef(sourceId, ref)) {
      report.skipped.push({ ref, reason: 'already open' });
      continue;
    }
    // a ticket whose item finished is not loaded again (reopen that item to redo it)
    if (e.store.itemForRef(sourceId, ref)) {
      report.skipped.push({ ref, reason: 'had an item' });
      continue;
    }
    try {
      const it = e.create(toInput(f, sourceId));
      report.created.push({ id: it.id, name: it.name });
    } catch (err) {
      report.refused.push({ ref, reason: (err as Error).message.replace(/^refused: /, '') });
    }
  }
  if (!opts.poll) e.event(null, 'loaded', { source: sourceId, created: report.created.length, refused: report.refused.length });
  return report;
}

/** `[<level>] [<KEY>] <title>` (UI-3). */
export function parseLine(line: string, levels: string[]): { autonomy?: string; key?: string; title: string } {
  const words = line.trim().split(/\s+/);
  const out: { autonomy?: string; key?: string; title: string } = { title: '' };
  if (words[0] && levels.includes(words[0])) out.autonomy = words.shift();
  if (words[0] && /^[A-Z][A-Z0-9]*-\d+$/.test(words[0])) out.key = words.shift();
  out.title = words.join(' ');
  if (!out.title) throw new Error('a title is needed: [<level>] [<KEY>] <title>');
  return out;
}
