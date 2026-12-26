// @ts-check
// One request from an agent's session to the tcb server (AGT-15). Plain JavaScript over node:http on
// purpose: a TypeScript file or `fetch` would each cost every hook call and every agent more.

import { request } from 'node:http';

/** The most a server may take to answer the hook, as long as `fetch` waits by default. */
export const HOOK_WAIT_MS = 300_000;

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @param {number} [waitMs] give up after this long without a word from the server; never by default
 * @returns {Promise<unknown>} the JSON the server answers, whatever its status
 */
export function askServer(method, path, body, waitMs = 0) {
  return new Promise((ok, fail) => {
    const headers = { authorization: `Bearer ${process.env.TCB_TOKEN}`, 'x-tcb-session': process.env.TCB_SESSION ?? '', 'content-type': 'application/json' };
    // a connection of its own: a kept one could be closing just as the next call uses it
    const req = request(`${process.env.TCB_URL}${path}`, { method, headers, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        text += d;
      });
      res.on('error', fail);
      res.on('end', () => {
        try {
          ok(JSON.parse(text));
        } catch (err) {
          fail(err);
        }
      });
    });
    req.on('error', fail);
    if (waitMs) req.setTimeout(waitMs, () => req.destroy(new Error('the tcb server did not answer')));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/** Ends the process the way every tcb command does: 0, or 1 with what went wrong.
 * @param {() => Promise<void>} command */
export async function runCommand(command) {
  try {
    await command();
  } catch (err) {
    process.stderr.write(`tcb: ${/** @type {Error} */ (err).message}\n`);
    process.exit(1);
  }
  process.exit(0);
}
