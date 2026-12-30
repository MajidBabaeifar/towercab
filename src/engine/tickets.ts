// Tickets and their items (WF-39..WF-41, ENG-45..ENG-47): what Towercab tells a source's plugin about its items,
// and what an item does when its ticket changed.

import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { joinAnd } from '../config/v3.ts';
import { FINAL, type Ended, type Item, type RunAfter, type TicketChange, type TicketRow } from '../store.ts';
import { computeName, levelFrom } from './context.ts';
import type { Engine } from './engine.ts';
import { linksOf } from './explain.ts';
import { OpError } from './ops.ts';
import { circle, isWaiting, listedTicket } from './order.ts';
import { scrub } from './scrub.ts';
import { afterTickets, type Fixture, importPlugin, type PluginModule, readPlugin, refOf } from './sources.ts';

/** WF-40: everything Towercab reports; the list is fixed. */
export const CHANGES = ['started', 'finished', 'closed', 'reopened', 'level_changed', 'order_changed'] as const;
export type Change = (typeof CHANGES)[number];
const PART: Record<Change, TicketChange['part']> = { started: 'work', finished: 'end', closed: 'end', reopened: 'end', level_changed: 'level', order_changed: 'order' };

const ENDED: Ended[] = ['finished', 'dropped', 'unknown'];
/** ENG-47: the fields that hold a ticket's text */
const TEXT = ['description', 'body', 'acceptance'];
/** how long one call of a plugin may take */
const LIMIT_MS = 5 * 60_000;
/** how often a change on its way is asked about when its source has no interval of its own */
const ASK_EVERY = 'PT5M';

/** WF-41: how a ticket says it ended; null while it is open. A plugin that takes changes back knows the word, so
 * there anything else than the three words means closed without saying how. */
export function endedOf(f: Fixture, updates: boolean): Ended | null {
  if (ENDED.includes(f.closed as Ended)) return f.closed as Ended;
  return updates && f.closed ? 'unknown' : null;
}

/** ENG-45: what the page and `tcb show` say about an item's ticket (UI-53). */
export interface TicketView {
  /** what happens to the ticket when the item is cancelled */
  on_cancel: 'closes' | 'stays_open' | 'closed_already';
  /** null when the source's plugin takes no changes back */
  state: 'up_to_date' | 'open' | 'on_its_way' | 'failing' | 'refused' | 'differs' | null;
  text: string | null;
  reason: string | null;
  link: { url: string; label: string } | null;
  retry: boolean;
}

/** How the items of a ticket ended together, and the item that decided it. */
interface End {
  item: Item;
  change: 'finished' | 'closed';
}

/** ENG-47: one finished item makes the ticket finished, otherwise it is closed; null while an item is still at work.
 * Takes every item of the ticket, the oldest first. */
function endOf(items: Item[]): End | null {
  if (!items.length || items.some((i) => !FINAL.includes(i.status))) return null;
  const done = items.findLast((i) => i.status === 'done');
  return done ? { item: done, change: 'finished' } : { item: items.at(-1) as Item, change: 'closed' };
}

/** ENG-47: a ticket closed without saying how agrees with any end. */
const sameEnd = (closed: Ended, end: End) => closed === 'unknown' || (closed === 'finished') === (end.change === 'finished');

/** CLI-20: a ticket that is still open though its item ended. */
export interface SyncRow {
  ref: string;
  item: string;
  title: string;
  change: 'finished' | 'closed';
  reason: string;
}

type Answer = { state: 'done' | 'on_its_way' | 'conflict' | 'refused'; link: string | null; reason: string | null; ticket: Fixture | null };

export class Tickets {
  private e: Engine;
  private timer?: NodeJS.Timeout;
  /** one call at a time per source: the end of the last one */
  private last = new Map<string, Promise<unknown>>();
  private sending = new Map<string, Promise<void>>();
  private stopped = new AbortController();
  private soon = false;
  limitMs = LIMIT_MS;

  constructor(e: Engine) {
    this.e = e;
  }

  // ------------------------------------------------------------ calling a plugin

