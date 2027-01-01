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
  that edits before an `open_pull_request` step also reports the pull request's `title` and
  `body`. A `read_only` agent used as a step reports `verdict: {verdict: pass | fail,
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

### AGT-17 · An agent can run in Claude's cloud

An agent that works without you can do its step in a session in Claude's cloud. Towercab stays on your
computer: it pushes the item's work to a branch for that session, starts the session from it and fetches what
comes back.

- WF-46 says which agents run there, SAF-10 what never happens on this computer.
- One session per agent of an item. Build and review each have their own, so one that dies takes no other
  work with it. An agent that keeps its conversation (`remembers`) gets later rounds in the same session.
- Every session has a code branch of its own, `claude/tcb-<item>-<step>-<n>`, where `n` counts the item's
  sessions, so no name is used twice. Towercab makes it from the newest commit of the item's branch and
  pushes it. The session is told to push only there and not to the item's branch, which is the one a pull request
  shows. A commit that turns up on the item's branch all the same is never taken (ENG-30).
- Start: Towercab runs `claude --cloud <task> --name <item and step>` from that branch, with
  the person's own sign-in, in a pseudo-terminal (as `src/sessions.ts` does for agents here), because
  Claude Code 2.1.358 refuses without a terminal. It reads the session's id and link from the text it
  prints. The folder is the launch folder of SAF-10, trusted beforehand as in SAF-4.
- No link within 60 seconds, a question on the screen or text Towercab does not know is a technical
  problem (ENG-28): it says that the cloud session could not be started and shows what Claude Code
  printed. A session may exist all the same, so Towercab does not start a second one by itself.
- The task is the agent's instructions, the item, how to report (AGT-19), and that the agent may push only to
  its own two branches and may not open a pull request, issue or comment, attach another repository, or write
  anything private in its report. AGT-19 says how long it may be.
- The builder commits to its code branch. Once Towercab has accepted its report, it moves the item's branch in
  its cache to the reported commit, which must be on top of the item's newest commit; anything else is a
  problem the item asks you about, and nothing is overwritten. After a conflict the agent merges the base instead
  of rebasing: Towercab pushes the base as the code branch's name with `-target`, so it also works in a fork. Only Towercab's own GitHub steps push the item's branch (ENG-30, ENG-54), for somebody else's project
  after your approval (ENG-57).
- Commits of a read-only agent are never taken. Its verdict counts for the commit it was given.
- Later messages (your answers, work that came back) go with `claude -p --output-format json --cloud <id>`,
  the text on standard input. This is documented and needs no terminal. When the item's branch has moved
  since, Towercab first pushes it as `claude/tcb-<item>-<step>-<n>-base`, and the message says to merge it.
- Claude Code has no documented command to stop a cloud session. After cancel, `Start again` or `Run on this
  computer`, the card links to the old session and says to stop it there. Towercab no longer reads its
  branches, so nothing it still pushes or reports reaches the item or gets in the way of the new session.
- Verified by: `cloud: build and review run in the cloud, and the item gets its pull request`,
  `cloud: a session that does not start asks me with what Claude Code said, and none starts by itself`,
  `cloud: a commit that does not build on the work is not taken, and nothing is overwritten`,
  `cloud: a reviewer's commits are not taken, and its verdict counts for the commit it was given`,
  `cloud: work that came back goes to the same session when its agent remembers, with the reason and the logs`,
  `cloud: after a conflict the agent is given the base to merge, and never told to rebase`,
  `cloud: an old session that pushes after Start again never reaches the item`,
  `cloud safety: nothing of the project runs here through any failure, and only I move the work here`,
  `manual: after the merge, one real item set to the cloud is built and reviewed there`

### AGT-18 · What Towercab knows about a cloud agent

Towercab says about a cloud agent only what it has seen: finished, waiting for your answer, or when it
last heard from it. One it no longer hears from needs you and never looks as if it were running.

- Every minute Towercab fetches the code branch and the report branch (AGT-19) of each current session, once per
  repository. No model reads the session.
- Finished: a new valid report. Waiting for you: a new report with a question; the item is under Needs you with
  the question until you answer, and your answer goes to the session. A report that was handled already is
  not new (AGT-19), so after your answer the item is back under Working.
- Neither: the item is under Working with the reason `build runs in the cloud, last heard from 12 min ago`.
  The start, a new commit and a message the session accepted count as hearing from it.
- Nothing heard for `limits.cloud_silence` (default 1h): Needs you, with the reason `build in the cloud has
  sent nothing for 1 h`. The session may be working, stopped, broken or waiting for a permission on its
  own page. Git cannot tell these apart, and the card says so. It offers to open the session, to ask it
  for its report, to wait longer and to start again.
