// The order of items (ENG-32..ENG-34, ENG-43, ENG-44, WF-34, WF-38, WF-41): what an item runs after, and what of it is still to come.

import { type Ended, FINAL, type Item, type OwnTicket, type RunAfter, type Store } from '../store.ts';

export interface AfterView {
  /** `WI-12`, or `<source>:<ref>` for a ticket without an item */
  id: string;
  item: number | null;
  title: string | null;
  status: string | null;
  finished: boolean;
  /** "WI-12: Sign in with GitHub", "WI-12, which was cancelled", "'Sign in', which is not merged yet" */
  label: string;
  /** WF-38: the page about a ticket without an item */
  url?: string;
  /** ENG-44: what is still to come of the ticket this item wrote; `label` is then `<id>, which wrote <its label>` */
  wrote?: AfterView;
}

/** Made with an order that is not through yet, and not cancelled. */
export function isWaiting(item: Item): boolean {
  return item.waits === 1 && item.status === 'active';
}

/** WF-34, WF-38: a ticket as its source gave it the last time it was read. */
export interface Ticket {
  ref: string;
  key?: string;
  title?: string;
  /** a web page about it, such as its pull request */
  url?: string;
  /** WF-38: the source's own words for why it cannot be an item yet: "not merged yet" */
  not_ready?: string;
  /** WF-41: how it ended, when it is closed */
  closed?: Ended;
  /** why it was kept out when it was read */
  refused?: string;
  /** UI-51: false keeps it out of the list to pick from */
  offer?: false;
  /** it had an item when it was read */
  had?: true;
}

const PREFIX = 'listed:';
const parsed = new WeakMap<Store, Map<string, { raw: string; list: Ticket[]; byRef: Map<string, Ticket> }>>();

/** What a source listed; an earlier version kept only the ids. */
function listing(store: Store, source: string): { list: Ticket[]; byRef: Map<string, Ticket> } {
  const raw = store.meta(PREFIX + source) ?? '[]';
  let known = parsed.get(store);
  if (!known) parsed.set(store, (known = new Map()));
  const had = known.get(source);
  if (had?.raw === raw) return had;
  const list = (JSON.parse(raw) as (string | Ticket)[]).map((t) => (typeof t === 'string' ? { ref: t } : t));
  const now = { raw, list, byRef: new Map(list.map((t) => [t.ref, t])) };
  known.set(source, now);
  return now;
}

/** WF-34: the tickets a source gave the last time it was read; kept, so a restart knows them. True when they changed. */
export function setListed(store: Store, source: string, tickets: Ticket[]): boolean {
  const v = JSON.stringify(tickets);
  if (store.meta(PREFIX + source) === v) return false;
  store.setMeta(PREFIX + source, v);
  // ENG-44: a ticket an item wrote is known by its `ref` from the first time its source lists it
  for (const it of store.itemsWithTicket()) {
    const t = it.ticket && it.ticket.source === source ? recognise(store, it.ticket) : null;
    if (t && t !== it.ticket) store.patchItem(it.id, { ticket: t }, it.updated_at);
  }
  return true;
}

/** The ticket as its source gave it when it was last read. */
export const listedTicket = (store: Store, source: string, ref: string): Ticket | undefined => listing(store, source).byRef.get(ref);

const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

/** ENG-44: the ticket an item wrote, with the `ref` its source gives it once it is listed. */
export function recognise(store: Store, t: OwnTicket): OwnTicket {
  if (t.seen) return t;
  const { list } = listing(store, t.source);
  const byRef = list.filter((x) => same(x.ref, t.ref));
  const hits = byRef.length ? byRef : openFirst(list.filter((x) => same(x.key, t.ref)), (x) => x);
  return hits.length === 1 ? { source: t.source, ref: hits[0].ref, seen: true } : t;
}

/** A key can come back on a new ticket: one that is closed is meant only when no open one has it. */
function openFirst<T>(hits: T[], ticket: (x: T) => Ticket): T[] {
  const open = hits.filter((x) => !ticket(x).closed);
  return open.length ? open : hits;
}

const sourceOf = (own: string, a: { source?: string }) => a.source ?? own;
const targetOf = (store: Store, own: string, a: RunAfter): Item | undefined => ('item' in a ? store.item(a.item) : store.itemForRef(sourceOf(own, a), a.ref));

/** Everything the item runs after, as it stands now. */
export function afterOf(store: Store, item: Pick<Item, 'source' | 'run_after'>): AfterView[] {
  return item.run_after.map((a) => viewOf(store, item.source, a, new Set()));
}

