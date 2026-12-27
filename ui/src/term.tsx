// A live terminal of one session (UI-5). Every agent's terminal takes typing (UI-17).

import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, listeners, tokens, wsSend, type Msg, type SessionView } from './api.ts';
import { Dot, Hint, words } from './parts.tsx';

const PERMISSION_NAMES: Record<string, string> = { read_only: 'Only reads', edit: 'Edits files', auto: 'Runs on its own, risky commands stop', review: 'Runs checks, never edits' };

export function Term({ session, view }: { session: string; view?: SessionView }) {
  const ref = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<{ live: boolean; ro: boolean; view?: SessionView }>({ live: true, ro: true, view });
  useEffect(() => {
    const term = new Terminal({
      fontSize: 13,
      lineHeight: 1.25,
      fontFamily: "'JetBrains Mono Variable', ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
      cursorBlink: true,
      theme: { background: '#0c0e12', foreground: '#d9dee7', cursor: '#f2b44d', selectionBackground: '#33415c' },
      scrollback: 20000,
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(ref.current as HTMLDivElement);
    const doFit = () => {
      try {
        fit.fit();
        wsSend({ t: 'resize', cols: term.cols, rows: term.rows });
      } catch {
        /* hidden */
      }
    };
    let ro = true;
    const onMsg = (m: Msg) => {
      if (m.session !== session) return;
      if (m.t === 'replay') {
        term.reset();
        term.write(m.data ?? '');
        ro = !!m.ro;
        setInfo({ live: !!m.live, ro, view: m.view });
      } else if (m.t === 'data') {
        term.write(m.data ?? '');
        setInfo((i) => (i.live ? i : { ...i, live: true }));
      } else if (m.t === 'exit') setInfo((i) => ({ ...i, live: false }));
    };
    listeners.add(onMsg);
    wsSend({ t: 'attach', session });
    const sub = term.onData((d) => {
      if (!ro) wsSend({ t: 'input', data: d });
    });
    const obs = new ResizeObserver(doFit);
    obs.observe(ref.current as HTMLDivElement);
    setTimeout(doFit, 50);
    return () => {
      listeners.delete(onMsg);
      sub.dispose();
      obs.disconnect();
      wsSend({ t: 'detach' });
      term.dispose();
    };
  }, [session]);
  const v = info.view ?? view;
  const host = v?.role === 'coordinator';
  const wake = () => api('POST', `/api/sessions/${session}/send`, { text: '', submit: true }).catch(() => {});
  const state = !info.live ? (v?.glyph === 'asleep' ? 'Asleep' : v?.glyph === 'crashed' ? 'Stopped unexpectedly' : 'Ended, this is its recording') : info.ro ? 'You can only watch' : 'You can type here';
  return (
    <div class="term-pane">
      <div class="term-bar facts">
        {v && <Dot s={v.glyph} />}
        <span class="term-name">{v?.name ?? session}</span>
        {v?.actor && v.actor !== v.name && <span>{v.actor}</span>}
        {v?.permissions && <span>{PERMISSION_NAMES[v.permissions] ?? words(v.permissions)}</span>}
        <span>{state}</span>
        {v?.sandboxed && <Hint text="It can write only its workspace, and cannot read your keys and sign-ins.">Sandboxed</Hint>}
        {v?.usage && v.usage.turns > 0 && (
          <Hint text={`${v.usage.turns} turns with ${v.usage.model ?? 'a model that is not known'}. It read ${(v.usage.input + v.usage.cached).toLocaleString()} tokens.`}>{`Wrote ${tokens(v.usage.output)} tokens`}</Hint>
        )}
        <span class="spacer" />
        {!info.live && v?.glyph === 'asleep' && (
          <button class="small" onClick={wake}>
            Wake agent
          </button>
        )}
        {!info.live && v?.glyph === 'crashed' && host && (
          <button class="small" onClick={wake}>
            Restart agent
          </button>
        )}
      </div>
      <div class="term" ref={ref} />
    </div>
  );
}