- A session that gave no link when it started (AGT-17) but turns up with a commit or a report stays under Needs you,
  because without its id nothing can be sent to it. The card says so, shows its question or what is wrong with its
  report, and offers `Start again` and `Run on this computer`. When it finishes all the same, its work counts.
- Three fetches in a row that fail: Needs you, saying that GitHub cannot be reached. When it can be again,
  the item goes back to where it was. A message answered with `Session not found` says that the session is
  gone. A message that fails in another way three times needs you too, and you can send it again.
- After Towercab was off it looks at the branches first, so work finished meanwhile counts, and the silence
  is counted from then.
- Verified by: `cloud: a silent agent needs me, and is never shown as running`,
  `cloud: a question needs me, my answer reaches the session, and it is not asked again`,
  `cloud: a session that turns up after a failed start stays with me, because nothing can be sent to it`,
  `cloud: GitHub away three times in a row needs me, and the item goes on when it is back`,
  `cloud: a session that is gone needs me`,
  `cloud: a message that does not get through needs me after three tries, and is sent when I say so`,
  `cloud: after a restart the session goes on, work finished meanwhile counts, and nothing is handled twice`,
  `cloud: a question that is open when Towercab restarts is still there, once`

### AGT-19 · A cloud agent reports like any other

What a cloud agent made reaches the next step just as from an agent here, and work that comes back brings
the agent the reason and what it needs to fix it.

- A cloud agent cannot reach Towercab's tools. It writes `report.json` on a second branch of its session, its code
  branch's name with `-report` after it, which holds only that file and is never merged:
  `{task, status: "finished", commit, report}`, or `{task, status: "question", question}`. A read-only agent
  sends `verdict` as well as `report`. Both have the shape and checks of AGT-13.
- `task` names the item, step and round, so a report of an earlier round is never taken. `commit` has to be
  the newest commit of the session's code branch, or for a read-only agent the commit it was given. Until
  both match, Towercab keeps waiting.
- Each commit on the report branch is handled once. Towercab keeps the last one it handled with the step, also
  across a restart, and after it sent an answer, a correction or work that came back, it waits for a newer one.
- A report that is not valid goes back to the session with what is wrong, at most `output_nudges` times (ENG-5); after that
  the item needs you.
  A file over 256 KB is not read and counts as not valid.
- A report is a claim by an agent that ran the project's code. Only the known fields are read, they are
  shown as text, and another agent gets them marked as text from outside: in its instructions, in what the
  coordinator hears and in every answer of a `tcb_*` tool (`src/engine/outside.ts`). What is marked depends on
  where a text comes from, never on what it says: the outputs and questions of a cloud run, and in a sentence only the
  part taken from them. The agent's own instructions, Towercab's words and the person's words are never marked. A link to the cloud session is
  taken out of the pull request's text.
- When work comes back, the message holds the reason (`{{feedback}}`) and, after failed checks, the text
  that an agent here finds in `.tcb/ci-failure.txt` (ENG-30, ENG-55). For an agent without `remembers` it is part
  of the new session's task.
- A task or message is at most 100 KB, because one argument of a command can hold 128 KB on Linux: 60 KB for the
  instructions, the item and the reason, and 40 KB for the logs. Longer logs are shortened evenly, with the end
  of each kept and a line that says so. When the rest is over 60 KB nothing is cut: the step stops as a technical
  problem that names the size, and no session starts.
- Before anything is sent, values that look like a password or key are taken out, by the rules of
  `src/engine/scrub.ts`; out of logs before they are shortened, also the rest of a private key whose start was cut off.
  This catches known forms, not every secret. Each task and message is kept in the
  item's history as it was sent.
- Files outside git, such as pictures, do not come back. The step goes on without them and the item says so. A cloud agent,
  and an agent here after one, is told not to ask for such files; a cloud agent also that Towercab's rules go before its
  instructions, so it merges the base where they say to rebase.
- In a public repository everyone can read the report while its branch exists. Towercab deletes the branches of
  all the item's sessions when the item ends.
- Verified by: `cloud: build and review run in the cloud, and the item gets its pull request`,
  `cloud: a report of an old round or for another commit is not taken, and a wrong one goes back only so often`,
  `cloud: after a restart the session goes on, work finished meanwhile counts, and nothing is handled twice`,
  `cloud: an agent that does not remember gets the reason and the logs in the task of a new session`,
  `cloud: files that are not in git stay there, and the item says so`,
  `cloud safety: no sign-in, variable or key is in what is sent, and the history keeps what was`,
  `cloud safety: a key on the cut of a shortened log is not sent`,
  `cloud safety: a cloud agent's words reach another agent marked as text from outside`,
  `cloud safety: after a cloud review an agent here gets its own instructions unmarked and only the reviewer's words marked`,
  `cloud safety: when a cloud agent's no stops the item, only its words are marked in what other agents get`,
  `cloud safety: long logs are shortened evenly with their ends kept, and a too long task starts no session`,
  `cloud safety: a link to the session is taken out of the pull request's text`

