// Loading items from sources (WF-5): manual, mock fixtures, plugin modules, and starting a schedule now (ENG-31).

import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { repoNames, resolveRepo } from '../repos.ts';
import type { CreateInput, Engine } from './engine.ts';
import { listedTicket, setListed, type Ticket } from './order.ts';

export interface LoadReport {
  created: { id: number; name: string }[];
  refused: { ref: string; reason: string }[];
  skipped: { ref: string; reason: string }[];
  /** WF-38: tickets that cannot be an item yet, and only hold back later work */
  not_ready: { ref: string; reason: string }[];
  /** Tickets left out because they are for another repo than `--repo` (CLI-6). */
  other_repos: number;
}

interface Fixture {
  ref?: string;
  key?: string;
  title: string;
  labels?: string[];
  /** REPO-7: one repository, or a list with the main one first */
  repo?: string | string[];
  base_branch?: string;
  [k: string]: unknown;
}

function toInput(f: Fixture, source: string): CreateInput {
  const { ref, key, title, labels, repo, base_branch, ...fields } = f;
  const id = ref ?? key ?? null;
  return { title, key: key ?? ref ?? null, source, source_ref: id === null ? null : String(id), labels: labels ?? [], fields, repo, base_branch, after_tickets: afterTickets(fields.after) };
}

/** WF-34: the ticket ids in a ticket's `after`. Anything but a list is a field like any other. */
function afterTickets(after: unknown): string[] {
  if (!Array.isArray(after)) return [];
  if (after.some((x) => typeof x !== 'string' && typeof x !== 'number')) throw new Error("the ticket's `after` must be a list of ticket ids");
  return after.map((x) => String(x).trim()).filter(Boolean);
}

