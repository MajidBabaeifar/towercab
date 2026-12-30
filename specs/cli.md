# CLI

Status: Live
Prefix: CLI

## Purpose

`tcb` runs the server and does everything the UI does from a shell.

## Requirements

### CLI-1 · Shape and exit codes

Every command shares the same global options and exit codes.

- `tcb [--home dir] [--json] <command>`. Exit 0 ok, 1 server error, 2 usage, 3 no server running.
- Verified by: `cli: usage error exits 2`, `cli: no server exits 3`

### CLI-2 · Commands

The CLI covers serving, checking, listing, creating, attaching and deciding.

- `serve [--port] [--open] [--time-scale f] [--adapter-override a=mock] [--workflow f]`,
  `validate [--workflow f] [--format github]` (CLI-14), `doctor [--workflow f]` (CLI-8), `reload`, `status`, `items [--section] [--stage] [--status] [--all]` (CLI-13),
  `show <item>`, `create --title T [...]` / `create --line "a3 KEY title"`, `load <source> [--repo name]` (CLI-6; a version 3 schedule starts its task now, ENG-31),
  `sync <source> [--yes]` (CLI-20),
  `attach <item|session> [--child step] [--ro]` (Ctrl-] detaches),
  `answer <item> "text" [--decision n]` (to the agent that asked, else the one working, UI-16),
  `interview <item> field=value ...` (what an item needs before work starts, ENG-16),
  `send <target> "text" [--child step] [--no-submit]`, `approve`, `reject --comment`,
  `decide <choice>`, `done`, `op <item> <action> ... --reason r`, `op --all upgrade --reason r` (CLI-12), `log <item> [-f]`,
  `diff <item> [--attempt] [--stat]`, `purge <item> --yes`, `stats [--flow f] [--level l] [--repo r] [--agent a] [--since 30d] [--change]` (CLI-18),
  `mcp` (stdio MCP server for agents).
- `serve` prints `http://127.0.0.1:<port>/?token=<t>`; default port 7420.
- Verified by: `cli: serve, create, items and approve end to end`

### CLI-3 · Headless control

tcb runs without the UI, and any shell or Claude session can see and steer it with commands.

- `start [serve options]` runs the server in the background (log in `run/server.log`) and returns
  once it answers; `stop` stops it. `wait [item] [--for your_move|done|blocked] [--timeout PT30M]`
  returns when an item (or any item) gets there and prints it; exit 4 on timeout.
  `screen <item|session> [--child step] [--lines n]` prints what a session's terminal shows now, as
  plain text, rendered with `@xterm/headless` from its replay log.
- With `--json` every command prints JSON.
- Verified by: `cli: start, wait and stop run tcb headless`, `cli: screen prints a session's terminal as text`

### CLI-4 · A guide for Claude sessions

A plain Claude Code session can learn to drive tcb without extra setup.

- `guide` prints how to drive tcb from the CLI (what items, stages and decisions are, the commands,
  and the owner's-word rule: act only on what the person asked). `skill install [--dir d]` writes it
  as a Claude Code skill to `<d>/tcb/SKILL.md` (default `~/.claude/skills`), so any session on the
  machine can use it.
- Verified by: `cli: skill install writes the guide as a Claude Code skill`

### CLI-5 · A ticket's own refusal reason

`tcb load` says, next to each ticket it refused, why that ticket was refused.

- A source's `accept_reason` may name fields of the ticket as `{item.<field>}` (for example
  `accept_reason: "{item.refuse_reason}"`, quoted because YAML reads a bare `{...}` as a mapping), so
  the flow's plugin can put a reason on each ticket it returns. tcb only fills the template; the
  reasons come from the plugin. The same reason is used when `require_autonomy` refuses a ticket.
- An `accept_reason` that names no field is a fixed sentence, used as written for every ticket, as
  before. With no `accept_reason`, or when a field it names is missing or empty on the ticket, the
  reason is tcb's own: `does not match <source>.accept`, or `<source> items need an autonomy level`
  for `require_autonomy`.
