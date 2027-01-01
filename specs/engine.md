# Engine

Status: Live
Prefix: ENG

## Purpose

The engine moves each work item through its route, runs its steps and gates, and keeps state so a
restart loses nothing.

## Requirements

### ENG-1 · Creating an item

A new item pins the workflow, picks its route, gets a workspace and enters its first stage.

- An item is `WI-<n>`; statuses active, blocked, done, dropped, cancelled. It pins the latest valid
  workflow version, picks its route (WF-8), starts its coordinator when the flow says `start: always` (AGT-9) and enters the first stage, or
  the interview first (ENG-16). Its workspace is made at once for a local folder, and before the
  first stage runs when the repository must be cloned or fetched (REPO-3) or comes from the
  interview. A second open item for the same source ref is refused.
- Loading a source (`tcb load` or a poll, ENG-21) skips a ticket that already has an item, open or
  finished, so a finished ticket never comes back as a duplicate; `reopen` puts its item back to work.
- Verified by: `engine: create enters the first stage`, `engine: second open item for a source ref is refused`,
  `sources: a finished ticket is not loaded again`

### ENG-2 · Running a stage

A stage runs its steps in order, then its gate; a passing gate gives `pass`.

- Steps whose `when` is false are skipped. The outcome follows `on` (WF-12).
- Verified by: `engine: steps run in order then the gate`, `engine: when false skips the step`

### ENG-3 · Failures and retries

A failing step is retried, then the stage ends in `error` unless failure is allowed.

- `retry` extra attempts; then outcome `error`, unless `allow_failure`.
- Verified by: `engine: failed step retries then errors`, `engine: allow_failure continues`

### ENG-4 · Blocking

An item the engine cannot move on is blocked, with a reason.

- Causes: an unhandled outcome, an edge to `blocked`, an expression error, a reached visit cap.
- Verified by: `engine: unhandled outcome blocks with a reason`

### ENG-5 · Invalid agent outputs

An agent whose outputs do not match the schema is told what is wrong and asked to fix them.

- At most `output_nudges` (default 2) nudges, then the step fails. An agent that finishes while a
  person typed in the last `person_quiet` is held (Your move) until the person releases it. Only
  typing counts: moving the mouse, scrolling or clicking over its terminal does not hold it
  (AGT-14).
- Verified by: `engine: invalid output nudges then fails`,
  `input: moving the mouse over a finished agent does not hold it`

### ENG-6 · Trail and progress

Every stage entry is logged, and the item shows a progress bar by phase.

- Trail rows: stage, visit (attempt) number, reason. Progress bar: one segment per phase
  (done/current/to-do) with marks at person gates; `progress: hide` leaves a stage out.
- Verified by: `engine: trail logs attempt and reason`, `engine: progress bar groups by phase`

### ENG-7 · Workspaces

Each item works in its own git worktree, so items never clash, even on one repository.

- `worktree` (default): `git worktree add -b tcb/{id}-{slug} <run>/ws/<item> <base>`, from a local
  folder or from tcb's cache of a remote repository (REPO-3). `none`: a plain folder. tcb itself
  never commits or pushes; it clones and fetches only into its cache.
- Verified by: `workspace: worktree on the item branch`

### ENG-8 · Diffs

The diff of an item is shown per attempt or for the whole item.

- Per attempt: since the commit at stage entry. Per item: since the base branch.
- Verified by: `workspace: diff per item and per attempt`

### ENG-9 · Admission

At most `max_running_sessions` agent sessions run at once; the rest wait, and work that is further
along goes first. An agent that waits for the person may be left out of the count (ENG-51).

- When a slot frees up, it goes to the waiting step whose item is furthest along its route (a review
  before a new build), so started work finishes before new work starts. ENG-50 says who goes first among
  equals. Waiting steps show as `queued`.
- A stage marked `finishing: true` (short closing work, such as opening a pull request or merging)
  may also use `limits.finishing_slots` extra slots (default 1), which other steps never take. So a
  two-minute merge never waits hours behind builds that hold every normal slot.
- Verified by: `engine: admission queue is FIFO`, `engine: admission serves the furthest item first`,
  `engine: a finishing step uses the reserved slot`

### ENG-10 · Cancellation

Cancelling stops sessions gently, then kills them.

- Sessions get `cancel_grace` (default PT10S) after SIGTERM, then SIGKILL.
- Verified by: `engine: cancel stops the item`

### ENG-11 · Timers

Timers survive a restart and can be sped up for tests.

- Timers are stored with an absolute due time. `idle_timeout` only flags an agent as possibly
  waiting; `timeout` fails the step. `serve --time-scale f` divides every duration by f.
- Verified by: `engine: wait polls until an outcome`, `engine: wait timeout takes its outcome`

### ENG-12 · Workflow versions

An item keeps the flow it started with; global settings follow the latest valid file.

- Global keys (sources, adapters, limits, coordinator, ...) come from the latest valid version.
  Changes take effect with `tcb reload`.
- An item whose flow was saved by an older tcb still opens and runs: `commands` and
  `security.agent_allowed_commands`, when missing from the saved flow, count as empty.
- Verified by: `engine: item keeps its pinned flow after reload`,
  `engine: an item pinned to a flow saved by an older tcb still opens`

### ENG-13 · State and restart

State lives in SQLite, and a restart picks up where it left off without repeating unsafe work.

- Database `run/tcb.db`. After a restart, agents resume their sessions, idempotent scripts rerun,
  steps with `on_restart: block` or non-idempotent scripts block the item. Step runs and decisions
  belong to one stage entry, so a back-edge that resets visits never reuses an old result.
- Verified by: `engine: restart reruns idempotent scripts and blocks unsafe ones`

### ENG-14 · Sections

Every item sits in exactly one section that says who has to act.

- Needs you (`your_move`): blocked, approval or person step open, agent asks, agent waits for permission or
  an agent gone quiet without a command it waits for (AGT-16), held finished agent, coordinator stopped, proposal waiting, talk required.
  Working (`agent_working`): agent (also one that waits for a command it started), gate check, system wait
  or coordinator working.
  Waiting: a person-side poll, queued, or an item that waits for others (ENG-33). Done: done, dropped or cancelled.
  Each row has a short reason that does not repeat the stage: `waits for your approval (G1)`,
  `Build asks: which VAT table?`, `verify hit its visit cap`, `make running`,
  `build waits for a command it started 20 min ago`, `coordinator waits for
  a permission: run git status --short | head; ls… (shell operators)` (ENG-22),
  `the coordinator interviews you before work starts`.
- Verified by: `sections: one section per item with a reason`,
  `busy: an agent with a command still running counts as working and says since when`

### ENG-15 · Operator actions

A person or agent can steer an item with a small set of actions, each with a reason.

- `resume`, `goto <stage> [--carry n=ref]`, `rerun <step>`, `start <step>`, `force <outcome>`,
  `set_autonomy <level>`, `reroute <workflow> [--to stage]`, `cancel`, `stop <session>`, `note`,
  `ask`, `ask_clear`, `name`, `escalate`, `standing_order <stage> <choice> [--if
  verdict_pass|always] [--for all]`, `standing_order_clear [<stage>] [--for all]`, `upgrade`, `reopen [<stage>]`,
  `command_mode <mode>`, `allow_command <prefix>` (ENG-18), `set_repo <repository>` (WF-27),
  `run_after [<item> ...]` and `start_now` (ENG-34), `update_ticket` (ENG-45).
- `set_repo` gives a task its repository, or several (REPO-7), while it has no workspace yet, and a task blocked
  because its repository was not found carries on with it.
- In version 3, `force` on the approval before a step settles that approval: `pass` approves it,
  `fail` sends the work back with the reason as the comment, and any other outcome is refused,
  because it would skip the step. Skipping a step stays an explicit choice (`goto`, or Skip at
  "Your call").
- `reopen [<stage>]` puts a finished item back to work at that stage (default: the stage it
  finished in), for example one closed as done by mistake. Its workspace is made again from its
  branch, which tcb keeps.
- `upgrade` moves the item to the latest valid flow version, so a fix to the flow (an actor's
  permissions, a prompt) reaches an item already under way. Its route and stage must still exist;
  the current step starts again under the new version; an approval that was open is asked again.
