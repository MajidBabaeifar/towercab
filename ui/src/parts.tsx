// Small shared pieces: state dots, the stage stepper, buttons that show they are working, dialogs.

import type { ComponentChildren } from 'preact';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { findItems, go, type After, type Glyph, type Progress, type State } from './api.ts';

const DOT_TITLE: Record<string, string> = { needs_you: 'needs you', working: 'working', idle: 'quiet', waiting: 'waiting', done: 'done', asleep: 'asleep', crashed: 'stopped unexpectedly', stopped: 'stopped' };
export function Dot({ s }: { s: Glyph | 'waiting' | 'stopped' | string }) {
  return <span class={`dot ${s}`} role="img" title={DOT_TITLE[s] ?? s} aria-label={DOT_TITLE[s] ?? s} />;
}

/** "rework_needed" as a person reads it: "Rework needed". */
export const words = (s: string) => {
  const t = s.replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

export function sectionDot(section: string, status: string): string {
  if (section === 'your_move') return 'needs_you';
  if (section === 'agent_working') return 'working';
  if (section === 'waiting') return 'waiting';
  return status === 'done' ? 'done' : 'stopped';
}

/** UI-34: a second explanation behind the words it explains. It opens by click, tap or keyboard, over
 * the page, so nothing moves; Escape or a click elsewhere closes it. */
export function Hint({ text, children }: { text: string; children: ComponentChildren }) {
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLSpanElement>(null);
  const place = (e: Event) => {
    const [b, p] = [btn.current, pop.current];
    if (!b || !p || (e as ToggleEvent).newState !== 'open') return;
    const at = b.getBoundingClientRect();
    const [w, h] = [p.offsetWidth, p.offsetHeight];
    p.style.left = `${Math.max(12, Math.min(at.left, innerWidth - w - 12))}px`;
    p.style.top = `${at.bottom + 6 + h > innerHeight ? Math.max(12, at.top - h - 6) : at.bottom + 6}px`;
  };
  return (
    <>
      <button ref={btn} type="button" class="hint-b" popovertarget={id} aria-describedby={id}>
        {children}
      </button>
      <span ref={pop} id={id} popover="auto" class="hint-p" onToggle={place}>
        {text}
      </span>
    </>
  );
}

/** UI-35: a long list starts short; Show more adds the next part. `upTo` is always among those shown. */
export function useMore<T>(list: T[], first: number, upTo = -1): { shown: T[]; more: ComponentChildren } {
  const [n, setN] = useState(first);
  const size = Math.max(n, upTo + 1);
  return {
    shown: list.slice(0, size),
    more: list.length > size && (
      <button class="link more" onClick={() => setN(size + Math.max(first, 20))}>
        Show more
      </button>
    ),
  };
}

/** The stages of the item's route in order: done, current, still to come; a gate is where you decide. */
export function Stepper({ progress, compact }: { progress: Progress[]; compact?: boolean }) {
  if (!progress.length) return null;
  if (compact)
    return (
      <div class="strip" aria-hidden="true">
        {progress.map((p) => (
          <i class={p.state} title={`${p.phase}: ${p.state === 'todo' ? 'to come' : p.state}`} />
        ))}
      </div>
    );
  return (
    <ol class="stepper">
      {progress.map((p, i) => (
        <li class={p.state} aria-current={p.state === 'current' ? 'step' : undefined}>
          <span class="n">{p.state === 'done' ? '✓' : i + 1}</span>
          {p.gate ? <Hint text="You decide at this stage.">{p.phase}</Hint> : <span>{p.phase}</span>}
        </li>
      ))}
    </ol>
  );
}

/** UI-31, WF-38: one thing an item runs after. An item links to itself and a ticket without one to its page;
 * an item that wrote a ticket is two links. `inRow`: inside a row that may be a link itself, so no `<a>`. */
export function AfterLinks({ a, inRow }: { a: After; inRow?: boolean }) {
  const text = a.wrote ? a.id : a.label;
  const open = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    if (a.item !== null) go(`/WI-${a.item}`);
    else window.open(a.url, '_blank', 'noreferrer');
  };
  return (
    <>
      {a.item === null && !a.url ? (
        text
      ) : inRow ? (
        <span class="to-item" role="link" tabIndex={0} onClick={open} onKeyDown={(e) => e.key === 'Enter' && open(e)}>
          {text}
        </span>
      ) : a.item !== null ? (
        <a href={`#/WI-${a.item}`}>{text}</a>
      ) : (
        <a href={a.url} target="_blank" rel="noreferrer">
          {text}
        </a>
      )}
      {a.wrote && (
        <>
          , which wrote <AfterLinks a={a.wrote} inRow={inRow} />
        </>
      )}
    </>
  );
}

