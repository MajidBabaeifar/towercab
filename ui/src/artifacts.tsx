// The files an item's steps made for you (UI-54). An agent wrote them, so nothing in them becomes part of
// the page: a picture is an <img>, text is text, and Markdown goes through Md, which makes no HTML.

import { useEffect, useState } from 'preact/hooks';
import { api, type Artifact, type Artifacts, type Detail } from './api.ts';
import { exactText, startOf } from './exact.ts';
import { Md } from './md.tsx';
import { Act, Empty, Modal, toast, useMore } from './parts.tsx';

/** what a text starts with, in characters and in lines */
const PART = { most: 6000, lines: 60 };

function Picture({ a, src }: { a: Artifact; src: string }) {
  const [full, setFull] = useState(false);
  const [broken, setBroken] = useState(false);
  // a drawing often has no size of its own, and would be shown with none
  const cls = /\.svg$/i.test(a.name) ? 'drawing' : undefined;
  if (broken) return <p class="muted">This picture cannot be shown. Download it to open it elsewhere.</p>;
  return (
    <>
      <button class="artifact-img" aria-label={`Open ${a.name} in full size`} onClick={() => setFull(true)}>
        <img class={cls} src={src} alt="" loading="lazy" onError={() => setBroken(true)} />
      </button>
      {full && (
        <Modal full title={a.name} onClose={() => setFull(false)}>
          <div class="full-img">
            <img class={cls} src={src} alt={a.name} />
          </div>
        </Modal>
      )}
    </>
  );
}

function Text({ text, formatted }: { text: string; formatted: boolean }) {
  const [part, setPart] = useState(PART);
  const shown = startOf(text, part.most, part.lines);
  if (!text) return <p class="muted">This file is empty.</p>;
  return (
    <>
      {formatted ? <Md file text={shown} /> : <pre class="artifact-text">{shown}</pre>}
      {shown.length < text.length && (
        <button class="link more" onClick={() => setPart({ most: part.most * 4, lines: part.lines * 4 })}>
          Show more
        </button>
      )}
    </>
  );
}

function One({ a, item }: { a: Artifact; item: string }) {
  const src = `/api/items/${item}/artifacts/${a.id}`;
  const isText = a.kind === 'text' || a.kind === 'markdown';
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!isText) return;
    fetch(src)
      .then(async (r) => {
        if (!r.ok) throw new Error('This file could not be read. Reload the page to try again.');
        setText(exactText(await r.arrayBuffer()));
      })
      .catch((e) => setErr((e as Error).message));
  }, [src]);
  const copy = async () => {
    await navigator.clipboard.writeText(text ?? '');
    toast(`Copied ${a.name}`);
  };
  return (
    <article class="artifact">
      <header class="artifact-h">
        <div class="artifact-n">
          <b>{a.name}</b>
          <span class="muted">Made by {a.step}</span>
          {a.kind === 'file' && <span class="muted">{a.size}</span>}
        </div>
        <div class="artifact-do">
          {isText && (
            <Act class="small" disabled={text === null} onAct={copy}>
              Copy
            </Act>
          )}
          <a class="btn small" href={`${src}?download=1`} download={a.name.split('/').at(-1)}>
            Download
          </a>
        </div>
      </header>
      {a.kind !== 'file' && (
        <div class="artifact-body">
          {a.kind === 'image' ? <Picture a={a} src={src} /> : err ? <p class="act-err">{err}</p> : text === null ? <p class="muted">Reading the file…</p> : <Text text={text} formatted={a.kind === 'markdown'} />}
        </div>
      )}
    </article>
  );
}

/** UI-27: one group per repository; an item with one repository has one group without a name. */
function Group({ name, item, list, left }: { name: string; item: string; list: Artifact[]; left: Artifacts['left_out'] }) {
  const { shown, more } = useMore(list, 10);
  const out = useMore(left, 10);
  return (
    <section class={name ? 'repo-changes' : ''}>
      {name && (
        <div class="repo-h">
          <h2>{name}</h2>
        </div>
      )}
      {shown.map((a) => (
        <One key={a.id} a={a} item={item} />
      ))}
      {more}
      {left.length > 0 && (
        <ul class="left-out">
          {out.shown.map((l) => (
            <li key={l.id}>
              {l.name} from {l.step} was not kept: {l.why}.
            </li>
          ))}
          {out.more}
        </ul>
      )}
    </section>
  );
}

export function ArtifactsView({ d }: { d: Detail }) {
  const [got, setGot] = useState<Artifacts | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api<Artifacts>('GET', `/api/items/${d.id}/artifacts`).then(
      (r) => {
        setGot(r);
        setErr('');
      },
      (e) => setErr((e as Error).message),
    );
  }, [d.id, d.rev, d.artifacts?.kept, d.artifacts?.removed]);
  if (err) return <div class="page"><Empty title="The artifacts could not be read">{err}</Empty></div>;
  if (!got) return <div class="page"><div class="muted">Reading the artifacts…</div></div>;
  if (got.removed) return <div class="page"><Empty title="The artifacts of this item were removed." /></div>;
  if (!got.artifacts.length && !got.left_out.length) return <div class="page"><Empty title="This item has no artifacts" /></div>;
  const repos = [...new Set([...got.artifacts, ...got.left_out].map((a) => a.repo))];
  return (
    <div class="page">
      {repos.map((r) => (
        <Group key={r} name={r} item={d.id} list={got.artifacts.filter((a) => a.repo === r)} left={got.left_out.filter((a) => a.repo === r)} />
      ))}
    </div>
  );
}