function viewOf(store: Store, own: string, a: RunAfter, seen: Set<number>): AfterView {
  const it = targetOf(store, own, a);
  if (!it) return 'item' in a ? { ...NOTHING, id: `WI-${a.item}`, label: `WI-${a.item}, which is not in Towercab yet` } : ticketView(store, sourceOf(own, a), a.ref);
  const id = `WI-${it.id}`;
  // ENG-44: it is through only when the ticket it wrote is through too
  if (it.status === 'done' && it.ticket && !seen.has(it.id)) {
    seen.add(it.id);
    const t = it.ticket;
    const has = t.seen || !!store.itemForRef(t.source, t.ref);
    const own = { id, item: it.id, title: it.title, status: it.status, finished: false };
    if (!has) return { ...own, label: `${id}, which wrote a ticket that ${t.source} does not list yet` };
    const next = viewOf(store, t.source, t, seen);
    if (!next.finished) return { ...own, label: `${id}, which wrote ${next.label}`, wrote: next };
  }
  // only the end of its flow counts: a cancelled or dropped item never got there
  const ended = FINAL.includes(it.status) && it.status !== 'done';
  return { id, item: it.id, title: it.title, status: it.status, finished: it.status === 'done', label: ended ? `${id}, which was ${it.status}` : `${id}: ${short(it.title)}` };
}

const NOTHING = { item: null, title: null, status: null, finished: false };

/** A ticket without an item. One that its source no longer lists is finished, unless it was closed in another way (WF-41). */
function ticketView(store: Store, source: string, ref: string): AfterView {
  const listed = listedTicket(store, source, ref);
  const last = listed ? undefined : store.ticket(source, ref);
  const closed = listed ? listed.closed : last?.closed;
  const t = listed ?? { ref, title: typeof last?.ticket.title === 'string' ? last.ticket.title : undefined };
  if (closed && closed !== 'finished')
    return { ...NOTHING, id: `${source}:${ref}`, title: t.title ?? null, status: closed, label: `${nameOf(t)}, which was ${closed === 'dropped' ? 'dropped' : 'closed without saying whether it was finished'}`, ...(t.url ? { url: t.url } : {}) };
  if (!listed || closed) return { ...NOTHING, id: `${source}:${ref}`, finished: true, label: ref };
  const why = t.not_ready ? `which is ${t.not_ready}` : `which is not in Towercab yet${t.refused ? `: ${t.refused}` : ''}`;
  return { ...NOTHING, id: `${source}:${ref}`, title: t.title ?? null, label: `${nameOf(t)}, ${why}`, ...(t.url ? { url: t.url } : {}) };
}

const nameOf = (t: Ticket) => (t.title ? `'${short(t.title)}'` : t.ref);

/** UI-51: the tickets of these sources that have no item yet and can be waited for. */
export function openTickets(store: Store, sources: string[]): { id: string; key: string | null; title: string; why: string }[] {
  return sources.flatMap((source) =>
    listing(store, source)
      .list.filter((t) => !t.had && !t.closed && t.offer !== false && !store.itemForRef(source, t.ref))
      .map((t) => ({ id: `${source}:${t.ref}`, key: t.key ?? null, title: t.title ?? t.ref, why: t.not_ready ?? t.refused ?? 'not in Towercab yet' })),
  );
}

/** What the item still waits for; first what will not finish by itself. */
export function pendingOf(store: Store, item: Pick<Item, 'source' | 'run_after'>): AfterView[] {
  const stuck = (v: AfterView): number => (v.wrote ? stuck(v.wrote) : Number(['cancelled', 'dropped', 'unknown'].includes(v.status ?? '')));
  return afterOf(store, item)
    .filter((v) => !v.finished)
    .sort((a, b) => stuck(b) - stuck(a));
}

/** ENG-33: "waits for WI-12: Sign in with GitHub". */
export function waitReason(pending: AfterView[]): string {
  return pending.length ? `waits for ${pending.map((p) => p.label).join('; ')}` : 'starting';
}

/** The item an entry names, and the ones that came out of it (ENG-44). */
function touched(store: Store, own: string, a: RunAfter, ids: number[] = []): number[] {
  const it = targetOf(store, own, a);
  if (!it || ids.includes(it.id)) return ids;
  ids.push(it.id);
  return it.ticket ? touched(store, it.ticket.source, it.ticket, ids) : ids;
}