- Each needs a reason and an expected item revision; a stale revision is rejected (HTTP 409).
  Final items accept only `note`, `name`, `reopen` and `update_ticket`.
- Verified by: `ops: stale revision is 409`, `ops: final item accepts only note and name`,
  `ops: goto and force`, `ops: standing order decides the next approval`, `ops: upgrade moves an item to the latest flow`,
  `ops: reopen puts a finished item back to work`, `ops: upgrade at an open gate asks again`,
  `v3: force on an approval before a step approves or sends back, never skips`,
  `v3: a repository name that matches nothing is asked for again`

### ENG-16 · The interview

A ticket that lacks what the flow needs is interviewed before work starts, so the person fills the
gaps by answering questions instead of editing the ticket.

- A stage lists what it needs from an item: `needs: {<field>: <what it is>}`. `repo` and
  `base_branch` fill the item's own repository and base branch; any other name fills
  `item.fields`. A need is missing when the item has no value or an empty one.
- When a new item's route has a stage needing a missing field, or the person picks the command
  mode (ENG-18), the item enters the stage `@interview` (shown as Interview) before the first
  stage. The item's card shows the missing fields as a form: a text field each, the flow's `repos`
  as suggestions for `repo`, which can name several (REPO-7), the command modes as choices. Start the work sends them (`POST
  /api/items/<id>/interview {fields}`, also `tcb interview <item> field=value ...`).
- A coordinator can ask instead: started from the card (AGT-9), or always with `start: always`.
  tcb tells it what is missing, `tcb_context` gives it the brief (the ticket, every stage on the
  route with what it needs, the missing fields), and it asks the person and submits the output
  `fields` with `tcb_submit`. Without a coordinator in the flow, its one agent step runs the interview actor (WF-17), always
  read-only, in the tcb home, and asks in its own terminal.
- tcb sets the values on the item, makes its workspace and enters the route's first stage. A field
  still missing runs the interview again; at `interview.max_visits` the item is blocked naming the
  missing fields. An item missing nothing skips the interview.
- Verified by: `engine: the interview is a form the person fills in`, `engine: a ticket missing a need is interviewed first`,
  `engine: a complete ticket skips the interview`

### ENG-17 · Remembered answers

When the person tells tcb to remember an answer, tcb gives the same answer to the same approval on
later items instead of asking again.

- `standing_order <stage> <choice> --for all` stores the order for the whole tcb home (table
  `standing_orders`), not only the item. Every later approval of that stage, in any item, is
  decided the same way (with the comment `remembered answer`), until `standing_order_clear <stage>
  --for all`. An item's own order wins, and an escalated item still waits. The coordinator does
  this when the person says to remember an answer.
- Verified by: `ops: a remembered answer decides later items`

### ENG-18 · Permissions decided once, up front

Before work starts, the coordinator's interview asks the person how freely agents may run commands
on this item, and from then on agents run what that allows without stopping to ask.

- The flow file lists the choices and the default (WF-1): `commands: {modes: {<id>: {description,
  allow}}, default, ask}`. `allow` is a list of command prefixes or `'*'` for any command
  in the workspace. `ask` (default true when there are two or more modes) makes the interview ask
  for the mode; without it every item uses `default`. Errors: an unknown `default` (E104), modes
  without a `default` (E102), `ask` with fewer than two modes (E103).
- The interview's output gets a `commands` field (one of the mode ids); tcb stores it on the item
  (`items.commands.mode`). The mode in force is the item's, else the flow's `default`. A flow
  without `commands` (no modes) keeps Claude Code's own behaviour: harmless commands run freely
  and the hook answers `permissionDecision: ask` for anything else, so Claude Code prompts as it
  did before. `command_mode <mode>` changes it later and
  `allow_command <prefix>` allows one more command for the item (ENG-15); the coordinator runs both
  only with the owner's words (AGT-8).
- tcb's PreToolUse hook asks the server about every Bash command. A command whose every part
  (split at `&&`, `||`, `;`, `|`, `&` and newlines outside quotes) is harmless (ENG-20), allowed by
  the mode, or allowed for the item runs at once: the hook answers Claude Code with
  `permissionDecision: allow`, so Claude Code shows no prompt of its own and never offers another
  permission mode. Any other command is refused with a message saying how to ask (ENG-20). A session
  in Claude's auto mode (`permissions: auto` or `review`, AGT-2) gets `allow` for what the mode
  allows and leaves everything else to auto mode's own check. A read-only session (helpers,
  `read_only` or `review` actors, an `edits: never` coordinator) never gets a mode's `'*'`.
