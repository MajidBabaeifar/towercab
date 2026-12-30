// Facts from outside (ENG-42): incidents and findings that the flow's plugins know of, asked for at
// intervals like a ticket source (ENG-21). A plugin that fails leaves the facts it brought before.

import { resolve } from 'node:path';
import type { FactsDef } from '../config/types.ts';
import type { OutsideFact } from '../store.ts';
import type { Engine } from './engine.ts';
import { scrub } from './scrub.ts';
import { importPlugin } from './sources.ts';

export const FACT_KINDS = ['incident', 'finding'];

export interface Freshness {
  /** when it last answered; null when it never did */
  at: number | null;
  /** why the last try failed, or what was left out of its answer */
  error: string | null;
}

/** Reads one entry a plugin gave; a text says what is wrong with it. */
export function readFact(source: string, raw: unknown): OutsideFact | string {
  if (!raw || typeof raw !== 'object') return 'a fact must have a ref, a kind and a time';
  const f = raw as Record<string, unknown>;
  const text = (k: string) => (typeof f[k] === 'string' || typeof f[k] === 'number' ? String(f[k]).trim() || null : null);
  const time = (k: string): number | null => {
    const v = f[k];
    if (v === undefined || v === null || v === '') return null;
    return v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(String(v));
  };
  const ref = text('ref');
  if (!ref) return 'a fact has no ref (a name that stays the same each time)';
  const kind = text('kind');
  if (!kind || !FACT_KINDS.includes(kind)) return `${ref} has the kind '${kind ?? ''}'; it must be ${FACT_KINDS.join(' or ')}`;
  const ts = time('at');
  if (ts === null || Number.isNaN(ts)) return `${ref} has no time it happened (at)`;
  const resolved = time('resolved_at');
  return {
    source,
    ref,
    kind,
    ts,
    repo: text('repo'),
    task: text('task'),
    fixed_by: text('fixed_by'),
    title: text('title'),
    url: text('url'),
    type: text('type'),
    found_by: text('found_by'),
    resolved_at: Number.isNaN(resolved) ? null : resolved,
  };
}

export class FactsPoller {
  private e: Engine;
  private timer?: NodeJS.Timeout;
  private next = new Map<string, number>();
  private running = new Map<string, Promise<void>>();

  constructor(e: Engine) {
    this.e = e;
  }

  start() {
    this.tick();
    this.timer = setInterval(() => this.tick(), Math.max(10, Math.round(1000 / this.e.clock.scale)));
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    // a plugin that hangs does not keep Towercab from stopping
    await Promise.race([Promise.allSettled([...this.running.values()]), new Promise((r) => setTimeout(r, 2000).unref())]);
  }

  private defs(): FactsDef[] {
    return this.e.latest ? Object.values(this.e.global().facts ?? {}) : [];
  }

  tick() {
    if (this.e.stopping) return;
    const now = this.e.now();
    for (const d of this.defs()) {
      if (this.running.has(d.id) || now < (this.next.get(d.id) ?? 0)) continue;
      const p = this.take(d).finally(() => {
        this.running.delete(d.id);
        this.next.set(d.id, this.e.now() + this.e.clock.ms(d.every));
      });
      this.running.set(d.id, p);
    }
  }

  private async take(d: FactsDef): Promise<void> {
    const before = this.fresh(d.id);
    try {
      const mod = await importPlugin(resolve(this.e.home, d.module));
      if (typeof mod.facts !== 'function') throw new Error(`${d.module} does not export facts(options, ctx)`);
      const list = await mod.facts(d.options ?? {}, { home: this.e.home, mode: this.e.mode });
      if (!Array.isArray(list)) throw new Error(`facts() of ${d.module} did not give a list`);
      // the store closes after a shutdown
      if (this.e.stopping) return;
      const read = list.map((x) => readFact(d.id, x));
      const bad = read.filter((x): x is string => typeof x === 'string');
      this.e.store.tx(() => {
        for (const f of read) if (typeof f !== 'string') this.e.store.putOutsideFact(f);
        this.note(d.id, { at: this.e.now(), error: bad.length ? `${bad.length} left out: ${bad[0]}` : null });
      });
    } catch (err) {
      if (this.e.stopping) return;
      const why = scrub((err as Error).message, d.options, this.e.global().security.env_deny);
      if (why !== before.error) console.error(`tcb: the facts '${d.id}' could not be read: ${why}`);
      this.note(d.id, { at: before.at, error: why });
    }
  }

  private note(id: string, f: Freshness) {
    this.e.store.setMeta(`facts:${id}`, JSON.stringify(f));
  }

  private fresh(id: string): Freshness {
    const s = this.e.store.meta(`facts:${id}`);
    return s ? (JSON.parse(s) as Freshness) : { at: null, error: null };
  }

  /** MET-77: when each plugin last answered. */
  view(): ({ name: string } & Freshness)[] {
    return this.defs().map((d) => ({ name: d.title ?? d.id, ...this.fresh(d.id) }));
  }
}
