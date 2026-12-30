# Agents and sessions

Status: Live
Prefix: AGT

## Purpose

Agents and scripts run in terminal sessions a person can watch and type into. An item can have a
coordinator, started when the person wants one. Agents change things only with the owner's word. Across items, a person (or any Claude
session they start) works through the CLI instead of a global agent (CLI-3).

## Requirements

### AGT-1 · Sessions in a terminal

Every agent and script runs in its own terminal that a person can watch and type into (UI-17).

- A PTY per session (`@homebridge/node-pty-prebuilt-multiarch`, so no compiler is needed); output
  is kept as a replay log under `run/sessions/<session>.log`.
- Verified by: `sessions: output is captured and replayable`

### AGT-2 · Adapters

An adapter says how an agent CLI is started.

- `claude`: Claude Code with tcb's MCP tools (pre-allowed: `permissions.allow: [mcp__tcb]`, since the
  tools enforce AGT-8 themselves), the item's command mode as more allow rules and, outside
  Claude's `auto` mode, `permissions.disableAutoMode: "disable"` (ENG-18), and `--permission-mode`
  from `permissions`
  (read_only → `default` with Edit, Write and NotebookEdit denied, edit → `acceptEdits`,
  review → Claude's `auto` mode with Edit, Write and NotebookEdit denied, for reviewers that run
  checks and read git history without stopping, auto → Claude's `auto` mode, where Claude's own
  safety check lets routine commands run and stops risky ones; never `bypassPermissions`, which
  would let anything through). `shell`: any CLI from an
  argv template (no resume, no tools). `mock`: scripted fake agent from the actor's `mock` file or a
  default that submits a passing output. `codex` and `opencode` are declared and refuse to launch.
- Prompt patterns: `adapters.<id>.prompt_patterns` (case-insensitive regexes, spaces ignored, since
  TUIs draw words with cursor moves). The `claude` adapter has built-in ones for Claude Code's folder
  trust and permission prompts.
- Verified by: `adapters: mock agent submits outputs`, `adapters: codex refuses to launch`,
  `adapters: claude argv carries permission mode and mcp config`

### AGT-3 · Coordinator

An item's coordinator is one long-lived session that hears about important events once it runs (AGT-9).

- Events in `inform` are written as plain sentences, one line per item (`[tcb] WI-2 order export as
  CSV: G1 spec approval is open and waits for the owner (approve | rework | owner) · review_spec gave
  verdict pass`), never JSON. They are queued and typed in as one batch after `debounce`, once the coordinator
  has been quiet for 1.5 s, nobody typed in `person_quiet`, and the person has no unsent line in
  that terminal. At most `max_live_coordinators` are live (the stalest unviewed one hibernates to
  make room); a crashed one restarts, at most 3 times in 10 minutes.
- With `start: always`, an active item that has no coordinator at all (creating it failed before
  the coordinator started) gets one the next time the person acts on it (any `tcb op`).
- Verified by: `coordinator: informs are debounced and sent when idle`,
  `coordinator: an item without one gets it when the person acts`

### AGT-4 · Hibernate and wake

Idle, unviewed agents go to sleep and wake when needed.

- After `hibernate_after` idle and unviewed, the session stops; selecting the row, attaching,
  typing or an important inform resumes it.
- A coordinator wakes in its saved conversation; when Claude has none for the folder it now runs in
  (never saved, or saved in a workspace tcb removed when the item finished), it starts fresh.
- Stopping or restarting tcb puts coordinators to sleep the same way; it never counts as a crash,
  so an item never shows "the coordinator stopped" just because tcb restarted.
- Verified by: `coordinator: hibernates and wakes on attach`,
  `coordinator: a restart leaves it asleep, not crashed`

### AGT-5 · Child questions

A step agent's question goes to the person, who answers it on its card (UI-16).

- With `coordinator.start: always` the coordinator hears it first and the question reaches Needs you
  when the coordinator is down or does not answer within `relay_timeout`. Otherwise it is in Needs
  you at once; a running coordinator hears about it too and may answer first.
