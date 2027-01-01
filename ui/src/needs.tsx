// The card that says what an item needs from you and takes the answer on the spot (UI-11, UI-16):
// buttons for a decision, a reply box for a question. Used on the home page and on the item.

import { useState } from 'preact/hooks';
import { ago, api, go, type Attention, type Detail, type Post } from './api.ts';
import { Md, optionsIn } from './md.tsx';
import { Act, Fold, toast, words } from './parts.tsx';

/** UI-34: the names the rest of the page uses for these two fields. */
const NAMES: Record<string, string> = { autonomy: 'Level', repo: 'Repository' };

/** ENG-16: what the flow needs before work starts, as a form; the coordinator can ask instead. */
/** REPO-7: how to name several repositories where one is asked for. */
export const SeveralRepos = () => <span class="muted several">Several? Put commas between them, the main one first.</span>;

function Interview({ d, a, main, onDone }: { d: Detail; a: Attention; main: boolean; onDone: () => void }) {
  const [v, setV] = useState<Record<string, string>>({});
  const set = (k: string, x: string) => setV({ ...v, [k]: x });
  const ready = a.fields.every((f) => (v[f.id] ?? '').trim());
  const send = async () => {
    await api('POST', `/api/items/${d.id}/interview`, { fields: v });
    toast(`Started: ${d.title}`);
    onDone();
  };
  return (
    <div class="needs-reply">
      {a.fields.map((f) => (
        <label class="field">
          <b>{NAMES[f.id] ?? words(f.id)}</b>
          <span>{f.what}</span>
          {f.options.length > 0 && !f.free ? (
            <div class="choices">
              {f.options.map((o) => (
                <label class={`choice ${v[f.id] === o.id ? 'sel' : ''}`}>
                  <input type="radio" name={`${d.id}-${f.id}`} checked={v[f.id] === o.id} onChange={() => set(f.id, o.id)} />
                  <span>
                    <b>{words(o.id)}</b>
                    {o.label !== o.id && <span class="muted">{o.label}</span>}
                  </span>
                </label>
              ))}
            </div>
          ) : f.options.length > 0 ? (
            <>
              <input list={`${d.id}-${f.id}`} value={v[f.id] ?? ''} placeholder="Pick one or type another" onInput={(e) => set(f.id, (e.target as HTMLInputElement).value)} />
              <datalist id={`${d.id}-${f.id}`}>
                {f.options.map((o) => (
                  <option value={o.id} />
                ))}
              </datalist>
            </>
          ) : (
            <textarea rows={2} value={v[f.id] ?? ''} onInput={(e) => set(f.id, (e.target as HTMLTextAreaElement).value)} />
          )}
          {f.id === 'repo' && <SeveralRepos />}
        </label>
      ))}
      <div class="needs-actions">
        <Act class={main ? 'primary' : ''} disabled={!ready} onAct={send}>
          Start work
        </Act>
        {d.coordinator.configured && (
          <Act
            class="link"
            onAct={() =>
              api<{ session: string }>('POST', `/api/items/${d.id}/coordinator`).then((r) => {
                go(`/${d.id}/agents/${r.session}`);
              })
            }
          >
            Talk to the coordinator instead
          </Act>
        )}
      </div>
    </div>
  );
}

const focusOnce = (el: HTMLTextAreaElement | null) => {
  if (!el || el.dataset.f) return;
  el.dataset.f = '1';
  el.focus();
};

/** What you are deciding on: the last report, the last verdict and where to look closer. */
function Evidence({ d, home }: { d: Detail; home?: boolean }) {
  const verdict = d.steps
    .slice()
    .reverse()
    .flatMap((r) => Object.values(r.outputs).map((v) => ({ r, v: v as Record<string, unknown> | null })))
    .find((x) => x.v && typeof x.v === 'object' && typeof x.v.verdict === 'string');
  const lines = home ? 4 : 8;
  return (
    <div class="evidence">
      {d.summary && (
        <div class="ev">
          <span class="ev-k">What was done</span>
          <Fold lines={lines}>
            <Md text={d.summary} />
          </Fold>
        </div>
      )}
      {verdict?.v && (
        <div class="ev">
          <span class="ev-k">
            {verdict.r.stage_title} {verdict.v.verdict === 'pass' ? <span>Pass</span> : <span class="badge bad">{words(String(verdict.v.verdict))}</span>}
          </span>
          {typeof verdict.v.notes === 'string' && verdict.v.notes && (
            <Fold lines={lines}>
              <Md text={verdict.v.notes} />
            </Fold>
          )}
        </div>
      )}
      <div class="ev-links">
        {d.links.map((l) => (
          <a href={l.url} target="_blank" rel="noreferrer">
            {l.label} ↗
          </a>
        ))}
        <a href={`#/${d.id}/changes`}>See the changes</a>
        {!!d.artifacts?.kept && <a href={`#/${d.id}/artifacts`}>See the artifacts</a>}
      </div>
    </div>
  );
}