/** UI-31: why a row is where it is, with links to what it waits for. */
export function Reason({ reason, waits, start }: { reason: string; waits?: After[]; start?: boolean }) {
  if (!waits?.length) return <>{reason}</>;
  return (
    <>
      {start ? 'Waits' : 'waits'} for{' '}
      {waits.map((w, i) => (
        <>
          {i > 0 && '; '}
          <AfterLinks a={w} inRow />
        </>
      ))}
    </>
  );
}

/** UI-32, UI-51: one row to pick: an unfinished item, or a ticket without an item and why it has none. */
type Choice = { id: number; key: string; ext_key: string | null; title: string; label: string; why?: string };

/** UI-32: pick the unfinished items this one runs after, and tickets that have no item yet (UI-51). */
export function AfterPicker({ state, value, onChange, self }: { state: State | null; value: { id: string; label: string }[]; onChange: (v: { id: string; label: string }[]) => void; self?: string }) {
  const items = (state?.sections ?? []).filter((s) => s.id !== 'done').flatMap((s) => s.items);
  const rows: Choice[] = [
    ...items.sort((a, b) => b.id - a.id).map((r) => ({ id: r.id, key: r.key, ext_key: r.ext_key, title: r.title, label: `${r.key}: ${r.title}` })),
    ...(state?.tickets ?? []).map((t) => ({ id: -1, key: t.id, ext_key: t.key, title: t.title, label: t.title, why: t.why })),
  ];
  const left = rows.filter((r) => r.key !== self && !value.some((v) => v.id === r.key));
  if (!left.length && !value.length) return null; // nothing to wait for (UI-34)
  // the server's label of an item it already runs after is shortened
  const whole = (v: { id: string; label: string }) => {
    const r = rows.find((x) => x.key === v.id);
    if (!r) return v.label;
    return r.why ? `${r.label}, ${r.why}` : r.label;
  };
  return (
    <div class="field">
      <span>Run after (optional)</span>
      {value.map((v) => (
        <div class="after-pick">
          <span>{whole(v)}</span>
          <button type="button" class="ghost" aria-label={`Remove ${v.id}`} onClick={() => onChange(value.filter((x) => x.id !== v.id))}>
            ✕
          </button>
        </div>
      ))}
      {left.length > 0 && <ItemList rows={left} placeholder={value.length ? 'Find another' : 'Find by title or number'} onPick={(r) => onChange([...value, { id: r.key, label: r.label }])} />}
    </div>
  );
}

/** UI-32: a field that finds an item, and its list. The list lies over the page, as wide as the field.
 * Rows keep their size: the whole title of the chosen row lies over its neighbours, and one that is
 * taller than the list scrolls in it. */
