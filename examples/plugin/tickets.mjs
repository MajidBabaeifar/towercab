// An example of a source's plugin (docs/plugins.md): the tracker is one JSON file. A real one asks a service instead.
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const fileOf = (options, home) => join(home, options.file ?? 'tickets.json');
const read = async (file) => JSON.parse(await readFile(file, 'utf8'));

/** How a status says that the ticket ended; the others are open. */
const ENDED = { done: 'finished', dropped: 'dropped' };

const toTicket = (t) => ({
  ref: t.id,
  title: t.title,
  description: t.text ?? '',
  autonomy: t.level,
  after: t.after ?? [],
  // left out while the ticket is open
  ...(ENDED[t.status] ? { closed: ENDED[t.status] } : {}),
});

/** Every ticket. A tracker that lists only open ones also looks up `open`, the tickets Towercab still works on. */
export async function load(options, { home }) {
  return (await read(fileOf(options, home))).map(toTicket);
}

/** The changes this plugin writes back. */
export const handles = ['started', 'finished', 'closed', 'reopened', 'level_changed', 'order_changed'];

/** What a change makes of a ticket: only the fields it is about. */
function wanted(change) {
  const pull_requests = change.item.pull_requests;
  switch (change.what) {
    case 'started':
      return { status: 'in progress' };
    case 'finished':
      return { status: 'done', reason: change.reason, pull_requests };
    case 'closed':
      return { status: 'dropped', reason: change.reason, pull_requests };
    case 'reopened':
      return { status: 'open', reason: undefined, pull_requests: undefined };
    case 'level_changed':
      return { level: change.item.level ?? undefined };
    case 'order_changed':
      return { after: change.item.after.flatMap((a) => (a.ref ? [a.ref] : [])) };
  }
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export async function update(options, change, { home, signal }) {
  const file = fileOf(options, home);
  // just before writing, not from what was read earlier
  const tickets = await read(file);
  const ticket = tickets.find((t) => t.id === change.ticket.ref);
  if (!ticket) return { state: 'refused', reason: `${change.ticket.ref} is no longer in ${options.file ?? 'tickets.json'}.` };

  const want = wanted(change);
  // it arrived already: the same change may come twice
  const main = Object.keys(want)[0];
  if (same(ticket[main], want[main])) return { state: 'done', ticket: toTicket(ticket) };

  // somebody else changed the same thing since Towercab read the ticket
  const now = toTicket(ticket);
  const about = { level: 'autonomy', after: 'after', status: 'closed' }[main];
  if (!same(now[about], change.ticket[about])) return { state: 'conflict', reason: `${change.ticket.ref} was changed in the meantime.` };
  // work that starts says nothing about a ticket that is closed
  if (change.what === 'started' && now.closed) return { state: 'done', ticket: now };

  Object.assign(ticket, want);
  signal.throwIfAborted();
  // in one go, so the file is never half written
  await writeFile(`${file}.new`, `${JSON.stringify(tickets, null, 2)}\n`);
  await rename(`${file}.new`, file);
  // the ticket as it is now, so the next change is compared with that
  return { state: 'done', ticket: toTicket(ticket) };
}
