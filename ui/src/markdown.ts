// Reads a Markdown file (UI-54) into plain data that md.tsx turns into elements. An agent wrote the file:
// nothing here makes HTML, a picture is only named, and nesting has an end. No browser here, so tests can
// read it. What agents say in messages is read by md.tsx itself, which also takes "(a)" for a list.

export type Inline = string | { t: 'br' } | { t: 'code'; text: string } | { t: 'b'; of: Inline[] } | { t: 'i'; of: Inline[] } | { t: 's'; of: Inline[] } | { t: 'a'; href: string; of: Inline[] };
export type Block =
  | { t: 'p'; of: Inline[] }
  | { t: 'h'; of: Inline[] }
  | { t: 'code'; text: string }
  | { t: 'hr' }
  | { t: 'quote'; of: Block[] }
  | { t: 'list'; start: number | null; items: Block[][] }
  | { t: 'table'; rows: Inline[][][]; align: ('left' | 'center' | 'right' | null)[] };

const DEEPEST = 12;

const INLINE = new RegExp(
  [
    /\\(?<esc>[!-/:-@[-`{-~])/,
    /``(?<code2>.+?)``|`(?<code>[^`]+)`/,
    /\[!\[(?<badge>[^\]]*)\]\([^)]*\)\]\((?<badgeTo>[^)\s]+)\)/,
    /!\[(?<alt>[^\]]*)\]\((?<img>[^)\s]*)(?:\s+"[^"]*")?\)/,
    /\[(?<label>[^\]]+)\]\((?<to>(?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"]*")?\)/,
    /<(?<auto>https?:\/\/[^\s<>]+)>/,
    /(?<url>https?:\/\/[^\s<>)\]]+)/,
    /\*\*\*(?<both>[^\s*][^*]*)\*\*\*/,
    /\*\*(?=\S)(?<b>(?:[^*]|\*(?!\*))+(?:\*(?=\*\*))?)\*\*/,
    /(?<!\w)__(?=\S)(?<b2>(?:[^_]|_(?!_))+(?:_(?=__))?)__(?!\w)/,
    /\*(?<i>[^\s*](?:[^*]*[^\s*])?)\*/,
    /(?<!\w)_(?<i2>[^\s_](?:[^_]*[^\s_])?)_(?!\w)/,
    /~~(?=\S)(?<s>[^~]+)~~/,
    /(?<br>\n)/,
  ]
    .map((r) => r.source)
    .join('|'),
  'gs',
);

const isWeb = (url: string) => /^https?:\/\//i.test(url);

export function inlineOf(text: string): Inline[] {
  const out: Inline[] = [];
  const add = (x: Inline) => {
    if (typeof x === 'string' && typeof out.at(-1) === 'string') out[out.length - 1] += x;
    else if (x !== '') out.push(x);
  };
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    add(text.slice(last, m.index));
    last = m.index + m[0].length;
    const g = m.groups as Record<string, string | undefined>;
    const link = (href: string, of: Inline[]) => {
      if (isWeb(href)) return add({ t: 'a', href, of });
      // a file or a heading of the document itself: there is nothing to open, so it is named
      for (const x of of) add(x);
      if (!href.startsWith('#')) add(` (${href})`);
    };
    if (g.esc !== undefined) add(g.esc);
    else if (g.code2 !== undefined || g.code !== undefined) add({ t: 'code', text: (g.code2 ?? g.code ?? '').replace(/\n/g, ' ') });
    else if (g.badgeTo !== undefined) link(g.badgeTo, [g.badge || 'Picture']);
    else if (g.img !== undefined) link(g.img, [g.alt || 'Picture']);
    else if (g.to !== undefined) link(g.to, inlineOf(g.label ?? '').filter((x) => typeof x === 'string' || x.t !== 'a'));
    else if (g.auto !== undefined) link(g.auto, [g.auto]);
    else if (g.url !== undefined) {
      const url = g.url.replace(/[.,;:!?*_~]+$/, '');
      link(url, [url.replace(/^https?:\/\//, '').replace(/\/$/, '')]);
      add(g.url.slice(url.length));
    } else if (g.both !== undefined) add({ t: 'b', of: [{ t: 'i', of: inlineOf(g.both) }] });
    else if (g.b !== undefined || g.b2 !== undefined) add({ t: 'b', of: inlineOf(g.b ?? g.b2 ?? '') });
    else if (g.i !== undefined || g.i2 !== undefined) add({ t: 'i', of: inlineOf(g.i ?? g.i2 ?? '') });
    else if (g.s !== undefined) add({ t: 's', of: inlineOf(g.s) });
    else add({ t: 'br' });
  }
  add(text.slice(last));
  return out;
}

const indentOf = (l: string) => l.length - l.trimStart().length;
const unindent = (l: string, n: number) => l.slice(Math.min(n, indentOf(l)));
const isBlank = (l: string | undefined) => !l?.trim();
const fenceOf = (l: string) => /^\s*(`{3,}(?!.*`)|~{3,})/.exec(l)?.[1];
const isRule = (l: string) => /^([-*_])\1{2,}$/.test(l.replace(/\s/g, ''));
const isHeading = (l: string) => /^ {0,3}#{1,6}(\s|$)/.test(l);
const isQuote = (l: string) => /^ {0,3}>/.test(l);
/** `-`, `*`, `+`, `1.` or `1)`; a letter or a short word with a dot is text */
function markerOf(l: string): { indent: number; content: number; start: number | null; empty: boolean } | null {
  const m = /^(\s*)([-*+]|(\d{1,9})[.)])(\s+|$)/.exec(l);
  if (!m || isRule(l)) return null;
  const empty = m[0].length === l.length;
  // more than four spaces after the marker belong to the text
  const gap = empty || m[4].length > 4 ? 1 : m[4].length;
  return { indent: m[1].length, content: m[1].length + m[2].length + gap, start: m[3] === undefined ? null : Number(m[3]), empty };
}

