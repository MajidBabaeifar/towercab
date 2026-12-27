// One item (UI-4, UI-8, UI-19..UI-21): what it is and where it stands, what it needs from you,
// then four views: Overview (the digest), Changes (the diff), Agents (terminals), History.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ago, age, api, clock, day, go, repoName, span, tokens, type Activity, type Detail, type ItemRepo, type Message, type SessionView, type State, type StepView } from './api.ts';
import { Md } from './md.tsx';
import { NeedsCard } from './needs.tsx';
import { Act, AfterPicker, Dot, Empty, Fold, Modal, Reason, sectionDot, Stepper, toast } from './parts.tsx';
import { PERMISSION_NAMES, Term } from './term.tsx';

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

type OpSpec = { action: string; title: string; text: string; arg?: { label: string; options?: { id: string; label: string }[]; placeholder?: string }; confirm: string; danger?: boolean };

function OpDialog({ d, state, spec, onClose, reload }: { d: Detail; state: State | null; spec: OpSpec; onClose: () => void; reload: () => void }) {
  const [arg, setArg] = useState(spec.arg?.options?.[0]?.id ?? '');
  const [reason, setReason] = useState('');
  // UI-32: the whole list, as it should be from now on
  const ordering = spec.action === 'run_after';
  const [after, setAfter] = useState((d.runs_after ?? []).map((a) => ({ id: a.id, label: a.label })));
  const run = async () => {
    await api('POST', `/api/items/${d.id}/op`, { action: spec.action, args: ordering ? after.map((a) => a.id) : spec.arg ? [arg] : [], reason: reason.trim() || `${spec.title.toLowerCase()} from the app`, rev: d.rev });
    toast(`${spec.title}: done`);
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
          <span>Why (optional, kept in the history)</span>
          <input value={reason} onInput={(e) => setReason((e.target as HTMLInputElement).value)} />
        </label>
      )}
      <div class="modal-f">
        <button onClick={onClose}>Cancel</button>
        <Act class={spec.danger ? 'danger' : 'primary'} disabled={!!spec.arg && !arg.trim()} onAct={run}>
          {spec.confirm}
        </Act>
      </div>
    </Modal>
  );
}

function opSpecs(d: Detail, state: State | null): OpSpec[] {
  const stages = d.progress.map((p) => p.phase);
  const stageIds = [...new Set(d.steps.map((s) => s.stage))];
  const steps = [...new Set(d.steps.filter((s) => s.stage === d.stage).map((s) => s.step))];
  const levels = state?.workflow?.levels ?? [];
  const notes = state?.workflow?.level_notes ?? {};
  const out: OpSpec[] = [];
  if (d.status === 'blocked') out.push({ action: 'resume', title: 'Try again', text: 'Runs the blocked step again from where it stopped.', confirm: 'Try again' });
  if (d.waits_for) {
    out.push({ action: 'run_after', title: 'Change what it runs after', text: 'It starts by itself when all of these are finished. With none left, it starts at once.', confirm: 'Change' });
    out.push({ action: 'start_now', title: 'Start now', text: 'Starts this item without waiting any longer. Its order cannot be changed after that.', confirm: 'Start now' });
  }
  if (steps.length) out.push({ action: 'rerun', title: 'Run a step again', text: 'Stops the step if it is running and starts it fresh.', arg: { label: 'Step', options: steps.map((s) => ({ id: s, label: s })) }, confirm: 'Run again' });
  if (stageIds.length > 1) out.push({ action: 'goto', title: 'Move to another stage', text: `Stages of this route: ${stages.join(' › ')}.`, arg: { label: 'Stage', options: stageIds.map((s) => ({ id: s, label: d.steps.find((x) => x.stage === s)?.stage_title ?? s })) }, confirm: 'Move' });
  if (levels.length) out.push({ action: 'set_autonomy', title: 'Change how much it does alone', text: 'The autonomy level decides which approvals wait for you.', arg: { label: 'Level', options: levels.map((l) => ({ id: l, label: notes[l] ? `${l}: ${notes[l]}` : l })) }, confirm: 'Change' });
  out.push({ action: 'upgrade', title: 'Use the latest flow', text: 'Moves this item onto the newest version of your flow file, keeping its place.', confirm: 'Use latest' });
  out.push({ action: 'note', title: 'Add a note', text: 'A note for yourself and the agents, kept in the history.', arg: { label: 'Note', placeholder: 'What should be remembered?' }, confirm: 'Add note' });
  out.push({ action: 'cancel', title: 'Cancel this item', text: 'Stops its agents and ends the item. Its branch and any pull request stay as they are.', confirm: 'Cancel item', danger: true });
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
          <RepoLink r={r} />
          {r.state === 'merged' && <span class="muted">Merged</span>}
          {r.state === 'open' && some && <span class="badge bad">Not merged</span>}
          {r.state === 'unchanged' && <span class="muted">No changes</span>}
        </li>
      ))}
    </ul>
  );
}