type Text = { repo: string; title: string; body: string };

/** ENG-57, UI-58: the pull request as somebody else's project will get it. */
function PullRequest({ p, many, text, set }: { p: Post; many: boolean; text: Text; set: (t: Text) => void }) {
  const files = p.rules.files;
  return (
    <div class="needs-reply post">
      {many && <b>{p.repo}</b>}
      <label class="field">
        <span>Title</span>
        <input value={text.title} onInput={(e) => set({ ...text, title: (e.target as HTMLInputElement).value })} />
      </label>
      <label class="field">
        <span>Text</span>
        <textarea rows={8} value={text.body} onInput={(e) => set({ ...text, body: (e.target as HTMLTextAreaElement).value })} />
      </label>
      {p.proposal && (
        <div class="ev">
          <span class="ev-k">Your text is kept. The agent now proposes</span>
          <b>{p.proposal.title}</b>
          <Fold lines={8}>
            <Md text={p.proposal.body} />
          </Fold>
          <button onClick={() => p.proposal && set({ ...text, ...p.proposal })}>Use the agent's text</button>
        </div>
      )}
      {files.length > 0 && (
        <details class="rules">
          <summary>What {p.repo} asks of contributors</summary>
          {files.map((f) => (
            <div class="ev">
              <a href={f.url} target="_blank" rel="noreferrer">
                {f.path} ↗
              </a>
              <Md text={f.text} file />
            </div>
          ))}
        </details>
      )}
      {!files.length && <p class="muted">{p.rules.unreadable ? `Towercab could not read what ${p.repo} asks of contributors: ${p.rules.unreadable}` : `Towercab found no rules for contributors in ${p.repo}.`}</p>}
      <p class="muted">{p.public ? `Your fork ${p.fork} is public, so everyone can read the branch once it is pushed.` : `The branch is pushed to your fork ${p.fork}.`}</p>
    </div>
  );
}

