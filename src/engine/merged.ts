// ENG-56: a pull request the person merges on GitHub is their approval. While items wait for one, or for a
// time before the merge, Towercab asks GitHub how their pull requests stand: once a minute, one question per
// repository, less often after errors, and nothing when no item waits. When GitHub does not answer, nothing changes.

import { joinAnd } from '../config/v3.ts';
import type { Decision, Item } from '../store.ts';
import { Aborted, type Engine } from './engine.ts';

/** the longest pause after errors, in rounds of a minute */
const LONGEST = 15;
const BATCH = 100;

/** What GitHub said about the pull request of `pushed`, in `carried.on_github` by checkout, '' for the only one. An open one is not kept. */
interface Seen {
  url: string;
  pushed: string;
  state: 'MERGED' | 'CLOSED';
  head: string;
}

interface Part {
  name: string;
  url: string;
  pushed: string;
  /** done: merged by an earlier merge step; other: merged on GitHub with other commits than the pushed one */
  is: 'open' | 'done' | 'merged' | 'other' | 'closed';
  head: string;
}

const short = (sha: string) => sha.slice(0, 7);
const place = (url: string) => {
  const m = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
  return m ? { repo: m[1], number: Number(m[2]) } : null;
};

export class MergedOnGitHub {
  private e: Engine;
  private timer?: NodeJS.Timeout;
  private busy: Promise<void> | null = null;
  private ending = new AbortController();
  /** after errors: failed tries in a row, and the rounds left to sit out, by repository */
  private failing = new Map<string, { failed: number; out: number }>();
  /** the items whose script waits for something, with what ends its pause */
  private sleeping = new Map<number, AbortController>();

  constructor(e: Engine) {
    this.e = e;
  }

  start() {
    // a flow run with mock agents opens no real pull requests
    if (this.e.mode === 'mock') return;
    this.timer = setInterval(() => void this.take(), Math.max(10, this.e.clock.ms('PT1M')));
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    this.ending.abort(new Error('Towercab stops'));
    await this.busy;
  }

  /** One round. It never throws. */
  take(): Promise<void> {
    this.busy ??= this.round().finally(() => {
      this.busy = null;
    });
    return this.busy;
  }

  // ------------------------------------------------------------ what an item's pull requests say

  /** The merge step an item at `stage` is on its way to, that step included. */
  mergeOf(item: Item, stage: string): string | undefined {
    const line = this.e.line(item);
    const at = line.indexOf(stage);
    return at < 0 ? undefined : line.slice(at).find((s) => this.actionOf(item, s) === 'merge');
  }

  private actionOf(item: Item, stage: string) {
    return this.e.flow(item.version_id).stages[stage]?.steps[0]?.github?.action;
  }

  /** The item is past the step that pushes what the coming merge takes, so its pull requests hold all of its work. */
  private complete(item: Item): boolean {
    const line = this.e.line(item);
    const merge = this.mergeOf(item, item.stage);
    return !!merge && line.slice(line.indexOf(item.stage), line.indexOf(merge)).every((s) => this.actionOf(item, s) !== 'open_pull_request');
  }

  /** The item's pull requests, when one of them is still to be merged. */
  private parts(item: Item): Part[] {
    if (item.status !== 'active' || !this.mergeOf(item, item.stage)) return [];
    const seen = (item.carried.on_github ?? {}) as Record<string, Seen>;
    const parts = (item.repos.length ? item.repos.map((r) => r.name) : ['']).flatMap((name): Part[] => {
      const s = this.e.upToDate.state(item, name);
      if (!s.pushed || !s.pull_request) return [];
      const at = { name, url: s.pull_request, pushed: s.pushed };
      if (s.merged === s.pushed) return [{ ...at, is: 'done', head: s.pushed }];
      const g = seen[name];
      if (g?.url !== at.url || g.pushed !== at.pushed) return [{ ...at, is: 'open', head: '' }];
      return [{ ...at, is: g.state === 'CLOSED' ? 'closed' : g.head === at.pushed ? 'merged' : 'other', head: g.head }];
    });
    return parts.some((p) => p.is !== 'done') ? parts : [];
  }

  private allMerged(item: Item, parts: Part[]): boolean {
    return parts.length > 0 && this.complete(item) && parts.every((p) => p.is === 'merged' || p.is === 'done');
  }

  /** Every pull request of the item is merged at the commit Towercab pushed, and its merge step is still to come. */
  settled(id: number): boolean {
    const item = this.e.mustItem(id);
    return this.allMerged(item, this.parts(item));
  }

