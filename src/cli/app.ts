// `tcb app` (UI-10): open the desktop window on the running server's page.

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export async function launchApp(url: string): Promise<void> {
  let electron: string;
  try {
    // the electron package resolves to its binary's path
    electron = createRequire(import.meta.url)('electron') as string;
  } catch {
    throw new Error(`the desktop app needs the optional dependency electron (npm install electron); or open ${url} in a browser`);
  }
  const child = spawn(electron, [join(ROOT, 'desktop', 'main.mjs'), `--tcb-url=${url}`], { detached: true, stdio: 'ignore', env: withoutRunAsNode() });
  child.unref();
}

function withoutRunAsNode(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}
