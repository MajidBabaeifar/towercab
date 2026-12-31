// One item (UI-4, UI-8, UI-19..UI-21): what it is and where it stands, what it needs from you,
// then its views: Overview (the digest), Changes (the diff), Artifacts (files made for you), Agents (terminals), History.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ago, age, api, besideStage, clock, day, go, repoName, span, tokens, type Activity, type Detail, type ItemRepo, type Message, type SessionView, type State, type StepView, type TicketState } from './api.ts';
import { ArtifactsView } from './artifacts.tsx';
import { Md } from './md.tsx';
import { NeedsCard } from './needs.tsx';
import { Act, AfterLinks, AfterPicker, Dot, Empty, Fold, Hint, Modal, Reason, sectionDot, Stepper, toast, useMore, words } from './parts.tsx';
import { Term } from './term.tsx';

const FINAL = ['done', 'dropped', 'cancelled'];

// ------------------------------------------------------------ actions

/** UI-4: a title as long as a paragraph shows two lines until asked for the rest. */
function Title({ text }: { text: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 2);
  });
  return (
    <div class="title-wrap">
      <h1 ref={ref} class={open ? '' : 'clamp'} title={long ? text : undefined}>
        {text}
      </h1>
      {(long || open) && (
        <button class="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}

type OpSpec = { action: string; title: string; text: string; arg?: { label: string; value?: string; options?: { id: string; label: string }[]; placeholder?: string }; confirm: string; done: string; danger?: boolean };

function OpDialog({ d, state, spec, onClose, reload }: { d: Detail; state: State | null; spec: OpSpec; onClose: () => void; reload: () => void }) {
  const [arg, setArg] = useState(spec.arg?.value ?? spec.arg?.options?.[0]?.id ?? '');
  const [reason, setReason] = useState('');
  // UI-32: the whole list, as it should be from now on
  const ordering = spec.action === 'run_after';
  const [after, setAfter] = useState((d.runs_after ?? []).map((a) => ({ id: a.id, label: a.label })));
  const run = async () => {
    await api('POST', `/api/items/${d.id}/op`, { action: spec.action, args: ordering ? after.map((a) => a.id) : spec.arg ? [arg] : [], reason: reason.trim() || `${spec.title.toLowerCase()} from the app`, rev: d.rev });
    toast(`${spec.done}: ${d.title}`);
    reload();
    onClose();
  };
  return (
    <Modal title={spec.title} onClose={onClose}>
      <p class="muted">{spec.text}</p>
      {ordering && <AfterPicker state={state} value={after} onChange={setAfter} self={d.id} />}
      {spec.arg && (
        <label class="field">
          <span>{spec.arg.label}</span>
          {spec.arg.options ? (
            <select value={arg} onChange={(e) => setArg((e.target as HTMLSelectElement).value)}>
              {!arg && <option value="">Pick one</option>}
              {spec.arg.options.map((o) => (
                <option value={o.id}>{o.label}</option>
              ))}
            </select>
          ) : (
            <input value={arg} placeholder={spec.arg.placeholder} onInput={(e) => setArg((e.target as HTMLInputElement).value)} />
          )}
        </label>
      )}
      {spec.action !== 'note' && (
        <label class="field">
          <span>Why (optional)</span>
          <input value={reason} onInput={(e) => setReason((e.target as HTMLInputElement).value)} />
        </label>
      )}
      <div class="modal-f">
        <button onClick={onClose}>{spec.danger ? 'Keep item' : 'Cancel'}</button>
        <Act class={spec.danger ? 'danger' : 'primary'} disabled={!!spec.arg && !arg.trim()} onAct={run}>
          {spec.confirm}
        </Act>
      </div>
    </Modal>
  );
}

/** UI-53: what cancelling an item does to its ticket. */
const ON_CANCEL: Record<TicketState['on_cancel'], string> = { closes: 'Its ticket closes too.', stays_open: 'Its ticket stays open.', closed_already: 'Its ticket is closed already.' };

/** UI-53: one line about the item's ticket; a badge only when it went wrong. */
function TicketLine({ d, t, reload }: { d: Detail; t: TicketState; reload: () => void }) {
  if (!t.text) return null;
  const again = async () => {
    await api('POST', `/api/items/${d.id}/op`, { action: 'update_ticket', args: [], reason: 'try again from the app' });
    toast('Updating the ticket again');
    reload();
  };
  return (
    <div class="ticket-line facts">
      {t.state === 'refused' || t.state === 'differs' ? <span class="badge bad">{t.text}</span> : <span>{t.text}</span>}
      {t.reason && <span class="why">{t.reason}</span>}
      {t.link && (
        <a href={t.link.url} target="_blank" rel="noreferrer">
          {t.link.label} ↗
        </a>
      )}
      {t.retry && <Act onAct={again}>Try again</Act>}
    </div>
  );
}

function opSpecs(d: Detail, state: State | null): OpSpec[] {
  const stages = d.progress.map((p) => p.phase);
  const stageIds = [...new Set(d.steps.map((s) => s.stage))];
  const steps = [...new Set(d.steps.filter((s) => s.stage === d.stage).map((s) => s.step))];
  const levels = state?.workflow?.levels ?? [];
  const notes = state?.workflow?.level_notes ?? {};
  const out: OpSpec[] = [];
  if (d.status === 'blocked') out.push({ action: 'resume', title: 'Try again', text: 'Runs the blocked step again from where it stopped.', confirm: 'Try again', done: 'Trying again' });
  if (d.waits_for) {
    out.push({ action: 'run_after', title: 'Change what it runs after', text: 'It starts by itself when all of these are finished. With none left, it starts at once.', confirm: 'Change order', done: 'Order changed' });
    out.push({ action: 'start_now', title: 'Start now', text: 'Starts this item without waiting any longer. Its order cannot be changed after that.', confirm: 'Start now', done: 'Started' });
  }
  if (d.can_line_up) out.push({ action: 'run_after', title: d.runs_after ? 'Change what it runs after' : 'Set what it runs after', text: 'It gives up its turn and starts by itself when all of these are finished.', confirm: d.runs_after ? 'Change order' : 'Set order', done: 'Order changed' });
  if (steps.length) out.push({ action: 'rerun', title: 'Run a step again', text: 'Stops the step if it is running and starts it fresh.', arg: { label: 'Step', options: steps.map((s) => ({ id: s, label: s })) }, confirm: 'Run step again', done: 'Step runs again' });
  if (stageIds.length > 1) out.push({ action: 'goto', title: 'Move to another stage', text: `Its stages, in order: ${stages.join(', ')}.`, arg: { label: 'Stage', options: stageIds.map((s) => ({ id: s, label: d.steps.find((x) => x.stage === s)?.stage_title ?? s })) }, confirm: 'Move item', done: 'Moved' });
  if (levels.length) out.push({ action: 'set_autonomy', title: 'Change its level', text: 'The level decides which approvals wait for you.', arg: { label: 'Level', value: levels.includes(d.autonomy) ? d.autonomy : '', options: levels.map((l) => ({ id: l, label: notes[l] ? `${l}: ${notes[l]}` : l })) }, confirm: 'Change level', done: 'Level changed' });
  out.push({ action: 'upgrade', title: 'Use the latest flow', text: 'Moves this item onto the newest version of your flow file, keeping its place.', confirm: 'Use latest flow', done: 'Uses the latest flow' });
  out.push({ action: 'note', title: 'Add a note', text: 'A note for yourself and the agents, kept in the history.', arg: { label: 'Note', placeholder: 'What should be remembered?' }, confirm: 'Add note', done: 'Note added' });
  out.push({ action: 'cancel', title: 'Cancel this item', text: `Stops its agents and ends the item. Its branch and any pull request stay as they are.${d.ticket ? ` ${ON_CANCEL[d.ticket.on_cancel]}` : ''}`, confirm: 'Cancel item', done: 'Cancelled', danger: true });
  return out;
}

// ------------------------------------------------------------ header

/** The links that are not the pull request of one of the item's repositories. */
const otherLinks = (d: Detail) => d.links.filter((l) => !d.repos?.some((r) => r.pull_request === l.url));

/** UI-27: an item's repositories in the order they merge, each with its pull request. Once one is
 * merged, those that are not say so. */
function Repos({ repos }: { repos: ItemRepo[] }) {
  const some = repos.some((r) => r.state === 'merged');
  return (
    <ul class="repos" aria-label="Repositories">
      {repos.map((r) => (
        <li>
          <b>{r.name}</b>
          <RepoLink url={r.pull_request} />
          {r.state === 'merged' && <span class="muted">Merged</span>}
          {r.state === 'open' && some && <span class="badge bad">Not merged</span>}
          {r.state === 'unchanged' && <span class="muted">No changes</span>}
        </li>
      ))}
    </ul>
  );
}

function RepoLink({ url }: { url: string | null }) {
  if (!url) return null;
  return (
    <a class="nowrap" href={url} target="_blank" rel="noreferrer">
      {url.includes('/merge_requests/') ? 'Merge request !' : 'Pull request #'}{url.split('/').at(-1)} ↗
    </a>
  );
}

function Header({ d, state, reload, now }: { d: Detail; state: State | null; reload: () => void; now: number }) {
  const [menu, setMenu] = useState(false);
  const [spec, setSpec] = useState<OpSpec | null>(null);
  const final = FINAL.includes(d.status);
  const specs = useMemo(() => opSpecs(d, state), [d, state]);
  const note = state?.workflow?.level_notes[d.autonomy];
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    addEventListener('mousedown', close);
    addEventListener('keydown', close);
    return () => {
      removeEventListener('mousedown', close);
      removeEventListener('keydown', close);
    };
  }, [menu]);
  useEffect(() => {
    const onOp = (e: Event) => {
      const s = specs.find((x) => x.action === (e as CustomEvent<string>).detail);
      if (s) setSpec(s);
    };
    addEventListener('tcb:op', onOp);
    return () => removeEventListener('tcb:op', onOp);
  }, [specs]);
  return (
    <header class="item-h">
      <div class="crumbs">
        <a href="#/">Today</a>
        <span>/</span>
        <span class="key">{d.key ?? d.id}</span>
        {d.key && <span class="muted">{d.id}</span>}
      </div>
      <div class="item-title">
        <Dot s={sectionDot(d.section, d.status)} />
        <Title key={d.id} text={d.title} />
        {!final && (
          <div class="menu" ref={menuRef}>
            <button onClick={() => setMenu(!menu)} aria-haspopup="menu" aria-expanded={menu}>
              Actions ▾
            </button>
            {menu && (
              <div class="menu-list" role="menu">
                {specs.map((s) => (
                  <button role="menuitem" class={s.danger ? 'danger-text' : ''} onClick={() => { setMenu(false); setSpec(s); }}>
                    {s.title}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <div class="item-meta facts">
        {d.section === 'your_move' ? <span class={`badge ${d.status === 'blocked' ? 'bad' : 'ask'}`}>{d.status === 'blocked' ? 'Blocked' : 'Needs you'}</span> : <span>{final ? `${words(d.status)} ${ago(d.section_since, now)}` : d.waits_for ? <Reason start reason={d.reason} waits={d.waits_for} /> : d.section === 'waiting' ? 'Waiting' : 'Working'}</span>}
        {/* the stages below say which one it is at, unless it is at one of Towercab's own */}
        {!final && !d.waits_for && !d.progress.some((p) => p.state === 'current') && <span>{d.stage_title}</span>}
        {!final && d.visit > 1 && (
          <span>
            Visit {d.visit}
            {d.max_visits !== 'unbounded' && ` of ${d.max_visits}`}
          </span>
        )}
        {/* "Working" and the stages below already say that the stage's own step runs */}
        {!final && !d.waits_for && !d.attention && besideStage(d.stage_title, d.reason) !== 'running' && <span>{d.reason}</span>}
        {d.repo && !d.repos && !d.forks && <span>{repoName(d.repo)}</span>}
        {d.forks?.map((f) => (
          <span>
            {f.original}, in your fork {f.fork}
          </span>
        ))}
        <Hint text={d.autonomy ? (note ?? 'The level decides which approvals wait for you.') : 'Asks you before every step.'}>{d.autonomy ? `Level ${d.autonomy}` : 'No level'}</Hint>
        {d.started_by && <span>Started by the schedule {d.started_by}</span>}
        {d.commands.mode && <Hint text={d.commands.modes[d.commands.mode] || 'Which commands its agents may run.'}>{`Commands: ${d.commands.mode}`}</Hint>}
        {otherLinks(d).map((l) => (
          <a href={l.url} target="_blank" rel="noreferrer">
            {l.label} ↗
          </a>
        ))}
        {d.usage.agent_ms > 60000 &&
          (d.usage.known ? (
            <Hint text={`Its agents wrote ${d.usage.output.toLocaleString()} tokens over ${d.usage.turns} turns and read ${(d.usage.input + d.usage.cached).toLocaleString()}, ${d.usage.cached.toLocaleString()} of them from cache.`}>
              {`Agents worked ${span(d.usage.agent_ms)}, wrote ${tokens(d.usage.output)} tokens`}
            </Hint>
          ) : (
            <span>Agents worked {span(d.usage.agent_ms)}</span>
          ))}
      </div>
      {d.repos && <Repos repos={d.repos} />}
      {d.ticket && <TicketLine d={d} t={d.ticket} reload={reload} />}
      <Stepper progress={d.progress} />
      {spec && <OpDialog d={d} state={state} spec={spec} onClose={() => setSpec(null)} reload={reload} />}
    </header>
  );
}

// ------------------------------------------------------------ overview

function Value({ v }: { v: unknown }) {
  if (v === null || v === undefined || v === '') return <span class="muted">—</span>;
  if (Array.isArray(v)) return v.every((x) => typeof x !== 'object') ? <span>{v.join(', ') || '—'}</span> : <pre class="raw">{JSON.stringify(v, null, 2)}</pre>;
  if (typeof v === 'object') return <pre class="raw">{JSON.stringify(v, null, 2)}</pre>;
  return typeof v === 'string' && v.length > 60 ? <Md text={v} /> : <span>{String(v)}</span>;
}

function Result({ r, item, s, now }: { r: StepView; item: string; s?: SessionView; now: number }) {
  // finishing is no news: the sentence below says it (UI-33). Only what went wrong gets a badge.
  const status = r.status === 'passed' ? (r.outcome && r.outcome !== 'pass' ? words(r.outcome) : null) : quiet(s) && !r.ended_at ? 'waits for you' : words(r.status);
  // what a step did in each repository is in the header (UI-27)
  const outs = Object.entries(r.outputs).filter(([k]) => k !== 'outcome' && k !== 'repositories');
  return (
    <article class="result">
      <header class="facts">
        {/* a step that is its whole stage is named by the heading above */}
        {r.step.toLowerCase() !== r.stage_title.toLowerCase() && <b>{r.step}</b>}
        {status && <span class={r.status === 'failed' ? 'badge bad' : ''}>{status}</span>}
        {r.actor && r.actor !== r.step && <span class="muted">{r.actor}</span>}
        {r.attempt > 1 && <span class="muted">try {r.attempt}</span>}
        <span class="muted">{r.ended_at ? `${ago(r.ended_at, now)}, took ${age(r.started_at, r.ended_at).replace('now', 'under a minute')}` : `started ${ago(r.started_at, now)}`}</span>
        <span class="spacer" />
        {r.session && <a href={`#/${item}/agents/${r.session}`}>{s?.cloud ? 'Open agent' : 'Open terminal'}</a>}
      </header>
      {outs.map(([name, value]) => {
        const o = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
        if (!o) return <div class="kv"><span>{words(name)}</span><Value v={value} /></div>;
        const verdict = typeof o.verdict === 'string' ? o.verdict : null;
        const lead = (['summary', 'notes', 'question', 'message'] as const).find((k) => typeof o[k] === 'string' && o[k]);
        const rest = Object.entries(o).filter(([k, v]) => k !== 'verdict' && k !== lead && !(Array.isArray(v) && !v.length) && v !== '' && v !== null);
        return (
          <div>
            {verdict && <span class={verdict === 'pass' ? '' : 'badge bad'}>Verdict: {verdict}</span>}
            {lead && (
              <Fold lines={10}>
                <Md text={String(o[lead])} />
              </Fold>
            )}
            {rest.flatMap(([k, v]) => (k === 'pull_requests' ? Object.entries(v as Record<string, { title?: string; body?: string }>).map(([n, p]) => [`${n} pull request`, [p?.title, p?.body].filter(Boolean).join('\n\n')] as const) : [[k, v] as const])).map(([k, v]) => (
              <div class="kv">
                <span>{words(k)}</span>
                <Value v={v} />
              </div>
            ))}
          </div>
        );
      })}
      {r.error && <div class="result-err">{r.error}</div>}
      <footer class="muted">{r.meaning}</footer>
    </article>
  );
}

function Talk({ d, msgs, now }: { d: Detail; msgs: Message[]; now: number }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const live = d.sessions.filter((s) => s.live && s.role !== 'coordinator');
  const [to, setTo] = useState('');
  const target = live.find((s) => s.id === to) ?? live.at(-1);
  // the latest messages count; earlier ones on request (UI-35)
  const { shown, more } = useMore(useMemo(() => msgs.slice().reverse(), [msgs]), 10);
  if (!msgs.length && !live.length) return null;
  const send = async () => {
    if (!target || !text.trim()) return;
    setErr('');
    try {
      await api('POST', `/api/sessions/${target.id}/tell`, { text });
      toast(`Sent to ${target.name}`);
      setText('');
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <section class="block">
      <h2>Conversation</h2>
      <div class="thread">
        {more}
        {shown.slice().reverse().map((m) => (
          <div class={`bubble ${m.from === 'you' ? 'mine' : ''} ${m.kind === 'question' && m.open ? 'open' : ''}`}>
            <div class="bubble-h facts">
              <span>
                <b>{m.from === 'you' ? 'You' : m.from}</b>
                {m.kind === 'relayed' && <span class="muted"> to {m.to}</span>}
              </span>
              <span class="muted">{ago(m.ts, now)}</span>
              {m.kind === 'question' && m.open && <span class="badge ask">Waiting for you</span>}
            </div>
            <Fold lines={8}>
              <Md text={m.text} />
            </Fold>
          </div>
        ))}
        {target && (
          <div class="talk-box">
            <textarea
              rows={2}
              value={text}
              placeholder={`Message ${target.name}`}
              onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <div class="needs-actions">
              {/* the card above has the view's filled button while something needs you (UI-33) */}
              <button class={d.attention ? '' : 'primary'} disabled={!text.trim()} onClick={() => void send()}>
                Send message
              </button>
              {live.length > 1 && (
                <select value={target.id} onChange={(e) => setTo((e.target as HTMLSelectElement).value)} aria-label="Which agent">
                  {live.map((s) => (
                    <option value={s.id}>to {s.name}</option>
                  ))}
                </select>
              )}
              <span class="muted hint">Ctrl+Enter</span>
              {err && <span class="act-err">{err}</span>}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function Overview({ d, now, since, reload }: { d: Detail; now: number; since: number; reload: () => void }) {
  // what agents said is in the conversation below
  const fresh = d.activity.filter((a) => a.ts > since && a.who !== 'you' && !a.said);
  const runs = d.steps.filter((x) => x.status !== 'skipped' && x.status !== 'cancelled');
  const groups = useMemo(() => {
    const m = new Map<number, StepView[]>();
    for (const s of runs) m.set(s.entry, [...(m.get(s.entry) ?? []), s]);
    return [...m.entries()].sort((a, b) => b[0] - a[0]);
  }, [d.steps]);
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const { shown, more } = useMore(groups, 6);
  return (
    <div class="page">
      {d.attention && <NeedsCard d={d} now={now} onDone={reload} />}

      {since > 0 && fresh.length > 0 && (
        <section class="block">
          <h2>Since you last looked <span class="muted">{ago(since, now)}</span></h2>
          <ul class="timeline">
            {fresh.slice(-6).map((a) => (
              <Line a={a} now={now} />
            ))}
          </ul>
          {fresh.length > 6 && <a href={`#/${d.id}/history`}>See all in History</a>}
        </section>
      )}

      {(d.runs_after || d.waited_by) && (
        <section class="block">
          <h2>Order</h2>
          <div class="brief-card">
            {d.runs_after && (
              <div class="kv">
                <span>Runs after</span>
                <ul class="order">
                  {d.runs_after.map((a) => (
                    <li>
                      <AfterLinks a={a} />
                      {a.finished && <span class="muted">, finished</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {d.waited_by && (
              <div class="kv">
                <span>Waits for this</span>
                <ul class="order">
                  {d.waited_by.map((w) => (
                    <li>
                      <a href={`#/${w.id}`}>{w.id}: {w.title}</a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>
      )}

      {(d.description || d.acceptance) && (
        <section class="block">
          <h2>Brief</h2>
          <div class="brief-card">
            {d.description && (
              <Fold lines={8}>
                <Md text={d.description} />
              </Fold>
            )}
            {d.acceptance && (
              <div class="kv">
                <span>Done when</span>
                <Md text={d.acceptance} />
              </div>
            )}
          </div>
        </section>
      )}

      {/* the open question is in the card above; it joins the conversation once it is answered */}
      <Talk d={d} msgs={d.messages.filter((m) => !(m.kind === 'question' && m.open && d.attention?.kind === 'question' && m.text === d.attention.why))} now={now} />

      <section class="block">
        <h2>Results</h2>
        {groups.length === 0 && <Empty title="No step has reported yet" />}
        {shown.map(([entry, rs], i) => {
          const first = rs[0];
          const isOpen = open[entry] ?? i < 2;
          const bad = rs.some((r) => r.status === 'failed');
          return (
            <div class="group">
              <button class="group-h" onClick={() => setOpen({ ...open, [entry]: !isOpen })} aria-expanded={isOpen}>
                <span class="caret">{isOpen ? '▾' : '▸'}</span>
                <b>{first.stage_title}</b>
                {first.visit > 1 && <span class="muted">visit {first.visit}</span>}
                {!isOpen && rs.length > 1 && <span class="muted">{rs.length} steps</span>}
                {!isOpen && bad && <span class="badge bad">Failed</span>}
              </button>
              {isOpen && rs.slice().reverse().map((r) => <Result r={r} item={d.id} s={d.sessions.find((s) => s.id === r.session)} now={now} />)}
            </div>
          );
        })}
        {more}
      </section>
    </div>
  );
}

// ------------------------------------------------------------ changes

type FileDiff = { path: string; add: number; del: number; lines: string[] };
function splitDiff(diff: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | null = null;
  for (const l of diff.split('\n')) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(l);
    if (m) {
      cur = { path: m[2], add: 0, del: 0, lines: [] };
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    if (/^(index |--- |\+\+\+ |new file|deleted file|similarity|rename )/.test(l)) continue;
    if (l.startsWith('+')) cur.add++;
    else if (l.startsWith('-')) cur.del++;
    cur.lines.push(l);
  }
  return files;
}

const sum = (files: FileDiff[], k: 'add' | 'del') => files.reduce((n, f) => n + f[k], 0);

function DiffLines({ lines }: { lines: string[] }) {
  const { shown, more } = useMore(lines, 400);
  return (
    <>
      <pre class="diff">
        {shown.map((l) => (
          <div class={l.startsWith('+') ? 'a' : l.startsWith('-') ? 'd' : l.startsWith('@@') ? 'h' : ''}>{l || ' '}</div>
        ))}
      </pre>
      {more}
    </>
  );
}

/** The changed files of one repository; a long list starts short (UI-35). */
function Files({ files, isOpen, toggle }: { files: FileDiff[]; isOpen: (f: FileDiff) => boolean; toggle: (f: FileDiff, to: boolean) => void }) {
  const { shown, more } = useMore(files, 20);
  return (
    <>
      {shown.map((f) => (
        <div class="file">
          <button class="file-h" onClick={() => toggle(f, !isOpen(f))} aria-expanded={isOpen(f)}>
            <span class="caret">{isOpen(f) ? '▾' : '▸'}</span>
            <span class="path">{f.path}</span>
            <span class="spacer" />
            <span class="add">+{f.add}</span>
            <span class="del">−{f.del}</span>
          </button>
          {isOpen(f) && <DiffLines lines={f.lines} />}
        </div>
      ))}
      {more}
    </>
  );
}

type RepoDiff = { name: string; pull_request: string | null; files: FileDiff[] };

/** How much changed: files, and lines added and removed. */
function Amount({ files, total }: { files: FileDiff[]; total?: boolean }) {
  const n = `${files.length} ${files.length === 1 ? 'file' : 'files'}`;
  return (
    <>
      {total ? <b>{n} changed</b> : <span class="muted nowrap">{n}</span>}
      <span class="add">+{sum(files, 'add')}</span>
      <span class="del">−{sum(files, 'del')}</span>
    </>
  );
}

function Changes({ d }: { d: Detail }) {
  // UI-52: one group per repository, also when the item has only one
  const [groups, setGroups] = useState<RepoDiff[] | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setGroups(null);
    api<{ repos: { name: string; diff: string; pull_request: string | null }[] }>('GET', `/api/items/${d.id}/diff`).then(
      (r) => setGroups(r.repos.map((x) => ({ name: x.name, pull_request: x.pull_request, files: splitDiff(x.diff) }))),
      (e) => setErr((e as Error).message),
    );
  }, [d.id, d.rev]);
  if (err) return <div class="page"><Empty title="No changes to show">{err}</Empty></div>;
  if (!groups) return <div class="page"><div class="muted">Reading the changes…</div></div>;
  const files = groups.flatMap((g) => g.files);
  if (!files.length)
    return (
      <div class="page">
        <Empty title="No changes yet">{FINAL.includes(d.status) ? 'The workspace is gone now that the item has ended.' : null}</Empty>
        {d.links.map((l) => (
          <a class="btn" href={l.url} target="_blank" rel="noreferrer">
            {l.label} ↗
          </a>
        ))}
      </div>
    );
  const big = files.length > 12;
  const id = (g: RepoDiff, f: FileDiff) => `${g.name}:${f.path}`;
  const isOpen = (g: RepoDiff, f: FileDiff) => open[id(g, f)] ?? !big;
  const anyOpen = groups.some((g) => !folded[g.name] && g.files.some((f) => isOpen(g, f)));
  const all = (to: boolean) => {
    setOpen(Object.fromEntries(groups.flatMap((g) => g.files.map((f) => [id(g, f), to]))));
    if (to) setFolded({});
  };
  return (
    <div class="page wide">
      <div class="changes-h facts">
        {/* with one repository its own line says how much changed */}
        {groups.length > 1 && <Amount files={files} total />}
        {d.branch && <code>{d.branch}</code>}
        <span class="spacer" />
        <button class="small" onClick={() => all(!anyOpen)}>
          {anyOpen ? 'Fold all files' : 'Open all files'}
        </button>
      </div>
      {groups.map((g) => (
        <section class="repo-changes" key={g.name}>
          {g.files.length ? (
            <div class="repo-h folds" onClick={(e) => !(e.target as HTMLElement).closest('a') && setFolded({ ...folded, [g.name]: !folded[g.name] })}>
              <h2>
                <button aria-expanded={!folded[g.name]}>
                  <span class="caret">{folded[g.name] ? '▸' : '▾'}</span>
                  <span>{g.name}</span>
                </button>
              </h2>
              <RepoLink url={g.pull_request} />
              <Amount files={g.files} />
            </div>
          ) : (
            <div class="repo-h">
              <h2>{g.name}</h2>
              <RepoLink url={g.pull_request} />
              <span class="muted">No changes</span>
            </div>
          )}
          {!folded[g.name] && <Files files={g.files} isOpen={(f) => isOpen(g, f)} toggle={(f, to) => setOpen({ ...open, [id(g, f)]: to })} />}
        </section>
      ))}
    </div>
  );
}

// ------------------------------------------------------------ agents

function roleText(s: SessionView): string {
  if (s.role === 'coordinator') return 'Answers questions about this item';
  if (s.role === 'helper') return 'Read-only helper';
  if (s.role === 'step') return s.actor && s.actor !== s.name ? s.actor : 'Agent';
  return words(s.role);
}

/** AGT-18: a cloud agent that needs you is never shown as running; nobody here knows whether it is. */
const quiet = (s?: SessionView) => !!s?.cloud && s.glyph === 'needs_you';

/** UI-58: sessions nobody stopped, which only their own page can. */
function OldSessions({ urls }: { urls: string[] }) {
  return (
    <p>
      {urls.length > 1 ? 'Earlier cloud sessions' : 'An earlier cloud session'} of this agent may still be working. Stop {urls.length > 1 ? 'them' : 'it'} there:{' '}
      {urls.map((u, i) => (
        <>
          {i > 0 && ', '}
          <a href={u} target="_blank" rel="noreferrer">
            open {urls.length > 1 ? `session ${i + 1}` : 'it'} ↗
          </a>
        </>
      ))}
    </p>
  );
}

const cloudText = (s: SessionView) => (quiet(s) ? "In Claude's cloud" : s.live ? "Runs in Claude's cloud" : "Ran in Claude's cloud");

/** UI-58: a cloud agent has no terminal here: where it works, and what Towercab sent it. */
function CloudAgent({ s, now }: { s: SessionView; now: number }) {
  const [sent, setSent] = useState<{ ts: number; text: string }[] | null>(null);
  const [err, setErr] = useState('');
  const c = s.cloud as NonNullable<SessionView['cloud']>;
  useEffect(() => {
    api<{ sent: { ts: number; text: string }[] }>('GET', `/api/sessions/${s.id}/sent`).then(
      (r) => setSent(r.sent),
      (e: Error) => setErr(e.message),
    );
    // a message it accepted is also when it was last heard from
  }, [s.id, c.heard_at]);
  return (
    <div class="cloud-agent">
      <div class="facts">
        <b>{s.name}</b>
        <span>{cloudText(s)}</span>
        <span class="muted">Last heard from {ago(c.heard_at, now)}</span>
        {c.url && (
          <a href={c.url} target="_blank" rel="noreferrer">
            Open session ↗
          </a>
        )}
      </div>
      {c.left && c.url && <p>Towercab no longer reads this session. If it still works, stop it on its own page.</p>}
      {s.old_sessions && <OldSessions urls={s.old_sessions} />}
      {err && <div class="act-err">{err}</div>}
      {sent?.map((m, i) => (
        <section class="block">
          <h2>{i === 0 ? 'Instructions' : 'Message'}</h2>
          <span class="muted">Sent {ago(m.ts, now)}</span>
          <Fold lines={12}>
            <Md text={m.text} />
          </Fold>
        </section>
      ))}
    </div>
  );
}

function Agents({ d, session, now, reload }: { d: Detail; session?: string; now: number; reload: () => void }) {
  // the latest session of each name
  const latest = useMemo(() => {
    const m = new Map<string, SessionView>();
    for (const s of d.sessions) m.set(s.name, s);
    return [...m.values()].sort((a, b) => Number(b.live) - Number(a.live) || b.started_at - a.started_at);
  }, [d.sessions]);
  const coord = d.sessions.find((s) => s.role === 'coordinator');
  const chosen = d.sessions.find((s) => s.id === session) ?? latest.find((s) => s.glyph === 'needs_you') ?? latest.find((s) => s.live) ?? latest[0];
  const { shown, more } = useMore(latest, 10, latest.findIndex((s) => s.id === chosen?.id));
  return (
    <div class="agents">
      <aside class="agent-list">
        <div class="agent-rows">
          {shown.map((s) => (
            <a class={`agent ${chosen?.id === s.id ? 'sel' : ''}`} href={`#/${d.id}/agents/${s.id}`}>
              <Dot s={s.glyph} />
              <div>
                <div class="agent-n">{s.name}</div>
                <div class="muted">{roleText(s)}</div>
                <div class="muted">{quiet(s) ? 'Waits for you' : s.live ? `Running ${age(s.started_at, now).replace('now', 'since just now')}` : s.ended_at ? `Ended ${ago(s.ended_at, now)}` : s.glyph === 'asleep' ? 'Asleep' : 'Ended'}</div>
                {s.cloud && <div class="muted">{cloudText(s)}</div>}
                {s.sandboxed && <div class="muted">Sandboxed</div>}
              </div>
            </a>
          ))}
          {more}
        </div>
        {d.coordinator.configured && !coord && !d.waits_for && !FINAL.includes(d.status) && (
          <div class="agent-cta">
            <Act onAct={() => api<{ session: string }>('POST', `/api/items/${d.id}/coordinator`).then((r) => { reload(); go(`/${d.id}/agents/${r.session}`); })}>Start the coordinator</Act>
            <Hint text="It knows this item: talk it through, or have it act on your word.">What it does</Hint>
          </div>
        )}
      </aside>
      {chosen ? (
        <div class="agent-main">
          {/* a question asked through tcb shows only as a folded line in the terminal: say it in full here */}
          {((d.attention?.kind === 'question' && d.attention.session === chosen.id) || (d.attention?.kind === 'cloud' && quiet(chosen))) && (
            <div class="agent-ask">
              <NeedsCard d={d} now={now} onDone={reload} />
            </div>
          )}
          {!chosen.cloud && chosen.old_sessions && (
            <div class="agent-ask">
              <OldSessions urls={chosen.old_sessions} />
            </div>
          )}
          {chosen.cloud ? <CloudAgent key={chosen.id} s={chosen} now={now} /> : <Term key={chosen.id} session={chosen.id} view={chosen} />}
        </div>
      ) : <div class="page"><Empty title="No agent has started yet" /></div>}
    </div>
  );
}

// ------------------------------------------------------------ history

function Line({ a, now }: { a: Activity; now: number }) {
  return (
    <li class={a.tone}>
      <span class="t-time" title={new Date(a.ts).toLocaleString()}>{now - a.ts < 86400000 ? clock(a.ts) : ago(a.ts, now)}</span>
      <span class="t-dot" />
      <div class="t-body">
        <span>
          {a.who !== 'tcb' && <b>{a.who === 'you' ? 'You' : a.who} </b>}
          {a.text}
        </span>
        {a.detail && (
          <Fold lines={3}>
            <Md text={a.detail} class="t-detail" />
          </Fold>
        )}
      </div>
    </li>
  );
}

function History({ d, now }: { d: Detail; now: number }) {
  const { shown, more } = useMore(useMemo(() => d.activity.slice().reverse(), [d.activity]), 30);
  const days = new Map<string, Activity[]>();
  for (const a of shown) {
    const k = day(a.ts, now);
    days.set(k, [...(days.get(k) ?? []), a]);
  }
  return (
    <div class="page">
      {days.size === 0 && <Empty title="Nothing has happened yet" />}
      {[...days].map(([k, list]) => (
        <section class="block">
          <h2>{k}</h2>
          <ul class="timeline">
            {list.map((a) => (
              <Line key={a.id} a={a} now={now} />
            ))}
          </ul>
        </section>
      ))}
      {more}
    </div>
  );
}

// ------------------------------------------------------------ the item

export const ITEM_TABS = [
  { id: 'overview', title: 'Overview', key: 1 },
  { id: 'changes', title: 'Changes', key: 2 },
  // only on an item that has them; its key comes last, so the others keep theirs (UI-6)
  { id: 'artifacts', title: 'Artifacts', key: 5 },
  { id: 'agents', title: 'Agents', key: 3 },
  { id: 'history', title: 'History', key: 4 },
];

export function ItemView({ d, state, tab, session, now, since, reload }: { d: Detail; state: State | null; tab: string; session?: string; now: number; since: number; reload: () => void }) {
  const live = d.sessions.filter((s) => s.live).length;
  return (
    <div class="item">
      <Header d={d} state={state} reload={reload} now={now} />
      <nav class="tabs" role="tablist">
        {ITEM_TABS.filter((t) => t.id !== 'artifacts' || d.artifacts).map((t) => (
          <a role="tab" aria-selected={tab === t.id} class={tab === t.id ? 'sel' : ''} href={`#/${d.id}/${t.id}`} title={`Alt+${t.key}`}>
            {t.title}
            {t.id === 'agents' && live > 0 && <span class="count">{live}</span>}
            {t.id === 'overview' && d.attention && <span class="count you">1</span>}
          </a>
        ))}
      </nav>
      <div class="item-body">
        {tab === 'changes' ? <Changes key={d.id} d={d} /> : tab === 'artifacts' ? <ArtifactsView key={d.id} d={d} /> : tab === 'agents' ? <Agents d={d} session={session} now={now} reload={reload} /> : tab === 'history' ? <History d={d} now={now} /> : <Overview d={d} now={now} since={since} reload={reload} />}
      </div>
    </div>
  );
}