  /** Runs `fn` when the source's plugin is not busy, for a limited time. The next call waits until this one has
   * really ended, also after its time was up, so a plugin never runs twice at once. */
  async call<T>(source: string, fn: (signal: AbortSignal) => Promise<T> | T): Promise<T> {
    const before = this.last.get(source) ?? Promise.resolve();
    const limit = `${Math.max(1, Math.round(this.limitMs / 1000))} seconds`;
    let ended!: () => void;
    this.last.set(source, Promise.all([before, new Promise<void>((r) => (ended = r))]));
    try {
      await this.within(before, () => new Error(`The plugin of '${source}' is still busy with an earlier call. If this stays, restart Towercab.`));
    } catch (err) {
      ended();
      throw err;
    }
    const ac = new AbortController();
    const real = (async () => fn(ac.signal))();
    void real.catch(() => {}).finally(ended);
    try {
      return await this.within(real, () => new Error(`The plugin of '${source}' did not answer within ${limit}.`));
    } catch (err) {
      ac.abort();
      throw this.clean(source, err);
    }
  }

  private within<T>(p: Promise<T>, late: () => Error): Promise<T> {
    const stop = this.stopped.signal;
    return new Promise<T>((res, rej) => {
      const t = setTimeout(() => rej(late()), this.limitMs);
      const off = () => {
        clearTimeout(t);
        rej(new Error('Towercab is stopping.'));
      };
      if (stop.aborted) return off();
      stop.addEventListener('abort', off, { once: true });
      p.then(res, rej).finally(() => {
        clearTimeout(t);
        stop.removeEventListener('abort', off);
      });
    });
  }

  private scrub(source: string, text: string): string {
    const g = this.e.global();
    return scrub(text, g.sources[source]?.options, g.security.env_deny);
  }

  /** The same error without a sign-in in it. */
  private clean(source: string, err: unknown): Error {
    const text = this.scrub(source, err instanceof Error ? err.message : String(err));
    if (err instanceof Error) {
      try {
        err.message = text;
        return err;
      } catch {
        /* a message that cannot be changed */
      }
    }
    return new Error(text);
  }

  // ------------------------------------------------------------ what a plugin takes back (WF-39)

  /** Keeps which changes the plugin handles. What it handles no more is not sent any more. */
  learn(source: string, mod: PluginModule) {
    const updates = typeof mod.update === 'function';
    const list = updates ? (mod.handles ?? []) : [];
    if (!Array.isArray(list)) throw new Error(`The plugin of '${source}' must export handles as a list, for example ['finished', 'closed'].`);
    const odd = list.filter((x) => !CHANGES.includes(x as Change));
    if (odd.length) throw new Error(`The plugin of '${source}' handles '${odd.join("', '")}', which Towercab does not report. The changes are ${joinAnd([...CHANGES])}.`);
    const v = updates ? JSON.stringify([...new Set(list)]) : '';
    if ((this.e.store.meta(`handles:${source}`) ?? '') === v) return;
    this.e.store.tx(() => {
      this.e.store.setMeta(`handles:${source}`, v);
      for (const c of this.e.store.unsettledChanges(source)) if (!list.includes(c.what)) this.e.store.dropTicketChange(c.id);
    });
    this.e.changed();
  }

  /** The changes the source's plugin takes; null when it takes none back. With mock agents nothing is written. */
  handles(source: string): Change[] | null {
    const src = this.e.latest?.wf.sources[source];
    if (src?.kind !== 'plugin' || this.e.mode === 'mock' || src.actor_overrides['*'] === 'mock') return null;
    const v = this.e.store.meta(`handles:${source}`);
    return v ? (JSON.parse(v) as Change[]) : null;
  }

  /** The tickets Towercab has open items for, as they were last read (WF-41). */
  open(source: string): Record<string, unknown>[] {
    return this.e.store
      .openItems()
      .filter((i) => i.source === source && i.source_ref !== null)
      .map((i) => ({ ...(this.e.store.ticket(source, i.source_ref as string)?.ticket ?? { key: i.key, title: i.title }), ref: i.source_ref }));
  }

  // ------------------------------------------------------------ recording a change (ENG-45)