function RepoLink({ r }: { r: ItemRepo }) {
  if (!r.pull_request) return null;
  return (
    <a class="pill link-pill" href={r.pull_request} target="_blank" rel="noreferrer">
      Pull request #{r.pull_request.split('/').at(-1)} ↗
    </a>
  );
}

function Header({ d, state, reload, now }: { d: Detail; state: State | null; reload: () => void; now: number }) {
  const [menu, setMenu] = useState(false);
  const [spec, setSpec] = useState<OpSpec | null>(null);
  const final = FINAL.includes(d.status);
  const specs = useMemo(() => opSpecs(d, state), [d, state]);
  const note = state?.workflow?.level_notes[d.autonomy];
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
          <div class="menu">
            <button onClick={() => setMenu(!menu)} aria-haspopup="menu" aria-expanded={menu}>
              Actions ▾
            </button>
            {menu && (
              <div class="menu-list" role="menu" onMouseLeave={() => setMenu(false)}>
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
      <div class="item-meta">
        <span class={`state ${d.section}`}>{final ? d.status : d.section === 'your_move' ? 'Needs you' : d.section === 'waiting' ? 'Waiting' : 'Working'}</span>
        <span>
          {d.waits_for ? <Reason reason={d.reason} waits={d.waits_for} /> : final ? `ended ${ago(d.section_since, now)}` : `${d.stage_title}${d.visit > 1 ? `, visit ${d.visit}${d.max_visits !== 'unbounded' ? ` of ${d.max_visits}` : ''}` : ''}${d.attention ? '' : ` · ${d.reason}`}`}
        </span>
        {d.repo && !d.repos && <span class="pill">{repoName(d.repo)}</span>}
        <span class="pill" title={note ? `Level ${d.autonomy}: ${note}` : d.autonomy ? 'Level' : 'No level: asks you before every step'}>
          {d.autonomy || 'no level'}
        </span>
        {d.started_by && <span class="muted">Started by the schedule {d.started_by}</span>}
        {d.commands.mode && <span class="pill" title={d.commands.modes[d.commands.mode]}>commands: {d.commands.mode}</span>}
        {otherLinks(d).map((l) => (
          <a class="pill link-pill" href={l.url} target="_blank" rel="noreferrer">
            {l.label} ↗
          </a>
        ))}
        {d.usage.agent_ms > 60000 && (
          <span class="used" title={d.usage.known ? `Agents worked ${span(d.usage.agent_ms)} in all. They wrote ${d.usage.output.toLocaleString()} tokens over ${d.usage.turns} turns and read ${(d.usage.input + d.usage.cached).toLocaleString()} (${d.usage.cached.toLocaleString()} of them from cache).` : `Agents worked ${span(d.usage.agent_ms)} in all.`}>
            {span(d.usage.agent_ms)} of agent time{d.usage.known ? ` · ${tokens(d.usage.output)} tokens written` : ''}
          </span>
        )}
      </div>
      {d.repos && <Repos repos={d.repos} />}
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

function Result({ r, now }: { r: StepView; now: number }) {
  const running = ['running', 'queued', 'waiting'].includes(r.status);
  const tone = running ? 'run' : r.status === 'failed' ? 'bad' : r.outcome && r.outcome !== 'pass' ? 'other' : 'good';
  const label = running ? r.status : r.status === 'failed' ? 'failed' : r.outcome && r.outcome !== 'pass' ? r.outcome : 'done';
  // what a step did in each repository is in the header (UI-27)
  const outs = Object.entries(r.outputs).filter(([k]) => k !== 'outcome' && k !== 'repositories');
  return (
    <article class="result">
      <header>
        <span class={`badge ${tone}`}>{label}</span>
        <b>{r.step}</b>
        <span class="muted">
          {r.actor && r.actor !== r.step ? `${r.actor} · ` : ''}
          {r.attempt > 1 ? `try ${r.attempt} · ` : ''}
          {r.ended_at ? `${ago(r.ended_at, now)}, took ${age(r.started_at, r.ended_at).replace('now', 'under a minute')}` : `started ${ago(r.started_at, now)}`}
        </span>
        <span class="spacer" />
        {r.session && (
          <a class="link" href="#" onClick={(e) => { e.preventDefault(); dispatchEvent(new CustomEvent('tcb:session', { detail: r.session })); }}>
            Terminal
          </a>
        )}
      </header>
      {outs.map(([name, value]) => {
        const o = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
        if (!o) return <div class="kv"><span>{name}</span><Value v={value} /></div>;
        const verdict = typeof o.verdict === 'string' ? o.verdict : null;
        const lead = (['summary', 'notes', 'question', 'message'] as const).find((k) => typeof o[k] === 'string' && o[k]);
        const rest = Object.entries(o).filter(([k, v]) => k !== 'verdict' && k !== lead && !(Array.isArray(v) && !v.length) && v !== '' && v !== null);
        return (
          <div>
            {verdict && <span class={`badge ${verdict === 'pass' ? 'good' : 'bad'}`}>Verdict: {verdict}</span>}
            {lead && (
              <Fold lines={10}>
                <Md text={String(o[lead])} />
              </Fold>
            )}
            {rest.flatMap(([k, v]) => (k === 'pull_requests' ? Object.entries(v as Record<string, { title?: string; body?: string }>).map(([n, p]) => [`${n} pull request`, [p?.title, p?.body].filter(Boolean).join('\n\n')] as const) : [[k, v] as const])).map(([k, v]) => (
              <div class="kv">
                <span>{k.replace(/_/g, ' ')}</span>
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
        {msgs.map((m) => (
          <div class={`bubble ${m.from === 'you' ? 'mine' : ''} ${m.kind === 'question' && m.open ? 'open' : ''}`}>
            <div class="bubble-h">
              <b>{m.from === 'you' ? 'You' : m.from}</b>
              {m.kind === 'relayed' && <span class="muted"> to {m.to}</span>}
              <span class="muted"> · {ago(m.ts, now)}</span>
              {m.kind === 'question' && m.open && <span class="badge ask">waiting for you</span>}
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
              placeholder={`Message ${target.name}… it is typed into its terminal`}
              onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <div class="needs-actions">
              <button class="primary" disabled={!text.trim()} onClick={() => void send()}>
                Send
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
  return (
    <div class="page">
      {d.attention && <NeedsCard d={d} now={now} onDone={reload} />}

      {since > 0 && fresh.length > 0 && (
        <section class="block since">
          <h2>Since you last looked <span class="muted">{ago(since, now)}</span></h2>
          <ul class="timeline tight">
            {fresh.slice(-6).map((a) => (
              <Line a={a} now={now} />
            ))}
          </ul>
          {fresh.length > 6 && <a class="link" href={`#/${d.id}/history`}>and {fresh.length - 6} more in History</a>}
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
                      {a.item === null ? a.label : <a href={`#/${a.id}`}>{a.label}</a>}
                      {a.finished && <span class="muted"> · finished</span>}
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
        {groups.length === 0 && <Empty title="No step has reported yet">Results appear here as each step finishes.</Empty>}
        {groups.map(([entry, rs], i) => {
          const first = rs[0];
          const isOpen = open[entry] ?? i < 2;
          const bad = rs.some((r) => r.status === 'failed');
          return (
            <div class="group">
              <button class="group-h" onClick={() => setOpen({ ...open, [entry]: !isOpen })} aria-expanded={isOpen}>
                <span class="caret">{isOpen ? '▾' : '▸'}</span>
                <b>{first.stage_title}</b>
                {first.visit > 1 && <span class="muted">visit {first.visit}</span>}
                {!isOpen && <span class="muted">· {rs.length} {rs.length === 1 ? 'step' : 'steps'}{bad ? ', one failed' : ''}</span>}
              </button>
              {isOpen && rs.slice().reverse().map((r) => <Result r={r} now={now} />)}
            </div>
          );
        })}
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

function Changes({ d }: { d: Detail }) {
  // UI-27: one group per repository; an item with one repository has one group without a name
  const [groups, setGroups] = useState<{ name: string; files: FileDiff[] }[] | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setGroups(null);
    api<{ diff: string; repos?: { name: string; diff: string }[] }>('GET', `/api/items/${d.id}/diff`).then(
      (r) => setGroups((r.repos ?? [{ name: '', diff: r.diff }]).map((x) => ({ name: x.name, files: splitDiff(x.diff) }))),
      (e) => setErr((e as Error).message),
    );
  }, [d.id, d.rev]);
  if (err) return <div class="page"><Empty title="No changes to show">{err}</Empty></div>;
  if (!groups) return <div class="page"><div class="muted">Reading the changes…</div></div>;
  const files = groups.flatMap((g) => g.files);
  if (!files.length)
    return (
      <div class="page">
        <Empty title="No changes yet">{FINAL.includes(d.status) ? 'The workspace is gone now that the item has ended. The pull request has the changes.' : 'Nothing differs from the base branch so far.'}</Empty>
        {d.links.map((l) => (
          <a class="btn" href={l.url} target="_blank" rel="noreferrer">
            {l.label} ↗
          </a>
        ))}
      </div>
    );
  const big = files.length > 12;
  const id = (g: string, f: FileDiff) => `${g}:${f.path}`;
  return (
    <div class="page wide">
      <div class="changes-h">
        <b>{files.length} {files.length === 1 ? 'file' : 'files'} changed</b>
        <span class="add">+{sum(files, 'add')}</span>
        <span class="del">−{sum(files, 'del')}</span>
        <span class="muted">against the base branch{d.branch ? `, on ${d.branch}` : ''}</span>
        <span class="spacer" />
        <button class="small" onClick={() => setOpen(Object.fromEntries(groups.flatMap((g) => g.files.map((f) => [id(g.name, f), !Object.values(open).some(Boolean)]))))}>
          {Object.values(open).some(Boolean) ? 'Fold all' : 'Open all'}
        </button>
      </div>
      {groups.map((g) => {
        const repo = d.repos?.find((r) => r.name === g.name);
        return (
          <section class={g.name ? 'repo-changes' : ''}>
            {g.name && (
              <div class="repo-h">
                <h2>{g.name}</h2>
                {repo && <RepoLink r={repo} />}
                {g.files.length === 0 && <span class="muted">No changes</span>}
              </div>
            )}
            {g.files.map((f) => {
              const isOpen = open[id(g.name, f)] ?? !big;
              const total = Math.max(1, f.add + f.del);
              return (
                <div class="file">
                  <button class="file-h" onClick={() => setOpen({ ...open, [id(g.name, f)]: !isOpen })} aria-expanded={isOpen}>
                    <span class="caret">{isOpen ? '▾' : '▸'}</span>
                    <span class="path">{f.path}</span>
                    <span class="spacer" />
                    <span class="add">+{f.add}</span>
                    <span class="del">−{f.del}</span>
                    <span class="bar"><i style={{ width: `${(f.add / total) * 100}%` }} /></span>
                  </button>
                  {isOpen && (
                    <pre class="diff">
                      {f.lines.slice(0, 1500).map((l) => (
                        <div class={l.startsWith('+') ? 'a' : l.startsWith('-') ? 'd' : l.startsWith('@@') ? 'h' : ''}>{l || ' '}</div>
                      ))}
                      {f.lines.length > 1500 && <div class="h">… {f.lines.length - 1500} more lines</div>}
                    </pre>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------ agents

function roleText(s: SessionView): string {
  if (s.role === 'coordinator') return 'answers questions about this item';
  if (s.role === 'helper') return 'read-only helper';
  if (s.role === 'step') return s.actor && s.actor !== s.name ? s.actor : 'agent';
  return s.role;
}

function Agents({ d, session, now, reload }: { d: Detail; session?: string; now: number; reload: () => void }) {
  // the latest session of each name; older runs of the same step fold under "earlier"
  const latest = useMemo(() => {
    const m = new Map<string, SessionView>();
    for (const s of d.sessions) m.set(s.name, s);
    return [...m.values()].sort((a, b) => Number(b.live) - Number(a.live) || b.started_at - a.started_at);
  }, [d.sessions]);
  const coord = d.sessions.find((s) => s.role === 'coordinator');
  const chosen = d.sessions.find((s) => s.id === session) ?? latest.find((s) => s.glyph === 'needs_you') ?? latest.find((s) => s.live) ?? latest[0];
  return (
    <div class="agents">
      <aside class="agent-list">
        {latest.map((s) => (
          <a class={`agent ${chosen?.id === s.id ? 'sel' : ''}`} href={`#/${d.id}/agents/${s.id}`}>
            <Dot s={s.glyph} />
            <div>
              <div class="agent-n">{s.name}</div>
              <div class="muted">
                {roleText(s)} · {s.live ? `running ${age(s.started_at, now).replace('now', 'just now')}` : s.ended_at ? `ended ${ago(s.ended_at, now)}` : s.glyph}
              </div>
              {s.sandboxed && (
                <div class="muted" title="This agent runs in the sandbox: it can write only its workspace, and it cannot read your keys and sign-ins.">
                  sandboxed
                </div>
              )}
              {s.usage && s.usage.turns > 0 && (
                <div class="muted" title={`${s.usage.model ?? 'model unknown'} · read ${(s.usage.input + s.usage.cached).toLocaleString()} tokens`}>
                  {s.usage.turns} turns · {tokens(s.usage.output)} tokens written
                </div>
              )}
            </div>
          </a>
        ))}
        {d.coordinator.configured && !coord && !d.waits_for && !FINAL.includes(d.status) && (
          <div class="agent-cta">
            <p class="muted">Want to talk this item through, or have something done for you? Start its coordinator. It knows the item and can act on your word.</p>
            <Act onAct={() => api<{ session: string }>('POST', `/api/items/${d.id}/coordinator`).then((r) => { reload(); go(`/${d.id}/agents/${r.session}`); })}>Start the coordinator</Act>
          </div>
        )}
      </aside>
      {chosen ? (
        <div class="agent-main">
          {/* a question asked through tcb shows only as a folded line in the terminal: say it in full here */}
          {d.attention?.kind === 'question' && d.attention.session === chosen.id && (
            <div class="agent-ask">
              <NeedsCard d={d} now={now} onDone={reload} />
            </div>
          )}
          <Term key={chosen.id} session={chosen.id} view={chosen} />
        </div>
      ) : <div class="page"><Empty title="No agent has started yet">Terminals appear here as soon as a step starts.</Empty></div>}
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
  const days = useMemo(() => {
    const m = new Map<string, Activity[]>();
    for (const a of d.activity.slice().reverse()) {
      const k = day(a.ts, now);
      m.set(k, [...(m.get(k) ?? []), a]);
    }
    return [...m.entries()];
  }, [d.activity, now]);
  return (
    <div class="page">
      {days.length === 0 && <Empty title="Nothing has happened yet" />}
      {days.map(([k, list]) => (
        <section class="block">
          <h2>{k}</h2>
          <ul class="timeline">
            {list.map((a) => (
              <Line a={a} now={now} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// ------------------------------------------------------------ the item

export const ITEM_TABS = [
  { id: 'overview', title: 'Overview' },
  { id: 'changes', title: 'Changes' },
  { id: 'agents', title: 'Agents' },
  { id: 'history', title: 'History' },
];

export function ItemView({ d, state, tab, session, now, since, reload }: { d: Detail; state: State | null; tab: string; session?: string; now: number; since: number; reload: () => void }) {
  useEffect(() => {
    const onSession = (e: Event) => go(`/${d.id}/agents/${(e as CustomEvent<string>).detail}`);
    addEventListener('tcb:session', onSession);
    return () => removeEventListener('tcb:session', onSession);
  }, [d.id]);
  const live = d.sessions.filter((s) => s.live).length;
  return (
    <div class="item">
      <Header d={d} state={state} reload={reload} now={now} />
      <nav class="tabs" role="tablist">
        {ITEM_TABS.map((t, i) => (
          <a role="tab" aria-selected={tab === t.id} class={tab === t.id ? 'sel' : ''} href={`#/${d.id}/${t.id}`} title={`Alt+${i + 1}`}>
            {t.title}
            {t.id === 'agents' && live > 0 && <span class="count">{live}</span>}
            {t.id === 'overview' && d.attention && <span class="count you">1</span>}
          </a>
        ))}
      </nav>
      <div class="item-body">
        {tab === 'changes' ? <Changes d={d} /> : tab === 'agents' ? <Agents d={d} session={session} now={now} reload={reload} /> : tab === 'history' ? <History d={d} now={now} /> : <Overview d={d} now={now} since={since} reload={reload} />}
      </div>
    </div>
  );
}
