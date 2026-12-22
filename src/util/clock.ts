// Time source. `scale` speeds every workflow duration up (ENG-11, `serve --time-scale`).

import { parseDuration } from './duration.ts';

export class Clock {
  scale: number;
  constructor(scale = 1) {
    this.scale = scale > 0 ? scale : 1;
  }
  now(): number {
    return Date.now();
  }
  /** A workflow duration in real milliseconds. */
  ms(iso: string): number {
    return Math.max(1, Math.round(parseDuration(iso) / this.scale));
  }
  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
      const t = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, Math.max(0, ms));
      const onAbort = () => {
        clearTimeout(t);
        reject(signal?.reason ?? new Error('aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
