// The Towercab page (specs/ui.md): a rail with every item by who has to act, and on the right
// either the home page (what needs you, what is moving, what finished) or one item.

import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import { render } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { notices, type Needs } from '../../desktop/notices.mjs';
import { age, api, besideStage, conn, connect, go, listeners, parseHash, readFilter, repoNames, writeFilter, type Detail, type Msg, type Row, type State } from './api.ts';
import { SeveralRepos } from './needs.tsx';
import { Home, Schedules } from './home.tsx';
import { Observability } from './observability.tsx';
import { ITEM_TABS, ItemView } from './item.tsx';
import { Act, AfterPicker, Dot, Kbd, Modal, Reason, sectionDot, Stepper, Toasts, toast, useMore, words } from './parts.tsx';
import './style.css';

// the desktop window shows the notifications itself; in a browser the page does
const desktop = (window as { towercab?: { needsYou(items: Needs[]): void; onOpen(open: (key: string) => void): void } }).towercab;
desktop?.onOpen((key) => go(`/${key}`));
const browserNotices = notices((item) => {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return null;
  const n = new Notification(item.title, { body: `Needs you: ${item.reason}`, tag: item.key });
  n.onclick = () => {
    focus();
    go(`/${item.key}`);
  };
  n.onclose = () => browserNotices.gone(item.key, n);
  return n;
});
// a page that is gone cannot take them back later
addEventListener('pagehide', () => browserNotices.clear());

const SEEN = 'tcb.seen';
const readSeen = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(SEEN) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
};

// ------------------------------------------------------------ rail

function RailRow({ r, sel, now, unread }: { r: Row; sel: boolean; now: number; unread: boolean }) {
  return (
    <a class={`row ${sel ? 'sel' : ''} ${r.section}`} href={`#/${r.key}`} title={`${r.title}\n${r.waits_for ? '' : `${r.stage_title ?? r.status}: `}${besideStage(r.stage_title, r.reason)}`}>
      <Dot s={sectionDot(r.section, r.status)} />
      <div class="row-main">
        <div class="row-t">
          <span class="title">{r.title}</span>
          {unread && <span class="unread" title="Changed since you last looked" />}
          <span class="age">{age(r.section === 'done' ? r.updated_at : r.section_since, now)}</span>
        </div>
        <div class="row-s">
          <span class="key">{r.ext_key ?? r.key}</span>
          {r.section === 'done' ? (
            <>
              <span>{words(r.status)}</span>
              {r.repo && <span>{repoNames(r).join(', ')}</span>}
            </>
          ) : (
            <>
              {!r.waits_for && (
                <span class="row-stage">
                  {r.stage_title}
                  {r.visit > 1 && ` ×${r.visit}`}
                </span>
              )}
              <span><Reason reason={besideStage(r.stage_title, r.reason)} waits={r.waits_for} /></span>
            </>
          )}
        </div>
        {r.section !== 'done' && <Stepper progress={r.progress} compact />}
      </div>
    </a>
  );
}

/** One section's rows. A long one starts short (UI-35), then offers the finished ones left out at first (CLI-13). */
function RailRows({ list, older, showOlder, onOlder, item, now, seen }: { list: Row[]; older: number; showOlder: boolean; onOlder: () => void; item?: string; now: number; seen: Record<string, number> }) {
  const { shown, more } = useMore(list, 20, list.findIndex((r) => r.key === item));
  return (
    <>
      {shown.map((r) => (
        <RailRow key={r.key} r={r} sel={item === r.key} now={now} unread={r.section !== 'done' && item !== r.key && r.updated_at > (seen[r.key] ?? r.created_at)} />
      ))}
      {more ||
        (older > 0 && (
          <button class="link more" onClick={onOlder}>
            {showOlder ? 'Hide older' : `Show ${older} older`}
          </button>
        ))}
    </>
  );
}

// ------------------------------------------------------------ new item (UI-3)