  // ------------------------------------------------------------ what follows from it

  /** The merge answers the open approval. */
  approve(item: Item, d: Decision) {
    this.e.decide(d.id, 'approve', null, { on_github: this.urls(item) });
  }

  private urls(item: Item): string[] {
    return this.parts(item).flatMap((p) => (p.is === 'merged' ? [p.url] : []));
  }

  /** Puts on the card of an open approval what happened on GitHub, and takes it off when it no longer holds. */
  tell(from: Item, d: Decision) {
    const cur = this.e.store.decision(d.id);
    if (cur?.status !== 'open') return;
    const item = this.e.mustItem(from.id);
    const own = (cur.data.own_prompt as string | undefined) ?? cur.prompt ?? '';
    const news = this.news(item, own);
    const prompt = news?.prompt ?? own;
    const choices = [...(news?.stuck ? [] : ['approve']), 'send_back', ...(news?.drop ? ['drop'] : [])];
    const merged = !!news?.merged;
    if (prompt === cur.prompt && choices.join() === cur.choices.join() && merged === !!cur.data.merged) return;
    this.e.store.patchDecision(d.id, { prompt, choices, data: { ...cur.data, own_prompt: own, merged } });
    // the card says something else now, so an answer to the old one is refused
    this.e.store.patchItem(item.id, {}, this.e.now());
    this.e.changed(item.id);
  }

  /** `merged`: approving takes the merge on GitHub as it is. `drop`: dropping the item is one of the answers.
   * `stuck`: approving is not, because the merge step could not pass. The card links the pull requests itself. */
  private news(item: Item, own: string): { prompt: string; drop?: boolean; merged?: boolean; stuck?: boolean } | null {
    const parts = this.parts(item);
    const of = (...is: Part['is'][]) => parts.filter((p) => is.includes(p.is));
    if (!of('merged', 'other', 'closed').length) return null;
    const several = parts.length > 1;
    const names = (ps: Part[]) => joinAnd(ps.map((p) => p.name));
    const the = (p: Part) => (several ? `The pull request in ${p.name}` : 'The pull request');
    const [closed, other, open] = [of('closed'), of('other'), of('open')];
    const complete = this.complete(item);
    const said: string[] = [];
    if (several) {
      const done = of('merged', 'done');
      if (done.length) said.push(`Merged on GitHub: ${names(done)}.`);
      if (open.length) said.push(`Not merged yet: ${names(open)}.`);
    }
    for (const p of closed) said.push(`${the(p)} was closed on GitHub without being merged.`);
    if (complete) for (const p of other) said.push(`${the(p)} was merged on GitHub with the commit ${short(p.head)}, but Towercab pushed ${short(p.pushed)}.`);
    const say = (todo: string) => [said.join(' '), todo].filter(Boolean).join('\n\n');

    // the merge step takes only the pushed commits, so approving waits until nothing is left to merge
    if (complete && other.length && closed.length + open.length) {
      const reopen = closed.length ? `reopen the pull request in ${names(closed)} and ` : '';
      return {
        prompt: say(`Look at what was merged. If it is right, ${reopen}merge ${names([...closed, ...open])} on GitHub too; then you can approve here. If not, send the work back with a comment that says what to change.${closed.length ? ' If you no longer want this work, drop the item.' : ''}`),
        drop: closed.length > 0,
        stuck: true,
      };
    }
    if (closed.length) return { prompt: say(`To go on, reopen ${closed.length > 1 ? 'them' : 'it'} there first and then approve. If you no longer want this work, drop the item.`), drop: true };
    if (!complete) {
      const which = several ? 'Pull requests of this item were merged' : 'The pull request was merged';
      return { prompt: say(`${which} on GitHub before the work here was finished. Approve to go on; Towercab then opens a new pull request for what is still to come. If what was merged is enough, drop the item.`), drop: true };
    }
    if (open.length) {
      // what else the card says stays, such as checks that were skipped
      const stage = this.e.stageDef(item);
      const left = this.actionOf(item, stage.id) === 'merge' ? own.replace(`${this.e.aboutTo(item, stage)} Approve it,`, 'Approve to have Towercab merge the rest now,') : own;
      return { prompt: say(`Once all of them are merged on GitHub, the item goes on by itself. ${left}`) };
    }
    if (!other.length) return null;
    return { prompt: say('Look at what was merged. If it is right, approve it, and the item goes on after its merge step. If not, send the work back with a comment that says what to change.'), merged: true };
  }