### AGT-20 · An agent gets the flow's instructions, not the person's own

An agent knows what its flow, its item and its repository say. The setup a person made for their own Claude Code
sessions stays out, and Towercab adds only how to work with it and what is not allowed.

- What a `claude` agent on this computer gets: its instructions from the flow, the item, Towercab's own text, and the
  `CLAUDE.md` or `AGENTS.md`, skills and project settings of the repository it works in. In an item with several
  repositories Claude Code reads the files of each one when the agent opens a file there.
- What it does not get: the person's `CLAUDE.md`, `AGENTS.md` and rules, skills, commands, agents, hooks, plugins, memory, and
  settings such as the default model and effort. Nor the instruction files in the folders above the workspace.
- How (`src/claude-setup.ts`), in every launch and every resume, of a step, the coordinator, a helper and the interview:
  - `--setting-sources project,local` leaves out the person's settings, and with them their hooks, plugins, skills, commands and agents.
  - `claudeMdExcludes` in `--settings` names the instruction files and rules in Claude Code's folder and in every folder
    above the workspace. A file that is a link is named by both its paths. Without this they come back, because Claude
    Code looks in the folders above the workspace, and the home folder is usually one.
  - `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` leaves out the memory.
- What stays of the person's `settings.json`, so that agents are as safe and as signed in as before: `permissions.deny` and
  `ask` (a path relative to that file is written out), the permission settings that only make Claude Code stricter,
  `autoMode.soft_deny`, `hard_deny` and `deny`, and the strict parts of `sandbox` (below); the sign-in settings (`apiKeyHelper` and those of the cloud
  providers), the variables in `env` that reach the model, and `cleanupPeriodDays`. What they allow is not taken over.
  A hook of the person that refuses a command is a hook, so it does not run: write such a rule as `permissions.deny`.
- These settings outrank the repository's own, so only what makes a session stricter is passed on, and never a word that
  turns something off. From `sandbox`: `enabled`, `failIfUnavailable` and `network.strictAllowlist` when `true`,
  `allowUnsandboxedCommands` and `autoAllowBashIfSandboxed` when `false`, `network.covers` when it covers everything,
  the lists of what is refused or asked (`filesystem.denyRead`, `denyWrite`, `deny`, `ask`; `network.deniedDomains`,
  `deny`, `ask`), and hidden credentials (`preset` unless `none`; a masked one is refused). Everything else, such as
  `enabled: false`, `excludedCommands`, `allowWrite` and `allowedDomains`, is left out.
- A `settings.json` that cannot be read stops the agent from starting, with a sentence that says so, because its refused
  commands are then unknown.
- The sign-in itself and the conversations stay where they are, in Claude Code's own folder. What an organization manages
  for its computers still applies.
- A conversation that began with the personal setup keeps it when it is resumed. An agent that no longer gets the setup
  starts a new conversation instead, with its full instructions. Each session row says which it was
  (`flags.personal_setup`), and one from before this rule counts as having it.
- With `personal_setup: true` (WF-47) the agent starts as the person's own sessions do.
- Towercab's own text says only these things. Everything else about how to work belongs to the flow:
  - Mechanics: which item, step, folder, branch and repositories; which tool reports and asks, with which fields; what the
    person sees of it (a numbered list becomes buttons); what happened to the work, such as a conflict or failed checks.
  - Safety: what the agent may not do, when it must ask the owner first, which text comes from outside, and that
    somebody else's project has rules for contributions (ENG-57).
  - Not in it: how to phrase a question or a pull request title, how to review, and how to write or test. A flow that
    says nothing about these still works.
- Agents that do not run on Claude Code: a `shell` agent is the command its flow names, and Towercab neither adds nor leaves
  out a setup of that program. Nobody checked what such a program loads by itself. In Claude's cloud (AGT-17) Towercab
  sends nothing of the person's setup; what a cloud session loads from the person's Claude account was not checked.
- In an item with several repositories Claude Code also offers the skills in `.claude/skills` of the folders between the home
  folder and the workspace, such as the flow's own folder. There is no setting that leaves out only these.
- Verified by: `setup: an agent starts without the person's instructions, skills, hooks and memory`,
  `setup: the person's sandbox and permission settings can make an agent stricter, never less strict`,
  `setup: what the person's settings refuse stays refused, and what they allow is not taken over`,
  `setup: it holds for a step, the coordinator, its helpers and the interview, and when one is resumed`,
  `setup: a conversation that began with the personal setup is not gone on with`,
  `setup: Towercab's own text says how to report and ask, and no way of working`,
  `manual: the trial under Decisions, to be repeated when Claude Code changes how it finds instructions`

