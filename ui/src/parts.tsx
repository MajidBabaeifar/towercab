// Small shared pieces: state dots, the stage stepper, buttons that show they are working, dialogs.

import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { go, type After, type Glyph, type Progress, type State } from './api.ts';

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

/** UI-31: why a row is where it is; what it waits for links to that item. The row may be a link
 * itself, so these are not `<a>`. */
export function Reason({ reason, waits, start }: { reason: string; waits?: After[]; start?: boolean }) {
  if (!waits?.length) return <>{reason}</>;
  return (
    <>
      {start ? 'Waits' : 'waits'} for{' '}
      {waits.map((w, i) => {
        const open = (e: Event) => {
          e.preventDefault();
          e.stopPropagation();
          go(`/${w.id}`);
        };
        return (
          <>
            {i > 0 && '; '}
            {w.item === null ? (
              w.label
            ) : (
              <span class="to-item" role="link" tabIndex={0} onClick={open} onKeyDown={(e) => e.key === 'Enter' && open(e)}>
                {w.label}
              </span>
            )}
          </>
        );
      })}
    </>
  );
}

/** UI-32: pick the unfinished items this one runs after. */
export function AfterPicker({ state, value, onChange, self }: { state: State | null; value: { id: string; label: string }[]; onChange: (v: { id: string; label: string }[]) => void; self?: string }) {
  const rows = (state?.sections ?? []).filter((s) => s.id !== 'done').flatMap((s) => s.items);
  const left = rows.filter((r) => r.key !== self && !value.some((v) => v.id === r.key)).sort((a, b) => b.id - a.id);
  if (!left.length && !value.length) return null; // nothing to wait for (UI-34)
  return (
    <div class="field">
      <span>Run after (optional)</span>
      {value.map((v) => (
        <div class="after-pick">
          <span>{v.label}</span>
          <button type="button" class="ghost" aria-label={`Remove ${v.id}`} onClick={() => onChange(value.filter((x) => x.id !== v.id))}>
            ✕
          </button>
        </div>
      ))}
      {left.length > 0 && (
        <select
          aria-label="Run after"
          value=""
          onChange={(e) => {
            const el = e.target as HTMLSelectElement;
            const r = left.find((x) => x.key === el.value);
            el.value = '';
            if (r) onChange([...value, { id: r.key, label: `${r.key}: ${r.title}` }]);
          }}
        >
          <option value="">{value.length ? 'Add another item…' : 'Pick an unfinished item…'}</option>
          {left.map((r) => (
            <option value={r.key}>
              {r.key}: {r.title.length > 90 ? `${r.title.slice(0, 89)}…` : r.title}
            </option>
          ))}
        </select>
      )}
    </div>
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

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ComponentChildren; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // an open hint closes first
      if (e.key === 'Escape' && !document.querySelector('.hint-p:popover-open')) {
        e.stopPropagation();
        onClose();
      }
    };
    addEventListener('keydown', onKey, true);
    (ref.current?.querySelector('[autofocus], textarea, input, select, button.primary') as HTMLElement | null)?.focus();
    return () => removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div class="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div class={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-label={title} ref={ref}>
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