  /** Called where the item itself changes, inside the same transaction. */
  note(id: number, what: Change, reason: string) {
    const { store } = this.e;
    const item = this.e.mustItem(id);
    const ref = item.source_ref;
    const handles = this.handles(item.source);
    const t = ref === null ? undefined : store.ticket(item.source, ref);
    if (ref === null || !handles || !t) return;
    let end: End | null = null;
    if (what === 'finished' || what === 'closed') {
      end = endOf(store.itemsForRef(item.source, ref));
      if (!end) return;
      what = end.change;
    }
    const part = PART[what];
    for (const c of store.ticketChanges(item.source, ref)) if (c.part === part || (part === 'end' && c.part === 'work')) store.dropTicketChange(c.id);
    if (end && this.closedByOther(t)) {
      // ENG-47: how somebody else closed it stays, and the item says so when it ended in another way
      const same = sameEnd(t.closed as Ended, end);
      this.differ(item.source, ref, (d) => (same ? d.filter((x) => x !== 'end') : [...d, 'end']));
      return;
    }
    if (!handles.includes(what)) return;
    this.put(item, ref, what, reason);
    this.wake();
  }

  /** The ticket is closed, and neither by Towercab nor by an item that was reopened since. */
  private closedByOther(t: TicketRow): boolean {
    const reopening = () => this.e.store.ticketChanges(t.source, t.ref).some((c) => c.what === 'reopened' && (c.state === 'waiting' || c.state === 'on_its_way'));
    return !!t.closed && !t.told && !reopening();
  }

  private put(item: Item, ref: string, what: Change, reason: string) {
    const part = PART[what];
    this.differ(item.source, ref, (d) => d.filter((x) => x !== part));
    this.e.store.putTicketChange({ id: randomUUID(), source: item.source, ref, part, item_id: item.id, what, reason, at: this.e.now(), state: 'waiting', link: null, why: null, tries: 0, next_at: 0, again: 0 });
  }

  private differ(source: string, ref: string, to: (d: string[]) => string[]) {
    const t = this.e.store.ticket(source, ref);
    if (!t) return;
    const differs = [...new Set(to(t.differs))];
    if (JSON.stringify(differs) !== JSON.stringify(t.differs)) this.e.store.putTicket({ ...t, differs });
  }

  /** ENG-34: the ticket keeps the order that Start now left behind. */
  keepOrder(item: Item) {
    const t = item.source_ref === null ? undefined : this.e.store.ticket(item.source, item.source_ref);
    if (t) this.e.store.putTicket({ ...t, kept_order: item.run_after });
  }

  /** The person says to try again what was refused, or differs. */
  again(item: Item) {
    const { store } = this.e;
    const ref = item.source_ref ?? '';
    const stuck = this.handles(item.source) ? store.ticketChanges(item.source, ref).filter((c) => c.state === 'refused' || c.state === 'conflict' || (c.state === 'waiting' && c.tries > 0)) : [];
    if (!stuck.length) throw new OpError(409, `The ticket of WI-${item.id} has no update to try again.`);
    store.tx(() => {
      for (const c of stuck) {
        store.patchTicketChange(c.id, { state: 'waiting', why: null, link: null, tries: 0, next_at: 0, again: c.again + 1 });
        this.differ(item.source, ref, (d) => d.filter((x) => x !== c.part));
      }
    });
    this.wake();
  }

  // ------------------------------------------------------------ sending (ENG-45, ENG-46)

  start() {
    this.e.store.db.exec("UPDATE ticket_changes SET next_at = 0 WHERE state = 'waiting'");
    this.refresh();
    this.tick();
    this.timer = setInterval(() => this.tick(), Math.max(10, Math.round(1000 / this.e.clock.scale)));
    this.timer.unref();
  }

  get running(): boolean {
    return !!this.timer;
  }

  /** Every plugin says what it handles as soon as the flow is loaded, also one that is only read when asked. */
  refresh() {
    if (!this.e.latest || this.e.mode === 'mock') return;
    for (const s of Object.values(this.e.global().sources))
      if (s.kind === 'plugin')
        this.call(s.id, async () => this.learn(s.id, await importPlugin(resolve(this.e.home, s.module as string)))).catch((err: Error) => {
          if (!this.e.stopping) console.error(`tcb: the plugin of ${s.id} could not be loaded: ${err.message}`);
        });
  }