/** `main`: this card holds the one filled button of the view (UI-33). */
export function NeedsCard({ d, now, home, main = true, onDone }: { d: Detail; now: number; home?: boolean; main?: boolean; onDone?: () => void }) {
  const a = d.attention;
  const [text, setText] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [err, setErr] = useState('');
  // what the person typed over the agent's text, until this decision is made
  const [texts, setTexts] = useState<{ of: number | null; by: Record<string, Text> }>({ of: null, by: {} });
  if (!a) return null;
  const typed = texts.of === a.decision ? texts.by : {};
  const posts = (a.posts ?? []).map((p) => typed[p.repo] ?? { repo: p.repo, title: p.title, body: p.body });
  const options = a.reply ? optionsIn(a.why) : [];
  const deciding = ['approval', 'person', 'held', 'proposal'].includes(a.kind);
  const primary = main ? 'primary' : '';
  const yes = a.choices.find((c) => c.primary)?.id;
  const done = () => {
    setText('');
    setPending(null);
    onDone?.();
  };
  const decide = async (choice: string, comment?: string) => {
    await api('POST', `/api/items/${d.id}/decide`, { decision: a.decision, choice, comment: comment || undefined, rev: d.rev, ...(a.posts && choice === 'approve' ? { texts: posts } : {}) });
    toast(`${a.choices.find((c) => c.id === choice)?.label ?? choice}: ${d.title}`);
    done();
  };
  const reply = async () => {
    setErr('');
    try {
      if (a.kind === 'question') await api('POST', `/api/items/${d.id}/answer`, { decision: a.decision, text });
      else if (a.session) await api('POST', `/api/sessions/${a.session}/tell`, { text });
      else await api('POST', `/api/items/${d.id}/answer`, { text });
      toast(`Reply sent to ${a.who}`);
      done();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const terminal = a.session ? `/${d.id}/agents/${a.session}` : `/${d.id}/agents`;
  const onKey = (e: KeyboardEvent, send: () => void) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      send();
    }
  };
  return (
    <section class={`needs ${a.kind}`} aria-label={`${d.id} needs you`}>
      <header>
        <h3>{a.what}</h3>
        <span class="muted nowrap">{ago(d.section_since, now)}</span>
      </header>
      {home && (
        <a class="needs-item" href={`#/${d.id}`}>
          <span class="title">{d.title}</span> <span class="key">{d.key ?? d.id}</span>
        </a>
      )}
      {a.why && (
        <Fold lines={home ? 12 : 18}>
          <Md text={a.why} />
        </Fold>
      )}
      {a.said && (
        <div class="ev">
          <span class="ev-k">It said last</span>
          <Fold lines={home ? 12 : 18}>
            <Md text={a.said} />
          </Fold>
        </div>
      )}
      {a.posts?.map((p, i) => (
        <PullRequest p={p} many={(a.posts?.length ?? 0) > 1} text={posts[i]} set={(t) => setTexts({ of: a.decision, by: { ...typed, [p.repo]: t } })} />
      ))}
      {deciding && <Evidence d={d} home={home} />}

      {a.choices.length > 0 && pending === null && (
        <div class="needs-actions">
          {a.choices.map((c) => (
            <Act class={c.id === yes ? primary : ''} onAct={() => (a.comment_for.includes(c.id) ? setPending(c.id) : decide(c.id))}>
              {c.label}
            </Act>
          ))}
          {a.kind === 'cloud' && a.url && (
            <a class="link" href={a.url} target="_blank" rel="noreferrer">
              Open session ↗
            </a>
          )}
          {a.kind !== 'cloud' && !a.posts && (
            <button class="link" onClick={() => setPending('')}>
              Add a note
            </button>
          )}
        </div>
      )}
      {a.choices.length > 0 && pending !== null && (
        <div class="needs-reply">
          <textarea
            ref={focusOnce}
            rows={3}
            value={text}
            placeholder={pending ? 'What should change?' : 'A note to go with your decision'}
            onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => pending && text.trim() && onKey(e, () => void decide(pending, text))}
          />
          <div class="needs-actions">
            {(pending ? a.choices.filter((c) => c.id === pending) : a.choices).map((c) => (
              <Act class={pending || c.id === yes ? primary : ''} disabled={a.comment_for.includes(c.id) && !text.trim()} onAct={() => decide(c.id, text)}>
                {c.label}
              </Act>
            ))}
            <button class="link" onClick={() => setPending(null)}>
              Cancel note
            </button>
          </div>
        </div>
      )}

      {a.kind === 'talk' && (
        <div class="needs-actions">
          <a class={`btn ${primary}`} href={`#${terminal}`}>
            Talk in its terminal
          </a>
        </div>
      )}
      {a.reply && (
        <div class="needs-reply">
          {options.length > 0 && (
            <div class="chips">
              {options.map((o) => (
                <button class="chip" onClick={() => setText(text ? `${text.trimEnd()}\n${o.key}. ${o.label}` : `${o.key}. ${o.label}`)} aria-label={`Put option ${o.key} in your reply: ${o.label}`}>
                  <b>{o.key}</b> {o.label}
                </button>
              ))}
            </div>
          )}
          <textarea rows={options.length ? 2 : 3} value={text} placeholder={`Reply to ${a.who}`} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} onKeyDown={(e) => text.trim() && onKey(e, () => void reply())} />
          <div class="needs-actions">
            <button class={primary} disabled={!text.trim()} onClick={() => void reply()}>
              Send reply
            </button>
            <span class="muted hint">Ctrl+Enter</span>
            {a.kind === 'idle' && (
              <Act onAct={() => api('POST', `/api/sessions/${a.session}/tell`, { text: 'Please carry on from where you stopped, and finish the step.' }).then(() => { toast(`Told ${a.who} to carry on`); done(); })}>Tell it to carry on</Act>
            )}
            <span class="spacer" />
            {a.url ? (
              <a class="link" href={a.url} target="_blank" rel="noreferrer">
                Open session ↗
              </a>
            ) : (
              <a class="link" href={`#${terminal}`}>
                Open its terminal
              </a>
            )}
          </div>
          {err && <div class="act-err" role="alert">{err}</div>}
        </div>
      )}

      {a.kind === 'prompt' && (
        <div class="needs-actions">
          <a class={`btn ${primary}`} href={`#${terminal}`}>
            Answer in its terminal
          </a>
        </div>
      )}
      {a.kind === 'interview' && <Interview d={d} a={a} main={main} onDone={done} />}
      {a.kind === 'blocked' && (
        <div class="needs-actions">
          <Act class={primary} onAct={() => api('POST', `/api/items/${d.id}/op`, { action: 'resume', args: [], reason: 'try again from the app', rev: d.rev }).then(() => { toast(`Trying again: ${d.title}`); done(); })}>
            Try again
          </Act>
          <a class="link" href={`#/${d.id}/history`}>
            See what happened
          </a>
        </div>
      )}
      {a.kind === 'other' && home && (
        <div class="needs-actions">
          <button class={primary} onClick={() => go(`/${d.id}`)}>
            Open item
          </button>
        </div>
      )}
    </section>
  );
}