- `tcb load` says how many tickets were closed already (WF-41), prints `refused <ref>: <reason>` for each refused ticket; `--json` returns them in
  `refused: [{ref, reason}]`.
- Verified by: `sources: a refused ticket gives its own reason`, `cli: load prints why each ticket was refused`

### CLI-6 · Loading one repository's tickets

`tcb load <source> --repo <name>` loads only the tickets for that repository and leaves the rest alone.

- A ticket matches when its `repo`, or any one of several (REPO-7), is `<name>` as written (without
  one, the source's then the flow's default `repo` counts), or resolves (REPO-1) to the same repository: the same `<host>:<owner>/<name>`
  or the same folder. So `--repo shop` matches a ticket that says
  `github:acme/shop` when the flow's `repos` maps one to the other.
- Other tickets, and tickets with no repo at all, are skipped silently: no item, no refusal. The
  report (`POST /api/load`, `{ source, repo }`) counts them in `other_repos`, and the CLI's summary
  line ends with `other repos <n>`. A matching ticket keeps its repo as written.
- Verified by: `sources: --repo loads only that repo's tickets`

### CLI-7 · Old server, new code

tcb says so when the running server was started from older code than the checkout, so a flow
that `tcb validate` accepts but `tcb reload` rejects is not mistaken for a bug in the flow file.

- At start the server records the git commit (`HEAD`) of its own code; `tcb status` shows it as
  `commit` (`/api/status`). A copy of tcb that is not the top of a git repository (no `.git`, or
  only a folder inside another repository) records no commit (`null`) and never warns.
- `tcb status`, `tcb reload` and `tcb validate` compare that commit with the commit of the CLI's
  own code and, when they differ, print to stderr
  `tcb: the server runs <commit>, the code is <commit>: restart it (tcb stop && tcb start)`
  (commits shortened to 7 characters). The exit code does not change. `validate` without a
  running server says nothing.