  async stop() {
    clearInterval(this.timer);
    this.stopped.abort();
    await Promise.allSettled([...this.sending.values()]);
  }

  private wake() {
    if (this.soon) return;
    this.soon = true;
    setImmediate(() => {
      this.soon = false;
      this.tick();
    });
  }

  /** ENG-46: the source was read, so what is on its way is asked about again. */
  checked(source: string) {
    for (const c of this.e.store.unsettledChanges(source)) if (c.state === 'on_its_way') this.e.store.patchTicketChange(c.id, { next_at: 0 });
    this.wake();
  }

  tick() {
    if (!this.e.latest || this.e.stopping) return;
    for (const s of Object.values(this.e.global().sources)) {
      if (this.sending.has(s.id) || !this.handles(s.id)) continue;
      const now = this.e.now();
      // with an interval, only a check asks again about what is on its way
      const due = this.e.store.unsettledChanges(s.id).filter((c) => (c.state === 'on_its_way' && s.poll ? c.next_at === 0 : c.next_at <= now));
      if (!due.length) continue;
      const p = this.send(s.id, due.map((c) => c.id)).finally(() => this.sending.delete(s.id));
      this.sending.set(s.id, p);
    }
  }

  private async send(source: string, ids: string[]) {
    const { store } = this.e;
    for (const id of ids) {
      const now = () => store.unsettledChanges(source).find((c) => c.id === id);
      try {
        const answer = await this.call(source, async (signal) => {
          if (this.e.stopping) return null;
          const src = this.e.global().sources[source];
          if (!src) return null;
          const mod = await importPlugin(resolve(this.e.home, src.module as string));
          this.learn(source, mod);
          // read only now: a newer change may have taken its place while this one waited
          const c = now();
          if (!c || !mod.update) return null;
          return readAnswer(source, await mod.update(src.options ?? {}, this.changeOf(c), { home: this.e.home, mode: this.e.mode, signal }));
        });
        if (this.e.stopping) return;
        const c = now();
        if (answer && c) this.settle(c, answer);
      } catch (err) {
        if (this.e.stopping) return;
        const c = now();
        if (!c) continue;
        const why = (err as Error).message;
        const pause = this.e.clock.ms('PT1M') * Math.min(60, 2 ** c.tries);
        store.patchTicketChange(id, { why, tries: c.tries + 1, next_at: this.e.now() + pause });
        if (why !== c.why) {
          console.error(`tcb: the ticket of WI-${c.item_id} in ${source} could not be updated (${c.what}): ${why}`);
          this.e.event(c.item_id, 'ticket_update', { what: c.what, state: 'failed', why });
        }
      }
    }
  }

  private settle(c: TicketChange, a: Answer) {
    const link = a.link && /^https?:\/\//i.test(a.link) ? this.scrub(c.source, a.link) : null;
    const why = a.reason && this.scrub(c.source, a.reason);
    this.e.store.tx(() => {
      this.e.store.patchTicketChange(c.id, { state: a.state, link, why: a.state === 'refused' || a.state === 'conflict' ? why : null, tries: 0, next_at: this.e.now() + this.e.clock.ms(ASK_EVERY) });
      const t = this.e.store.ticket(c.source, c.ref);
      if (a.state === 'done' && c.part === 'end' && t) this.e.store.putTicket({ ...t, told: c.what === 'finished' ? 'finished' : c.what === 'closed' ? 'dropped' : 'open' });
      if (a.state === 'conflict') this.differ(c.source, c.ref, (d) => [...d, c.part]);
      // the ticket as the change left it, so the next change does not take that for somebody else's
      if (a.state === 'done' && a.ticket && refOf(a.ticket) === c.ref) this.read(c.source, c.ref, a.ticket, true);
      if (a.state !== c.state || link !== c.link) this.e.event(c.item_id, 'ticket_update', { what: c.what, state: a.state, link, why });
    });
    // a waiting item may have followed its ticket, or ended with it
    if (a.ticket) this.e.releaseWaiting();
    // the plugin saw something newer than the last reading
    if (a.state === 'conflict') this.e.poller.soon(c.source);
  }