- A question closes when it is answered on its card, in the asking agent's terminal or by the coordinator, and also
  when the asking agent ends (its step finished, failed or was rerun), so an old question never stays
  in Your move. A restart of tcb does not close it: the agent resumes and still waits. Questions whose
  agent had already ended before tcb started are closed when it starts.
- A step agent that stops at a prompt in its terminal is reported to the coordinator once, as a
  `child_prompt` event informed like a child question, with the last lines of its screen; the
  coordinator answers it with `tcb_message` and `keys: true`.
- Verified by: `coordinator: child question relays to the person after timeout`,
  `coordinator: a question closes when its agent ends`,
  `coordinator: on demand, an item starts without one and its question reaches the person at once`

### AGT-6 · Helpers and the writer lock

The coordinator can start a few read-only helpers, and edits only when no builder is writing.

- `tcb_spawn` (or a message to an ended child) starts a read-only helper; at most 2 per item.
  `edits: never` denies coordinator edits; `while_no_writer` allows them while no edit-permission
  step runs.
- Verified by: `coordinator: at most two helpers`, `coordinator: writer lock`

### AGT-7 · Tools

Agents talk to tcb through MCP tools served by `tcb mcp`.

- Step agents: `tcb_context`, `tcb_submit`, `tcb_message`, `tcb_ask`, local git. Coordinator:
  `tcb_item`, `tcb_op`, `tcb_ask`, `tcb_propose`, `tcb_spawn`, `tcb_message`, `tcb_decide`, and
  `tcb_submit` while it leads the interview (ENG-16). The global agent and its tools are removed.
- `tcb_message {to, text, keys}` types `[from <name>] text` and Enter into the target, or with
  `keys: true` the raw text alone (to answer a prompt). `tcb_decide {choice, comment, owner_quote,
  decision}` settles an open approval, person step, proposal or held agent; it needs the owner's
  words like any action beyond own initiative (AGT-8).
- Verified by: `mcp: tools listed by role`

### AGT-8 · The owner's word

Agents may only do harmless things on their own; anything else needs the owner's word.

- Own initiative: read, message, ask, note, rename, escalate, rerun failed steps, lower autonomy
  (`max_own_actions_per_hour`). Any other action must quote a recent owner prompt asking for it
  (`owner_quote`, part of a line, at least two characters, the person sent in that session in the
  last hour), or it becomes a
  proposal the owner confirms or dismisses. `shell` agents cannot see owner prompts and always
  propose.
- An owner prompt is only what the person typed (AGT-14): what their terminal sent by itself
  (mouse, focus, answers to queries) never becomes part of one, so it can be neither quoted nor
  a wall of codes. Stored prompts are read through the same cleaning.
- Verified by: `owner word: other actions need a quote or become a proposal`,
  `input: terminal reports in a line with real text leave only the text`

### AGT-9 · The coordinator is on call

A coordinator starts when the person asks for one, not with every item.

