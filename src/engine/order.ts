// The order of items (ENG-32..ENG-34, WF-34): what an item runs after, and what of it is still to come.

import { FINAL, type Item, type RunAfter, type Store } from '../store.ts';

export interface AfterView {
  /** `WI-12`, or the ticket's id while it has no item */
  id: string;
  item: number | null;
  title: string | null;
  status: string | null;
  finished: boolean;
  /** starts with `id`: "WI-12: Sign in with GitHub", "WI-12, which was cancelled" */
  label: string;
}

/** Made with an order that is not through yet, and not cancelled. */
export function isWaiting(item: Item): boolean {
  return item.waits === 1 && item.status === 'active';
}

const listedKey = (source: string) => `listed:${source}`;

/** WF-34: the ticket ids a source gave the last time it was read; kept, so a restart knows them. */
export function setListed(store: Store, source: string, refs: string[]): void {
  const v = JSON.stringify(refs);
  if (store.meta(listedKey(source)) !== v) store.setMeta(listedKey(source), v);
}
function isListed(store: Store, source: string, ref: string): boolean {
  return (JSON.parse(store.meta(listedKey(source)) ?? '[]') as string[]).includes(ref);
}

const targetOf = (store: Store, source: string, a: RunAfter): Item | undefined => ('item' in a ? store.item(a.item) : store.itemForRef(source, a.ref));

/** Everything the item runs after, as it stands now. */
export function afterOf(store: Store, item: Pick<Item, 'source' | 'run_after'>): AfterView[] {
  return item.run_after.map((a) => {
    const it = targetOf(store, item.source, a);
    if (!it) {
      const id = 'item' in a ? `WI-${a.item}` : a.ref;
      const finished = 'ref' in a && !isListed(store, item.source, a.ref);
      return { id, item: null, title: null, status: null, finished, label: finished ? id : `${id}, which is not in Towercab yet` };
    }
    const id = `WI-${it.id}`;
    // only the end of its flow counts: a cancelled or dropped item never got there
    const ended = FINAL.includes(it.status) && it.status !== 'done';
    return { id, item: it.id, title: it.title, status: it.status, finished: it.status === 'done', label: ended ? `${id}, which was ${it.status}` : `${id}: ${short(it.title)}` };
  });
}

/** What the item still waits for; first what will not finish by itself. */
export function pendingOf(store: Store, item: Pick<Item, 'source' | 'run_after'>): AfterView[] {
  const stuck = (v: AfterView) => Number(v.status === 'cancelled' || v.status === 'dropped');
  return afterOf(store, item)
    .filter((v) => !v.finished)
    .sort((a, b) => stuck(b) - stuck(a));
}

/** ENG-33: "waits for WI-12: Sign in with GitHub". */
export function waitReason(pending: AfterView[]): string {
  return pending.length ? `waits for ${pending.map((p) => p.label).join('; ')}` : 'starting';
}

/** UI-31: the items that wait for this one. */
export function waitedBy(store: Store, id: number): { id: string; title: string }[] {
  return store
    .waitingItems()
    .filter((w) => w.run_after.some((a) => targetOf(store, w.source, a)?.id === id))
    .map((w) => ({ id: `WI-${w.id}`, title: w.title }));
}

/** The items a person named (`WI-12` or `12`). For an item that waits already, a ticket it runs after
 * or its source lists may be named too, by the ticket's id. */
export function parseAfter(store: Store, names: unknown, of?: Item): RunAfter[] {
  if (!Array.isArray(names)) throw new Error('what an item runs after is a list of items, like WI-3');
  const out: RunAfter[] = [];
  for (const raw of names) {
    const s = String(raw).trim();
    const known = of?.run_after.find((a) => 'ref' in a && a.ref === s);
    const n = /^(?:WI-)?(\d+)$/i.exec(s);
    let a: RunAfter;
    if (known) a = known;
    else if (n && store.item(Number(n[1]))) a = { item: Number(n[1]) };
    else if (of && isListed(store, of.source, s)) a = { ref: s };
    else throw new Error(n ? `there is no item WI-${n[1]}` : `'${s}' is not an item like WI-3`);
    if (!out.some((o) => JSON.stringify(o) === JSON.stringify(a))) out.push(a);
  }
  return out;
}

/** ENG-34: the sentence that refuses this order because it goes in a circle, or null. `item` is the
 * item the order is for; one not made yet has id 0. */
export function circle(store: Store, item: Pick<Item, 'id' | 'source' | 'source_ref'>, order: RunAfter[]): string | null {
  const self = item.id ? `WI-${item.id}` : (item.source_ref ?? 'the new item');
  const seen = new Set<number>();
  /** the names from here back to the item, or null */
  const walk = (source: string, list: RunAfter[]): string[] | null => {
    for (const a of list) {
      if ('ref' in a && source === item.source && a.ref === item.source_ref) return [self];
      const it = targetOf(store, source, a);
      if (!it) continue;
      if (it.id === item.id) return [self];
      // one that has started waits for nothing any more
      if (!it.waits || seen.has(it.id)) continue;
      seen.add(it.id);
      const rest = walk(it.source, it.run_after);
      if (rest) return [`WI-${it.id}`, ...rest];
    }
    return null;
  };
  const path = walk(item.source, order);
  if (!path) return null;
  if (path.length === 1) return `${self} cannot run after itself`;
  return `this order goes in a circle: ${self} would run after ${path.join(', which runs after ')}`;
}

function short(s: string): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > 80 ? `${one.slice(0, 79).trimEnd()}…` : one;
}