function NewItem({ state, onClose }: { state: State; onClose: () => void }) {
  const manual = state.system.sources.filter((s) => s.kind === 'manual');
  const [title, setTitle] = useState('');
  const [source, setSource] = useState(manual[0]?.id ?? '');
  const [repo, setRepo] = useState('');
  const [level, setLevel] = useState('');
  const [after, setAfter] = useState<{ id: string; label: string }[]>([]);
  const notes = state.workflow?.level_notes ?? {};
  const chosen = manual.find((s) => s.id === source);
  const asks = (k: string) => !chosen || chosen.choose.includes(k);
  const create = async () => {
    const d = await api<Detail>('POST', '/api/items', { title: title.trim(), source: source || undefined, repo: (asks('repo') && repo.trim()) || undefined, autonomy: (asks('autonomy') && level) || undefined, after: after.length ? after.map((a) => a.id) : undefined });
    onClose();
    toast(`Created ${d.id}`);
    // an item that asks for nothing here is talked through with its agent: open the terminal
    go(chosen && !chosen.choose.length && !d.waits_for ? `/${d.id}/agents` : `/${d.id}`);
  };
  return (
    <Modal title="New item" onClose={onClose}>
      <label class="field">
        <span>What do you want?</span>
        <textarea
          rows={3}
          value={title}
          placeholder="One line is enough"
          onInput={(e) => setTitle((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && title.trim()) void create().catch(() => {});
          }}
        />
      </label>
      {manual.length > 1 && (
        <div class="choices" role="radiogroup" aria-label="How to start">
          {manual.map((s) => (
            <label class={`choice ${source === s.id ? 'sel' : ''}`}>
              <input type="radio" name="new-source" checked={source === s.id} onChange={() => setSource(s.id)} />
              <span>
                <b>{s.title}</b>
                {s.description && <span class="muted">{s.description}</span>}
              </span>
            </label>
          ))}
        </div>
      )}
      <div class="field-row">
        {asks('repo') && <label class="field">
          <span>Repository</span>
          {/* WF-27: any repository by name; the flow's own names are suggestions */}
          <input list="new-repos" value={repo} placeholder="Decide later, or github:owner/name" onInput={(e) => setRepo((e.target as HTMLInputElement).value)} />
          <datalist id="new-repos">
            {state.system.repos.map((r) => (
              <option value={r} />
            ))}
          </datalist>
          <SeveralRepos />
        </label>}
        {asks('autonomy') && <label class="field">
          <span>Level</span>
          <select value={level} onChange={(e) => setLevel((e.target as HTMLSelectElement).value)}>
            <option value="">{state.workflow?.default_level ? `Default (${state.workflow.default_level})` : 'None: asks you before every step'}</option>
            {(state.workflow?.levels ?? []).map((l) => (
              <option value={l}>{l}</option>
            ))}
          </select>
        </label>}
      </div>
      {asks('autonomy') && level && notes[level] && <p class="muted">{notes[level]}</p>}
      <AfterPicker state={state} value={after} onChange={setAfter} />
      {state.system.schedules.length > 0 && (
        <div class="field">
          <span>Or start a schedule now</span>
          <Schedules list={state.system.schedules} onStart={onClose} />
        </div>
      )}
      <div class="modal-f">
        <span class="muted hint">Ctrl+Enter</span>
        <button onClick={onClose}>Cancel</button>
        <Act class="primary" disabled={!title.trim()} onAct={create}>
          Create item
        </Act>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ command palette (UI-22)

type Cmd = { id: string; title: string; hint?: string; key?: string; group: string; run: () => void; dot?: string };

function Palette({ cmds, onClose }: { cmds: Cmd[]; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const list = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return cmds.filter((c) => words.every((w) => `${c.title} ${c.key ?? ''} ${c.hint ?? ''} ${c.group}`.toLowerCase().includes(w)));
  }, [q, cmds]);
  useEffect(() => setAt(0), [q]);
  const { shown, more } = useMore(list, 40, at);
  const ref = useRef<HTMLDivElement>(null);
  // only the keys scroll the list: under the mouse nothing moves (UI-35)
  const keyed = useRef(false);
  useEffect(() => {
    if (keyed.current) ref.current?.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    keyed.current = false;
  }, [at]);
  const run = (c?: Cmd) => {
    if (!c) return;
    onClose();
    c.run();
  };
  return (
    <div class="scrim top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div class="palette" role="dialog" aria-label="Search and commands">
        <input
          autofocus
          ref={(el) => el?.focus()}
          value={q}
          placeholder="Search items and commands"
          onInput={(e) => setQ((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); keyed.current = true; setAt(Math.min(list.length - 1, at + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); keyed.current = true; setAt(Math.max(0, at - 1)); }
            else if (e.key === 'Enter') run(list[at]);
            else if (e.key === 'Escape') onClose();
          }}
        />
        <div class="palette-list" ref={ref}>
          {list.length === 0 && <div class="muted pad">No item or command matches.</div>}
          {shown.map((c, i) => (
            <>
              {(i === 0 || list[i - 1].group !== c.group) && <div class="palette-g">{c.group}</div>}
              <button class={i === at ? 'sel' : ''} onMouseEnter={() => setAt(i)} onClick={() => run(c)}>
                {c.dot && <Dot s={c.dot} />}
                <span class="title">{c.title}</span>
                {c.key && <span class="key">{c.key}</span>}
                {c.hint && <span class="muted">{c.hint}</span>}
              </button>
            </>
          ))}
          {more}
        </div>
      </div>
    </div>
  );
}

function Help({ onClose }: { onClose: () => void }) {
  const keys: [string, string][] = [
    ['Ctrl K', 'Search items and commands'],
    ['Ctrl Shift Y', 'Next item that needs you'],
    ['Ctrl Shift ↑ ↓', 'Previous or next item'],
    ['Ctrl Shift H', 'Today'],
    ['Alt 1 … 4', 'Overview, Changes, Agents, History'],
    ['Alt 5', 'Artifacts, when the item has any'],
    ['Ctrl Enter', 'Send a reply'],
    ['N', 'New item (when not typing)'],
    ['?', 'This list (when not typing)'],
  ];
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose}>
      <table class="keys">
        {keys.map(([k, t]) => (
          <tr>
            <td><Kbd k={k} /></td>
            <td>{t}</td>
          </tr>
        ))}
      </table>
      <p class="muted">Those with Ctrl+Shift or Alt also work in a terminal.</p>
    </Modal>
  );
}