- The UI shows the same sentence as a small notice at the top of the sidebar (`stale` in
  `/api/state`, the checkout's commit looked up at most every 5 s).
- Verified by: `cli: status, reload and validate say when the server runs older code`,
  `cli: a copy without git shows no commit and no warning`, `manual: the sidebar notice after a new commit`

### CLI-8 · A doctor for the machine

`tcb doctor` tells you, before you start items, whether this machine can run them, and what to do
about anything that is missing; it never installs, signs in or changes anything.

- `doctor [--workflow f]` runs these checks, each with a 5-second limit and side by side, so it
  finishes in a few seconds:
  - `node`: Node is version 24 or newer (the `engines` floor in `package.json`). From 22.18, which
    runs `.ts` files without flags, up to 24 it is `warn`; older fails.
  - `git`: `git --version` runs.
  - `claude`: `claude --version` runs; the version is printed.
  - `gh`: `gh auth status --hostname <h>` succeeds for every GitHub host of a repository the flow
    names (in `repos`, `defaults.repo` or a source's `defaults.repo`). A version 3 flow needs
    `github.com` when it has a GitHub step, a source with a `repo`, one that asks for it, a plugin
    source, or a flow whose `needs` has `repo` (WF-29). When the flow names none, it checks
    `github.com` and reports a problem as `warn`, which does not fail the doctor.
  - `tcb`: an executable `tcb` is on PATH; otherwise it says to run `npm link` in the tcb checkout.
  - `flow`: the home's workflow file (`workflow.yaml` or `--workflow`) is valid; otherwise it prints
    the first error and points to `tcb validate`.
  - `sandbox`: only when the flow sandboxes an agent (SAF-7): the sandbox test passes; otherwise
    it says why and what to do.
  - `server`: the home's server answers `/api/status`; otherwise it says to run `tcb start`.
  - `background`: the server keeps running when the program that started it closes (CLI-21).
  - `app`: the desktop window of `tcb app` (UI-10) can start. It warns, never fails, when Electron is
    not installed, or when AppArmor will stop it (the UI-10 cause), then with the same profile
    command `tcb app` gives.
- Each check prints one line: `ok`, `warn` or `FAIL`, its name, what it found and, when not ok,
  `→` what to do. The last line is `ready` or how many checks failed. With `--json` it prints
  `{ ok, checks: [{ name, state, detail, fix? }] }`. Exit 0 when no check fails, otherwise 1.
- Verified by: `cli: doctor says ready when every check passes`,
  `cli: doctor says what to do and exits 1 when a check fails`,
  `cli: doctor warns when AppArmor will stop the desktop window`

### CLI-9 · Age and level in the list

Each row of `tcb items` shows the item's autonomy level and how long it has been in its current
section, so stale items and items that may merge on their own stand out, still on one line per item.

- Row: `WI-3   ▓░░·   a2  your_move     3 h     <name>  — <reason>`. The age is rounded down:
  `<1 min`, `12 min`, `3 h`, `2 d`. With `--json` (and in `GET /api/items` and the item detail) each
  item has `autonomy` and `section_since` (epoch ms).
- The server keeps the section each item was last in and since when (`item_sections` table). The hub
  checks open items about once a second, and every read checks too, so a change of section (ENG-14)
  restarts the clock even when nobody is looking. An item first seen without a record (from before
  this row) counts from its current stage entry, or from its last update when it is done.
- Verified by: `cli: items shows how long an item has been in its section`,
  `sections: an item remembers since when it is in its section`,
  `cli: serve, create, items and approve end to end`

### CLI-11 · Restart in one step

`tcb restart` stops the server and starts it again on the same port with the same options, so the
app keeps its address and nobody has to remember how it was started.

- `serve` records the options it was started with in `run/server.json` next to its port and pid:
  `{ port, pid, args, own_group }` (`own_group`: CLI-21), where `args` holds `--time-scale`, `--adapter-override` and `--workflow` as
  given (`--open` is not kept). The port is the one it bound, so a server started with `--port 0`
  comes back on the port it got.
- `restart` reads that file, stops the server as `stop` does, starts it as `start` does with
  `--port <port>` and the recorded options, and returns once the new server answers. It prints
  `restarted: <url>`; with `--json` `{ url, pid }`. The token is kept (SAF-1), so the URL is the same.
- With no server answering it exits 3 and says to use `tcb start`. A `server.json` from before this
  row has no `args`; the server then comes back on its port with default options.
- Items and agents are treated as after any restart (ENG-13, WF-10): an interrupted try is
  resumed in its own conversation.
- Verified by: `cli: restart starts the server again on the same port with the same options`

### CLI-12 · Upgrade every item at once

After a fix to the flow, one command moves every active item to the latest flow version and says,
item by item, what happened.

- `tcb op --all upgrade --reason r` runs `upgrade` (ENG-15) on every item whose status is `active`,
  in item order, each with the same reason and its own `op` event. It prints one line per item:
  `WI-3   upgraded to flow version 7 · build`, `WI-4   already on the latest flow version`, or
  `WI-5   not upgraded: <why>` (for example `the latest flow has no ship/verify: use reroute or goto`).
  An item that cannot be upgraded is left as it was and does not stop the others. Blocked and
  finished items are not touched. With no active items it prints `(no active items)`.
- Over HTTP: `POST /api/ops {action: "upgrade", reason}` returns `[{item, result, detail}]`, `result`
  one of `upgraded`, `latest`, `refused`; `--json` prints that list. Exit 0 even when some items were
  refused, since each line says why.
- Only `upgrade` takes `--all`: any other action with `--all` is a usage error (exit 2), and the API
  answers 400.
- Verified by: `ops: upgrade all moves every active item and says why not for the rest`,
  `cli: op --all upgrade prints one line per item`

### CLI-13 · Cancelled items out of the way

`tcb items` leaves out items that were cancelled or dropped more than a day ago, so they don't sit
between the items that still matter; `tcb items --all` shows them. The sidebar's Done section does
the same, with a "show older" link. Nothing is deleted.

- An item is *older* when its status is `cancelled` or `dropped` and it has been in the Done section
  (`section_since`, CLI-9) for more than 24 hours. Items finished as `done` always show.
- `GET /api/items` leaves older items out unless the query has `all=1` or a `status` filter (asking
  for `--status cancelled` is asking for them). `tcb items --all` sends `all=1`; `tcb wait` always
  does, so it still finds an older item by its key. Each row carries `old: true|false`.
- `GET /api/state` keeps every item in the Done section, each with `old`. The sidebar hides the older
  ones, counts only the shown ones, and ends the section with `show older (n)`; clicking it shows them
  and turns the link into `hide older`.
- Verified by: `api: items leaves out cancelled items older than a day unless asked`,
  `cli: items --all shows older cancelled items`, `manual: show older in the sidebar's Done section`

### CLI-14 · The flow checked on every pull request

Anyone who keeps a Towercab flow in a GitHub repository can have it checked on every pull request
with a few lines, and each problem shows on its line in the pull request. The check is `tcb validate`
itself, so nothing is validated twice in two places.

- `tcb validate --format github` prints each problem in GitHub's workflow-command notation:
  `::error file=<path>,line=<l>,col=<c>,title=<code>::<message>`, warnings as `::warning`. The path
  is relative to the current folder (the repository's root in a GitHub job), with `/` as separator.
  Properties escape `%`, CR, LF, `:` and `,`, and messages `%`, CR and LF, so text from the flow
  cannot start a line of its own or inject another workflow command. The last line is
  `ok: the flow is valid` (with `(<w> warnings)` when there are some) or
  `invalid: <e> errors, <w> warnings`, with no text taken from the flow. Exit codes are those of `validate`. The plain output and `--json` are
  unchanged; another `--format` is a usage error (exit 2).
- In this format `validate` does not look for a running server and does not run git (CLI-7's
  notice is for a person at a terminal), so it reads only the flow's files.
- The composite action `validate/action.yml` in this repository (`uses:
  MajidBabaeifar/towercab/validate@<ref>` after `actions/checkout`) sets up Node 24, runs
  `npm ci --omit=dev --omit=optional --ignore-scripts` in its own checkout, and runs
  `tcb --home <path> validate --format github` from the repository's root. Its one input, `path`,
  is the folder with the flow, default `.`. Actions it uses are pinned to a commit.
- Validation needs no secrets, sign-in or network, and runs nothing from the flow's repository: its
  scripts, plugins, prompts and packages are read at most, never executed, so a pull request from a
  stranger is safe to check. `docs/check-on-pull-requests.md` shows the workflow to copy (job "Towercab: validate the
  flow", `permissions: contents: read`), and this repository's CI runs the action on
  `examples/delivery`.
- Verified by: `cli: validate --format github puts each problem on its line`,
  `cli: validate --format github runs nothing from the flow's repository`,
  `cli: the validate action pins its actions and runs tcb validate`

### CLI-15 · How each flow is doing, in the shell

Removed: replaced by CLI-18.

### CLI-18 · The Observability tab in the shell

`tcb stats` prints the panels of the Observability tab (UI-40) as text: for each its sentences, every
figure, and what is not measured yet and why; and at the end Towercab itself (UI-49).

- `tcb stats [--flow f] [--level l] [--repo r] [--agent a] [--since 30d] [--change] [--json]`. The
  filters are those of MET-61; `--flow` also takes a flow's title. `--since` is a length of time (`7d`,
  `12h`, or ISO 8601), `--change` the time since the flow last changed. `--json` prints the report
  the page reads: every metric by its name with its unit, its series and the tasks behind it.
- It asks the running server (`GET /api/stats`), like the other item commands. A length of time it
  cannot read is refused with a sentence that shows how to write one. Filters no task matches say so.
- Verified by: `cli: stats shows the panels of the Observability tab from the server`,
  `metrics: the first sentences say what stands out`,
  `footprint: the section comes with no tasks and no readings, from the server and in tcb stats`

### CLI-16 · The order, in the shell

The command line sets and shows what an item runs after (ENG-32).

- `tcb create ... --after <item>` may be repeated and works with `--line` too; it prints what the new
  item waits for.
- Both `--after` and `run_after` also take a ticket that has no item yet (CLI-19).
- `tcb op <item> run_after [<item> ...] --reason r` sets what an item runs after while it waits for
  others or for its first place (ENG-52), and
  `tcb op <item> start_now --reason r` starts it (ENG-34).
- `tcb items` shows what an item waits for as its reason, `tcb status` lists every waiting item with
  it (`waiting` in `--json`), and `tcb show` lists what the item runs after and what waits for it.
- Verified by: `cli: create --after, op and status show and change the order`

### CLI-19 · Waiting for a ticket, in the shell

`--after` and `run_after` also take the id of a ticket that has no item yet.

- The id is the ticket's `ref` or `key`, or `<source>:<ref>` (ENG-43). An unknown one is refused with a
  sentence that names it.
- `tcb load` lists tickets that are not ready (WF-38) with their id and why, and `tcb show` gives the
  link of a ticket that the item waits for.
- Verified by: `cli: --after and run_after take a ticket that has no item yet`

### CLI-20 · Older tickets brought in line

`tcb sync <source>` lists the tickets that are still open though their items ended, and closes them
only after you say yes.

- It reads the source at once, without making items. Each line has the ticket, its title, the item and
  whether it will be `finished` or `closed without finishing`. With several items for one ticket, one
  finished item makes it finished; a ticket with an open item is left out.
- It asks `[y/N]`. Without a terminal to ask in it changes nothing, unless `--yes` is given. `--json` prints `{tickets, sent}` and never asks.
- Only the tickets it listed are changed, by the source's plugin as in ENG-45. Turning the feature on
  sends nothing about earlier items by itself.
- A source whose plugin takes no changes back, and a server with mock agents, get a sentence that says so.
- Verified by: `cli: sync lists the open tickets of ended items, and changes them only after yes`

### CLI-21 · The server belongs to no other program

A server started with `tcb start`, `tcb restart` or `tcb app` keeps running when the terminal, editor or app
it was started from closes, crashes or is updated, and an agent that runs out of memory doesn't stop it.

- On Linux with a systemd user session (`$XDG_RUNTIME_DIR/systemd/private` exists) the server runs in a
  transient scope of its own: `systemd-run --user --scope --quiet --collect -p OOMPolicy=continue -- <the
  server's command> --own-group`. The scope keeps the environment, the working folder, the log file and the pid. It has no
  name of its own, so the servers of several homes run side by side. Nothing is installed, needs root or
  starts by itself.
- Whether a scope can be made is tried first with `true` in place of the server, for at most 5 seconds.
  Where it can't (macOS, no user session, the command is missing or fails, a systemd before 253, which has no
  `OOMPolicy` for scopes), the server starts as a detached process, which stops when the group of the program that
  started it is stopped.
- `--own-group` only tells the server that it is in a scope. It keeps that as `own_group` in `run/server.json`.
- `tcb doctor` (CLI-8) has a line `background`: `ok` when the running server has a group of its own, or, with
  none running, when a scope can be made here, which it tries the same way. Otherwise it warns, without
  failing, that the server stops with the program that started it: because no scope can be made here, or, where one
  can, with `tcb restart` as what to do.
- When Linux stops an agent or a script for its memory, the server and the other agents go on
  (`OOMPolicy=continue`), and the step fails like that of any crashed agent (ENG-28). A process ended by
  a signal Towercab did not send counts as exit code 128 + the signal (137), never as 0, so a script
  killed halfway doesn't pass.
- Verified by: `cli: the server starts in a systemd scope of its own`,
  `cli: without a scope the server starts as before and doctor says so`,
  `engine: an agent or script that is killed fails its step and the others go on`,
  `manual: start a server from a scope, stop that scope with systemctl, and the server still answers`
