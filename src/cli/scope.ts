// CLI-21: the server in a group of its own (a transient systemd scope), so nothing that happens to the
// program it was started from stops it.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** What runs a command in a scope of its own. OOMPolicy: one process killed for its memory leaves the rest running. */
export const SCOPE = ['systemd-run', '--user', '--scope', '--quiet', '--collect', '-p', 'OOMPolicy=continue', '--'];
const TRY_MS = 5000;

/** The person's systemd listens here; without it there is nothing to ask for a scope. */
export function hasUserSession(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'linux' && !!env.XDG_RUNTIME_DIR && existsSync(join(env.XDG_RUNTIME_DIR, 'systemd', 'private'));
}

/** The command that starts the server: in its own scope, with `--own-group` so the server knows, or as it is. */
export function serverCommand(serve: string[], scoped: boolean): string[] {
  return scoped ? [...SCOPE, ...serve, '--own-group'] : serve;
}

/** Whether a scope can be made here: tried once with `true`, so a server that fails for a reason of its own
 * is never mistaken for a missing scope. */
export async function canScope(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  if (!hasUserSession(env, platform)) return false;
  return new Promise((done) => execFile(SCOPE[0], [...SCOPE.slice(1), 'true'], { env, timeout: TRY_MS }, (err) => done(!err)));
}