  /** WF-39: a change as the plugin gets it. */
  private changeOf(c: TicketChange) {
    const { store } = this.e;
    const item = this.e.mustItem(c.item_id);
    const t = store.ticket(c.source, c.ref) as TicketRow;
    const runs = store.stepRuns(item.id);
    const opened = store.openedPullRequests().filter((p) => p.item_id === item.id).map((p) => p.url);
    const reported = linksOf(runs).filter((l) => /^(Pull|Merge) request /.test(l.label)).map((l) => l.url);
    return {
      id: c.id,
      what: c.what,
      reason: c.reason,
      at: new Date(c.at).toISOString(),
      asked_again: c.again,
      // what Towercab itself did since that reading is no news to the plugin either
      ticket: { ...t.ticket, ref: c.ref, closed: t.told === 'open' ? null : (t.told ?? t.closed) },
      item: {
        id: `WI-${item.id}`,
        title: item.title,
        level: item.autonomy || null,
        after: (t.kept_order ?? item.run_after).map((a) => this.orderEntry(item.source, a)),
        pull_requests: [...new Set(opened.length ? opened : reported)],
      },
    };
  }

  /** Something the item runs after, as its source knows it; `ref` is null for an item from elsewhere. */
  private orderEntry(source: string, a: RunAfter): { ref: string | null; item: string | null; title: string | null } {
    const from = ('ref' in a && a.source) || source;
    const it = 'item' in a ? this.e.store.item(a.item) : this.e.store.itemForRef(from, a.ref);
    const ref = 'ref' in a ? (from === source ? a.ref : null) : it?.source === source ? it.source_ref : null;
    const title = it?.title ?? ('ref' in a ? listedTicket(this.e.store, from, a.ref)?.title : null) ?? null;
    return { ref, item: it ? `WI-${it.id}` : null, title };
  }

  // ------------------------------------------------------------ reading a ticket (ENG-47)

  /** Compares a ticket with its last reading, lets its item follow, and keeps the reading. Without `updates` (the
   * plugin takes no changes back) only the word `closed` counts. */
  read(source: string, ref: string, f: Fixture, updates: boolean) {
    const { store } = this.e;
    const before = store.ticket(source, ref);
    const closed = endedOf(f, updates);
    if (before && before.closed === closed && JSON.stringify(before.ticket) === JSON.stringify(f)) {
      // a remark goes also when only the items changed since
      const end = closed && before.differs.includes('end') ? endOf(store.itemsForRef(source, ref)) : null;
      if (!end || !sameEnd(closed as Ended, end)) return;
    }
    store.tx(() => {
      const item = store.openItemForRef(source, ref) ?? store.itemForRef(source, ref);
      store.putTicket({ source, ref, ticket: f, closed, differs: before?.differs ?? [], told: before && (before.closed === closed || before.told === (closed ?? 'open')) ? before.told : null, kept_order: before?.kept_order ?? null });
      if (!item) return;
      const differs = new Set(before?.differs ?? []);
      const end = endOf(store.itemsForRef(source, ref));
      if (end) this.compareEnd(end, before, closed, differs);
      else {
        if (updates && before) this.follow(item, before.ticket as Fixture, f, differs);
        this.openness(item, before, closed, differs);
      }
      this.differ(source, ref, () => [...differs]);
    });
  }

  /** An own change of this part that the plugin has not settled. */
  private own(item: Item, part: TicketChange['part']): TicketChange | undefined {
    return this.e.store.ticketChanges(item.source, item.source_ref as string).find((c) => c.part === part && c.state !== 'done');
  }

  /** The ticket and the item were both changed: nothing is overwritten, on either side. */
  private both(item: Item, part: TicketChange['part'], differs: Set<string>) {
    differs.add(part);
    const c = this.own(item, part);
    if (c) this.e.store.patchTicketChange(c.id, { state: 'conflict', why: null, link: null });
  }

  /** The ticket now says what the item says. */
  private agree(item: Item, part: TicketChange['part'], differs: Set<string>) {
    differs.delete(part);
    const c = this.own(item, part);
    if (c && (c.state === 'conflict' || c.state === 'refused')) this.e.store.patchTicketChange(c.id, { state: 'done', why: null });
  }