- The same policy goes into the Claude Code settings tcb launches each session with (AGT-2):
  `permissions.allow` gets `Bash` for `'*'`, else `Bash(<prefix>:*)` for every harmless, mode and
  allowed prefix, and a session not in Claude's auto mode gets `permissions.disableAutoMode:
  "disable"`, so Claude Code never offers to switch to auto mode. Edits keep following the actor's `permissions` (`edit` → `acceptEdits`).
- Pushing, network and secrets (SAF-2, SAF-3, SAF-5, SAF-6) are checked first and are unchanged.
- Verified by: `workflow: command modes are read`, `engine: the interview asks for the command mode`,
  `security: the command mode decides which commands run`,
  `security: a flow without command modes keeps Claude Code own prompts`,
  `security: push and fetch stay denied whatever the command mode`,
  `adapters: claude settings carry the command mode and turn auto mode off`

### ENG-19 · Waiting for the person does not use up a step's time

The time an agent spends waiting on the person does not count against its step's time limit, so a
step is never stopped because the person was slow.

- An agent step's `timeout` counts only the time the agent is not waiting on the person. It waits
  while it has an open question (`tcb_ask`), its item has an open approval, person step, proposal,
  held or talk decision or a question from the coordinator, its terminal shows a prompt now
  (UI-9), however long the terminal keeps redrawing around it, or it talks with the person and has
  finished its turn (ENG-24).
  The clock stops once the agent has submitted. The coordinator's interview has no time limit.
- Time the computer slept is not the agent's time: the limit is counted in ticks of at most a
  second, and a tick that comes later than twice its interval counts only twice its interval.
- Verified by: `engine: time waiting on the person does not count against the step timeout`,
  `sections: a prompt stays in Needs you while the terminal only redraws`,
  `engine: a jump in the clock after the computer slept does not count against the step timeout`

### ENG-20 · Harmless commands need no OK, and agents ask once

An agent never stops to ask before a command that only reads, records its work or runs the
project's checks, and the flow can add the commands its agents run all the time. When an agent does
need the person, it says so once, with `tcb_ask`, and keeps working on whatever does not
depend on the answer.

- Claude actors get `SAFE_COMMANDS` (`src/adapters.ts`) in their allow list: read-only git (`status`,
  `log`, `diff`, `show`, `branch`, `rev-parse`, `ls-files`, `blame`, `grep`, …), file reading (`ls`,
  `cat`, `head`, `tail`, `wc`, `grep`, `rg`, `sed -n`, …) and read-only `gh` (`pr view`, `pr diff`,
  `pr checks`, `run view`, …).
- tcb's PreToolUse hook counts more as harmless in every command mode (`HARMLESS` in
  `src/commands.ts`): `SAFE_COMMANDS`, more reading (`find`, `jq`, `cd`, `cut`, …), `git add` and
  `git commit` (local; pushing stays SAF-2/SAF-5), and common project checks (`npm test`,
  `npm run test|lint|typecheck|check|build|format`, `npx tsc`, `cargo test|check|clippy|fmt|build`,
  `go test|vet|build`, `pytest`, `make test|check|lint`, …). A part that writes a file (`>`), runs
  another command (`$(…)`, backticks) or uses `find -exec`/`-delete` is not harmless.
- `security.agent_allowed_commands` adds more (for example `npm test`, `go test`). Each entry
  `c` allows `Bash(c)` and `Bash(c:*)`, and the hook counts it as harmless.
- The deny list (`agent_disallowed_commands`, no push or network for actors without them, SAF-2,
  SAF-3) still wins over both.
- When a command mode (ENG-18) refuses a command, its message tells a step agent to ask the owner
  once with `tcb_ask`, keep working on what does not depend on it, and run the command again when
  the answer says it is allowed; it tells the coordinator to ask the owner in its terminal and then
  use `allow_command`. Every step agent's prompt also says that the owner does not watch its terminal,
  that `tcb_ask` asks them, and that a numbered list of choices becomes buttons (AGT-20).
- Verified by: `adapters: claude argv carries permission mode and mcp config`,
  `commands: harmless commands never need the person`,
  `commands: a command that writes or runs something else is not harmless`,
  `security: a refused command tells the agent to ask the owner once`

### ENG-21 · Sources check by themselves

A source can say how often tcb should check it, and tcb then picks up new tickets on its own, in the
background, without anyone running `tcb load`.

- A `mock` or `plugin` source may set `poll: <duration>` (WF-5), at least `PT1M`. tcb loads from it
  when the server starts and then every `poll` after the last check ended, creating items exactly as
  `tcb load` would (accept, autonomy, defaults, route). A poll makes items only from new tickets: a
  ticket that already has an item, open or finished, gets no second one, so a cancelled item does not
  come back on the next poll. What changed on its ticket can still reach the item (ENG-47). `tcb load` checks at once and skips the same way (ENG-2).
- Refusals are noted only when they are new: a `polled` event (no item) lists the items created and
  the tickets refused for the first time, or for a new reason; a poll with nothing new writes no
  event. The refusals already noted are kept in the database (`meta`), so a restart does not note
  them again.
- A poll that fails (a plugin error, no network, a git error) never blocks the server: it is noted
  as a `poll_failed` event (once per distinct error, not on every retry) and retried at the next
  poll. Only one poll per source runs at a time. A reload picks up added, changed or removed `poll`
  keys.
- `tcb status` lists each polling source under `polls`: how often, when it last checked, when it
  checks next, the last error, and as `note` a priority that is not a number (ENG-50).
- Verified by: `sources: a polling source picks up new tickets on its own`,
  `sources: a poll notes only new refusals`, `sources: a failing poll is noted and retried`,
  `workflow: poll must be at least a minute`

### ENG-22 · The question in the reason

When an agent waits at a permission prompt, its item's reason says what the agent asks for, so the
person knows without opening the terminal.

- tcb keeps a headless copy of every live terminal (`Live.screen()` in `src/sessions.ts`, read only
  when asked and kept until the terminal changes, so ten sessions stay cheap) and reads
  Claude Code's prompt box from it: from the solid rule above it to the `Do you want to …` line, split
  by its dashed rules into the tool (`Bash command`, `Read file`, …) with its description, the command
  or path, and why it asks. The reason becomes `<step> waits for a permission: <ask>` (or
  `coordinator waits for a permission: <ask>`), and the page shows the same reason in the row and the
  item's "waits for you" box. The short forms:
  - a path outside the workspace: `read /…/SKILL.md outside the workspace` (`edit` for an edit,
    `use` for a command), naming the last part of the path that is outside;
  - a command with shell operators or a variable Claude can't check: `run <command, up to 48
    characters> (shell operators)` or `(a variable it can't check)`; any other command: `run <command>`;
  - an edit or new file: `edit a.ts`, `create a.ts`, from the question itself; the folder trust
    prompt: `trust this folder`; another tool: its name and first line.
- When no prompt box can be read (another adapter, or a screen tcb does not recognise), the reason
  stays `<step> waits for a permission`. tcb only reads the screen; it never answers the prompt.
- Verified by: `sections: a permission prompt says what it asks`,
  `sections: a step waiting at a permission prompt names it in its reason`

### ENG-23 · Schedules start recurring work

A schedule source (WF-18) creates its item at every due time on its own, exactly once per due time,
so recurring work starts without anyone; after a restart it makes up at most the latest run it
missed.

- tcb checks the schedule sources of the latest valid flow when the server starts and then every
  second. At a due time it creates the item as `tcb create` would (the source's defaults, accept,
  autonomy and route), with `source_ref` set to the due time (ISO 8601, UTC) and the field
  `scheduled_for` to the same, and writes a `scheduled` event (no item) naming it.
- One item per due time, never two: a due time that already has an item, open or finished, is not
  made again, and the last due time done is kept in the database (`meta`, `schedule:<source>`).
- An `every` schedule without `start` runs first when tcb first sees it, then every interval
  from then. A schedule counts only due times from when tcb first saw it (or saw it changed by a
  reload): adding `days: [mon]` on a Tuesday does not create Monday's item.
- After downtime (a stopped server or a restart) tcb creates the item for the latest due time it
  missed, which is never more than one interval old; earlier missed runs are left out, so a server
  that was off for three weeks makes one weekly roundup, not three.
- A run that fails (a refusal by `accept`, an error) writes a `schedule_failed` event, once per
  distinct error, and is tried again every minute until it succeeds or the next due time replaces it.
- `tcb status` lists each schedule source under `schedules`: the schedule, the last due time done,
  the next run (`next_at`, and `next` in local time, `2026-12-28 09:00 mon`) and the last error.
  `tcb load` refuses a version 2 schedule source; a version 3 one starts its task now (ENG-31).
- An `every` schedule is sped up by `serve --time-scale` like any duration (ENG-11); weekday
  schedules follow the wall clock.
- Verified by: `schedule: an interval source creates one item per due time`,
  `schedule: weekdays and a time of day`,
  `schedule: a restart neither repeats a run nor catches up more than one interval`,
  `schedule: a refused run is noted once and tried again`, `schedule: tcb status shows the next run`

### ENG-24 · Talking a step through in its terminal

A step with `talk: required` is a conversation between you and its agent, held in the agent's
terminal.

- The agent is told that you read this terminal: it asks there in plain text and waits, and does not
  use `tcb_ask`, whose text the terminal folds away. How it asks is up to its instructions (AGT-20).
- The item is under Needs you until you have written to the agent, and again whenever its terminal
  has been still for 5 seconds while the step runs; the card (`talk`, UI-11) opens the terminal.
- While it is your turn the step's time limit stands still (ENG-19), however long you take: the
  agent has finished its turn when its terminal has been still for 5 seconds and the bottom rows of
  its screen (as for prompts, UI-9) no longer show that it works (`CLAUDE_BUSY_PATTERNS` in `src/adapters.ts`, Claude Code's "esc to interrupt";
  the mock agent's `work` action shows the same). An agent that hangs in the middle of its work
  still shows that, so its time counts and it times out.
- Verified by: `talk: a step that must talk with you holds the conversation in its terminal`,
  `talk: an agent that hangs in the middle of its work still times out`

### ENG-25 · GitHub steps for several repositories

For an item with several repositories, each GitHub step covers all of them, and a merge that stops
halfway says which are merged and which are not.

- The rules of ENG-30 hold for each repository. What was pushed, checked and merged is kept per
  repository in the step's `repositories` output, written as it happens, so a restart or a new try
  goes on from there (`src/engine/together.ts`).
- `wait_for_checks` follows all pull requests at once and waits for every one, so one trip back to
  the agent carries everything that failed. Each reason names its folder, and the logs are in that
  checkout's `.tcb/ci-failure.txt`.
- `merge` stops at the first pull request that does not merge. A conflict is a "no" and anything else
  a technical problem; both end with "Merged: … Not merged: …" and the links, or "Nothing is merged."
- The branch of each repository is kept up to date with its own base (ENG-53, ENG-54); one that is
  merged already is left alone.
- Trying again merges only what is left. After work sent back, a merged repository without new commits is
  left as it is and stays merged, also when its branch was rebased onto the base that now holds the
  change; one with new commits gets a new pull request.
- An item that runs after this one (ENG-32) starts once every pull request is merged and the item is done.
- Each merge is a `merged` event in the item's history, with the repository.
- When checks were skipped at "Your call", that counts for the commits pushed in each repository then,
  and the approval names the repositories without passing checks.
- Verified by: `v3: a merge that fails halfway stops, says what is merged, and carries on from there`,
  `v3: a conflict halfway through the merge goes back, and the merged repository stays merged`,
  `v3: a merged repository rebased onto its base still counts as merged`,
  `v3: an item that runs after one with several repositories starts once all of it is merged`,
  `v3: skipped checks in several repositories merge only after the person approves`

### ENG-26 · A script step once per repository

A script or wait step can run once in each repository of an item instead of once in its workspace.

- `each_repository: true` on a script step (version 3, WF-21). It runs in the item's order, in each
  checkout, with `TCB_WORKSPACE`, `TCB_REPO` and `TCB_BASE_BRANCH` of that repository, its folder in
  `TCB_REPO_NAME`, and `TCB_REPO_CHANGED` `true` or `false`, so a script can pass at once where there
  is nothing to do. It runs in unchanged repositories too.
- The first `fail` or problem ends the step, with the repository's name before the reason. With
  `repeat_every` each repository is waited for in turn; `give_up_after` covers the whole step. Numbers
  the script reports are added up.
- An item with one repository runs the script once, as without the key.
- Verified by: `v3: a script step runs once per repository`

### ENG-28 · A technical problem is tried again, then the person is asked

A technical problem is not a "no": Towercab tries the step again three times with growing pauses,
and then asks the person. It never goes to `on_fail` (WF-21).

- Technical problems: an agent that crashes or ends without reporting, a script that exits with an
  error or does not answer within `give_up_after`, GitHub unreachable, a closed pull request, a
  merge GitHub refuses, checks past `give_up_after`, a repository GitHub cannot tell about.
- The pauses are 10 seconds, then 20, then 40 (the time scale applies). After the fourth failed try
  the item stops at "Your call" (ENG-29) with the step's last error in the question. Each failed
  try is a `step_failed` event, which the coordinator hears. Cloning or fetching the item's
  repository, and looking it up on GitHub, are tried again the same way before the item is blocked.
- Every call to GitHub or git in a GitHub step gives up after a time limit (2 minutes; 10 for a
  push or a fetch), which counts as a technical problem, and stops at once when the item is
  cancelled, upgraded or Towercab shuts down. So does cloning or fetching the item's repository
  before work starts, but only when git makes no progress for 10 minutes: a large clone that keeps
  downloading is not cut off (git runs with `--progress`, and each report counts as progress). A
  clone that did not finish is removed, so the next try clones again. A clone or fetch stopped by a shutdown, cancel or upgrade is not a failure: the item is
  not blocked, and after a restart it gets its repository and goes on by itself (versions 2 and 3).
- A step's result is only used while its item is still running: one that arrives after the item
  was stopped is dropped and the step runs again. In version 3 a step that said anything but pass
  leaves the item at that step until the outcome is acted on, so a restart in between reads the
  outcome again instead of passing over it. Version 2 moves past the step as before, so `resume`
  after a block that came from a step's outcome goes on.
- Verified by: `v3: a technical problem retries with growing pauses, then asks the person, never on_fail`,
  `v3: a closed pull request and checks past give_up_after are technical problems`,
  `v3: an upgrade while checks report red does not lose the red`, `v3: a failed clone is tried again before the task is blocked`,
  `v3: a GitHub call that hangs gives up, and a cancelled task is not merged`,
  `v3: a clone that hangs gives up, and cancel stops it at once`, `v2: resume after a block from a step outcome goes on`,
  `v3: a clone interrupted by a restart goes on after it`, `v2: a clone interrupted by a restart goes on after it`,
  `repos: a slow clone that keeps making progress is not cut off`

### ENG-29 · "Your call": try again, skip or drop

When a version 3 item cannot go on by itself it asks the person what to do: try the step again,
skip it and go on to the next step, or drop the item. The same holds for a level the flow does not
know and for changing an item's level.

- It stops at "Your call" (the hidden stage `@ask`, a decision with the choices `try_again`, `skip`,
  `drop`) after a "no" in a flow without `on_fail`, after a technical problem retries did not fix
  (ENG-28), and when a step would run more than the flow's `max_tries` times. The question says
  which step and why.
- A run that a conflict or a moved base caused is not one of the `max_tries` (ENG-54).
- Try again runs the step again and gives it, and every step after it in the flow, their full
  number of tries back, so one more attempt does not stop again at each next step. Skip goes to
  the next step of the flow, or finishes the item after the last one; an approval before that step still
  applies (WF-20). Drop drops the item.
- An item that names a level the flow does not have (a plugin ticket's `autonomy`, for example) is
  held before any work: the person picks one of the levels. Towercab never falls back to another
  level by itself. A pick belongs to the flow version it was made under: after an upgrade to a
  version without that level, the person is asked again.
- Once work has started (a step of the flow has run; the interview and "Your call" are not work),
  an item's level can only change to one that asks at least as much: every step the current level
  asks before (every step of the item's flow, for an item without a level) must be in the new
  level's list. Otherwise the change is refused with a sentence that names the steps the new level
  would no longer ask about.
- The coordinator may change a level on its own only to one that asks at least as much, compared
  this way and not by the order the levels are written in; anything else needs the owner's words
  or becomes a proposal (AGT-8). For a task held on a level the flow does not have, picking one is
  always the person's: the coordinator needs their words.
- Verified by: `v3: max_tries asks the person to try again, skip or drop`,
  `v3: a task naming a level the flow does not have is held until the person picks one`,
  `v3: once work has started a level only changes to one that asks at least as much`,
  `v3: a level picked before an upgrade that removed it is asked again`, `v3: the interview is not started work for a level change`,
  `v3: the coordinator may only tighten a level on its own, whatever the order of levels`,
  `v3: the coordinator cannot pick the level of a task held on an unknown one`

### ENG-30 · Towercab does the GitHub steps itself

The GitHub steps push, open the pull request, follow its checks and merge it, done by Towercab with
the GitHub sign-in of `gh`, in one module that keeps who signs in apart, so a GitHub App can take
its place later.

- `src/github.ts`: the steps use only the `GitHubApi` interface; `GhCli` answers it with `gh`.
- Towercab records the commit it pushes for the item. It never merges a commit other than that one
  once its checks passed (or the person skipped them for that commit) and the person approved what
  came before, and it never overwrites a commit it did not push itself.
- `open_pull_request` pushes the item's branch. A push that only moves the branch forward is a
  plain push. When the branch on GitHub is exactly the commit Towercab pushed last and the
  workspace no longer builds on it (a rebase), it pushes with `--force-with-lease` against that
  commit. Anything else on GitHub (someone else's commit) is a technical problem that says so, and
  nothing is overwritten. The decision comes from the commits themselves, not from git's messages.
  It then opens the pull request with the title and body the agent before it wrote (AGT-13), or
  updates the open one's text through the REST API (`gh pr edit` of older gh versions fails on
  GitHub's retired classic projects). A pull request closed on GitHub is a technical problem that
  asks the person to reopen it or drop the item; no second one is opened.
- `wait_for_checks` and `merge` refuse, as a technical problem with a plain sentence, when the
  newest commit in the workspace is not the pushed one (its push failed and the person skipped
  that step): the older pushed commit is never checked or merged in its place.
- `wait_for_checks` waits for the checks of the pushed commit: while GitHub still shows another
  commit as the pull request's head it is not ready, and after a minute that is someone else's
  push (a technical problem). It looks every 30 seconds. Failed checks are a "no": the failing jobs' log tails
  (the 200 lines up to just after the last `##[error]`, without timestamps), or what any other
  check found (ENG-55), go to `.tcb/ci-failure.txt` in the workspace, kept out
  of git by `.tcb/.gitignore`, and the file is removed when checks pass. A repository without
  workflows passes after a minute without checks; GitHub failing to say whether there are
  workflows is a technical problem, never a pass. A conflict with the base is a "no", with the base
  fetched first, so `origin/<base>` is ready to rebase onto. Most conflicts are found earlier, before
  the review or the push (ENG-53); every conflict follows the rules of ENG-54.
- `merge` merges with `method` (`squash` by default) and deletes the branch. It merges only the
  pushed commit; it tells GitHub so (`--match-head-commit`), and a head GitHub still shows
  otherwise after a minute is someone else's push. A pull request already merged at that commit
  passes. Otherwise it merges only when the item's last passing checks were of that commit, or the
  person explicitly skipped the checks step at "Your call" while that commit was the one pushed:
  their decision for that commit only, and the merge then always asks them first, at every level
  ("You skipped the checks for <commit> …"). Any other case (for example `goto merge` past running
  checks) is refused as a technical problem. It waits up to a minute for GitHub to know whether it can merge, tries again up to four times when GitHub says the
  base branch was just modified, and passes only when GitHub says the pull request is merged. A
  conflict is a "no", with the base fetched first. When the base has moved since the checks passed, the
  branch is combined with it and checked again before the merge (ENG-54).
- Verified by: `v3: a task runs to merged at the careful level`, `v3: a task runs to merged at the normal level`,
  `v3: a task runs to merged at the hands_off level`,
  `v3: failed checks go back to build with the log tails in the workspace`,
  `v3: a conflict at checks goes back to build with the base fetched`,
  `v3: a conflict at merge goes back to build with the base fetched`,
  `v3: open_pull_request reuses the open pull request and pushes a rebased branch with lease`,
  `v3: a repository without checks passes after a minute`,
  `v3: merge tries again when the base just changed and passes only when merged`,
  `v3: a commit someone else pushed to the branch is never overwritten`, `v3: checks wait until GitHub shows the pushed commit`,
  `v3: merge takes only the commit that was checked and approved`,
  `v3: GitHub failing to say whether there are workflows is a technical problem`,
  `v3: a pull request closed on GitHub is not replaced by a new one`,
  `v3: skipped checks let exactly that commit merge, after the person approves it`,
  `v3: a pull request already merged at the pushed commit passes`,
  `v3: checks and merge refuse when the newest commit was not pushed`

### ENG-31 · A schedule's task waits for the last one, and starts now when asked

In a version 3 flow a schedule (WF-30) starts no second task while its last one is unfinished, and
the person can start its task at once.

- A schedule runs as ENG-23 says: one task per due time, and after downtime only the latest missed
  one. New in version 3: when a due time comes while the newest task of that schedule is active or
  blocked, no task is made for it. The due time counts as done (it is not made up later), the
  unfinished item's history says "The schedule <name> came due again (Today 09:00) and started no
  second item, because this one is not finished" (event `schedule_skipped` with `source` and
  `due`), and the schedule on the page says `Skipped Today 09:00: WI-<n> was not finished yet` until
  a later due time starts a task.
- Start now (the page, or `tcb load <schedule>`, `POST /api/load`) makes the task at once, also
  when the schedule is paused or its last task is unfinished, since the person asked. It is made
  as at a due time, with `now` as the date, `source_ref` `now:<ISO time>` and a `scheduled` event
  with `now: true`; the schedule's own times and its last due time stay as they were.
- From then on the task is ordinary work: its flow, steps, approvals, level and page are those of
  any task.
- Verified by: `schedule: a new due time starts no second task while the last one is unfinished`,
  `schedule: Start now makes the task at once, and tcb load does the same`,
  `schedule: a scheduled task goes through its flow like any other`

### ENG-32 · An item can run after others

An item may name one or more items it runs after. Until all of them are finished it waits before its
first step, and then it starts by itself.

- `create` takes `after`, a list of items (`WI-12`), in any repository, or of tickets that have no item
  yet (ENG-43); a ticket can bring its own order (WF-34). They are kept on the item (`run_after`) with `waits`, 1 until it starts, so the
  order and the waiting survive a restart. An item whose order is through already starts at once,
  and an item without one behaves as before. An item that only waits for its first place can still be
  given an order (ENG-52).
- While it waits it has no agent, no coordinator, no workspace and no place in the running limit,
  and it is in no stage yet: the interview (ENG-16) also comes after the wait.
- Finished means `done`: the item reached the end of its flow. A blocked, dropped or cancelled item
  is not finished, and one that is reopened is unfinished again for whoever still waits. An item that
  wrote a ticket is finished when that ticket is too (ENG-44).
- What waits is looked at when an item finishes, when a source was read, when an order changes and
  when the server starts. The item then enters its first stage and its workspace is made as ENG-1
  and REPO-3 say, from the repository as it is at that moment, so it contains the earlier work.
- The flow version is still the one from when the item was made (ENG-12); `upgrade` works while it
  waits.
- Verified by: `order: an item waits without agent, workspace or slot, and starts by itself`,
  `order: a started item contains the work it waited for`, `order: the wait survives a restart`,
  `order: the interview comes after the wait`,
  `v3: a task that runs after another starts at its merge, not at its pull request`

### ENG-33 · A waiting item stays under Waiting

A waiting item stays under Waiting, whatever happens to what it waits for, until that is finished or
the person changes something.

- The reason names what is still to come: `waits for WI-12: Sign in with GitHub`. An item that will
  not finish by itself comes first and says so: `waits for WI-12, which was cancelled` (or
  `dropped`). A ticket without an item says what holds it up (WF-38).
- The person can start it now, change what it runs after (ENG-34) or cancel it. Actions on running
  work (`goto`, `rerun`, `start`, `force`, `reroute`, `stop`, `ask`) are refused with a sentence that
  says so, and so is starting its coordinator.
- An item cancelled while it waited waits again when it is reopened without a stage.
- Verified by: `order: a cancelled or blocked earlier item keeps it under Waiting`,
  `order: actions on running work are refused while it waits`

### ENG-34 · The order can change while an item waits

What an item runs after can be changed while it waits for others or for its first place (ENG-52), and
it can be started without waiting.

- `run_after [<item> ...]` sets the whole list: leave one out to remove it, add one to wait for it
  too. With nothing unfinished left the item starts. A ticket without an item is named by its id (ENG-43).
- `start_now` starts the item at once; what was not finished leaves its list, and stays on its ticket (WF-40).
- An order that goes in a circle is refused with the items in it: `this order goes in a circle: WI-1
  would run after WI-3, which runs after WI-2, which runs after WI-1`.
- After that `run_after` is refused, and `start_now` as soon as the item no longer waits for others
  (HTTP 409).
- Verified by: `order: the order changes while it waits, and not after`,
  `order: a circle is refused and names the items`

### ENG-35 · Finished work costs nothing

A server where nothing happens does almost nothing, and showing the page costs the same however
much work is finished.

- The hub's tick (every 400 ms) reads only live sessions, open decisions and, each second, open
  items and finished ones not yet seen in Done (CLI-9). It notices the same things as quickly.
- `GET /api/state` reads open items in full and of finished ones only the list of ids. What it says
  about a finished item is worked out once and kept in memory (`Store.keep`) until anything about
  that item is written: the item, its trail, visits, section, step runs, decisions, sessions or
  events. Every write goes through `Store`, which drops what was kept, so the page never shows
  something old. An item's age is worked out each time, and so is what its agents do while a session
  of it still runs.
- A statement is prepared once. Indexes on the item and the status keep SQLite from walking whole
  tables; a database from an earlier version gets them when the server starts.
- Verified by: `light: an idle tick and a page refresh read no more with hundreds of finished items`,
  `light: the page gets the same answer about open and finished items as before`,
  `light: whatever changes about a finished item shows at the next refresh`

### ENG-40 · Every wait is recorded with its start and end

Towercab keeps when a run started and stopped waiting for a free agent slot, and when its agent
stood at a prompt in its terminal, so nothing has to be guessed about where time went.

- Table `waits`: `item_id`, `step_run`, `kind` (`queue` or `prompt`), `started_at`, `ended_at` (empty
  while it lasts). A queue wait starts when no slot is free (ENG-9) and ends when the run gets one or
  is stopped; a prompt wait starts and ends when the hub sees the prompt come and go. Waits for the
  person's answers are decisions, as before.
- When Towercab stops, open waits end. After a crash they end at the last reading of the meter
  (MET-49), the last sign of life. `meta.waits_since` is when a server first recorded waits.
- A command that Towercab refuses to an agent leaves an event `refused` with the session's name. The
  command is not kept, since it may hold a secret.
- Verified by: `engine: a run that waits for a free slot keeps when the wait began and ended`,
  `engine: a wait left open by a crash ends when Towercab last showed a sign of life`,
  `sections: an answered prompt leaves Needs you at once`,
  `engine: a command refused to an agent is counted, never written down`

### ENG-41 · What became of a pull request is read from GitHub

Towercab asks GitHub, in the background and sparingly, what became of the pull requests it opened:
merged, closed, reverted, reviewed by a person, or changed later, and which deployments there were.

- With the sign-in of the GitHub steps (ENG-30) and one GraphQL question per repository for up to 50
  pull requests, a minute after the start and then every 15 minutes, in real time. After an error the
  pause doubles, up to 4 hours. Merged pull requests are asked about once; others until 90 days after
  they were opened. A repository with nothing opened in 90 days is left alone once its past was read.
  With mock agents nothing is asked.
- `pull_requests` keeps state, times, merge commit, the files it added and when the first review by
  a person came (never who). Reverted means a later commit on the main branch says so: `Revert "…
  (#n)"`, `Reverts #n` or `This reverts commit <sha>`; a revert of a revert is none. `deployments` keeps
  the last 100 of each repository. `task_links` keeps which task was made from a file another one's
  pull request added (MET-72), and when that file was next changed by anything but that task's own
  merge.
- One answer holds the newest 1000 commits of the main branch. Older ones since the first pull request are
  read on from there, 1000 more at each following time, and panel F says so until all are read (MET-77).
- When GitHub does not answer, the figures stay as they were, the reason is kept for the page
  (MET-77) and logged once, and no running work is disturbed.
- Verified by: `engine: what became of the pull requests Towercab opened is read from GitHub`,
  `engine: when GitHub does not answer, the figures stay and the panel says how old they are`,
  `engine: a main branch longer than one answer is read on until its first revert is found`,
  `engine: a commit that takes a pull request back is told from one that brings it back`

### ENG-42 · Facts from outside are checked at intervals

Towercab asks each facts plugin of the flow (WF-36) at its interval what happened outside, and keeps
the answers.

- Table `outside_facts`, one row per plugin and `ref`: the same fact again replaces its row, so an
  incident can get its end later. A fact it cannot read is left out with the reason; the others count.
- A plugin that fails or answers nonsense leaves what it brought before, with the reason kept for the
  page (MET-77) and logged once. A changed plugin is loaded again (WF-31).
- Verified by: `engine: a plugin brings in incidents and findings, checked at intervals`

### ENG-43 · Any item can wait for a ticket that has no item yet

An item can run after a ticket that is not in Towercab yet, also a ticket of another source, and it
waits until that ticket has an item and the item is finished.

- `after` and `run_after` take, besides items, the id of a ticket that a source of the flow listed when
  it was last read: its `ref` or `key`, in capitals or not, or `<source>:<ref>`. The item's own source
  goes first, and an open ticket before a closed one. An id that fits several tickets is refused with their names, and one that Towercab does
  not know is refused with a sentence that names it.
- It is kept as `{ref, source}` in the item's `run_after` (without `source` for its own source), or as
  the item when the ticket has one already. Finished means what WF-34 says.
- Readings of a source run one after the other (ENG-45), so a slower, older one starts nothing early.
- Verified by: `order: any item waits for a ticket that has no item yet`,
  `order: an id that fits several tickets is refused with their names`,
  `sources: a slower reading that began earlier starts nothing`

### ENG-44 · Waiting for an item means waiting for the ticket it wrote

An item can say which ticket came out of it, and work that runs after the item then waits for that
ticket's item too.

- An agent step of a version 3 flow with `writes_ticket_for: <source>`, a source with a plugin, must
  report `ticket`, the ticket's id (`ref` or `key`). The last report counts. It is kept on the item
  (`ticket`) before the step passes, so nothing starts between the end of the item and the next
  reading of the source.
- Until the source has listed the ticket once, it is unfinished: `waits for WI-5, which wrote a ticket
  that intents does not list yet`. From then on it is finished as any other ticket (WF-34), and the
  reason names it: `waits for WI-5, which wrote 'Export orders', which is not merged yet`.
  In `waits_for` and `runs_after` the entry is the item, with what is to come of the ticket as `wrote`.
- The ticket's item shows what waits for it (UI-31), and an order that goes in a circle through the
  item that wrote a ticket is refused (ENG-34).
- Verified by: `v3: work that runs after an item also waits for the ticket it wrote`,
  `v3: a ticket whose order leads back to it through the item that wrote it is refused`,
  `v3: writes_ticket_for names a plugin source, and the report must then name the ticket`

### ENG-45 · No change for a ticket gets lost

A change is kept until the tracker has it, and no item waits for that.

- The change is saved together with the item's own change (table `ticket_changes`), under an ID that
  stays the same, so a plugin can tell that one arrived twice.
- Per ticket only the newest state is kept to send: how it ended or that it is open again, that work
  started, its level, its order. An item that ends no longer reports that it started.
- After an error the next try comes after 1 minute, then 2, 4 and so on up to an hour, and at once
  after a restart. The reason shows on the item from the first error (UI-53) and is in its history once.
- `refused` and `conflict` are final until the person says `update_ticket` (Try again).
- One call per source runs at a time, `load` included, and each has 5 minutes. After that its signal is
  aborted; until the call has really ended, that source's next calls fail with a sentence that says
  it is busy. Items, other sources and stopping the server never wait for a plugin.
- Verified by: `tickets: a change survives an error and a restart with the same id`,
  `tickets: only the newest state is kept to send`, `tickets: a refusal waits for the person`,
  `tickets: a slow plugin holds up only its own source`, `tickets: a plugin that hangs does not hold up a stop`

### ENG-46 · A change can be on its way

A plugin can say that a change is on its way, for example in a pull request, and Towercab asks again
until it is settled.

- After `on_its_way` Towercab sends the same change again after each check of the source (ENG-21,
  `tcb load`), or every 5 minutes for a source without an interval, until the answer is another one.
- Verified by: `tickets: a change on its way is asked about at each check until it is done`

### ENG-47 · The tracker wins over what it changed itself

An item follows its ticket when only the ticket changed; when both changed, nothing is overwritten.

- This needs a plugin with `update` (WF-39); that a ticket was closed counts for every source.
- Each reading is compared with the reading before (table `tickets`), never with the item, so
  Towercab's own change that is still on its way does not come back as news. The first reading of an
  item from before this feature is only kept.
- An item that waits (ENG-32) takes over the ticket's title, text and other fields, level and order.
  When its ticket is closed it ends too: finished as `done`, else as `cancelled`. None of this is sent back.
- When the ticket of an item at work is closed, a card asks: Keep working or Close item. The agents go
  on meanwhile. The card goes when the ticket is open again, and is not shown twice for one closing.
- When an item ends and somebody else closed its ticket before, nothing is sent, with the card open or
  after Keep working. If they ended in different ways, the item says that they differ.
- A ticket can have several items. While one is at work, the ticket is compared with that one. When all have ended,
  one finished item, older or newer, means finished, otherwise closed. The same rule says what Towercab
  reports (WF-40) and what `tcb sync` lists (CLI-20).
- When the item changed too, or it is at work already, both stay as they are and the item says in what
  they differ (UI-53). A change that was still to be sent then waits for the person. The remark goes
  when the two are the same again; for how they ended, also at a reading in which the ticket did not change.
- Verified by: `tickets: a waiting item follows its ticket`,
  `tickets: when the ticket and its item both changed, nothing is overwritten`,
  `tickets: a ticket closed while its item is at work asks the person`,
  `tickets: how somebody else closed a ticket is not overwritten when its item ends`,
  `tickets: Towercab may change how it closed a ticket itself`,
  `tickets: a ticket with a finished item is read back as finished, whichever item is newer`,
  `tickets: a difference that is none settles at the next reading`,
  `tickets: the example plugin takes back every change`

### ENG-48 · Artifacts are kept with the item

When a step passes, Towercab copies the artifacts it names (WF-42) out of the workspace, so they are
still there after the item ends.

- The copies are in `run/artifacts/WI-<n>/`, each named by a random id; table `artifacts` holds the
  step, the repository (when there are several), the path, the size and the kind. They are made before the
  item moves on, so a restart in between makes them again. A step that said no keeps nothing.
- When the step passes again, its new files replace all it had. A path that another step kept before
  belongs to the later step, unless the file is the same.
- History says how many were kept, which patterns matched nothing (with several repositories: in none of
  them), which links were skipped and which files were not kept. None of this, nor an error while
  copying, holds up the item.
- A link that points outside the workspace is skipped. Each file is resolved again after it was opened,
  because an agent may still be running.
- One artifact is at most 20 MB, and all of an item at most 100 MB together, taken in the order of their
  names. A file over that is not kept, and the view says so (UI-54).
- Of each flow's finished items (done, dropped or cancelled), the last 5 to finish that have artifacts keep
  them; `limits: keep_artifacts_of` in `settings.yaml` sets another number, 0 for none. It is applied when an
  item finishes and when the flow is loaded. An open item always keeps its own. `purge` removes them too.
- A kept file needs no commit: with several repositories, a new file that is an artifact is not taken for
  one the agent forgot to commit (REPO-9).
- Verified by: `v3: an artifact without a commit is not a forgotten file`,
  `engine: artifacts are kept after the item ends, and a new run of the step replaces them`,
  `engine: a link out of the workspace and a file over the limit are not kept, and both are said`,
  `engine: only the last finished items of a flow keep their artifacts`,
  `engine: an item with several repositories keeps the artifacts of each`,
  `artifacts: patterns find files, and no link leads out of the workspace`

### ENG-50 · The most important work goes first

When places are short, a free one goes to the item that is furthest along, then to the one with the
highest priority, then to one that has already started, and then to the one that came in first.

- The priority is the ticket's `priority`, a number, or the source's `defaults.priority`; higher goes
  first. A waiting item follows its ticket (ENG-47), also here. Without one an item counts after all that have one. Any other value counts as none: `tcb load`
  and the source's status (`note` in `polls`, ENG-21) say so in one sentence, and the server's log once.
- Started means that a step of the item has run or an agent was started for one, so work that a review
  or a check sent back goes before new work of the same priority. The interview does not count.
- An item is in line from the moment it starts, also while its repository is fetched and set up. Others
  leave a place for it only when they come after it and there are too few for both. That ends when it
  asks for its place, does something else first (a script, a check, a question to the person), is stopped, or its
  repository's host fails to answer once.
- After a restart, agents that were cut off go on first; the rest, and what comes after those agents,
  keeps its order. Nothing that runs is
  stopped for something more important.
- The reason of a waiting item says how many are ahead: `build waits for a free slot, 2 ahead`,
  or `next in line`. The page and `tcb items` show it.
- Verified by: `places: a free place goes by how far, how important, and who came first`,
  `places: a place is kept for more important work on its way, and only while places are short`,
  `places: items fetched in another order than their priority start by priority`,
  `places: work that was sent back goes before new work of the same priority`,
  `places: a restart with a full queue keeps the order, and what ran goes on first`,
  `places: an item in a check keeps no place, after a restart too`,
  `places: only the agent a restart cut off goes first, not the ones after it`,
  `places: a priority that is not a number does not count, and the source says so once`,
  `places: a waiting item takes over its ticket's priority, or its source's default`,
  `cli: items says how many are ahead, and op lines up an item that waits for a place`

### ENG-51 · An agent that waits for you gives its place away

Once an agent has waited for the person for a minute, its place is free for other work, and it counts
again as soon as it has its answer.

- It waits while its item is under Needs you (ENG-14) for a reason about the whole item or this agent.
  A reason about another agent or the coordinator does not count, nor does the question about a closed
  ticket (ENG-47), because the agents go on meanwhile. It is one rule (`sectionOf`).
- Its session stays open, so an answer reaches it at once. From then on it counts again, at most a second
  later, even if that means more agents than the limit for a while; nothing new starts until there is
  room.
- At most `waiting_agents` (WF-45) are left out of the count at a time, the longest waiting first; a
  place given away stays so until the agent goes on or ends.
- `running_sessions` in `tcb status` and the agents running on Today leave them out; `waiting_agents` in
  `tcb status` is how many there are.
- Verified by: `places: an agent that waits for the person gives its place away, and an answer reaches it at once`,
  `places: with waiting_agents 0 an agent that waits keeps its place`,
  `places: an agent that goes on while its closed ticket is asked about keeps its place`

### ENG-52 · What nobody has started can still be lined up

While an item waits for its first place, the person can set or change what it runs after; it then gives
up its turn and waits as any other item does.

- `run_after` (ENG-34) works while the item is in line and no agent was started for a step of it, also while
  its repository is fetched. The interview, scripts, checks and answers before that do not count as work,
  but while one of them runs or is open the item is not in line. A GitHub step counts. With nothing
  unfinished in the list, the item keeps its turn.
- Its unused workspace is removed, with its branch unless that holds commits of its own, and its
  coordinator is put to sleep. When what it waits for is finished it enters its first stage anew, from the
  repository as it is then (ENG-32): its scripts run again, and an approval is asked again.
- Its ticket gets the new order (`order_changed`, WF-40). It was told that work started, and is not told
  so again. An open question about its closed ticket (ENG-47) counts as answered with Keep working.
- `can_line_up` on the item tells the page to offer it (UI-32).
- Verified by: `places: an item that waits for its first place can be lined up`,
  `places: lining up tells the ticket its order and keeps an item whose ticket was closed`,
  `places: a script before the first agent does not stop an item from being lined up`,
  `cli: items says how many are ahead, and op lines up an item that waits for a place`

### ENG-53 · Work is brought up to date before an agent looks at it

Before an agent looks at an item's work, and before its pull request opens, Towercab combines the work
with what others merged meanwhile. A conflict goes back at once, before a review is spent on it.

- In a version 3 flow with GitHub steps, Towercab fetches the base before each agent step that follows the
  flow's first agent step, and before `open_pull_request`. For an agent it does so once the agent has its
  place, because the base can move while it waits; when the person is asked before the step, also before they are asked.
- When the base has moved and the branch combines with it without a conflict, Towercab rebases the
  branch, and the step works on the combined code. A branch with merge commits of its own is merged with the base
  instead, because a rebase would drop what those merges resolved. Hooks of the repository do not run.
- With a conflict the branch stays as it was and the item goes back to `on_fail`, with the message of
  ENG-30, which names the pull request or, before there is one, "This branch". A step that is itself `on_fail`,
  or comes before it, does not go back: its agent gets the message and resolves the conflict.
- When an item comes back to its first agent step, because the person sent it back or for any other
  reason, Towercab fetches the base before that step starts. It leaves the branch to the agent, which may
  not fetch but finds `origin/<base>` ready to rebase onto.
- Towercab never resolves a conflict and never changes a branch while an agent works in it, also not for an
  agent that goes on after a restart. It leaves the branch as it is when the workspace has changes
  without a commit or is on another branch, when git refuses for another reason than a conflict, when the pull request is
  merged or closed, and when GitHub has a commit on the branch that Towercab did not push.
- When the branch was pushed already, the combined one is pushed with `--force-with-lease` against the
  commit Towercab pushed last. A combination cut off by a restart or a failed push is undone and made again.
- All fetches of a repository take turns (REPO-3). One that fails is a technical problem of the step (ENG-28).
- The history says each time that the base moved and what Towercab did (event `base_moved` with `did`: `combined`,
  `conflict`, `fetched` or `left`): "main moved, so Towercab updated the branch with it". A conflict is Towercab's
  finding there, not the step's. For a branch left as it was it says why and what to do; what git said stays in the event (`git`).
- `src/engine/base.ts`; what it remembers about an item is in `carried.base`,
  and with a run in the outputs `commit`, `combined` and `conflict`. The item view and the agents do not get these.
- Verified by: `base: work is combined with a moved base before the review`,
  `base: a conflict goes back before a review is spent on it, and is not one of the tries`,
  `base: work sent back to the first step finds the base fetched`,
  `base: a branch with someone else's commit on GitHub is not combined`,
  `base: each repository of an item is combined, and a merged one is left alone`,
  `base: a combination cut off by a restart is undone and made again`,
  `base: a combination keeps what the branch merged, runs no hooks, and never touches unfinished work`

### ENG-54 · A moved base after the review costs no second build

When the base moves after the review and combines without a conflict, only the checks run again. When
there is a conflict, the builder resolves it and the reviewer is told that this round is about that.

- Before `merge`, Towercab fetches the base. When it has moved and combines without a conflict, Towercab
  pushes the combined branch and the item goes back to its `wait_for_checks` step, not to `on_fail`. In a flow
  without that step it merges the combined commit. Checks that the person skipped are for one commit only, so that
  commit is merged as it is, without combining.
- An approval belongs to the code the person saw. When a combination after it changes a file that the item
  changes too, Towercab asks again before the step it was about to run, and names the files. Otherwise the approval
  holds, also when the checks ran again in between.
- After a conflict (found by Towercab or by GitHub), a reviewer that passed the work before is told that
  this round is about the conflict, which commit it passed, which files the builder changed beyond combining the two, and the `git diff`
  that shows it. It still decides whether that is enough. It is told nothing of this when the work also came back for another reason.
- The runs that a conflict or a moved base causes do not count towards `max_tries`, because they say
  nothing about the quality of the work. The same conflict again, with the base where it was, does count, so an item whose
  conflict nobody resolves stops at "Your call" (ENG-29).
- Checks that run again because the base moved do not count as sent back in the metrics.
- Verified by: `base: a clean combination after the review runs only the checks again, and the approval holds`,
  `base: an approval is asked again when the base changed a file of the item`,
  `base: after a conflict the reviewer is told what changed since the version it passed`,
  `base: a conflict that nobody resolves uses up the tries`

### ENG-55 · A failed check without a log brings its findings

When a check that is not a GitHub Actions job fails, such as a code scanner, the agent finds in
`.tcb/ci-failure.txt` what GitHub knows about it.

- Under the check's name, result and address: the title and summary of its check run, and its
  annotations with file, line and message. A commit status has only its description.
- A code scanning check (its app is `github-advanced-security`) also brings the open alerts of the scanner
  the check is named after, with rule and severity. An alert that is open on the base branch too is
  left out, and an annotation that repeats an alert is not written twice.
- At most 50 findings per check, alerts first; the file says how many were left out. Long texts are
  shortened: 10,000 characters for a summary, 2,000 for a message.
- What a check wrote is data: it goes only to the file, each line behind `> ` and without control
  characters, and never into the reason the agent gets.
- It uses the sign-in as it is (`gh api`: `check-runs`, `annotations`, `code-scanning/alerts`). What is
  missing or may not be read is said in a sentence with the check's address, and the step still ends
  as a "no".
- Verified by: `v3: a failed code scan brings its findings with rule and severity`,
  `v3: at most 50 findings of a check are written, with how many were left out`,
  `v3: a check whose findings are missing or may not be read says so with its address`

### ENG-56 · A merge on GitHub is your approval

When the person merges an item's pull request on GitHub, Towercab takes that as their approval, and the item goes
on by itself.

- While an item waits for an approval, or in a script with `repeat_every`, before a `merge` step still to come,
  Towercab asks GitHub every minute how its pull request stands: one GraphQL question per repository for all its
  waiting items (state and newest commit, up to 100 pull requests a question). After an error the pause doubles, up to
  15 minutes, and nothing else changes. When no item waits, nothing is asked. With mock agents nothing is asked.
- Merged at the commit Towercab pushed: the open approval is answered, and so are those of the later steps up to and
  including the merge. The merge step passes as ENG-30 says. An approval of a step after the merge still waits
  for the person, and a review or a comment on GitHub approves nothing. The history says once: "The pull request was merged on
  GitHub, which counts as your approval" (event `decided` with `on_github`, the addresses).
- A script with `repeat_every` between the step that opens the pull request and the merge, such as one that waits for a publishing
  day, runs at least once. After the merge on GitHub, its "not yet" counts as a pass. A `fail` or a
  problem stays one. When no approval was open, the history says that the step does not wait any longer (event `merged_on_github`).
- Merged with other commits: the item stays with the person. The card names both commits. Approve takes the merge as it
  is, and the item goes on after its merge step; send back works as always. While another repository's pull request
  of the item is still open or closed, there is no Approve, because the merge step could not pass: the card says to
  merge the rest on GitHub too, after which Approve is back, or to send the work back.
- Closed without merging: nothing is approved or cancelled. The card says so and to reopen it before approving, and offers
  `drop` as well. Once it is reopened, the card is as it was.
- Merged while the item is at or before its step `open_pull_request` again, because work came back: the merge does not hold
  the work that is still to come, so it approves nothing. The card says so, and offers `drop` as well.
- An item with several repositories goes on once all its pull requests are merged. Until then the card says which ones are, by the name of the repository.
- When the card changes, the item's `rev` does too, so an answer to the old card is refused (ENG-15).
- `src/engine/merged.ts`; what GitHub said is kept in `carried.on_github` with the address and the pushed commit it is
  about, so it survives a restart and does not count for a later push.
- Verified by: `merged: a merge on GitHub at the pushed commit approves the steps up to the merge, and no later one`,
  `merged: the card says that other commits were merged, and approving goes on after the merge`,
  `merged: a pull request closed on GitHub approves nothing, and the card offers to drop the item`,
  `merged: a merge of work that came back does not approve the new work`,
  `merged: an item with several repositories goes on once all its pull requests are merged`,
  `merged: with other commits in one repository, approving waits until the rest is merged`,
  `merged: a wait before the merge ends when the pull request is merged on GitHub`,
  `merged: one question per repository, fewer after errors, and none when nothing waits`,
  `merged: Towercab looks by itself while an item waits`, `merged: what GitHub said survives a restart`

### ENG-57 · You approve what is posted to somebody else's project

Before anything appears in a project that isn't yours (REPO-11), Towercab shows it to you and waits for your
approval, at every level. It never tries to merge there.

- Before `open_pull_request` the card shows the title and text, both of which you can edit, the changes, and
  the project's rules for contributions. What you approve is posted as it stands. No level, remembered answer
  or skipped step replaces this approval.
- The rules are `CONTRIBUTING`, the pull request template and rules for AI (`AI_POLICY`, `AGENTS.md`), in the
  root, `.github` or `docs`, else those in the owner's `.github` repository. Each is linked and shown as text.
  When there are none the card says that none were found; when they could not be read, it says that instead.
  The builder gets them with its task, as text from outside.
- The approval is for that commit and that text. The item's branch shows in an open pull request as soon as it is
  pushed, so only Towercab pushes it, and only after your approval: also after failed checks, a conflict, a moved
  base or other work that came back. Until then the new commits are on this computer or on a cloud session's own
  branch (AGT-17). Text you edited is kept, and the agent's new proposal is shown beside it.
- Work done in the cloud is in your fork before your approval, on the session's branch, where no pull request
  shows it. The fork of a public project is public too, and the card says so.
- `wait_for_checks` works as in ENG-30, and a failed check goes back to the builder. Checks that wait for a
  maintainer's permission put the item under Waiting with that reason, and `give_up_after` does not count that
  time.
- `merge` never merges there and asks you nothing: it waits for the maintainers, asking GitHub as ENG-56 does.
  Merged: the step passes, and the item says that the maintainers merged it. Closed: the item needs you, says
  that they closed it, and offers to finish the item or send the work back. Work sent back gets a new pull request, after a
  new approval.
- Towercab reads no comments there and posts none.
- Verified by: `abroad: every level asks before the pull request, and the text is posted as the person left it`,
  `abroad: work that came back is not pushed before a new approval, and edited text stays beside the new proposal`,
  `abroad: a moved base is combined before the approval and never pushed without it`,
  `abroad: the card has the project's rules, else those of its owner, or says that there are none or they cannot be read`,
  `abroad: the builder gets the rules as text from outside`,
  `abroad: checks that wait for a maintainer put the item under Waiting, and that time does not count`,
  `abroad: the maintainers merge, never Towercab, and the item says so`,
  `abroad: a pull request the maintainers closed needs me: finish, or send the work back`

## Out of scope

- Several people; items move between workflow versions.

## Decisions

- 2026-12-30: ENG-47 compares a ticket with its last reading and not with the item. Compared with the
  item, every change of Towercab's own that a tracker shows later would look like somebody undoing it.

- SQLite through `node:sqlite` (no native module).
