// Small shared pieces: state dots, the stage stepper, buttons that show they are working, dialogs.

import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Glyph, Progress } from './api.ts';

const DOT_TITLE: Record<string, string> = { needs_you: 'needs you', working: 'working', idle: 'quiet', waiting: 'waiting', done: 'done', asleep: 'asleep', crashed: 'stopped unexpectedly', stopped: 'stopped' };
export function Dot({ s }: { s: Glyph | 'waiting' | 'stopped' | string }) {
  return <span class={`dot ${s}`} title={DOT_TITLE[s] ?? s} aria-label={DOT_TITLE[s] ?? s} />;
}

export function sectionDot(section: string, status: string): string {
  if (section === 'your_move') return 'needs_you';
  if (section === 'agent_working') return 'working';
  if (section === 'waiting') return 'waiting';
  return status === 'done' ? 'done' : 'stopped';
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
        <li class={p.state} title={p.gate ? 'You decide here' : undefined}>
          <span class="n">{p.state === 'done' ? '✓' : i + 1}</span>
          <span class="t">{p.phase}</span>
          {p.gate && <span class="gate" aria-label="you decide here" />}
        </li>
      ))}
    </ol>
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
      if (e.key === 'Escape') {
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

/** Long text folded to a few lines until asked for. */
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
      <div ref={ref} class={open ? '' : long ? 'folded long' : 'folded'} style={open ? undefined : { maxHeight: `${lines * 1.55}em` }}>
        {children}
      </div>
      {(long || open) && (
        <button class="link" onClick={() => setOpen(!open)}>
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
      {children && <div class="empty-s">{children}</div>}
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
