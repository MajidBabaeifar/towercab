# Write a plugin for your tracker

A plugin connects a source of your flow to the place where your tickets are. It is one JavaScript or
TypeScript file in your factory. `load` brings tickets in; `update` is optional and takes back what
happened to them. Towercab ships no plugin for any tracker.

```yaml
# settings.yaml
sources:
  tracker:
    plugin: sources/tracker.mjs
    check_every: 5m
    options: { project: shop }   # your own settings, given to the plugin as they are
```

[`examples/plugin/tickets.mjs`](../examples/plugin/tickets.mjs) is a complete plugin that keeps its
tickets in a JSON file. Towercab's own tests run it, so you can copy it and replace the file by calls
to your tracker.

## Bring tickets in: `load`

`load(options, ctx)` gives a list of tickets.

| Field | Meaning |
| --- | --- |
| `ref` | The ticket's id. It must never change. |
| `title`, `description` | What to do. |
| `key` | A short name to show, when the `ref` is not one. |
| `repo` | The repository to work in, if the ticket knows it. |
| `autonomy` | The level, if the ticket has one. |
| `where` | `cloud` to have it done in [Claude's cloud](flow-file.md#work-in-claudes-cloud), or `computer`. |
| `after` | The `ref`s of the tickets this one runs after. |
| `not_ready` | Why this ticket cannot start yet, such as `not merged yet`. It makes no item, and holds back the work that runs after it. |
| `url` | A web page about the ticket. |
| `refuse_reason` | Why this ticket should stay out. Empty lets it in. |
| `closed` | Leave it out while the ticket is open; otherwise `finished`, `dropped` or `unknown`. |

Any other field is kept, and your flow can use it as `item.<field>`.

`ctx` has `home` (your factory's folder), `mode`, `signal` and `open`. `open` lists the tickets that
Towercab still has open items for. If your tracker gives you only open tickets, look these up as well,
or Towercab never learns that one was closed: a ticket that is merely missing closes nothing.

A closed ticket never becomes an item. Work that runs after it starts only if it was `finished`.

## Take changes back: `handles` and `update`

```js
export const handles = ['finished', 'closed', 'reopened'];

export async function update(options, change, ctx) {
  // 1. read the ticket, 2. compare, 3. write
  return { state: 'done', ticket };
}
```

`handles` lists the changes you want. The others stay in Towercab.

| `change.what` | When |
| --- | --- |
| `started` | Work on the item began. |
| `finished` | The item reached the end of its flow. |
| `closed` | The item was cancelled or dropped; `change.reason` says why. |
| `reopened` | An ended item was opened again. |
| `level_changed` | The item has another level: `change.item.level`. |
| `order_changed` | The item runs after other work: `change.item.after`. |

A change also has:

- `id`: the same on every try, so you can recognise one that arrives twice.
- `ticket`: the ticket as Towercab last read it.
- `item`: `id`, `title`, `level`, `after` (each with `ref`, `item` and `title`) and `pull_requests`.
- `asked_again`: how often you pressed Try again on it.

Answer with one of these:

| Answer | Meaning |
| --- | --- |
| `{ state: 'done', ticket }` | The tracker has it. `ticket` is the ticket as it is now, in the form `load` gives it. It is optional, but without it a quick second change can look like a conflict. |
| `{ state: 'on_its_way', link }` | It needs something else first, such as a merge. Towercab asks again at each check. |
| `{ state: 'conflict', reason }` | Somebody changed the same thing meanwhile. Nothing was written. |
| `{ state: 'refused', reason }` | It cannot be done. The item shows the reason and Try again. |

If `update` throws, Towercab tries again later, with longer pauses each time.

### Rules for a good `update`

1. **Read the ticket just before you write.** If it already is what the change asks for, answer `done`.
   If the part you are about to change is not what `change.ticket` says, answer `conflict`.
2. **Write only what the change is about.** Leave the other fields alone.
3. **Stop when `ctx.signal` is aborted.** A call has 5 minutes, and only one runs at a time per source.
   Pass the signal to `fetch`.
4. **Do not block.** Your code runs inside Towercab, so use asynchronous calls and no `execFileSync`.
5. **Keep the sign-in in an environment variable.** Name it so that it ends in `_TOKEN`: agents do not
   get those, and Towercab removes their values from error messages.

A small race remains. Between your reading and your writing somebody else can still change the
ticket, and the trackers below offer no way to write only if nothing changed. Keep the two calls next
to each other.

## What each change can be in your tracker

These are suggestions; the choice is yours.

| | GitHub issues | GitLab issues | Jira | Linear |
| --- | --- | --- | --- | --- |
| `started` | A label such as `in progress` | A label such as `doing` | A transition to In Progress | A state of the type `started` |
| `finished` | Close, `state_reason: completed` | `state_event: close` | A transition to Done, resolution Done | A state of the type `completed` |
| `closed` | Close, `state_reason: not_planned`, the reason as a comment | `state_event: close`, a label such as `dropped`, the reason as a comment | A transition to Done, resolution Won't Do | A state of the type `canceled`, the reason as a comment |
| `reopened` | `state: open` | `state_event: reopen` | A transition back to To Do | A state of the type `unstarted` |
| `level_changed` | A label per level | A label per level | A label or a field of your own | A label per level |
| `order_changed` | Blocked by (issue dependencies) | A linked issue, `is_blocked_by` (paid tiers) | An issue link of the type Blocks | An issue relation of the type `blocks` |

Reading `closed` back:

- **GitHub:** `state_reason` `completed` is `finished`; `not_planned` and `duplicate` are `dropped`.
- **GitLab:** a closed issue does not say why. Use the label you set, and `unknown` without one.
- **Jira:** use the resolution, not the status. Which resolutions and transitions exist differs per project,
  so make them `options`. A resolution can be set only if the transition's screen has that field.
- **Linear:** the type of the state: `completed` is `finished`, `canceled` is `dropped`.

A comment is not a field you can compare, so a change that arrives twice would add it twice. Put
`change.id` in the comment and look for it first.

## Tickets from before

Adding `update` to a plugin sends nothing about items that ended earlier. `tcb sync <source>` lists
their tickets that are still open, and closes them after you say yes.