/** UI-31: the items that wait for this one. */
export function waitedBy(store: Store, id: number): { id: string; title: string }[] {
  return store
    .waitingItems()
    .filter((w) => w.run_after.some((a) => touched(store, w.source, a).includes(id)))
    .map((w) => ({ id: `WI-${w.id}`, title: w.title }));
}

/** ENG-43: the ticket of one of these sources that a person named: `<source>:<id>`, or its id (`ref` or
 * `key`) alone, where the item's own source goes first. Null when there is none. */
function findTicket(store: Store, sources: string[], own: string, s: string): { source: string; t: Ticket } | null {
  const all = sources.flatMap((source) => listing(store, source).list.map((t) => ({ source, t })));
  const mine = all.filter((x) => x.source === own);
  const hits = [
    all.filter((x) => same(`${x.source}:${x.t.ref}`, s)),
    mine.filter((x) => same(x.t.ref, s)),
    mine.filter((x) => same(x.t.key, s)),
    all.filter((x) => same(x.t.ref, s)),
    all.filter((x) => same(x.t.key, s)),
  ]
    .map((x) => openFirst(x, (y) => y.t))
    .find((x) => x.length);
  if (!hits) return null;
  if (hits.length > 1) throw new Error(`'${s}' fits more than one ticket: ${hits.map((x) => `${nameOf(x.t)} (${x.source}:${x.t.ref})`).join(', ')}. Use the id in brackets`);
  return hits[0];
}

/** What a person named: items (`WI-12` or `12`), and tickets of these sources that have no item yet, by
 * their id (ENG-43). A ticket the item runs after already may be named too. */
export function parseAfter(store: Store, names: unknown, sources: string[], of: Pick<Item, 'source' | 'run_after'>): RunAfter[] {
  if (!Array.isArray(names)) throw new Error('what an item runs after is a list of items, like WI-3');
  const out: RunAfter[] = [];
  for (const raw of names) {
    const s = String(raw).trim();
    const known = of.run_after.find((a) => 'ref' in a && [a.source ? '' : a.ref, `${sourceOf(of.source, a)}:${a.ref}`].includes(s));
    const n = /^(?:WI-)?(\d+)$/i.exec(s);
    let a: RunAfter;
    if (known) a = known;
    else if (n && store.item(Number(n[1]))) a = { item: Number(n[1]) };
    else {
      const hit = findTicket(store, sources, of.source, s);
      if (!hit) throw new Error(n ? `there is no item WI-${n[1]}` : `'${s}' is not an item like WI-3, nor the id of a ticket that Towercab knows`);
      const it = store.itemForRef(hit.source, hit.t.ref);
      a = it ? { item: it.id } : { ref: hit.t.ref, ...(hit.source === of.source ? {} : { source: hit.source }) };
    }
    if (!out.some((o) => JSON.stringify(o) === JSON.stringify(a))) out.push(a);
  }
  return out;
}

/** ENG-34: the sentence that refuses this order because it goes in a circle, or null. `item` is the
 * item the order is for; one not made yet has id 0. */
export function circle(store: Store, item: Pick<Item, 'id' | 'key' | 'source' | 'source_ref'>, order: RunAfter[]): string | null {
  const self = item.id ? `WI-${item.id}` : (item.key ?? item.source_ref ?? 'the new item');
  const seen = new Set<number>();
  /** the way from here back to the item, in words, or null */
  const walk = (own: string, list: RunAfter[]): string | null => {
    for (const a of list) {
      if ('ref' in a && sourceOf(own, a) === item.source && a.ref === item.source_ref) return self;
      const it = targetOf(store, own, a);
      if (!it) continue;
      if (it.id === item.id) return self;
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      // one that has started waits for nothing any more, but the ticket it wrote may (ENG-44)
      const rest = it.waits ? walk(it.source, it.run_after) : null;
      if (rest) return `WI-${it.id}, which runs after ${rest}`;
      const wrote = it.ticket ? walk(it.ticket.source, [it.ticket]) : null;
      if (wrote) return `WI-${it.id}, which wrote ${wrote}`;
    }
    return null;
  };
  const path = walk(item.source, order);
  if (!path) return null;
  if (path === self) return `${self} cannot run after itself`;
  return `this order goes in a circle: ${self} would run after ${path}`;
}

function short(s: string): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > 80 ? `${one.slice(0, 79).trimEnd()}…` : one;
}