  /** The ticket of items that all ended. */
  private compareEnd(end: End, before: TicketRow | undefined, closed: Ended | null, differs: Set<string>) {
    const news = before && before.closed !== closed && before.told !== (closed ?? 'open');
    const { item } = end;
    if (closed) {
      if (sameEnd(closed, end)) this.agree(item, 'end', differs);
      else if (news) this.both(item, 'end', differs);
      // open again, which is what an own change that is still to come expects
    } else if (news && !this.own(item, 'end')) differs.add('end');
  }

  /** The ticket of an open item was closed, or is open again. */
  private openness(item: Item, before: TicketRow | undefined, closed: Ended | null, differs: Set<string>) {
    const { store } = this.e;
    const asked = store.openDecisions(item.id).filter((d) => d.kind === 'ticket');
    if (!closed) {
      for (const d of asked) store.closeDecision(d.id, null, 'the ticket is open again', this.e.now());
      this.agree(item, 'end', differs);
      return;
    }
    // closed before already, or by Towercab's own earlier change, which its reopening is about to undo
    if (before?.closed || before?.told === closed || this.own(item, 'end')?.what === 'reopened') return;
    const how = closed === 'unknown' ? 'closed' : `closed as ${closed}`;
    if (isWaiting(this.e.mustItem(item.id))) {
      this.e.finish(item.id, closed === 'finished' ? 'done' : 'cancelled', `its ticket was ${how} in ${item.source}`, true);
      return;
    }
    if (asked.length) return;
    store.addDecision({
      item_id: item.id,
      kind: 'ticket',
      stage: null,
      visit: null,
      entry: item.entry,
      ref: 'ticket',
      prompt: `The ticket was ${how} in ${item.source} while this item is at work. Its agents go on until you decide.`,
      choices: ['keep_working', 'close_item'],
      data: { closed },
      created_at: this.e.now(),
      due_at: null,
    });
    this.e.event(item.id, 'ticket_closed', { source: item.source, how });
  }

  /** The person decided about an item whose ticket was closed. */
  async answer(id: number, choice: string, closed: Ended) {
    if (choice !== 'close_item' || FINAL.includes(this.e.mustItem(id).status)) return;
    await this.e.restartItem(id, () => this.e.finish(id, closed === 'finished' ? 'done' : 'cancelled', closed === 'unknown' ? 'its ticket was closed' : `its ticket was closed as ${closed}`, true));
    this.e.releaseWaiting();
  }

  /** A waiting item takes over what changed on its ticket; one at work only says that they differ. */
  private follow(item: Item, was: Fixture, f: Fixture, differs: Set<string>) {
    const { store } = this.e;
    const src = this.e.global().sources[item.source];
    const wf = this.e.flow(item.version_id);
    const waiting = isWaiting(item);
    const patch: Partial<Item> = {};
    const fields = { ...item.fields };
    const took: string[] = [];
    const differ = (a: unknown, b: unknown) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);

    if (f.title !== was.title && waiting) {
      patch.title = f.title;
      took.push('title');
    } else if (f.title === item.title) differs.delete('title');
    else if (f.title !== was.title) differs.add('title');

    const levelField = src.autonomy_from?.field;
    const text = TEXT.filter((k) => differ(was[k], f[k]));
    if (waiting) {
      for (const k of new Set([...Object.keys(was), ...Object.keys(f)])) {
        if (NOT_FIELDS.has(k) || k === 'after' || k === levelField || !differ(was[k], f[k])) continue;
        if (f[k] === undefined) delete fields[k];
        else fields[k] = f[k];
      }
      // ENG-50: a ticket that lost its priority has its source's again
      if (src.defaults.priority !== undefined) fields.priority ??= src.defaults.priority;
      if (text.length) took.push('text');
    } else if (!TEXT.some((k) => differ(item.fields[k], f[k]))) differs.delete('text');
    else if (text.length) differs.add('text');

