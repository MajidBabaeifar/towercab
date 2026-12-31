// What became of the pull requests Towercab opened (ENG-41): merged, closed, reverted, reviewed by a
// person, changed later, and the repository's deployments. Read in the background, sparingly, with the
// sign-in the GitHub steps use. When GitHub does not answer, the figures stay as they were and nothing
// that runs is disturbed.

import type { RepoAnswer } from '../github.ts';
import type { PullRequestRow } from '../store.ts';
import type { Engine } from './engine.ts';
import type { Freshness } from './facts-poller.ts';

/** how often a repository is asked about, and the longest pause after errors */
export const WATCH_EVERY_MS = 15 * 60_000;
const LONGEST_MS = 4 * 3_600_000;
const FIRST_MS = 60_000;
/** what happened to a pull request is followed this long after it was opened */
const FOLLOW_MS = 90 * 24 * 3_600_000;
const BATCH = 50;

interface Known extends Freshness {
  /** history of the main branch was read up to here */
  read?: number;
  /** ENG-41: parts of that history longer than one answer, read on from `after` */
  older?: { since: number; after: string | null }[];
}

interface Opened {
  item: number;
  url: string;
  number: number;
  at: number;
}

/** The pull requests a main-branch commit takes back, by number or by merge commit. */
export function takesBack(message: string, repo: string): { numbers: number[]; shas: string[] } {
  const numbers = new Set<number>();
  // the headline GitHub writes; `Revert "Revert …"` brings work back instead
  const head = /^Revert "(?!Re(?:vert|apply)\b).*\(#(\d+)\)"/.exec(message);
  if (head) numbers.add(Number(head[1]));
  if (!/^(Revert "Re(?:vert|apply)\b|Reapply\b)/.test(message))
    for (const m of message.matchAll(/^Reverts (?:([\w.-]+\/[\w.-]+))?#(\d+)\b/gm)) if (!m[1] || m[1].toLowerCase() === repo.toLowerCase()) numbers.add(Number(m[2]));
  return { numbers: [...numbers], shas: [...message.matchAll(/This reverts commit ([0-9a-f]{7,40})/g)].map((m) => m[1]) };
}

export class GitHubWatch {
  private e: Engine;
  private timer?: NodeJS.Timeout;
  private busy: Promise<void> | null = null;
  private ending = new AbortController();
  /** real time of the next try, and failed tries in a row, by repository */
  private next = new Map<string, { at: number; failed: number }>();
  /** pull requests GitHub does not know */
  private gone = new Set<string>();

  constructor(e: Engine) {
    this.e = e;
  }

  start() {
    // a flow run with mock agents opens no real pull requests
    if (this.e.mode === 'mock') return;
    const go = () => void this.take();
    this.timer = setInterval(go, FIRST_MS);
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    this.ending.abort(new Error('Towercab stops'));
    await this.busy;
  }

  /** Asks about every repository that is due (`all`: about every one now). It never throws. */
  take(all = false): Promise<void> {
    if (all) this.next.clear();
    this.busy ??= this.all().finally(() => {
      this.busy = null;
    });
    return this.busy;
  }

  private opened(): Map<string, Opened[]> {
    const out = new Map<string, Opened[]>();
    for (const r of this.e.store.openedPullRequests()) {
      const m = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(r.url ?? '');
      if (!m) continue;
      const list = out.get(m[1]) ?? [];
      list.push({ item: r.item_id, url: r.url, number: Number(m[2]), at: r.at });
      out.set(m[1], list);
    }
    return out;
  }

  private async all(): Promise<void> {
    try {
      const rows = new Map(this.e.store.pullRequests().map((r) => [r.url, r]));
      const now = this.e.now();
      for (const [repo, prs] of this.opened()) {
        if (this.e.stopping) return;
        const due = this.next.get(repo);
        if (due && performance.now() < due.at) continue;
        // a repository Towercab has not worked on for long is left alone, once its past was read
        if (prs.every((p) => now - p.at > FOLLOW_MS && (rows.has(p.url) || this.gone.has(p.url))) && !this.known(repo).older?.length) continue;
        const before = this.known(repo);
        try {
          await this.one(repo, prs, rows, before);
          this.next.set(repo, { at: performance.now() + WATCH_EVERY_MS, failed: 0 });
        } catch (err) {
          if (this.e.stopping) return;
          const why = (err as Error).message;
          if (why !== before.error) console.error(`tcb: GitHub did not say what became of the pull requests of ${repo}: ${why}`);
          this.note(repo, { ...this.known(repo), error: why });
          const failed = (due?.failed ?? 0) + 1;
          this.next.set(repo, { at: performance.now() + Math.min(LONGEST_MS, WATCH_EVERY_MS * 2 ** failed), failed });
        }
      }
    } catch (err) {
      if (!this.e.stopping) console.error(`tcb: could not follow the pull requests on GitHub: ${(err as Error).message}`);
    }
  }

  private async one(repo: string, prs: Opened[], rows: Map<string, PullRequestRow>, before: Known): Promise<void> {
    const store = this.e.store;
    const now = this.e.now();
    const ask = prs.filter((p) => {
      const r = rows.get(p.url);
      return !this.gone.has(p.url) && (!r || (r.state !== 'MERGED' && now - p.at < FOLLOW_MS));
    });
    // a commit can reach the main branch some time after it was made, so the last day is read again
    const since = before.read ? before.read - 24 * 3_600_000 : Math.min(...prs.map((p) => p.at));
    const links = store.links().filter((l) => l.changed_at === null && prs.some((p) => p.item === l.from_item));
    const made = new Map(links.map((l) => [l.to_item, store.item(l.to_item)?.created_at ?? now]));
    const watched = links.filter((l) => now - (made.get(l.to_item) as number) < FOLLOW_MS).slice(0, BATCH);
    const answers: RepoAnswer[] = [];
    for (let i = 0; i === 0 || i < ask.length; i += BATCH) {
      const numbers = ask.slice(i, i + BATCH).map((p) => p.number);
      const first = i === 0;
      answers.push(
        await this.e.github.whatHappened(repo, { numbers, since: first ? since : null, paths: first ? watched.map((l) => ({ path: l.path, since: made.get(l.to_item) as number })) : [] }, this.ending.signal),
      );
    }
    if (this.e.stopping) return;
    store.tx(() => {
      for (const p of ask) {
        const a = answers.flatMap((x) => x.prs).find((x) => x.number === p.number);
        if (!a) {
          this.gone.add(p.url);
          continue;
        }
        const row: PullRequestRow = { url: p.url, repo, number: p.number, item_id: p.item, state: a.state, opened_at: a.opened_at, merged_at: a.merged_at, closed_at: a.closed_at, reviewed_at: a.reviewed_at, merge_sha: a.merge_sha, added: a.added, reverted_at: null };
        rows.set(p.url, row);
        store.putPullRequest(row);
      }
      const mine = this.reverts(repo, rows, answers[0].commits);
      for (const d of answers[0].deployments) store.putDeployment({ repo, ...d });
      const merges = new Map([...rows.values()].map((r) => [r.merge_sha, r.item_id]));
      for (const [i, l] of watched.entries()) {
        // the linked task's own pull request may tick its ticket off; that is not a change of mind
        const at = answers[0].changed[i]?.filter((c) => merges.get(c.sha) !== l.to_item).map((c) => c.at) ?? [];
        if (at.length) store.putLink({ ...l, changed_at: Math.min(...at) });
      }
      this.link(repo, mine);
      const older = [...(before.older ?? []), ...(answers[0].rest ? [{ since, after: answers[0].rest }] : [])];
      this.note(repo, { at: now, error: null, read: now, older });
    });
    // REPO-11
    for (const id of new Set(ask.map((p) => p.item))) void this.e.forks.tidy(id);
    // what was left from an earlier time, one part each time
    const part = before.older?.[0];
    if (!part) return;
    try {
      const a = await this.e.github.whatHappened(repo, { numbers: [], since: part.since, after: part.after, paths: [] }, this.ending.signal);
      if (this.e.stopping) return;
      store.tx(() => {
        this.reverts(repo, rows, a.commits);
        const k = this.known(repo);
        this.note(repo, { ...k, older: [...(a.rest ? [{ since: part.since, after: a.rest }] : []), ...(k.older ?? []).slice(1)] });
      });
    } catch (err) {
      // the main branch was rewritten and GitHub no longer knows the place: that part starts again
      if (/cursor/i.test((err as Error).message) && part.after) this.note(repo, { ...this.known(repo), older: [{ since: part.since, after: null }, ...(this.known(repo).older ?? []).slice(1)] });
      throw err;
    }
  }

  /** Marks the merged pull requests that these commits take back; gives all merged ones. */
  private reverts(repo: string, rows: Map<string, PullRequestRow>, commits: RepoAnswer['commits']): PullRequestRow[] {
    const mine = [...rows.values()].filter((r) => r.repo === repo && r.state === 'MERGED');
    for (const c of commits) {
      const back = takesBack(c.message, repo);
      for (const r of mine) {
        if ((r.merged_at ?? 0) > c.at || (r.reverted_at !== null && r.reverted_at <= c.at)) continue;
        if (back.numbers.includes(r.number) || back.shas.some((s) => !!r.merge_sha && r.merge_sha.startsWith(s))) {
          r.reverted_at = c.at;
          this.e.store.putPullRequest(r);
        }
      }
    }
    return mine;
  }

  /** MET-72: a task whose ticket points to a file that an earlier task's pull request added. */
  private link(repo: string, merged: PullRequestRow[]) {
    const store = this.e.store;
    const known = new Set(store.links().map((l) => `${l.from_item}:${l.to_item}`));
    const items = store.db.prepare('SELECT id, created_at, source_ref, fields FROM items ORDER BY id').all() as { id: number; created_at: number; source_ref: string | null; fields: string | null }[];
    const by = new Map<string, PullRequestRow[]>();
    for (const r of merged) for (const path of r.added) by.set(path.split('/').at(-1) as string, [...(by.get(path.split('/').at(-1) as string) ?? []), r]);
    if (!by.size) return;
    for (const it of items) {
      const fields = Object.values(JSON.parse(it.fields || '{}') as Record<string, unknown>);
      for (const v of [it.source_ref, ...fields]) {
        if (typeof v !== 'string' || !v || v.length > 500 || /\s/.test(v.trim())) continue;
        const said = decodeURI_(v.trim().replace(/[?#].*$/, ''));
        for (const r of by.get(said.split('/').at(-1) as string) ?? []) {
          // the whole path, or the file's own name when the ticket has nothing more
          const path = r.added.find((p) => said === p || said.endsWith(`/${p}`) || p.endsWith(`/${said}`));
          if (!path || r.item_id === it.id || it.created_at < (r.merged_at ?? Infinity) || known.has(`${r.item_id}:${it.id}`)) continue;
          known.add(`${r.item_id}:${it.id}`);
          store.putLink({ from_item: r.item_id, to_item: it.id, path, changed_at: null });
        }
      }
    }
  }

  private note(repo: string, k: Known) {
    this.e.store.setMeta(`github:${repo}`, JSON.stringify(k));
  }

  private known(repo: string): Known {
    const s = this.e.store.meta(`github:${repo}`);
    return s ? (JSON.parse(s) as Known) : { at: null, error: null };
  }

  /** MET-77: when GitHub last said how each repository's pull requests are doing. */
  view(): ({ name: string; unread: boolean } & Freshness)[] {
    return [...this.opened().keys()].map((name) => {
      const { at, error, older } = this.known(name);
      return { name, at, error, unread: !!older?.length };
    });
  }
}

const decodeURI_ = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