// ------------------------------------------------------------ app

function App() {
  const [state, setState] = useState<State | null>(null);
  const [route, setRoute] = useState(parseHash());
  const [detail, setDetail] = useState<Detail | null>(null);
  const [missing, setMissing] = useState('');
  const [width, setWidth] = useState(Number(localStorage.getItem('tcb.rail') ?? 320));
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ done: true });
  const [showOlder, setShowOlder] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [up, setUp] = useState(true);
  const [dialog, setDialog] = useState<'new' | 'palette' | 'help' | null>(null);
  const [theme, setTheme] = useState(localStorage.getItem('tcb.theme') ?? 'auto');
  const [filter, setFilter] = useState(readFilter);
  const [railOpen, setRailOpen] = useState(false);
  // when you last looked at each item and at the home page, kept in this browser (UI-21)
  const [seen, setSeen] = useState(readSeen);
  const since = useRef<{ key: string; ts: number }>({ key: '', ts: 0 });

  // also after Back, which returns to an address with the filter of that time
  useEffect(() => writeFilter(filter), [filter, route]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('tcb.theme', theme);
  }, [theme]);

  const load = useCallback(async () => {
    const s = await api<State>('GET', '/api/state').catch(() => null);
    if (s) setState(s);
    const r = parseHash();
    if (r.item) {
      try {
        setDetail(await api<Detail>('GET', `/api/items/${r.item}`));
        setMissing('');
      } catch (e) {
        setDetail(null);
        setMissing((e as Error).message);
      }
    } else setDetail(null);
  }, []);

  useEffect(() => {
    connect();
    const onMsg = (m: Msg) => {
      if (m.t === 'changed') void load();
      if (m.t === 'conn') setUp(conn.up);
    };
    listeners.add(onMsg);
    const onHash = () => {
      setRoute(parseHash());
      void load();
    };
    const onNew = () => setDialog('new');
    addEventListener('hashchange', onHash);
    // Back to an address with another filter fires no hashchange
    addEventListener('popstate', onHash);
    addEventListener('tcb:new', onNew);
    const tick = setInterval(() => setNow(Date.now()), 15000);
    void load();
    return () => {
      listeners.delete(onMsg);
      removeEventListener('hashchange', onHash);
      removeEventListener('popstate', onHash);
      removeEventListener('tcb:new', onNew);
      clearInterval(tick);
    };
  }, [load]);

  // remember when you looked: the view shows what is new against the visit before this one
  const viewKey = route.item ?? (route.page ? `@${route.page}` : '@home');
  if (since.current.key !== viewKey) since.current = { key: viewKey, ts: seen[viewKey] ?? 0 };
  useEffect(() => {
    const mark = () => {
      const next = { ...readSeen(), [viewKey]: Date.now() };
      localStorage.setItem(SEEN, JSON.stringify(next));
      setSeen(next);
    };
    const t = setTimeout(mark, 1500);
    return () => {
      clearTimeout(t);
      mark();
    };
  }, [viewKey]);

  useEffect(() => {
    document.title = state?.your_move ? `(${state.your_move}) Towercab` : 'Towercab';
  }, [state?.your_move]);

  // notifications (UI-10) and the number on the icon (UI-59)
  useEffect(() => {
    if (!state) return;
    const list = (state.sections.find((s) => s.id === 'your_move')?.items ?? []).map((r) => ({ key: r.key, title: r.title, reason: r.reason }));
    if (desktop) desktop.needsYou(list);
    else browserNotices.update(list);
  }, [state]);

  const match = useCallback((r: Row) => !filter.trim() || `${r.title} ${r.key} ${r.ext_key ?? ''} ${(r.repos ?? [r.repo ?? '']).join(' ')} ${r.stage_title ?? ''}`.toLowerCase().includes(filter.trim().toLowerCase()), [filter]);
  const shown = useCallback((s: State['sections'][number]) => (showOlder || filter ? s.items : s.items.filter((r) => !r.old)).filter(match), [showOlder, filter, match]);
  const rows = useMemo(() => (state?.sections ?? []).flatMap((s) => (collapsed[s.id] && !filter ? [] : shown(s))), [state, collapsed, shown, filter]);
  const yourMove = state?.sections.find((s) => s.id === 'your_move')?.items ?? [];
  const nextNeed = useCallback(() => {
    const at = yourMove.findIndex((x) => x.key === route.item);
    const next = yourMove[at + 1] ?? yourMove[0];
    go(next && next.key !== route.item ? `/${next.key}` : '/');
  }, [yourMove, route.item]);

  // shortcuts (UI-6): Ctrl+Shift and Alt ones also work inside a terminal
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable || !!el.closest('.term'));
      const k = e.key.toLowerCase();
      let handled = true;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && k === 'k') setDialog(dialog === 'palette' ? null : 'palette');
      else if (e.ctrlKey && e.shiftKey && k === 'y') nextNeed();
      else if (e.ctrlKey && e.shiftKey && k === 'h') go('/');
      else if (e.ctrlKey && e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        const idx = rows.findIndex((r) => r.key === route.item);
        const next = rows[e.key === 'ArrowDown' ? idx + 1 : Math.max(0, idx - 1)];
        if (next) go(`/${next.key}`);
      } else if (e.altKey && /^Digit[1-5]$/.test(e.code) && route.item) {
        const tab = ITEM_TABS.find((t) => t.key === Number(e.code.slice(5)));
        if (tab && (tab.id !== 'artifacts' || detail?.artifacts)) go(`/${route.item}/${tab.id}`);
      }
      else if (!typing && !dialog && !e.ctrlKey && !e.metaKey && !e.altKey && k === 'n') setDialog('new');
      else if (!typing && !dialog && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === '?') setDialog('help');
      else handled = false;
      if (handled) e.preventDefault();
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, [rows, route, dialog, nextNeed, detail]);

  const startResize = (e: MouseEvent) => {
    const x0 = e.clientX;
    const w0 = width;
    let w = w0;
    const move = (m: MouseEvent) => {
      w = Math.max(240, Math.min(innerWidth * 0.5, w0 + m.clientX - x0));
      setWidth(w);
    };
    const upFn = () => {
      removeEventListener('mousemove', move);
      removeEventListener('mouseup', upFn);
      localStorage.setItem('tcb.rail', String(w));
    };
    addEventListener('mousemove', move);
    addEventListener('mouseup', upFn);
  };

  const cmds = useMemo<Cmd[]>(() => {
    const out: Cmd[] = [
      { id: 'home', group: 'Go to', title: 'Today', hint: 'Ctrl Shift H', run: () => go('/') },
      { id: 'next', group: 'Go to', title: 'Next item that needs you', hint: 'Ctrl Shift Y', run: nextNeed },
      { id: 'observability', group: 'Go to', title: 'Observability', run: () => go('/observability') },
      { id: 'new', group: 'Do', title: 'New item', hint: 'N', run: () => setDialog('new') },
      { id: 'theme', group: 'Do', title: `Switch to the ${theme === 'light' ? 'dark' : 'light'} theme`, run: () => setTheme(theme === 'light' ? 'dark' : 'light') },
      { id: 'notify', group: 'Do', title: 'Turn on desktop notifications', hint: typeof Notification !== 'undefined' ? Notification.permission : 'not available', run: () => void Notification?.requestPermission() },
      { id: 'keys', group: 'Do', title: 'Show keyboard shortcuts', hint: '?', run: () => setDialog('help') },
    ];
    if (detail && !['done', 'dropped', 'cancelled'].includes(detail.status)) {
      const op = (action: string, title: string) => out.push({ id: `op-${action}`, group: `This item (${detail.key ?? detail.id})`, title, run: () => dispatchEvent(new CustomEvent('tcb:op', { detail: action })) });
      if (detail.status === 'blocked') op('resume', 'Try again');
      if (detail.waits_for) {
        op('run_after', 'Change what it runs after');
        op('start_now', 'Start now');
      } else {
        if (detail.can_line_up) op('run_after', detail.runs_after ? 'Change what it runs after' : 'Set what it runs after');
        op('rerun', 'Run a step again');
      }
      op('set_autonomy', 'Change its level');
      op('note', 'Add a note');
      op('cancel', 'Cancel this item');
    }
    for (const s of state?.sections ?? [])
      for (const r of s.items) out.push({ id: r.key, group: s.title, title: r.title, key: r.ext_key ?? r.key, hint: r.stage_title ?? words(r.status), dot: sectionDot(r.section, r.status), run: () => go(`/${r.key}`) });
    return out;
  }, [state, detail, theme, nextNeed]);

  const canNotify = typeof Notification !== 'undefined' && Notification.permission === 'default';
  return (
    <div class="shell">
      <button class="rail-toggle" onClick={() => setRailOpen(!railOpen)} aria-label="Show or hide the list of items" aria-expanded={railOpen}>
        ☰{(state?.your_move ?? 0) > 0 && <span class="count you">{state?.your_move}</span>}
      </button>
      <aside class={`rail ${railOpen ? 'open' : ''}`} style={{ width: `${width}px` }} onClick={(e) => (e.target as HTMLElement).closest('a') && setRailOpen(false)}>
        <div class="brand">
          <svg viewBox="0 0 32 32" width="24" height="24" aria-hidden="true">
            <rect width="32" height="32" rx="9" fill="#4338ca" />
            <path d="M11 25h10M13.5 25l1-9h3l1 9" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" />
            <rect x="11.5" y="11" width="9" height="5" rx="1.5" fill="#fff" />
            <path d="M9 8.5a9 9 0 0 1 14 0" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round" opacity=".7" />
          </svg>
          <span class="brand-n">Towercab</span>
          <span class="spacer" />
          <button class="ghost icon" onClick={() => setDialog('help')} title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts">
            ?
          </button>
          <button class="ghost icon" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')} title="Switch between light and dark" aria-label="Switch theme">
            {theme === 'light' ? '☾' : '☀'}
          </button>
        </div>
        <button class="search" onClick={() => setDialog('palette')}>
          <span>Search or run a command</span>
          <Kbd k="Ctrl K" />
        </button>
        <a class={`nav ${!route.item && !route.page ? 'sel' : ''}`} href="#/">
          <span>Today</span>
          <span class="spacer" />
          {(state?.your_move ?? 0) > 0 && <span class="count you" title={`${state?.your_move} ${state?.your_move === 1 ? 'needs' : 'need'} you`}>{state?.your_move}</span>}
          {(state?.running.length ?? 0) > 0 && <span class="count" title={`${state?.running.length} in progress`}>{state?.running.length}</span>}
        </a>
        <a class={`nav ${route.page === 'observability' ? 'sel' : ''}`} href="#/observability">
          <span>Observability</span>
        </a>
        {state?.invalid && (
          <div class="banner bad" role="alert">
            <b>Your flow file has an error.</b> The last good version keeps running. Fix it, then run <code>tcb reload</code>.
            <pre>{state.invalid.slice(0, 4).join('\n')}</pre>
          </div>
        )}
        {state?.stale && <div class="banner">{words(state.stale)}</div>}
        {!up && <div class="banner bad" role="alert">Lost the connection to Towercab. Trying again… If this stays, run <code>tcb start</code>.</div>}
        <div class="rail-filter">
          <input value={filter} placeholder="Filter items" aria-label="Filter items" onInput={(e) => setFilter((e.target as HTMLInputElement).value)} />
        </div>
        <div class="queue">
          {filter && state && !rows.length && <div class="queue-empty">No item matches.</div>}
          {state?.sections.map((s) => {
            const older = s.items.filter((r) => r.old).length;
            const list = shown(s);
            const closed = collapsed[s.id] && !filter;
            if (filter && !list.length) return null;
            return (
              <section key={s.id}>
                <button class="queue-h" onClick={() => setCollapsed({ ...collapsed, [s.id]: !collapsed[s.id] })} aria-expanded={!closed}>
                  <span class="caret">{closed ? '▸' : '▾'}</span>
                  <span>{s.title}</span>
                  <span class={`count ${s.id === 'your_move' && list.length ? 'you' : ''}`}>{list.length}</span>
                </button>
                {!closed && list.length === 0 && <div class="queue-empty">None</div>}
                {!closed && <RailRows key={filter} list={list} older={filter ? 0 : older} showOlder={showOlder} onOlder={() => setShowOlder(!showOlder)} item={route.item} now={now} seen={seen} />}
              </section>
            );
          })}
        </div>
        {canNotify && (
          <button class="link notify" onClick={() => void Notification.requestPermission().then(() => setNow(Date.now()))}>
            Notify me when something needs me
          </button>
        )}
        <button class="new" onClick={() => setDialog('new')}>
          New item <Kbd k="N" />
        </button>
      </aside>
      <div class="resizer" onMouseDown={startResize} />
      <main>
        {route.item ? (
          detail ? (
            <>
              {(() => {
                // UI-26: after you have dealt with this one, the next thing that needs you is one step away
                const others = yourMove.filter((r) => r.key !== route.item);
                if (!others.length || detail.attention) return null;
                return (
                  <a class="next-up" href={`#/${others[0].key}`}>
                    <span class="count you">{others.length}</span>
                    <span>
                      {others.length === 1 ? 'other item needs you' : 'other items need you'}. Next: <b>{others[0].title}</b>
                    </span>
                    <span class="spacer" />
                    <Kbd k="Ctrl Shift Y" />
                  </a>
                );
              })()}
              <ItemView d={detail} state={state} tab={route.tab ?? 'overview'} session={route.session} now={now} since={since.current.ts} reload={() => void load()} />
            </>
          ) : (
            <div class="page">{missing ? <div class="empty"><div class="empty-t">{/^no item\b/.test(missing) ? `There is no item ${route.item}` : `Can't open ${route.item}`}</div>{!/^no item\b/.test(missing) && <div>{missing}</div>}<a class="btn" href="#/">Open Today</a></div> : <div class="muted">Loading…</div>}</div>
          )
        ) : route.page === 'observability' ? (
          <Observability view={route.view ?? {}} />
        ) : state ? (
          <Home state={state} now={now} reload={() => void load()} seenAt={since.current.ts} />
        ) : (
          <div class="page"><div class="muted">{up ? 'Loading…' : 'Waiting for Towercab…'}</div></div>
        )}
      </main>
      {dialog === 'new' && state && <NewItem state={state} onClose={() => setDialog(null)} />}
      {dialog === 'palette' && <Palette cmds={cmds} onClose={() => setDialog(null)} />}
      {dialog === 'help' && <Help onClose={() => setDialog(null)} />}
      <Toasts />
    </div>
  );
}

render(<App />, document.getElementById('app') as HTMLElement);