/** WF-38: what Towercab keeps of a ticket, for the items that wait for it. */
function ticketOf(f: Fixture): Ticket {
  const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
  const [key, title, url, not_ready] = [text(f.key), text(f.title), text(f.url), typeof f.not_ready === 'string' ? f.not_ready.trim() : ''];
  return {
    ref: String(f.ref ?? f.key ?? f.title),
    ...(key ? { key } : {}),
    ...(title ? { title } : {}),
    ...(/^https?:\/\//.test(url) ? { url } : {}),
    ...(not_ready ? { not_ready, ...(f.offer === false ? { offer: false as const } : {}) } : {}),
  };
}

// two readings of a source can overlap (`tcb load` during a check): the one that began last counts
let readings = 0;
const newestReading = new WeakMap<Engine, Map<string, number>>();
function newestOf(e: Engine): Map<string, number> {
  let m = newestReading.get(e);
  if (!m) newestReading.set(e, (m = new Map()));
  return m;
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

type PluginModule = {
  load?: (options: unknown, ctx: { home: string; mode: string }) => Promise<Fixture[]> | Fixture[];
  /** WF-36: what happened outside Towercab */
  facts?: (options: unknown, ctx: { home: string; mode: string }) => Promise<unknown> | unknown;
};

// WF-31: Node keeps a module for good once imported, so a changed plugin is imported again under a
// new address (`?tcb-plugin=<n>`), and the hook gives its relative imports the same one.
const PARAM = 'tcb-plugin';
const loaded = new Map<string, { hash: string; files: string[]; mod: PluginModule }>();
const filesOf = new Map<string, Set<string>>();
let generation = 0;

registerHooks({
  resolve(specifier, context, next) {
    const r = next(specifier, context);
    const tag = context.parentURL && /^\.\.?\//.test(specifier) && r.url.startsWith('file:') ? new URL(context.parentURL).searchParams.get(PARAM) : null;
    if (!tag) return r;
    const url = new URL(r.url);
    filesOf.get(tag)?.add(fileURLToPath(url));
    url.searchParams.set(PARAM, tag);
    return { ...r, url: url.href };
  },
});

function hashFiles(files: string[]): string {
  const h = createHash('sha256');
  for (const f of files) {
    let body: Buffer | string;
    try {
      body = readFileSync(f);
    } catch {
      body = 'missing';
    }
    h.update(`${f}\0${body.length}\0`).update(body);
  }
  return h.digest('hex');
}

/** The plugin's code as it is on disk: imported again only when it or a helper it imports changed. */
export async function importPlugin(file: string): Promise<PluginModule> {
  const known = loaded.get(file);
  if (known && hashFiles(known.files) === known.hash) return known.mod;
  const tag = String(++generation);
  const files = new Set([file]);
  filesOf.set(tag, files);
  try {
    // a failed import is thrown, never replaced by the old code; the next check tries a new address
    const mod = (await import(`${pathToFileURL(file).href}?${PARAM}=${tag}`)) as PluginModule;
    loaded.set(file, { hash: hashFiles([...files]), files: [...files], mod });
    return mod;
  } finally {
    filesOf.delete(tag);
  }
}

/** `poll` (ENG-21): only tickets that never had an item, and no `loaded` event; the poller notes what is new. */
export async function loadSource(e: Engine, sourceId: string, opts: { repo?: string; poll?: boolean } = {}): Promise<LoadReport> {
  const src = e.global().sources[sourceId];
  if (!src) throw new Error(`unknown source '${sourceId}'`);
  let fixtures: Fixture[] = [];
  const reading = ++readings;
  if (src.kind === 'manual') throw new Error(`${sourceId} is a manual source; create items with tcb create`);
  if (src.kind === 'schedule') {
    // ENG-31: a version 3 schedule starts its task now; a version 2 one keeps to its times
    if (!src.schedule?.plain) throw new Error(`${sourceId} is a schedule source; it creates its items on its own (tcb status shows the next run)`);
    const it = e.scheduler.startNow(sourceId);
    return { created: [{ id: it.id, name: it.name }], refused: [], skipped: [], not_ready: [], other_repos: 0 };
  }
  if (src.kind === 'mock') {
    const files = globSync(src.path as string, { cwd: e.home }).sort();
    for (const f of files) {
      const data = parse(readFileSync(resolve(e.home, f), 'utf8')) as Fixture | Fixture[];
      fixtures.push(...(Array.isArray(data) ? data : [data]));
    }
  } else {
    const mod = await importPlugin(resolve(e.home, src.module as string));
    if (typeof mod.load !== 'function') throw new Error(`plugin ${src.module} has no load(options, ctx) export`);
    fixtures = await mod.load(src.options ?? {}, { home: e.home, mode: e.mode });
  }
  const report: LoadReport = { created: [], refused: [], skipped: [], not_ready: [], other_repos: 0 };
  const wf = e.global();
  // WF-34: known before the first item is made, so a ticket can wait for one further down the list
  const tickets = fixtures.map((f): Ticket => {
    const t = ticketOf(f);
    if (e.store.itemForRef(sourceId, t.ref)) return { ...t, had: true };
    // until it is looked at again below, so the same answer writes nothing
    const refused = t.not_ready ? undefined : listedTicket(e.store, sourceId, t.ref)?.refused;
    return refused ? { ...t, refused } : t;
  });
  // a reading that began before the one that counts now could miss a ticket that something waits for
  const newest = newestOf(e);
  const counts = reading > (newest.get(sourceId) ?? 0);
  if (counts) newest.set(sourceId, reading);
  let changed = counts && setListed(e.store, sourceId, tickets);
  for (const [i, f] of fixtures.entries()) {
    const t = tickets[i];
    const ref = t.ref;
    if (opts.repo) {
      const repo = f.repo ?? src.defaults.repo ?? wf.defaults.repo;
      if (!repoNames(repo).some((r) => sameRepo(e, r, opts.repo as string))) {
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
    if (t.not_ready) {
      report.not_ready.push({ ref, reason: t.not_ready });
      continue;
    }
    try {
      if (f.not_ready && typeof f.not_ready !== 'string') throw new Error("the ticket's `not_ready` must be words that say why, like: not merged yet");
      const it = e.create(toInput(f, sourceId));
      t.had = true;
      delete t.refused;
      report.created.push({ id: it.id, name: it.name });
    } catch (err) {
      t.refused = (err as Error).message.replace(/^refused: /, '');
      report.refused.push({ ref, reason: t.refused });
    }
  }
  if (counts) {
    // now also with why a ticket was kept out
    changed = setListed(e.store, sourceId, tickets) || changed;
    if (changed) e.changed();
    // a ticket the source no longer lists counts as finished
    e.releaseWaiting();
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
