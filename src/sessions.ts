// Terminal sessions (AGT-1): every agent and script runs in its own PTY, kept as a replay log.

import { EventEmitter } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import pty from '@homebridge/node-pty-prebuilt-multiarch';
import xterm from '@xterm/headless';

export interface SpawnOpts {
  id: string;
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  log: string;
  cols?: number;
  rows?: number;
  /** keep the existing log (resume) instead of starting a new one */
  append?: boolean;
}

export interface Live {
  id: string;
  pid: number;
  exited: Promise<number>;
  lastOutputAt: number;
  lastInputAt: number;
  personInputAt: number;
  tail: string;
  /** what the terminal shows now, one string per row, read from a headless copy of it (ENG-22); read
   * only when asked and kept until the terminal changes, so asking often costs nothing */
  screen(): string[];
  cols: number;
  rows: number;
  write(data: string): void;
  /** writes what the terminal sent by itself (AGT-14): no input time is set */
  pass(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

const TAIL = 16_384;
/** long enough for a terminal UI to see the text and the Enter as two inputs */
export const ENTER_AFTER_MS = 250;

/** Glob (only `*`) to regex. */
export function globRe(g: string): RegExp {
  return new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
}

export function filterEnv(env: NodeJS.ProcessEnv, deny: string[]): Record<string, string> {
  const res = deny.map(globRe);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !res.some((r) => r.test(k))) out[k] = v;
  return out;
}

export class Sessions extends EventEmitter {
  live = new Map<string, Live>();

  spawn(o: SpawnOpts): Live {
    if (this.live.has(o.id)) throw new Error(`session ${o.id} is already running`);
    mkdirSync(dirname(o.log), { recursive: true });
    if (!o.append || !existsSync(o.log)) writeFileSync(o.log, '');
    const [file, ...args] = o.argv;
    const p = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: o.cols ?? 120,
      rows: o.rows ?? 32,
      cwd: o.cwd,
      env: { TERM: 'xterm-256color', ...o.env },
    });
    let resolveExit!: (c: number) => void;
    const exited = new Promise<number>((r) => {
      resolveExit = r;
    });
    const now = Date.now();
    const term = new xterm.Terminal({ cols: o.cols ?? 120, rows: o.rows ?? 32, scrollback: 0, allowProposedApi: true });
    let shown: string[] | null = null;
    let stopped = false;
    const stale = () => {
      shown = null;
    };
    const s: Live = {
      id: o.id,
      pid: p.pid,
      exited,
      lastOutputAt: now,
      lastInputAt: 0,
      personInputAt: 0,
      tail: '',
      screen: () => {
        if (shown) return shown;
        const buf = term.buffer.active;
        shown = Array.from({ length: term.rows }, (_, y) => buf.getLine(buf.viewportY + y)?.translateToString(true) ?? '');
        return shown;
      },
      cols: o.cols ?? 120,
      rows: o.rows ?? 32,
      write: (d) => {
        s.lastInputAt = Date.now();
        p.write(d);
      },
      pass: (d) => p.write(d),
      resize: (c, r) => {
        try {
          p.resize(Math.max(2, c), Math.max(2, r));
          term.resize(Math.max(2, c), Math.max(2, r));
          stale();
          s.cols = Math.max(2, c);
          s.rows = Math.max(2, r);
        } catch {
          /* already exited */
        }
      },
      kill: (sig = 'SIGTERM') => {
        stopped = true;
        try {
          p.kill(sig);
        } catch {
          /* already exited */
        }
      },
    };
    p.onData((d: string) => {
      s.lastOutputAt = Date.now();
      s.tail = (s.tail + d).slice(-TAIL);
      term.write(d, stale);
      appendFileSync(o.log, d);
      this.emit('data', o.id, d);
    });
    p.onExit(({ exitCode, signal }: { exitCode: number; signal?: number }) => {
      // CLI-21: a process killed from outside (out of memory) reports exit code 0; it gets the shell's code instead
      const code = signal && !stopped ? 128 + signal : exitCode;
      this.live.delete(o.id);
      term.dispose();
      resolveExit(code);
      this.emit('exit', o.id, code);
    });
    this.live.set(o.id, s);
    return s;
  }

  get(id: string): Live | undefined {
    return this.live.get(id);
  }

  write(id: string, data: string, person = false): boolean {
    const s = this.live.get(id);
    if (!s) return false;
    if (person) s.personInputAt = Date.now();
    s.write(data);
    return true;
  }

  /** Passes on what a terminal sent by itself, a mouse move or a focus change (AGT-14): it is not
   * input, so it touches no input time. */
  pass(id: string, data: string): boolean {
    const s = this.live.get(id);
    if (!s) return false;
    s.pass(data);
    return true;
  }

  /** Types a line and presses Enter as a keystroke of its own (AGT-12): a terminal UI takes a burst
   * of text that ends in Enter as a paste and leaves it unsent in its input field. */
  type(id: string, text: string, person = false): boolean {
    if (!this.write(id, text, person)) return false;
    setTimeout(() => this.write(id, '\r', person), ENTER_AFTER_MS).unref();
    return true;
  }

  /** SIGTERM, then SIGKILL after the grace period (ENG-10). */
  async stop(id: string, graceMs: number): Promise<void> {
    const s = this.live.get(id);
    if (!s) return;
    s.kill('SIGTERM');
    const t = setTimeout(() => s.kill('SIGKILL'), graceMs);
    await s.exited;
    clearTimeout(t);
  }

  async stopAll(graceMs: number) {
    await Promise.all([...this.live.keys()].map((id) => this.stop(id, graceMs)));
  }

  replay(log: string): string {
    return existsSync(log) ? readFileSync(log, 'utf8') : '';
  }
}