function cellsOf(l: string): string[] {
  const cells = l.trim().replace(/^\|/, '').split(/(?<!\\)\|/);
  if (cells.length > 1 && !cells.at(-1)?.trim()) cells.pop();
  return cells.map((c) => c.trim().replace(/\\\|/g, '|'));
}
/** The columns' sides when a table starts at line `i`. */
function tableAt(lines: string[], i: number): ('left' | 'center' | 'right' | null)[] | null {
  const under = lines[i + 1];
  if (!lines[i].includes('|') || !under?.includes('-') || !/^[\s|:-]+$/.test(under)) return null;
  const marks = cellsOf(under);
  if (marks.length !== cellsOf(lines[i]).length || !marks.every((c) => /^:?-+:?$/.test(c))) return null;
  return marks.map((c) => (c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : c.startsWith(':') ? 'left' : null));
}

/** A line that ends the paragraph above it. A number does so only as 1, so a wrapped year stays text. */
function interrupts(lines: string[], i: number): boolean {
  const l = lines[i];
  if (fenceOf(l) || isRule(l) || isHeading(l) || isQuote(l) || tableAt(lines, i)) return true;
  const m = markerOf(l);
  return !!m && !m.empty && (m.start === null || m.start === 1);
}

function read(lines: string[], depth: number): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (isBlank(l)) {
      i++;
      continue;
    }
    const fence = fenceOf(l);
    if (fence) {
      const buf: string[] = [];
      const n = indentOf(l);
      for (i++; i < lines.length; i++) {
        const end = lines[i].trim();
        if (end.length >= fence.length && end === fence[0].repeat(end.length)) break;
        buf.push(unindent(lines[i], n));
      }
      i++;
      out.push({ t: 'code', text: buf.join('\n') });
      continue;
    }
    if (isRule(l)) {
      out.push({ t: 'hr' });
      i++;
      continue;
    }
    if (isHeading(l)) {
      out.push({ t: 'h', of: inlineOf(l.trim().replace(/^#+/, '').trim().replace(/(^|\s)#+$/, '').trim()) });
      i++;
      continue;
    }
    const align = tableAt(lines, i);
    if (align) {
      const rows = [cellsOf(l)];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cellsOf(lines[i]).slice(0, align.length));
      out.push({ t: 'table', align, rows: rows.map((r) => r.map(inlineOf)) });
      continue;
    }
    if (depth < DEEPEST && isQuote(l)) {
      const buf: string[] = [];
      // a line without the sign goes on with the paragraph in the quote
      for (; i < lines.length && (isQuote(lines[i]) || (!isBlank(lines[i]) && !isBlank(buf.at(-1)) && !interrupts(lines, i))); i++) buf.push(isQuote(lines[i]) ? lines[i].replace(/^ {0,3}> ?/, '') : lines[i]);
      out.push({ t: 'quote', of: read(buf, depth + 1) });
      continue;
    }
    const first = depth < DEEPEST ? markerOf(l) : null;
    if (first) {
      const items: string[][] = [];
      let m = first;
      while (i < lines.length) {
        const next = markerOf(lines[i]);
        const inItem = items.length > 0 && indentOf(lines[i]) >= Math.min(m.content, m.indent + 2);
        if (isBlank(lines[i])) items.at(-1)?.push('');
        else if (inItem) items.at(-1)?.push(unindent(lines[i], m.content));
        else if (next && (next.start === null) === (first.start === null)) {
          m = next;
          items.push([lines[i].slice(m.content)]);
        } else if (!next && !isBlank(lines[i - 1]) && !interrupts(lines, i)) items.at(-1)?.push(lines[i]);
        else break;
        i++;
      }
      out.push({ t: 'list', start: first.start, items: items.map((x) => read(x, depth + 1)) });
      continue;
    }
    if (indentOf(l) >= 4) {
      const buf: string[] = [];
      for (; i < lines.length && (isBlank(lines[i]) || indentOf(lines[i]) >= 4); i++) buf.push(unindent(lines[i], 4));
      out.push({ t: 'code', text: buf.join('\n').trimEnd() });
      continue;
    }
    let text = '';
    let under = false;
    for (const from = i; i < lines.length && !isBlank(lines[i]); i++) {
      if (i > from) {
        under = /^(=+|-{2,})$/.test(lines[i].trim());
        if (under || interrupts(lines, i)) break;
        // two spaces or a backslash at the end of a line keep the break
        text = / {2}$|\\$/.test(lines[i - 1]) ? `${text.replace(/\\$/, '')}\n` : `${text} `;
      }
      text += lines[i].trim();
    }
    if (under) i++;
    out.push({ t: under ? 'h' : 'p', of: inlineOf(text) });
  }
  return out;
}

export function fileBlocks(src: string): Block[] {
  const lines = src
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\r|\n/)
    .map((l) => l.replace(/^[ \t]+/, (s) => s.replace(/\t/g, '    ')));
  // front matter: settings between two --- lines at the very start
  if (lines[0].trimEnd() === '---' && /^[\w-]+\s*:/.test(lines[1] ?? '')) {
    const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) return [{ t: 'code', text: lines.slice(1, end).join('\n') }, ...read(lines.slice(end + 1), 0)];
  }
  return read(lines, 0);
}