    const levelOf = (x: Fixture) => levelFrom(src, [...(src.defaults.labels ?? []), ...(x.labels ?? [])], x) ?? wf.autonomy.default;
    const [had, level] = [levelOf(was), levelOf(f)];
    if (level === item.autonomy) this.agree(item, 'level', differs);
    else if (level !== had) {
      // ENG-29: only version 3 holds an item whose level the flow does not have
      if (waiting && item.autonomy === had && (wf.version === 3 || wf.autonomy.levels.includes(level))) {
        patch.autonomy = level;
        if (levelField && f[levelField] !== undefined) fields[levelField] = f[levelField];
        took.push('level');
      } else this.both(item, 'level', differs);
    }

    if (waiting) {
      const now = item.run_after.map((a) => this.orderEntry(item.source, a)).map((o, i) => o.ref ?? o.item ?? JSON.stringify(item.run_after[i]));
      const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((x) => b.includes(x));
      const [old, next] = [orderOf(was), orderOf(f)];
      if (!next) differs.add('order');
      else if (same(next, now)) this.agree(item, 'order', differs);
      else if (!old || !same(next, old)) {
        const run_after = next.map((ref) => ({ ref }));
        if (old && same(old, now) && !circle(store, item, run_after)) {
          patch.run_after = run_after;
          fields.after = f.after;
          took.push('order');
        } else this.both(item, 'order', differs);
      }
      if (differ(fields, item.fields)) patch.fields = fields;
      if (!Object.keys(patch).length) return;
      // a name the person gave stays
      const name = (title: string, x: Record<string, unknown>) => computeName(wf, { title, key: item.key, labels: item.labels, fields: x });
      if (item.name === name(item.title, item.fields)) patch.name = name(patch.title ?? item.title, fields);
      store.patchItem(item.id, patch, this.e.now());
      if (took.length) this.e.event(item.id, 'ticket_followed', { what: took });
    }
  }

  // ------------------------------------------------------------ older items (CLI-20)

  /** Reads the source and lists the tickets that are still open though their items ended. Makes no item. With
   * `refs`, those of them are told so. */
  async sync(source: string, refs?: string[]): Promise<SyncRow[]> {
    const src = this.e.global().sources[source];
    if (!src) throw new OpError(400, `There is no source called '${source}'.`);
    if (src.kind !== 'plugin') throw new OpError(409, `The source '${source}' has no plugin, so it has no tickets to bring in line.`);
    if (this.e.mode === 'mock') throw new OpError(409, 'Towercab runs with mock agents, so it writes nothing to a tracker.');
    const { fixtures } = await readPlugin(this.e, source);
    const handles = this.handles(source);
    if (!handles) throw new OpError(409, `The plugin of '${source}' takes no changes back, so Towercab cannot close its tickets.`);
    const { store } = this.e;
    const rows: SyncRow[] = [];
    store.tx(() => {
      for (const f of fixtures) {
        if (endedOf(f, true)) continue;
        const ref = refOf(f);
        const end = endOf(store.itemsForRef(source, ref));
        if (!end) continue;
        const { item, change } = end;
        if (!handles.includes(change) || store.unsettledChanges(source).some((c) => c.ref === ref && c.part === 'end')) continue;
        const reason = store.trail(item.id).at(-1)?.reason || `it was ${item.status}`;
        rows.push({ ref, item: `WI-${item.id}`, title: item.title, change, reason });
        if (!refs?.includes(ref)) continue;
        if (!store.ticket(source, ref)) store.putTicket({ source, ref, ticket: f, closed: null, differs: [], told: null, kept_order: null });
        this.put(item, ref, change, reasonOf(change, reason));
      }
    });
    if (!refs) return rows;
    this.wake();
    this.e.changed();
    return rows.filter((r) => refs.includes(r.ref));
  }

  // ------------------------------------------------------------ what the page says (UI-53)

  view(item: Item): TicketView | null {
    const { store } = this.e;
    const ref = item.source_ref;
    if (ref === null || this.e.latest?.wf.sources[item.source]?.kind !== 'plugin') return null;
    const t = store.ticket(item.source, ref);
    // the line belongs to the newest item of the ticket
    if (!t || (store.openItemForRef(item.source, ref) ?? store.itemForRef(item.source, ref))?.id !== item.id) return null;
    const handles = this.handles(item.source);
    const on_cancel = t.closed ? 'closed_already' : handles?.includes('closed') ? 'closes' : 'stays_open';
    const say = (state: TicketView['state'], text: string | null, more: Partial<TicketView> = {}): TicketView => ({ on_cancel, state, text, reason: null, link: null, retry: false, ...more });
    if (!handles) return say(null, null);
    const all = store.ticketChanges(item.source, ref);
    const is = (s: TicketChange['state']) => all.find((c) => c.state === s);
    const link = (url: string | null) => (url ? { url, label: linkLabel(url) } : null);
    const refused = is('refused');
    if (refused) return say('refused', 'The ticket was not updated', { reason: refused.why, link: link(refused.link), retry: true });
    const conflict = is('conflict');
    const parts = [...new Set([...t.differs, ...(conflict ? [conflict.part] : [])])];
    if (parts.length) return say('differs', differText(parts, t.closed, item, endOf(store.itemsForRef(item.source, ref))), { reason: conflict?.why ?? null, retry: !!conflict });
    const failing = all.find((c) => c.state === 'waiting' && c.why);
    if (failing) return say('failing', 'The ticket is not updated yet', { reason: failing.why, retry: true });
    const way = is('on_its_way') ?? is('waiting');
    if (way) return say('on_its_way', 'The ticket update is on its way', { link: link(way.link) });
    const final = FINAL.includes(item.status);
    if (final && !t.closed && !all.some((c) => c.part === 'end' && c.state === 'done')) return say('open', 'The ticket is still open');
    // the card about it says the same and more
    if (!final && t.closed) return say('up_to_date', store.openDecisions(item.id).some((d) => d.kind === 'ticket') ? null : 'The ticket is closed');
    return say('up_to_date', 'The ticket is up to date');
  }
}