function ItemList({ rows, placeholder, onPick }: { rows: Choice[]; placeholder: string; onPick: (r: Choice) => void }) {
  const id = useId();
  // a ticket's id may hold spaces, an element's id may not
  const optionId = (key: string) => `${id}-${encodeURIComponent(key)}`;
  const field = useRef<HTMLInputElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const above = useRef(false);
  // the keys scroll the list; the row that then lies under a resting mouse is not chosen
  const keyed = useRef(false);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  // by key: the list can change while it is open
  const [on, setOn] = useState<string | null>(null);
  const list = findItems(rows, q);
  const at = Math.max(0, list.findIndex((r) => r.key === on));
  const { shown, more } = useMore(list, 40, at);

  const place = () => {
    const [f, p] = [field.current, pop.current];
    if (!f || !p) return;
    const box = f.getBoundingClientRect();
    p.style.left = `${box.left}px`;
    p.style.width = `${box.width}px`;
    const ul = p.querySelector('ul');
    // the list is never lower than its longest title, so that one is not cut when few rows are left
    const tallest = ul ? Math.max(0, ...[...ul.querySelectorAll<HTMLElement>('.two')].map((t) => t.scrollHeight + 14 + (t.parentElement?.querySelector<HTMLElement>(':scope > .why')?.offsetHeight ?? 0))) : 0;
    if (ul) ul.style.minHeight = `${Math.min(318, tallest)}px`;
    // what can be seen: a phone's keyboard covers part of the window
    const top = visualViewport?.offsetTop ?? 0;
    const end = top + (visualViewport?.height ?? innerHeight);
    const [over, under] = [box.top - top - 12, end - box.bottom - 12];
    const need = Math.min(320, p.scrollHeight + 2);
    if (!p.matches(':popover-open')) {
      p.showPopover();
      return place(); // it has a size only now
    }
    if (!p.dataset.placed) above.current = under < need && over > under;
    p.dataset.placed = 'yes';
    const most = Math.max(80, Math.min(320, above.current ? over : under));
    p.style.maxHeight = `${most}px`;
    if (ul) ul.style.minHeight = `${Math.min(most - 2, tallest)}px`;
    p.style.top = `${above.current ? box.top - 4 - p.offsetHeight : box.bottom + 4}px`;
    cover();
  };
  /** Lays the whole title over its row, inside the part of the list you see; not when the row is out of sight. */
  const cover = () => {
    const p = pop.current;
    const whole = p?.querySelector<HTMLElement>('.whole');
    const row = whole?.parentElement;
    if (!p || !whole || !row) return;
    const [from, to] = [p.scrollTop, p.scrollTop + p.clientHeight];
    const seen = row.offsetTop < to && row.offsetTop + row.offsetHeight > from;
    whole.style.visibility = seen ? '' : 'hidden';
    if (!seen) {
      whole.style.top = '0';
      return;
    }
    whole.style.maxHeight = `${p.clientHeight}px`;
    whole.style.top = `${Math.max(from, Math.min(row.offsetTop, to - whole.offsetHeight)) - row.offsetTop}px`;
  };
  /** The whole title when it is what you see at this point. */
  const wholeAt = (e: MouseEvent) => {
    const whole = pop.current?.querySelector<HTMLElement>('.whole');
    const box = whole?.getBoundingClientRect();
    if (!whole || !box?.height || whole.style.visibility === 'hidden') return null;
    return e.clientX >= box.left && e.clientX < box.right && e.clientY >= box.top && e.clientY < box.bottom ? whole : null;
  };
  /** Scrolls a title that is taller than the list; false when it is already at that end. */
  const read = (whole: HTMLElement | null | undefined, by: number) => {
    const before = whole?.scrollTop;
    whole?.scrollBy(0, by);
    return whole?.scrollTop !== before;
  };
  const reveal = () => {
    pop.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    cover();
  };
  useLayoutEffect(() => {
    if (open) place();
  });
  // only a choice by the keys or by typing scrolls the list, never a page that renders again
  useLayoutEffect(() => {
    if (open && keyed.current) reveal();
  }, [open, on, q]);
  useEffect(() => {
    if (!open) return;
    const moved = (e: Event) => (pop.current?.contains(e.target as Node | null) ? cover() : place());
    addEventListener('scroll', moved, true);
    addEventListener('resize', moved);
    visualViewport?.addEventListener('resize', moved);
    visualViewport?.addEventListener('scroll', moved);
    return () => {
      removeEventListener('scroll', moved, true);
      removeEventListener('resize', moved);
      visualViewport?.removeEventListener('resize', moved);
      visualViewport?.removeEventListener('scroll', moved);
    };
  }, [open]);

  const show = () => {
    if (open) return;
    keyed.current = false;
    setOn(list[0]?.key ?? null);
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setQ('');
  };
  const pick = (r?: Choice) => {
    if (!r) return;
    close();
    onPick(r);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return show();
      keyed.current = true;
      const by = e.key === 'ArrowDown' ? 1 : -1;
      const whole = pop.current?.querySelector<HTMLElement>('.whole');
      if (whole?.style.visibility !== 'hidden' && read(whole, by * 60)) return;
      const next = list[Math.max(0, Math.min(list.length - 1, at + by))]?.key ?? null;
      if (next === on) reveal();
      setOn(next);
    } else if (open && e.key === 'Enter') {
      e.preventDefault();
      pick(list[at]);
    } else if (open && e.key === 'Escape') close();
  };
  return (
    <>
      <input
        ref={field}
        role="combobox"
        aria-label="Run after"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open && list.length ? optionId(list[at].key) : undefined}
        autocomplete="off"
        value={q}
        placeholder={placeholder}
        onClick={show}
        onBlur={close}
        onKeyDown={onKey}
        onInput={(e) => {
          const typed = (e.target as HTMLInputElement).value;
          setQ(typed);
          show();
          keyed.current = true;
          setOn(findItems(rows, typed)[0]?.key ?? null);
        }}
      />
      {open && (
        // the field keeps the focus
        <div
          ref={pop}
          popover="manual"
          class="pick-list"
          onMouseDown={(e) => e.preventDefault()}
          onWheel={(e) => {
            if (read(wholeAt(e), e.deltaMode ? e.deltaY * 20 : e.deltaY)) e.preventDefault();
            else keyed.current = false;
          }}
        >
          {list.length > 0 && (
            <ul id={id} role="listbox" aria-label="Unfinished work">
              {shown.map((r, i) => (
                <li
                  key={r.key}
                  id={optionId(r.key)}
                  role="option"
                  aria-selected={i === at}
                  aria-setsize={list.length}
                  aria-posinset={i + 1}
                  // what you see is what you pick; a click without a pointer (detail 0) means the row itself
                  onClick={(e) => pick(e.detail && wholeAt(e) ? list[at] : r)}
                  onMouseMove={(e) => {
                    if (e.movementX || e.movementY) keyed.current = false;
                    if (!keyed.current && i !== at) setOn(r.key);
                  }}
                >
                  <span class="two">{r.label}</span>
                  {r.why && <span class="why muted">{r.why}</span>}
                  {i === at && (
                    <span class="whole" aria-hidden="true" tabIndex={-1}>
                      {r.label}
                      {r.why && <span class="why muted">{r.why}</span>}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {more}
          <div role="status">{list.length === 0 && <p class="muted">Nothing unfinished matches.</p>}</div>
        </div>
      )}
    </>
  );
}

/** A button that shows it is working and says what went wrong, instead of an alert. */
export function Act({ onAct, children, class: cls, title, disabled }: { onAct: () => Promise<unknown> | unknown; children: ComponentChildren; class?: string; title?: string; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = async () => {
    setBusy(true);
    setErr('');
    try {
      await onAct();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button class={`${cls ?? ''} ${busy ? 'busy' : ''}`} onClick={run} disabled={busy || disabled} title={title}>
        {children}
      </button>
      {err && <span class="act-err" role="alert">{err}</span>}
    </>
  );
}

export function Modal({ title, onClose, children, wide, full }: { title: string; onClose: () => void; children: ComponentChildren; wide?: boolean; full?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const shut = useRef(onClose);
  shut.current = onClose;
  // once: the page renders again on every event, and that must not take the focus from the field you are in
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // an open hint or list closes first
      if (e.key === 'Escape' && !document.querySelector('.hint-p:popover-open, .pick-list:popover-open')) {
        e.stopPropagation();
        shut.current();
      }
    };
    addEventListener('keydown', onKey, true);
    (ref.current?.querySelector('[autofocus], textarea, input, select, button.primary') as HTMLElement | null)?.focus();
    return () => removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <div class="scrim" onMouseDown={(e) => e.target === e.currentTarget && !document.querySelector('.pick-list:popover-open') && onClose()}>
      <div class={`modal ${wide ? 'wide' : ''} ${full ? 'full' : ''}`} role="dialog" aria-label={title} ref={ref}>
        <div class="modal-h">
          <h2>{title}</h2>
          <button class="ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Long text cut to a few lines until asked for. */
export function Fold({ children, lines = 9 }: { children: ComponentChildren; lines?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (el) setLong(el.scrollHeight > el.clientHeight + 4);
  });
  return (
    <div class="fold">
      <div ref={ref} class={open ? '' : 'folded'} style={open ? undefined : { '-webkit-line-clamp': String(lines) }}>
        {children}
      </div>
      {(long || open) && (
        <button class="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}

export function Kbd({ k }: { k: string }) {
  return (
    <span class="kbds">
      {k.split(' ').map((x) => (
        <kbd>{x}</kbd>
      ))}
    </span>
  );
}

export function Empty({ title, children }: { title: string; children?: ComponentChildren }) {
  return (
    <div class="empty">
      <div class="empty-t">{title}</div>
      {children && <div>{children}</div>}
    </div>
  );
}

/** A short confirmation that what you did went through; it goes away by itself. */
export function toast(text: string) {
  dispatchEvent(new CustomEvent('tcb:toast', { detail: text }));
}
export function Toasts() {
  const [list, setList] = useState<{ id: number; text: string }[]>([]);
  useEffect(() => {
    let n = 0;
    const on = (e: Event) => {
      const id = ++n;
      setList((l) => [...l.slice(-2), { id, text: (e as CustomEvent<string>).detail }]);
      setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), 4000);
    };
    addEventListener('tcb:toast', on);
    return () => removeEventListener('tcb:toast', on);
  }, []);
  return (
    <div class="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div class="toast">✓ {t.text}</div>
      ))}
    </div>
  );
}