  /** Whether a script before the merge need not wait any longer. The history says why, unless it said so already. */
  endsWait(id: number): boolean {
    if (!this.settled(id)) return false;
    const item = this.e.mustItem(id);
    const on_github = this.urls(item);
    const said = this.e.store.events(id).some((ev) => JSON.stringify((ev.data as Record<string, unknown> | null)?.on_github) === JSON.stringify(on_github));
    if (!said) this.e.event(id, 'merged_on_github', { stage: item.stage, on_github });
    return true;
  }

  /** A script's pause before it looks again; a merge on GitHub ends it early. */
  async sleep(id: number, ms: number, signal: AbortSignal): Promise<void> {
    const early = new AbortController();
    this.sleeping.set(id, early);
    try {
      await this.e.clock.sleep(ms, AbortSignal.any([signal, early.signal]));
    } catch (e) {
      if (signal.aborted) throw new Aborted();
      if (!early.signal.aborted) throw e;
    } finally {
      this.sleeping.delete(id);
    }
  }

  // ------------------------------------------------------------ asking GitHub

  private approvalOf(item: Item): Decision | undefined {
    return this.e.store.openDecisions(item.id).find((d) => d.kind === 'approval' && d.entry === item.entry);
  }

  /** The pull requests of the items that wait now, by repository. */
  private waiting(): Map<string, { item: number; part: Part; number: number }[]> {
    const ids = new Set([...this.e.store.openDecisions().flatMap((d) => (d.kind === 'approval' ? [d.item_id] : [])), ...this.sleeping.keys()]);
    const out = new Map<string, { item: number; part: Part; number: number }[]>();
    for (const id of ids) {
      for (const part of this.parts(this.e.mustItem(id))) {
        const at = part.is === 'done' ? null : place(part.url);
        if (at) out.set(at.repo, [...(out.get(at.repo) ?? []), { item: id, part, number: at.number }]);
      }
    }
    return out;
  }

  private async round(): Promise<void> {
    try {
      const waiting = this.waiting();
      for (const repo of this.failing.keys()) if (!waiting.has(repo)) this.failing.delete(repo);
      for (const [repo, asked] of waiting) {
        const f = this.failing.get(repo);
        if (f && f.out > 0) {
          f.out--;
          continue;
        }
        try {
          const numbers = [...new Set(asked.map((a) => a.number))];
          const answers = [];
          for (let i = 0; i < numbers.length; i += BATCH) answers.push(...(await this.e.github.pullRequestStates(repo, numbers.slice(i, i + BATCH), this.ending.signal)));
          this.failing.delete(repo);
          if (this.e.stopping) return;
          for (const a of asked) {
            const now = answers.find((x) => x.number === a.number);
            if (now) this.saw(a.item, a.part, now.state === 'OPEN' ? null : { url: a.part.url, pushed: a.part.pushed, state: now.state, head: now.head });
          }
        } catch (err) {
          if (this.e.stopping) return;
          const failed = (f?.failed ?? 0) + 1;
          this.failing.set(repo, { failed, out: Math.min(LONGEST, 2 ** failed) - 1 });
          if (failed === 1) console.error(`tcb: GitHub did not say whether pull requests of ${repo} were merged: ${(err as Error).message}`);
        }
      }
      if (this.e.stopping) return;
      for (const id of new Set([...waiting.values()].flat().map((a) => a.item))) this.act(id);
    } catch (err) {
      if (!this.e.stopping) console.error(`tcb: could not follow the pull requests that wait for you: ${(err as Error).message}`);
    }
  }

  /** Keeps what GitHub said, unless Towercab pushed something else meanwhile. */
  private saw(id: number, part: Part, seen: Seen | null) {
    const item = this.e.mustItem(id);
    const now = this.parts(item).find((p) => p.name === part.name);
    if (now?.url !== part.url || now.pushed !== part.pushed) return;
    const { [part.name]: was, ...rest } = (item.carried.on_github ?? {}) as Record<string, Seen>;
    if (JSON.stringify(was ?? null) === JSON.stringify(seen)) return;
    this.e.store.patchItem(id, { carried: { ...item.carried, on_github: seen ? { ...rest, [part.name]: seen } : rest } }, this.e.now());
  }

  private act(id: number) {
    const item = this.e.mustItem(id);
    const d = this.approvalOf(item);
    const settled = this.settled(id);
    if (d) return settled ? this.approve(item, d) : this.tell(item, d);
    if (settled) this.sleeping.get(id)?.abort();
  }
}
