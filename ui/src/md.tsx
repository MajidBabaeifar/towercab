// A small, safe renderer for the text agents write: paragraphs, lists, bold, code and links.
// It builds elements, never HTML strings, so nothing an agent writes can run in the page.

import type { ComponentChildren } from 'preact';
import { type Block as FileBlock, fileBlocks, type Inline } from './markdown.ts';

function inline(text: string): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))|(https?:\/\/[^\s<>)\]]+)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push(text.slice(last, i));
    const t = m[0];
    if (m[1]) out.push(<code>{t.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong>{t.slice(2, -2)}</strong>);
    else if (m[3]) {
      const mm = /^\[([^\]]+)\]\((.+)\)$/.exec(t) as RegExpExecArray;
      out.push(
        <a href={mm[2]} target="_blank" rel="noreferrer">
          {mm[1]}
        </a>,
      );
    } else {
      const url = t.replace(/[.,;:!?]+$/, '');
      out.push(
        <a href={url} target="_blank" rel="noreferrer">
          {url.replace(/^https?:\/\//, '').replace(/\/$/, '')}
        </a>,
      );
      if (url.length < t.length) out.push(t.slice(url.length));
    }
    last = i + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block = { t: 'p'; text: string } | { t: 'h'; text: string } | { t: 'code'; text: string } | { t: 'ul'; items: string[] } | { t: 'ol'; items: string[] };

function blocks(src: string): Block[] {
  const out: Block[] = [];
  const lines = src.replace(/\r/g, '').split('\n');
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) {
      i++;
      continue;
    }
    if (l.trim().startsWith('```')) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) buf.push(lines[i++]);
      i++;
      out.push({ t: 'code', text: buf.join('\n') });
      continue;
    }
    const h = /^#{1,6}\s+(.*)$/.exec(l);
    if (h) {
      out.push({ t: 'h', text: h[1] });
      i++;
      continue;
    }
    const li = (s: string) => /^\s*(?:[-*•]|\(?[0-9a-z]{1,2}[.)])\s+/.exec(s);
    const first = li(l);
    if (first) {
      const ordered = !/^\s*[-*•]/.test(l);
      const items: string[] = [];
      while (i < lines.length && lines[i].trim()) {
        const m = li(lines[i]);
        if (m && /^\s*[-*•]/.test(lines[i]) === !ordered) items.push(lines[i].slice(m[0].length));
        else if (items.length && /^\s{2,}/.test(lines[i])) items[items.length - 1] += ` ${lines[i].trim()}`;
        else break;
        i++;
      }
      out.push({ t: ordered ? 'ol' : 'ul', items });
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && !li(lines[i]) && !lines[i].trim().startsWith('```')) buf.push(lines[i++].trim());
    out.push({ t: 'p', text: buf.join(' ') });
  }
  return out;
}

const inlines = (xs: Inline[]): ComponentChildren[] =>
  xs.map((x) => {
    if (typeof x === 'string') return x;
    if (x.t === 'br') return <br />;
    if (x.t === 'code') return <code>{x.text}</code>;
    if (x.t === 'b') return <strong>{inlines(x.of)}</strong>;
    if (x.t === 'i') return <em>{inlines(x.of)}</em>;
    if (x.t === 's') return <s>{inlines(x.of)}</s>;
    return (
      <a href={x.href} target="_blank" rel="noreferrer">
        {inlines(x.of)}
      </a>
    );
  });

function FileBlocks({ of }: { of: FileBlock[] }) {
  return (
    <>
      {of.map((b) => {
        if (b.t === 'p') return <p>{inlines(b.of)}</p>;
        if (b.t === 'h') return <p class="md-h">{inlines(b.of)}</p>;
        if (b.t === 'code') return <pre>{b.text}</pre>;
        if (b.t === 'hr') return <hr />;
        if (b.t === 'quote')
          return (
            <blockquote>
              <FileBlocks of={b.of} />
            </blockquote>
          );
        if (b.t === 'list') {
          const items = b.items.map((x) => (
            <li>
              <FileBlocks of={x} />
            </li>
          ));
          return b.start === null ? <ul>{items}</ul> : <ol start={b.start}>{items}</ol>;
        }
        const [head, ...rows] = b.rows;
        const side = (i: number) => (b.align[i] ? { 'text-align': b.align[i] as string } : undefined);
        return (
          <div class="md-table" tabIndex={0} role="group" aria-label="Table">
            <table>
              <thead>
                <tr>
                  {head.map((c, i) => (
                    <th style={side(i)}>{inlines(c)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr>
                    {r.map((c, i) => (
                      <td style={side(i)}>{inlines(c)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </>
  );
}

/** `file`: a whole Markdown file (UI-54), with tables, quotes and nested lists; else what an agent said. */
export function Md({ text, class: cls, file }: { text: string; class?: string; file?: boolean }) {
  if (file)
    return (
      <div class={`md md-file ${cls ?? ''}`}>
        <FileBlocks of={fileBlocks(text)} />
      </div>
    );
  return (
    <div class={`md ${cls ?? ''}`}>
      {blocks(text).map((b) =>
        b.t === 'p' ? (
          <p>{inline(b.text)}</p>
        ) : b.t === 'h' ? (
          <p class="md-h">{inline(b.text)}</p>
        ) : b.t === 'code' ? (
          <pre>{b.text}</pre>
        ) : b.t === 'ol' ? (
          <ol>
            {b.items.map((x) => (
              <li>{inline(x)}</li>
            ))}
          </ol>
        ) : (
          <ul>
            {b.items.map((x) => (
              <li>{inline(x)}</li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}

/** The options an agent listed under a question ("1. ...", "(a) ..."), offered as quick replies. */
export function optionsIn(text: string | null): { key: string; label: string }[] {
  if (!text) return [];
  const out: { key: string; label: string }[] = [];
  for (const l of text.split('\n')) {
    const m = /^\s*\(?([0-9a-z]{1,2})[.)]\s+(?:\*\*)?(.{2,90}?)(?:\*\*)?(?::|\s[-–—]\s|$)/.exec(l);
    if (m) out.push({ key: m[1], label: m[2].replace(/\*\*/g, '').trim() });
  }
  // only a short, single run of options is worth buttons
  return out.length >= 2 && out.length <= 5 ? out : [];
}
