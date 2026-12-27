// MET-68: why work was sent back, with alike reasons counted together. Simple rules on the text, no
// agent: the names of failed checks, a conflict, or most words in common within the same step.

import type { Run } from './facts.ts';

export interface Reason {
  /** `flow\0step\0…`, stable while the first reason of its kind is there */
  key: string;
  flow: string;
  step: string;
  /** the newest reason in its own words, or what the check rule recognised */
  text: string;
  /** every run it stands for, oldest first, each with its own words */
  runs: Run[];
}

/** words that say nothing about the reason itself */
const EMPTY = new Set('a an and are as at be been but by for from has have in is it its not no of on or so that the their there these they this to was were when which with'.split(' '));
const ALIKE = 0.6;

function words(text: string): Set<string> {
  const plain = text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    // commits, numbers and line numbers differ each time
    .replace(/\b[0-9a-f]{7,40}\b/g, ' ')
    .replace(/[^\p{L}_./-]+/gu, ' ');
  return new Set(plain.split(' ').map((w) => w.replace(/^[./-]+|[./-]+$/g, '')).filter((w) => w.length > 1 && !EMPTY.has(w)));
}

/** the share of words two reasons have in common */
export function alike(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return a.size === b.size ? 1 : 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both);
}

/** MET-68: a reason in one line, without the marks of Markdown. */
export const oneLine = (text: string): string =>
  text
    .replace(/^\s*(?:#{1,6}|[-*+]|>)\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();

export function reasons(runs: Run[]): Reason[] {
  const out: (Reason & { words: Set<string> | null })[] = [];
  const by = new Map<string, (typeof out)[number][]>();
  for (const r of runs.filter((x) => x.result === 'back').sort((a, b) => (a.end as number) - (b.end as number))) {
    const place = `${r.item.flow}\0${r.step}`;
    const said = oneLine(r.why ?? '');
    const rule = r.failed.length ? `Failed: ${[...r.failed].sort().join(', ')}` : /\b(merge )?conflicts?\b/i.test(said) && said.length < 300 ? 'Conflict with the main branch' : null;
    const w = rule ? null : words(said);
    const list = by.get(place) ?? [];
    let hit = list.find((g) => (rule ? g.text === rule && !g.words : !!w && !!g.words && alike(w, g.words) >= ALIKE));
    if (!hit) {
      hit = { key: `${place}\0${rule ?? said.slice(0, 80)}`, flow: r.item.flow, step: r.step, text: '', runs: [], words: w };
      list.push(hit);
      by.set(place, list);
      out.push(hit);
    }
    hit.text = rule ?? (said || 'No reason given');
    hit.runs.push(r);
  }
  return out.map(({ words: _, ...g }) => g);
}