- `coordinator.start`: `on_demand` (default) or `always`. On demand, an item gets its coordinator
  when the person starts it from the item's Agents view or its interview card (`POST
  /api/items/<id>/coordinator`). Until then nothing is typed to it and
  no session runs for it; once started it hears the item's events like any coordinator and sleeps
  when idle (AGT-4), but an event never wakes it: you do.
- `always` starts one with every item, as before, and events wake it.
- Verified by: `coordinator: on demand, it starts when the person asks for it`,
  `coordinator: on demand, an item starts without one and its question reaches the person at once`

### AGT-10 · Dialogs that ask nothing about the work are closed

A Claude Code dialog that is not about the work (a tip, a survey, an onboarding offer) is closed
with Escape, so a message typed to the agent is never lost in it.

- Built-in patterns for the `claude` adapter (`CLAUDE_NOISE_PATTERNS`), checked the way prompts are
  (UI-9): against the bottom of what the terminal shows now, so an agent printing the words is no
  dialog. The item's history says which dialog was closed. Permission and trust prompts are never
  closed or answered.
- Verified by: `adapters: a Claude dialog that asks nothing about the work is recognised`

### AGT-12 · Enter is its own keystroke

A message tcb types to an agent is sent, not left sitting in the agent's input field.

- A terminal UI such as Claude Code takes a burst of text that ends in Enter as a paste and leaves
  it unsent. So everything tcb types for someone (a reply, a message between agents, informs, `tcb
  send`) is the text first and Enter 250 ms later, as a keystroke of its own.
- Verified by: `sessions: a typed line gets its Enter as a separate keystroke`

### AGT-11 · What agents used

An item shows how long its agents worked and how many tokens they wrote.

- For the `claude` adapter, tcb reads the conversation file Claude Code keeps for each session and
  sums it, counting each model message once: tokens written, tokens read, tokens read from cache,
  turns and the model. It is kept with the session when it ends, since the workspace may be removed
  later. A conversation that several steps continued is counted once per item. Other adapters show
  time only. tcb never sees a bill, so it shows tokens and time, not money.
- The same file gives what an agent that talks with the person (`talks_to_me`, `talk: required`)
  said to them (UI-17), kept with the session when it ends in `flags.said`.
- Verified by: `usage: a Claude conversation file is summed, each model message once`

### AGT-14 · Only what the person typed counts as typing

What a terminal sends by itself is passed to the agent, but it is not the person typing.

- A terminal in the page also sends reports nobody typed: mouse movement, clicks and wheel (`ESC [
  < b ; x ; y M|m`, and the older `ESC [ M` and `ESC [ b ; x ; y M` forms), focus in and out (`ESC
  [ I`, `ESC [ O`), answers to queries (device attributes `ESC [ ? … c`, cursor position `ESC [ … R`,
  status `… n`, modes `… $ y`, colours and other `ESC ] …` and `ESC P …` strings). They still reach
  the agent's terminal unchanged.
- They never enter the line tcb keeps of what the person types (`Hub.personInput`), an owner
  prompt (AGT-8), a question's recorded answer, the history or the measures. A sequence split over
  two inputs is recognised. Ordinary keys (arrows, function keys, Ctrl and Alt combinations) leave
  no codes in the text; pasted text is kept without its bracketed-paste marks, its line breaks as
  part of the line; Backspace removes the character before it.
- Input made only of reports does not count as the person at the terminal: it sets neither the
  person-input time (ENG-5, AGT-3) nor `last_input_at` (ENG-24, talk required), nor the session's
  idle time (AGT-4), and it wakes no sleeping session. Real typing does all of that as before.
  Escape pressed on its own is typing too: it is how the person interrupts an agent.
- What was stored before this rule is shown clean: the conversation, the history and a question's
  answer are read through the same cleaning (`cleanTyped`), and an entry with nothing left is not
  shown. The database is not rewritten.
- Verified by: `input: terminal reports in a line with real text leave only the text`,
  `input: a report split over two inputs is still a report`,
  `input: keys, paste and backspace leave the words`,
  `input: a stored entry full of terminal reports reads clean`,
  `input: moving the mouse over a finished agent does not hold it`

### AGT-13 · What version 3 agents report

Every agent can ask the person, and every agent reports what it did, in a shape Towercab knows, so
a flow needs no schema files.

- Every agent may ask with `tcb_ask` (AGT-4). Every agent reports `report: {summary}`. The agent
  that edits before an `open_pull_request` step also reports the pull request's `title` (Conventional
  Commits) and `body`. A `read_only` agent used as a step reports `verdict: {verdict: pass | fail,
  notes}`, and `fail` needs notes; a `fail` is a "no" (WF-21).
- The agent is told the fields in its prompt (`report { summary, title, body }`), `tcb_context`
  gives the schemas, and `tcb_submit` refuses a report without them, saying what is missing.
- `{{feedback}}` in its instructions says which step sent the work back and why (WF-21).
- A version 3 agent says yes or no only with its verdict: an `outcome` word given to `tcb_submit`
  is ignored, so it can never turn finished work into a technical problem.
- Verified by: `v3: every agent can ask and reports what its step needs`, `v3: a read-only agent must give notes with fail`,
  `v3: agents need no schema files and report what their step needs`, `v3: an outcome word from an agent does not stop the task`

### AGT-15 · What runs beside an agent is small

What Towercab runs beside an agent, the check before each command and the tools helper, starts fast
and takes little memory, so the computer's time goes to the agents.

- The PreToolUse hook (AGT-6, SAF-3, ENG-18) is `src/cli/hook.mjs` and the MCP helper (AGT-7) is
  `src/cli/mcp.mjs`. With `src/cli/ask-server.mjs`, which both use, they are all that is loaded: no
  package, and nothing of the engine, server, store or terminal. They are plain JavaScript over
  `node:http`, type-checked through JSDoc, because reading TypeScript and `fetch` each cost every
  call time and every helper about 10 MB.
- New sessions start these files directly. `tcb hook pretool` and `tcb mcp` stay as commands and
  run the same files, since agents already running have them in their settings.
- The hook refuses with exit code 2 and the reason on stderr, allows and asks through
  `permissionDecision`, and says nothing (exit 0) when no server answers, so Claude Code's own
  permissions decide.
- Verified by: `light: the hook and the mcp helper load only their own small files`,
  `light: the hook allows, refuses and asks, and lets Claude Code decide when no server answers`,
  `mcp: tools listed by role`

### AGT-16 · An agent that waits for its command is working

An agent that writes nothing because a command it started is still running counts as working; one
without such a command, or whose command hangs, has gone quiet and needs you.

- Towercab looks only once an agent has written nothing for longer than its `idle_timeout`, and reads
  the computer's processes at most every 10 seconds, once for all quiet agents together: `/proc` on
  Linux, one `ps` elsewhere (`commandsOf`, `src/engine/busy.ts`). Where they cannot be read, the agent
  has gone quiet.
- A command is a process below the agent's first process, inside or outside the sandbox, that leads or
  belongs to another process group than the agent: Claude Code gives every command it starts, also in the
  background, a group of its own. The agent itself, its sandbox, its MCP servers and its hooks share the
  agent's group and do not count, nor does Towercab's MCP helper in any group. For adapters other
  than `claude`, a process in the agent's own group counts too when it started a minute or more after
  the agent. Outside the sandbox, a command that was detached from the agent (`nohup … &`) is not found.
- The item stays under Working with the reason `build waits for a command it started 20 min ago`
  (ENG-14). With several commands it is the one started last.
- A command hangs when it has run for two hours and wrote nothing for that long, to the files its
  output goes to or, when it writes there, to the agent's terminal. Output that goes elsewhere (a pipe,
  or any output where there is no `/proc`) cannot be seen, so then only the time since it started
  counts. When all of an agent's commands hang, the reason is `build has gone quiet: a command it started 3 h ago
  writes nothing`.
- A permission prompt, a question and an agent that must talk with you (ENG-24) need you whatever runs.
- The page hears within a second when an item's reason changes by itself.
- Verified by: `busy: an agent with a command still running counts as working and says since when`,
  `busy: a command silent for two hours counts as quiet, one that writes does not`,
  `busy: helpers and the sandbox are no commands`,
  `busy: processes are read only for an agent past its limit, and once for all`,
  `busy: where processes cannot be read, a quiet agent needs you`,
  `busy: a prompt needs you whatever runs`,
  `busy: a real command is found, and is gone once it ends`,
  `busy: ps stands in where there is no /proc`

## Decisions

- The coordinator is on call (2026-12-22). One coordinator per item, started with the item, meant
  a running agent and its cost for every item, a hop that could reword or lose an answer, and a
  terminal to read for each decision. One coordinator for everything would hold every item's
  context at once and get worse as work piles up. So decisions and answers go directly (UI-16),
  each item keeps its own coordinator with its own context, and it runs only when asked for.

- `auto` means Claude's `auto` mode, not `bypassPermissions` (2026-12-17): builders need to run their
  own scripts and checks without a person approving each one, but nothing should get through unchecked.
  Claude's auto mode keeps a safety check on every command; bypass has none.
