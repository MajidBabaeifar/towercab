// The git commit of tcb's own code (CLI-7): the server records it at start, so an old server shows.

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CODE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** HEAD of the git repo whose top is `root`; null without git, or when `root` is only a folder inside another repo. */
export function codeCommit(root = CODE_ROOT): string | null {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const r = spawnSync('git', ['-C', root, 'rev-parse', '--show-toplevel', 'HEAD'], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.status !== 0) return null;
  const [top, head] = r.stdout.trim().split('\n');
  try {
    return realpathSync(top) === realpathSync(root) && /^[0-9a-f]{40,64}$/.test(head) ? head : null;
  } catch {
    return null;
  }
}

/** What to say when the server runs other code than the checkout; null when they match or either is unknown. */
export function staleNotice(runs: string | null | undefined, code: string | null | undefined): string | null {
  if (!runs || !code || runs === code) return null;
  return `the server runs ${runs.slice(0, 7)}, the code is ${code.slice(0, 7)}: restart it (tcb stop && tcb start)`;
}