## Decisions

- 2027-01-01: agents start without the person's setup through `--setting-sources`, `claudeMdExcludes` and a variable. A
  trial with the real Claude Code 2.1.358 on Linux came first, with the command line Towercab builds:
  - A made-up home folder held marked instructions (one a link that imports another file), a rule, a skill, a command, an
    agent, two hooks, memory and refused commands. A small server on the same computer stood in for the model and kept everything Claude
    Code sent. With `personal_setup: true` every mark was in it. Without, none was, for a new session, a
    resumed one and one in a folder with two repositories.
  - Each repository's `CLAUDE.md`, or its `AGENTS.md` where it had no other, was in it.
  - Without `claudeMdExcludes` the person's `CLAUDE.md`, its import and the rules were all there again, so
    `--setting-sources` alone is not enough.
  - A command and two paths that only the person's settings refused were refused. `claude auto-mode config` listed the
    auto mode refusals given this way and not the person's own allowances.
  - A conversation begun with the setup still held all of it when resumed without.
  - Four sessions with a person's real sign-in and setup (a new one, the same one resumed, two with two repositories)
    answered, so they were signed in, and their saved conversations held no instructions, skills or hooks of that setup.
    They did offer tools that Claude Code brings itself, such as the ones for artifacts. That person's settings name no
    plugin or tool server.
  - A repository that turns its sandbox on and blocks a folder kept that, while the person's settings said `enabled: false`
    and `allowUnsandboxedCommands: true`. A sandbox that only the person turned on held too.
  - Not tested: macOS, the other sandbox settings (only that they are passed on), a sign-in through a cloud provider or `apiKeyHelper`, and a custom `CLAUDE_CONFIG_DIR`.
- 2027-01-01: other ways to leave the setup out were not taken. `--bare` does not read a Claude subscription's sign-in and
  skips the repository's `CLAUDE.md`. `--safe-mode` also drops the repository's `CLAUDE.md`, and the hook and tools Towercab needs. A
  Claude Code folder of Towercab's own (`CLAUDE_CONFIG_DIR`) would need a copy of the sign-in, and two copies that are
  renewed apart could sign each other out (not tried).
- 2026-12-31: cloud sessions start from a git folder that has the history and none of the project's files. A
  test on a real repository came first (Claude Code 2.1.358, git 2.53.0, one session):
  - It started from that folder, printed its link after 4 seconds and ended with exit code 0.
  - The agent's commit and its report arrived on the two branches it was given. A second message sent from the
    same folder reached the same session, and the second report arrived too.
  - The branch had Claude hooks that would have left a mark on this computer. There was none after the start and
    none at the end, and the folder still held only `.git`.
  - A message to a session that does not exist ends with exit code 1 and
    `{"ok":false,…,"error":"Session not found: …"}`.
- 2026-12-31: cloud agents report through a file in git. A trial with about 40 real sessions (Claude Code
  2.1.358) came first:
  - Start: no session failed to start, but only in a pseudo-terminal. Without one Claude Code says
    `--cloud requires an interactive terminal`. An update can break this, so a failed start asks the person.
  - State: no way to read it is documented. A model reading the transcript got no answer in 3 of 9 readings
    of one pass, and once took a wait for a permission for work. A file on a branch was right for 3 of 3
    builders, 3 of 3 reviewers and 3 of 3 questions, and 3 of 3 sessions stopped halfway left none.
  - Sending work back worked at once and after 68 minutes idle (one try each).
  - A new fork took a session 8 seconds after it was made (one try).
  - Not tested: a session whose machine dies by itself, longer idle times, and starting through a routine's
    API trigger, which is documented and could replace the pseudo-terminal.
- 2026-12-31: one session per agent, not one long session that hands out work. That would put all work on
  one machine and lose it all at once. No service between the cloud and Towercab either: everyone who uses
  the cloud has GitHub already.
- The coordinator is on call (2026-12-22). One coordinator per item, started with the item, meant
  a running agent and its cost for every item, a hop that could reword or lose an answer, and a
  terminal to read for each decision. One coordinator for everything would hold every item's
  context at once and get worse as work piles up. So decisions and answers go directly (UI-16),
  each item keeps its own coordinator with its own context, and it runs only when asked for.

- `auto` means Claude's `auto` mode, not `bypassPermissions` (2026-12-17): builders need to run their
  own scripts and checks without a person approving each one, but nothing should get through unchecked.
  Claude's auto mode keeps a safety check on every command; bypass has none.