/** What a ticket has that is kept elsewhere than in the item's fields. */
const NOT_FIELDS = new Set(['ref', 'key', 'title', 'labels', 'repo', 'base_branch', 'closed', 'not_ready', 'offer']);

/** The ids in a ticket's `after`; null when they cannot be read. */
function orderOf(f: Fixture): string[] | null {
  try {
    return [...new Set(afterTickets(f.after))];
  } catch {
    return null;
  }
}

/** Why an item ended, for its ticket: a stage's own outcome says nothing outside Towercab. */
export function reasonOf(what: Change, reason: string): string {
  const said = reason.replace(/^goto (done|dropped): /, '');
  return what === 'finished' && /^[^:]+: (pass|approve|done)$/.test(said) ? 'It reached the end of its flow.' : said;
}

function linkLabel(url: string): string {
  const n = /\/(?:pull|merge_requests)\/(\d+)/.exec(url);
  return n ? `${url.includes('/pull/') ? 'Pull request #' : 'Merge request !'}${n[1]}` : new URL(url).host;
}

function differText(parts: string[], closed: Ended | null, item: Item, end: End | null): string {
  if (parts.includes('end')) {
    if (closed === 'dropped' && end && end.item.id !== item.id) return `The ticket was closed as dropped, but WI-${end.item.id} finished`;
    if (closed) return closed === 'unknown' ? 'The ticket was closed by someone else' : `The ticket was closed as ${closed}, unlike this item`;
    if (FINAL.includes(item.status)) return 'The ticket is open, unlike this item';
  }
  const words = parts.map((p) => ({ end: 'state', work: 'state' })[p] ?? p);
  return `The ticket and this item differ in ${joinAnd([...new Set(words)])}`;
}

/** WF-39: the plugin's answer: a word, or `{state, link, reason, ticket}`. */
function readAnswer(source: string, raw: unknown): Answer {
  const a = (typeof raw === 'string' ? { state: raw } : (raw ?? {})) as Record<string, unknown>;
  const state = a.state as Answer['state'];
  if (!['done', 'on_its_way', 'conflict', 'refused'].includes(state)) throw new Error(`The plugin of '${source}' answered an update with '${String(a.state)}'. It must answer done, on_its_way, conflict or refused.`);
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const ticket = a.ticket && typeof a.ticket === 'object' ? (a.ticket as Fixture) : null;
  return { state, link: text(a.link), ticket, reason: text(a.reason) ?? (state === 'refused' ? 'The plugin gave no reason.' : null) };
}
