// Artifacts (WF-42, ENG-48): the files a step made for the person. Towercab copies them out of the
// workspace into run/artifacts/WI-<n>. An agent wrote them, so neither their names nor their content are
// trusted: a copy is named by its id, and every path is resolved before it is read.

import { randomBytes } from 'node:crypto';
import { constants, readdirSync, rmSync } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import type { ArtifactRow, Store } from './store.ts';

const MB = 1024 * 1024;
/** ENG-48: the most one artifact, and all artifacts of one item, may take */
export const MAX_ARTIFACT = 20 * MB;
export const MAX_ITEM = 100 * MB;
/** ENG-48: how many finished items of a flow keep their artifacts, unless the flow says otherwise */
export const KEEP_ARTIFACTS_OF = 5;

/** The images a browser shows by itself, with the type each is served as. */
export const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
};

export const sizeText = (n: number): string => (n < 1000 ? `${n} bytes` : n < MB ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / MB).toFixed(1).replace(/\.0$/, '')} MB`);

// ------------------------------------------------------------ finding them

/** WF-42: why a pattern cannot be used, or null. */
export function badPattern(p: string): string | null {
  if (!p.trim()) return 'is empty';
  if (isAbsolute(p) || p.split('/').includes('..')) return 'leaves the workspace';
  return null;
}

const isWild = (s: string) => /[*?{]/.test(s);

/** One part of a pattern, between two slashes. */
function partMatch(part: string): RegExp {
  const lit = (s: string) => s.replace(/[.+^$()|[\]\\{}*?]/g, '\\$&');
  let re = '';
  for (const m of part.matchAll(/\*+|\?|\{[^{}]*\}|[^*?{]+|\{/g)) {
    const t = m[0];
    if (t[0] === '*') re += '.*';
    else if (t === '?') re += '.';
    else if (t.length > 1 && t[0] === '{') re += `(?:${t.slice(1, -1).split(',').map(lit).join('|')})`;
    else re += lit(t);
  }
  return new RegExp(`^${re}$`, 's');
}

/** True when `path` (resolved) is `root` or inside it. */
function inside(root: string, path: string): boolean {
  const r = relative(root, path);
  return r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r);
}

export interface Found {
  /** path below the folder, as the pattern reached it → the resolved file */
  files: Map<string, string>;
  /** links that point outside the workspace */
  outside: Set<string>;
  /** patterns that matched no file */
  none: string[];
}

/** The files below `dir` that match. `root`: the resolved workspace, which no link may leave. */
export async function findArtifacts(root: string, dir: string, patterns: string[]): Promise<Found> {
  const out: Found = { files: new Map(), outside: new Set(), none: [] };
  for (const pattern of patterns) {
    let hits = 0;
    const seen = new Set<string>();
    // `at` is a resolved folder; `rel` is how the pattern reached it
    const walk = async (at: string, rel: string, parts: string[]): Promise<void> => {
      const key = `${parts.length}:${at}`;
      if (seen.has(key)) return; // links in a circle
      seen.add(key);
      const [part, ...rest] = parts;
      const deep = part === '**';
      if (deep && rest.length) await walk(at, rel, rest);
      const wild = deep || isWild(part);
      const re = deep ? /./ : partMatch(part);
      const names = wild
        ? (await readdir(at).catch(() => [] as string[])).filter((n) => re.test(n) && (part.startsWith('.') || !n.startsWith('.')) && n !== 'node_modules')
        : [part];
      for (const n of names.sort()) {
        const name = rel ? `${rel}/${n}` : n;
        let real = join(at, n);
        let st = await lstat(real).catch(() => null);
        if (st?.isSymbolicLink()) {
          real = await realpath(real).catch(() => '');
          if (!real) continue; // points at nothing
          if (!inside(root, real)) {
            out.outside.add(name);
            continue;
          }
          st = await stat(real).catch(() => null);
        }
        if (st?.isDirectory()) {
          if (deep) await walk(real, name, parts);
          else if (rest.length) await walk(real, name, rest);
          else if (!wild) await walk(real, name, ['**']); // a folder by its name: all that is in it
        } else if (st?.isFile() && !rest.length) {
          hits++;
          out.files.set(name, real);
        }
      }
    };
    const parts = pattern.split('/').filter((x) => x && x !== '.');
    await walk(dir, '', parts.length ? parts : ['**']);
    if (!hits) out.none.push(pattern);
  }
  return out;
}

/** Reads a file found before, and refuses when something else has taken its place since: an agent may
 * still be running. `most`: a larger one gives only its size. */
async function readFound(file: string, most: number): Promise<{ size: number; data: Buffer | null }> {
  const f = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await f.stat();
    const now = await stat(file);
    if (!st.isFile() || (await realpath(file)) !== file || now.ino !== st.ino || now.dev !== st.dev) throw new Error(`${file} changed while it was read`);
    if (st.size > most) return { size: st.size, data: null };
    const data = Buffer.alloc(st.size);
    let n = 0;
    while (n < st.size) {
      const { bytesRead } = await f.read(data, n, st.size - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    return { size: n, data: data.subarray(0, n) };
  } finally {
    await f.close();
  }
}

/** UI-54: how the page shows it. HTML is text like any other. */
export function kindOf(name: string, data: Buffer): ArtifactRow['kind'] {
  const ext = extname(name).toLowerCase();
  if (IMAGE_TYPES[ext]) return 'image';
  if (data.includes(0)) return 'file';
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return 'file';
  }
  return ext === '.md' || ext === '.markdown' ? 'markdown' : 'text';
}

// ------------------------------------------------------------ keeping them

const folder = (runDir: string, item: number) => join(runDir, 'artifacts', `WI-${item}`);
export const artifactFile = (runDir: string, a: ArtifactRow) => join(folder(runDir, a.item_id), a.id);

export interface KeepResult {
  kept: number;
  none: string[];
  outside: string[];
  /** not kept, each with the reason in words */
  left_out: string[];
}

/** Why a file was not kept, in words. */
export function leftOutWhy(a: Pick<ArtifactRow, 'state' | 'size'>): string {
  if (a.state === 'too_big') return `it is ${sizeText(a.size)}, and an artifact can be at most ${sizeText(MAX_ARTIFACT)}`;
  if (a.state === 'item_full') return `it is ${sizeText(a.size)}, and all artifacts of an item can be at most ${sizeText(MAX_ITEM)} together`;
  return 'it could not be read';
}

export const shownName = (a: Pick<ArtifactRow, 'repo' | 'path'>) => (a.repo ? `${a.repo}/${a.path}` : a.path);

/** ENG-48: copies what a step made, in place of what it made before. `dirs`: the checkouts, each with its
 * repository's name when there are several. */
export async function keepArtifacts(o: { store: Store; runDir: string; item: number; step: string; workspace: string; dirs: { repo: string; dir: string }[]; patterns: string[]; now: number; signal: AbortSignal }): Promise<KeepResult> {
  const to = folder(o.runDir, o.item);
  const before = o.store.artifacts(o.item);
  const others = before.filter((a) => a.step !== o.step && a.state !== 'removed');
  const gone = new Set(before.filter((a) => a.step === o.step || a.state === 'removed').map((a) => a.id));
  const rows: ArtifactRow[] = [];
  const outside: string[] = [];
  const found: { repo: string; path: string; file: string }[] = [];
  let none: string[] = o.patterns;
  const root = await realpath(o.workspace);
  for (const d of o.dirs) {
    const f = await findArtifacts(root, await realpath(d.dir), o.patterns);
    // with several repositories, a pattern has matched when it did in one of them
    none = none.filter((p) => f.none.includes(p));
    outside.push(...[...f.outside].map((path) => shownName({ repo: d.repo, path })));
    found.push(...[...f.files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, file]) => ({ repo: d.repo, path, file })));
  }
  let total = others.reduce((n, a) => n + (a.state === 'kept' ? a.size : 0), 0);
  await mkdir(to, { recursive: true, mode: 0o700 });
  let same = 0;
  for (const f of found) {
    o.signal.throwIfAborted();
    const row: ArtifactRow = { id: randomBytes(12).toString('hex'), item_id: o.item, step: o.step, repo: f.repo, path: f.path, size: 0, kind: 'file', state: 'kept', created_at: o.now };
    // another step made this path before: it stays that step's, unless this one changed it
    const had = others.find((a) => a.repo === f.repo && a.path === f.path);
    const got = await readFound(f.file, MAX_ARTIFACT).catch(() => null);
    if (had?.state === 'kept' && got?.data && got.size === had.size && (await readFile(artifactFile(o.runDir, had)).catch(() => null))?.equals(got.data)) {
      same++;
      continue;
    }
    if (had) {
      gone.add(had.id);
      if (had.state === 'kept') total -= had.size;
    }
    row.size = got?.size ?? 0;
    if (!got) row.state = 'unreadable';
    else if (!got.data) row.state = 'too_big';
    else if (total + got.size > MAX_ITEM) row.state = 'item_full';
    else {
      row.kind = kindOf(f.path, got.data);
      total += got.size;
      await writeFile(join(to, row.id), got.data, { mode: 0o600 });
    }
    rows.push(row);
  }
  o.signal.throwIfAborted();
  o.store.replaceArtifacts(o.item, [...gone], rows);
  // the copies no row names any more: replaced ones, and any a stopped copy left
  const kept = new Set(o.store.artifacts(o.item).flatMap((a) => (a.state === 'kept' ? [a.id] : [])));
  for (const f of readdirSync(to)) if (!kept.has(f)) rmSync(join(to, f), { force: true });
  return { kept: rows.filter((a) => a.state === 'kept').length + same, none, outside, left_out: rows.filter((a) => a.state !== 'kept').map((a) => `${shownName(a)}: ${leftOutWhy(a)}`) };
}

/** Deletes an item's copies and remembers that it had some. */
export function removeArtifacts(store: Store, runDir: string, item: number): boolean {
  if (!store.artifacts(item).some((a) => a.state !== 'removed')) return false;
  rmSync(folder(runDir, item), { recursive: true, force: true });
  store.artifactsRemoved(item);
  return true;
}
