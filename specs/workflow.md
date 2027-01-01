# Workflow file

Status: Live
Prefix: WF

## Purpose

One YAML file, `<home>/workflow.yaml`, says which stages a work item goes through, who runs each
step, and where the item goes next. tcb checks it before using it. Version 3 (WF-19..WF-29) is a
plainer form in three places: levels and flows, settings, and one file per agent; WF-30 adds
schedules to it.

## Requirements

### WF-1 · Top-level keys

The file has a fixed set of top-level keys, and a few of them are required.

- Keys: `version` (1 or 2; a version 3 flow is read as WF-19 says), `name`, `description`, `templates`, `variables`, `sources`, `actors`,
  `adapters`, `autonomy`, `limits`, `security`, `defaults`, `workflows`, `coordinator`, `naming`,
  `stages`, `repos`, `hosts`, `interview`, `commands` (ENG-18), `facts`, `numbers` (WF-36). Unknown keys are errors; `global` (the removed global agent) is an error that points to
  the CLI (CLI-3).
- Required: `version`, `name`, at least one actor, one source and one stage. Version 2 also requires
  `coordinator`.
- Verified by: `workflow: required keys are reported`, `workflow: unknown top-level key is an error`,
  `workflow: global key points to the CLI`

### WF-2 · Version 1 files

A version 1 file still loads, through a compatibility shim.

- The shim adds a default coordinator entry using the first agent actor and fills
  `defaults.session.context: fresh` when absent.
- Verified by: `workflow: version 1 file loads through the shim`

### WF-3 · General value rules

Durations, commands and paths follow one set of rules everywhere.

- Durations are ISO 8601 (`PT30M`, `P2D`). Commands are an argv list or a shell string. Paths are
  relative to the home and may not leave it.
- Verified by: `workflow: durations parse as ISO 8601`, `workflow: path leaving the home is an error`

### WF-4 · Variables, placeholders and templates

A file can reuse values and blocks instead of repeating them.

- `variables` are read as `${var.x}`; `${TCB_HOME}`, `${TCB_ITEM}`, `${TCB_WORKSPACE}`, `${TCB_STAGE}`,
  `${TCB_STEP}` are filled at run time. `templates.<name>` holds a mapping that any mapping in
  `stages`, `actors` or `steps` can pull in with `extends: <name>`; the local keys win.
- Verified by: `workflow: extends merges a template under local keys`, `workflow: variables are substituted`

### WF-5 · Sources

A source is where items come from.

- Kinds: `manual`, `mock` (`path` glob of fixture files), `plugin` (`module`, `options`), `schedule`
  (`every` or `days` + `at`, and `item`; WF-18).
- Keys: `autonomy_from` (`{label: regex}` or `{field}`), `require_autonomy`, `accept` (expression) +
  `accept_reason`, `defaults` (repo, base_branch, priority, labels), `branch` (default
  `tcb/{id}-{slug}`), `actor_overrides` (`<actor>|'*': mock`), `workflow` (forces a route), `poll`
  (a duration of at least `PT1M`; mock and plugin only: tcb loads from the source on that schedule,
  ENG-21), and for a manual source `title`, `description` and `choose` (which of `repo` and
  `autonomy` New item asks for, both by default; UI-3). `accept_reason` may name the ticket's own fields as `{item.<field>}` (CLI-5).
- Verified by: `sources: mock source loads fixtures`, `sources: accept refuses with the reason`,
  `sources: autonomy from a label`, `workflow: a manual source says how New item offers it`

### WF-6 · Actors and adapters

An actor is who runs a step, and its kind follows from its keys.

- `agent`: adapter, model, `permissions` (read_only | edit | auto), args, `per_level`, command,
  mock, writes, env, `push`, `network`, `secrets`, `keep_env`, `sandbox` (SAF-7).
- `script`: `run`, `timeout` (default PT30M), `idempotent`, writes, env, `push`, `network`, `secrets`.
- `push`, `network` and `secrets` say what the actor may reach (SAF-5, SAF-6); left out, they come
  from `security.agent_access`. `keep_env` lists variables that `env_deny` would otherwise remove
  (for example `GH_TOKEN`).
- `human`: `human: true`, description.
- `adapters.<id>`: command, extra_args, env, prompt_patterns.
- Verified by: `workflow: actor kind follows its keys`

### WF-7 · Autonomy, limits, security, defaults

Global settings steer autonomy levels, concurrency, safety and fallbacks.

- `autonomy`: `levels` (lowest first, WF-16), `default`, `raise_after_start: allow|refuse`.
- `limits`: `max_running_sessions` (4), `max_live_coordinators` (8), `finishing_slots` (1, ENG-9), `waiting_agents` (2, WF-45).
- A stage may set `finishing: true`: short closing work that may use the finishing slots (ENG-9).
- `security`: `unsafe_agent_args: refuse|allow`, `env_deny` (globs), `agent_disallowed_commands`, `agent_allowed_commands` (ENG-20),
  `pretrust_workspaces`, `agent_access` (SAF-6), `sandbox: {agents, write, hide}` (SAF-7), `personal_setup` (WF-47). `security.allow_push` is an error (E108) that says pushing is set per
  actor with `push: true`.
- `defaults`: session, retries, timeouts, visit caps, workspace, repo/base branch, shell and lint
  rules, `person_quiet` (PT60S), `output_nudges` (2).
- Verified by: `workflow: security allow_push points to actor push`, `workflow: defaults fill limits`

### WF-8 · Routes

An item takes the first workflow (route) whose condition is true.

- `workflows` is an ordered list of `{id, title, when, type, stages}`. The last one has no `when`
  and is the fallback. A source's `workflow` key or an explicit choice at creation wins.
- Verified by: `engine: route is the first true when`, `workflow: last route must have no when`

### WF-9 · Stages

A stage runs its steps, then its gate, then follows an edge.

- Keys: `id`, `title`, `phase` (default title), `description`, `progress: show|hide`, `steps`,
  `gate`, `on`, `max_visits`, `on_exhausted`, `needs` (ENG-16). Stages are a library: each workflow lists which ones
  are on its line.
- Verified by: `workflow: route naming an unknown stage is an error`

### WF-10 · Steps

Each step names exactly one way of being run.

- `actor: <agent>` needs `prompt` and a `session` with `context` (fresh | continue | resume
  `<step>`), optional `talk: required`, `complete: person`, `available.until`. `continue` and
  `resume` open the earlier conversation and send the new try's prompt in it. A try interrupted by
  a restart is resumed in its own conversation with a short note instead of the prompt ("tcb
  restarted while you were working on this step. Carry on…"), so it doesn't sit idle. A
  conversation Claude Code never saved (the agent stopped before its first message, for example at a
  prompt) is not resumed: the try starts fresh with its prompt.
- `actor: <script>` with `args`; `actor: <human>`: one enum output lists the outcomes;
  `actors: [a, b]` runs in parallel, aggregate `all_pass`; `wait:` polls with `until`, `every`
  (min PT10S), `outcomes`, `person_outcomes`, `timeout: {after, outcome}`, `retry`,
  `on: person|system`. A poll that prints anything other than an outcome keeps waiting; what it last
  printed (or its exit code) shows in the item's reason: `polling checks, last said: conflict`.
- Any step: `when`, `retry`, `timeout`, `allow_failure`, `on_restart` (rerun|resume|block),
  JSON-schema `output`s or an outcome enum, `inputs` reading earlier outputs.
- Verified by: `workflow: step needs exactly one runner`, `workflow: agent step needs a session context`,
  `workflow: wait every below PT10S is an error`, `adapters: claude argv carries permission mode and mcp config`,
  `security: only a saved conversation is resumed`

### WF-11 · Gates

A gate is a list of conditions checked after the steps.

- `check: <command>` (+ `else`, `timeout`); `verdict: <step>` or `{step, output, field}` (output
  and field default to `verdict`) + `map`; `any: [...]` (+ `else`); `approval: {id, prompt,
  choices, map, comment: optional|required|{required_if}, by: person}`. Each may have `when`.
- Verified by: `engine: check gate failing takes else`, `engine: verdict gate maps the value`,
  `engine: approval waits for the person`

### WF-12 · Edges

After a stage, its outcome picks where the item goes.

- `on: {outcome: target}`; a target is a string, `{to, carry, reset_visits}`, or a list of
  `{if, to, ...}` (first match wins). Targets: any stage, `@start`, `done`, `dropped`, `blocked`.
- Without an edge: `pass` goes to the next stage on the line, `error` blocks, `default` catches the
  rest. `max_visits` (int | `unbounded`) caps entries; then `on_exhausted`, else blocked.
- Verified by: `engine: pass without edge goes to next stage`, `engine: back edge until max_visits then on_exhausted`,
  `engine: conditional edge first match wins`, `engine: @start picks the route again`

### WF-13 · Coordinator and naming

The file configures each item's coordinator and how items are named.

- `coordinator`: `actor`, `prompt`, `inform` (subset of gate_opened, blocked, step_failed, verdict,
  child_question, talk_required, done), `debounce`, `relay_timeout`, `hibernate_after`,
  `final_grace`, `own_initiative`, `max_own_actions_per_hour`, `edits: never|while_no_writer`,
  `start: on_demand|always` (AGT-9; default `on_demand`).
- `naming`: `key.field`, `type` (labels regex, field map, default), `hint` (field,
  `refine: coordinator|none`). Names look like `<hint> - <type>(<KEY>)`.
- Verified by: `naming: hint, type and key make the name`

### WF-14 · Expressions

Conditions are small expressions over the item and its run.

- Literals, lists, dotted names, `! && ||`, `== != < <= > >=`, `in`, `exists(ref)`,
  `visits('stage')`. Names: `item.*`, `autonomy` (compared by level order), `mode`, `var.*`,
  `stage`, `visit`, `carried.*`, step and approval references.
- Verified by: `expr: operators and precedence`, `expr: autonomy compares by level order`,
  `expr: exists and visits`

### WF-15 · Validation

`tcb validate` reports problems with their place in the file, and every valid load is a new version.

- Errors carry `file:line:col`. Warnings are lint rules that `defaults.lint.<rule>: off` silences.
  Reserved future keys are rejected with E900.
- Verified by: `workflow: errors carry line and column`, `workflow: lint warning can be switched off`,
  `workflow: reserved key is E900`

### WF-16 · Autonomy levels say what they allow

Each autonomy level is defined in the file with a description and the approvals it may pass on its
own, so one place says what an item at that level is trusted with.

- `autonomy.levels` is a mapping, lowest first: `<level>: {description, passes}`. `passes` lists
  approval ids or stage ids, or is `'*'` for every approval. A list of names (`[a1, a2]`) is still
  read, as levels that pass nothing.
- When an item reaches an approval its level passes, tcb decides it with `approve` (or the first
  choice when there is no `approve`) with the comment `autonomy <level>` and an `autonomy_passed`
  event, and the item moves on without waiting. The UI shows each level's description. Everything before the approval in the gate (checks, verdicts) still runs, a
  standing order is applied first, and an escalated item always waits for the person.
- Unknown ids in `passes` are errors (E104). Routes and `when` can still compare `autonomy`.
- Verified by: `workflow: autonomy levels carry descriptions and passes`,
  `engine: an approval the level passes is decided without waiting`,
  `engine: an escalated item waits even when its level passes the approval`

### WF-17 · Repositories, hosts and the interview

The file can name the repositories its items work on, the git hosts they come from, and how the
interview runs.

- `repos.<name>`: `{remote: <host>:<owner>/<name>}` or `{path: <folder>}`, plus `base_branch`
  (REPO-1). `hosts.<id>`: `{kind: github, url}` (REPO-2); any other kind is refused (E111).
- `interview`: `actor` (an agent; default the coordinator's actor; used only when the item has no
  coordinator, which otherwise leads the interview, ENG-16), `prompt` (the flow's own instructions,
  added to tcb's), `max_visits` (3). A stage with `needs`, or `commands.ask` (ENG-18), and no
  interview actor at all is an error (E102).
- Verified by: `workflow: repos and hosts are read`, `workflow: unknown host kind is refused`,
  `workflow: needs without an interview actor is an error`

### WF-18 · Schedule sources

A source of kind `schedule` says when recurring work is due (every so often, or on fixed weekdays at
a time) and which item to create each time, for example a weekly roundup.

- Either `every: <duration>` (at least `PT1M`, E111), with an optional `start` (a local date and
  time, `2026-01-05T09:00`, that the runs count from), or `days` (a list of `mon`..`sun`) plus `at`
  (a local time, `'09:00'`). Times are in the server's local time zone. Both forms at once is an
  error (E103), neither is E102; a bad weekday, time or start is E103.
- `item`: `title` (required; `{date}` is filled with the due time's local date), `repo`,
  `base_branch`, `labels`, `autonomy` (an autonomy level, else E104) and `fields`. The source's
  other keys (`defaults`, `accept`, `workflow`, `branch`, …) apply as for any source. A schedule
  source has no `poll` (E103), and only a schedule source has `every`, `start`, `days`, `at` or
  `item` (E103). How tcb runs it: ENG-23.
- Verified by: `workflow: a schedule source is read`

### WF-19 · Version 3: a plain flow in three places

A version 3 flow is written in plain words across three places next to each other: `workflow.yaml`
says the levels and the flows, `settings.yaml` says where tasks come from and how many agents run,
and `agents/<name>.md` says each agent's settings and instructions. Version 1 and 2 files keep
loading and behaving as before.

- `workflow.yaml`: `version: 3`, `name`, `description`, `autonomy` (WF-20), `flows` (WF-21).
  `settings.yaml`: `sources` (WF-27), `coordinator` (WF-26), `limits` and `allowed_commands`
  (WF-28). `agents/<name>.md` (WF-22). A missing `settings.yaml` is an error that says to create it.
- The owner chooses the names of levels, flows, steps, sources and agents; spaces are allowed, a dot,
  a leading `@` and the words `done`, `dropped` and `blocked` are not. Every other key is Towercab's
  fixed vocabulary: an unknown key is an error that names it and lists the keys allowed there.
- Errors are plain sentences that say what to do, placed at the file, line and column they are
  about (an agent file counts its `---` line). Lengths of time are plain: `30s`, `5m`, `1h`, `2d`,
  `1h30m` (ISO 8601 still reads).
- Towercab reads version 3 in its own module (`src/config/v3.ts`) into the model the engine already
  runs: one stage per step, named after it, and one route per flow.
- `examples/plain` is a version 3 flow that runs anywhere: mock agents (`runs_on: mock`) and a
  script instead of GitHub. Its agents say `sandbox: false` only because mock agents run no model,
  and each such line says to remove it when switching to `runs_on: claude`.
- Verified by: `v3: the agreed files load`, `v3: owner words may have spaces; an unknown key is an error that names it`,
  `v3: a version 2 flow still loads and runs as before`, `v3: the plain example runs with mock agents`

### WF-20 · Levels say before which steps the person is asked

A level is how much the person wants to be asked: it lists the steps before which an item at that
level waits for the person's approval, every time it gets there.

- `autonomy.<level>`: `ask_me_before` (a list of step names) and `default: true` on at most one
  level. Any number of levels. A name that is no step in any flow is an error naming the level; two
  defaults are an error.
- An item without a level gets the default; with no default it has none, and an item without a
  level is asked before every step. An escalated item (ENG-15) is asked before its next step.
- The approval is approve, or send back with a required comment (ENG-29 and WF-21 say where a send
  back goes). It opens each time the item reaches the step, including after the work came back. When only
  the base moved after an approval, ENG-54 says whether it is asked again. A merge on GitHub answers it too (ENG-56).
  Once asked, it is answered: an approval still open when Towercab restarts keeps waiting, and one
  an upgrade closed is asked again, even if the level (or a used-up escalation) would no longer ask.
  An escalation is used up only when the person answers that approval then: an approval answered
  earlier on the same visit (before a restart) does not use up an escalation made since.
- The page describes each level from its list: "Asks you before: open pull request and merge",
  "Never asks you before a step".
- Verified by: `v3: ask_me_before naming no step is an error naming the level`, `v3: two default levels are an error`,
  `v3: without a default level a task without one is asked before every step`,
  `v3: the approval asks again each time the task gets to the step`, `v3: the page describes levels from ask_me_before`,
  `v3: send back needs a comment and goes to on_fail with it`,
  `v3: an open approval survives a restart and an upgrade, also when escalated`,
  `v3: an escalation made while an approved step runs survives a restart`

### WF-21 · Flows are steps that say yes or no

A flow is the list of steps a task goes through. Each step says yes or no; a "no" goes back to the
step the flow names, with the reason in words, and without one the item asks the person.

- `flows.<flow>`: `starts_from` (sources, WF-27), `needs` (fields the coordinator asks for when a
  task lacks them, ENG-16), `steps`, `on_fail` (a step of this flow), `max_tries` (ENG-29).
- An agent step may have `writes_ticket_for` (ENG-44).
- A step has a `name` and exactly one of `agent: <agent>`, `script: <command>` or
  `github: open_pull_request | wait_for_checks | merge` (ENG-30). A script step may have
  `repeat_every` (at least 10s), `give_up_after` (default 1h), `may_push`, `network` and
  `each_repository` (ENG-26); an agent or script step may have `artifacts` (WF-42);
  `wait_for_checks` may have `give_up_after` (default 1h); `merge` may have `method`
  (`squash` by default, `merge`, `rebase`). Step names are unique across flows.
- A "no" is: a read-only agent's `fail`, failed checks, a conflict with the base, a script that says
  `fail`, and the person's send back. It goes to `on_fail` and sets `{{feedback}}` for the agents'
  instructions: which step sent the work back and why, in words, with a reviewer's notes or the
  person's comment ("The step "review" sent this back: …", "You sent this back before the step
  "merge": …"). Without `on_fail` the item asks the person (ENG-29). `{{feedback}}` is empty the
  first time.
- A script's last line says `pass` or `fail` (`fail: <why>`); exit 0 without either is a pass. With
  `repeat_every`, any other line means not yet. A non-zero exit, or no answer within
  `give_up_after`, is a technical problem (ENG-28).
- Verified by: `v3: a step is exactly one of agent, script or github`, `v3: on_fail names a step of its flow`,
  `v3: a failed review goes back to build with its notes`, `v3: a script that says fail goes back to on_fail with its reason`,
  `v3: a script with repeat_every waits until it says pass, and gives up as a technical problem`,
  `v3: without on_fail a no stops and asks the person`

### WF-22 · Agents are files of their own

Each agent is a file, `agents/<name>.md`: its settings between `---` lines, its instructions below.

- Keys: `runs_on` (`claude` by default, `mock`, …), `model`, `remembers` (keeps its conversation
  when work comes back: session `continue`), `caches`, `read_only`, `talks_to_me` (the person talks
  with it in its terminal, ENG-24), `network`, `sandbox`, `keep_env`, `allowed_commands` (extra for
  this agent only), `may_push`, `where` (WF-46), `personal_setup` (WF-47).
- `read_only: true` never edits files but runs commands without stopping (the `review` permission,
  AGT-2); every other agent edits and works in Claude's auto mode (`auto`). The sandbox (SAF-7) is
  on for every agent unless `sandbox: false`.
- `caches: [cargo, go, zig]` gives each tool a writable folder under `<home>/run/sandbox-cache/`:
  cargo → `CARGO_HOME` `cargo`, go → `GOCACHE` `go-build` and `GOMODCACHE` `go-mod`, zig →
  `ZIG_GLOBAL_CACHE_DIR` `zig`. Towercab makes the folders before the agent starts.
- A file that starts with a `---` line needs a closing `---` line of its own after the settings;
  without it the file is an error naming the agent, never instructions with its settings ignored. A
  byte order mark and blank lines may come first.
- The instructions are a template: `{{item.<field>}}`, `{{feedback}}` (WF-21). They are kept in
  the flow version, so a changed agent file is a new version (WF-28).
- Verified by: `v3: agents read their settings and instructions from agents/`,
  `v3: read_only agents review and the rest work in auto mode`, `v3: caches get folders under run/sandbox-cache`,
  `v3: an agent sandbox is on unless sandbox: false`, `v3: an agent file without its closing --- line is an error`

### WF-23 · What version 3 leaves out

Version 3 has no agents in parallel, no conditions on steps and no person as a step. A flow that
needs them stays on version 2.

- `agents`, `when`, `person` and the other version 2 keys on a step are unknown keys there (WF-19).
  `docs/flow-file.md` and this spec say so; `examples/delivery` stays on version 2 for this reason.
- Verified by: `v3: parallel agents, conditions and person steps stay in version 2`

### WF-26 · The coordinator in version 3

`coordinator: <agent>` in `settings.yaml` names the helper the person can start on any task, to
ask about it or to act for them.

- It hears of approvals, problems, results, questions, work sent back, a stop at "Your call" with
  the step and the reason, and the end, also when the item is dropped or cancelled (every inform
  event of WF-13 plus `sent_back`, `asks_you`, `dropped`, `cancelled`),
  never edits (`edits: never`), starts when the person asks (`on_demand`), and asks the person for a
  flow's `needs` (ENG-16). Its instructions are its agent file's.
- Verified by: `v3: the coordinator is the named agent, hears everything and never edits`,
  `v3: the coordinator hears of work sent back, a stop at Your call and the end`

### WF-27 · Sources and repositories in version 3

A source says where tasks come from and which flow they start; a task's repository is a GitHub
name, without a list in the flow.

- `sources.<source>`: `title`, `description`, `repo` (a fixed repository), `ask_for` (what New item
  asks for besides the request: `repo`, `autonomy`; both, or only `autonomy` with a fixed `repo`, when
  left out); or `plugin: <file>` with `check_every` (at least 1m, ENG-21) and `options`, settings by
  name that only the plugin knows. A source is in the
  `starts_from` of exactly one flow.
- A plugin's ticket may carry `autonomy` (a level name; blank or null is no level, so the default)
  and `refuse_reason` (non-empty keeps it out and is shown, CLI-5); neither needs a line in the flow.
- An item's `repo` is `github:<owner>/<name>` (or several of them, REPO-7), or a bare name looked up among the repositories the
  GitHub sign-in owns or reaches through its organisations; the main branch comes from GitHub. A
  bare name that matches two asks the person which. The item's history says when Towercab looks a
  name up, and each try that fails, from the first one, so a slow or failing lookup is never silent. One that matches none is asked for again in the
  flow's form when the flow `needs` a repo, and the form's card says which name matched nothing;
  otherwise the item is blocked with a sentence that says how to give it one (`set_repo`, ENG-15,
  with its `--reason`), after which it carries on. After the form's visit limit (3) the item is
  blocked the same way, and `set_repo` takes it on to its first step. A task whose flow needs a
  repository never works in a plain folder instead, and Towercab's own stages (the form, "Your
  call") get no workspace. An absolute folder is used as it is.
- Verified by: `v3: a source starts the flow that names it, and New item asks what ask_for says`,
  `v3: a plugin ticket carries its level and a refuse_reason keeps it out`, `v3: a flow with needs asks for what a task does not have`,
  `v3: a bare repository name is looked up with the GitHub sign-in`,
  `v3: a bare name matching two repositories is asked, and one matching none says so`,
  `v3: a full github name works without the lookup and gets its main branch from GitHub`,
  `v3: a repository name that matches nothing is asked for again`, `v3: a blank or null level from a plugin gets the default`,
  `v3: a repository lookup shows in the history from its first failed try`

### WF-28 · Limits, commands and versions in version 3

`settings.yaml` says how many agents run at once and which commands agents may run without asking,
and changing any of the three places is a new flow version.

- `limits`: `running_agents` (default 4), `coordinators` (default 8), `waiting_agents` (default 2, WF-45),
  `keep_artifacts_of` (default 5, ENG-48). `allowed_commands` adds to
  what Towercab always allows (SAF-8).
- A valid load whose `workflow.yaml`, `settings.yaml` or agent files changed is a new version
  (ENG-12); items keep the version they started on.
- Verified by: `v3: always allowed commands and allowed_commands`, `v3: a changed settings or agent file is a new flow version`

### WF-29 · The commands and the page read version 3

`tcb validate`, `tcb doctor`, `tcb reload` and the page work with a version 3 flow.

- `tcb validate` says `ok: <name> (<n> steps, <n> flows)`; `tcb doctor` checks the GitHub sign-in
  when a version 3 flow uses it: a GitHub step, a source with a `repo`, one that asks for it, a
  plugin source, or `needs: repo` (CLI-8). A flow without any of these, like `examples/plain`, needs
  none.
- `tcb validate --format github` (CLI-14) places a problem in `settings.yaml` or an agent file on
  that file's line, like one in `workflow.yaml`.
- Verified by: `v3: tcb validate and doctor read version 3`,
  `v3: validate --format github puts problems in settings and agent files on their lines`

### WF-30 · Schedules in version 3

A schedule is one more kind of source in `settings.yaml`: it says when recurring work is due, in
the words a person would use, and the title of the task it starts. A flow lists it in
`starts_from`, and from then on its task is ordinary work in that flow.

```yaml
sources:
  weekly post:
    every: monday 09:00
    task: Write this week's post about {date}
    repo: personal-blog
    autonomy: normal
```

- A source with `every` (or `task`) is a schedule. Keys: `every` (required), `task` (required, the
  task's title; `{date}` is filled with the due time's local date), `repo`, `autonomy` (a level of
  `workflow.yaml`, else an error naming the levels), `paused: true`, and any field the flow it starts
  `needs` (for example `acceptance`, `{date}` filled in the same way). Any other key is an error
  that lists these. A field the schedule does not give is asked for as for any task (ENG-16), and
  without `autonomy` the task gets the default level.
- `every` is one of these, or a list of them (any one of them is a due time): a length of time
  (`30m`, `6h`, `1h30m`, at least `1m`), counted from when Towercab first saw the schedule; `day
  09:00` (every day), `weekday 09:00` (Monday to Friday), or a day of the week with a time
  (`monday 09:00`, `mon 9:00`). Times are the computer's local time and stay at that hour through a
  clock change. There is no cron syntax: a value Towercab cannot read is an error that shows the
  forms it knows ("Write it like one of: 30m, 6h, day 09:00, weekday 09:00, monday 09:00, or a list
  of these.").
- `paused: true` stops it without deleting it; when the line goes, it counts from then and makes up
  nothing it missed while paused. Start now (ENG-31) still works while paused.
- It becomes a `schedule` source (WF-18) with its due times in `schedule.plain`; ENG-23 and ENG-31
  say how Towercab runs it.
- `examples/plain` has one, paused: `every monday`.
- Verified by: `schedule: a version 3 schedule is a source with every and task`,
  `schedule: every is read as a person writes it, and an unknown form shows the forms it knows`,
  `schedule: a version 3 schedule keeps its local time through a clock change`,
  `schedule: paused stops a schedule without deleting it`,
  `schedule: a field the schedule does not give is asked for like for any task`

### WF-31 · A changed plugin is used without a restart

When a source's plugin file changes, Towercab runs the new code from the next check on, without a
restart of the server.

- Every way a plugin source is read (its regular check, ENG-21; `tcb load`; any check after `tcb
  reload`) first compares the plugin and the files it imported with what was loaded before
  (content, not time). A change to any of them imports the plugin again under a new address
  (`<file>?tcb-plugin=<n>`); an unchanged plugin is not imported again, so a long-running server
  keeps one copy per version that was actually used.
- Files the plugin imports by a relative path (`./helper.mjs`, `../lib/x.mjs`), and the relative
  imports of those, are loaded again with it. Packages (`node_modules`), `node:` modules, absolute
  paths and files read with `require` are not: a change to those needs a restart of the server.
- A plugin that fails to load after a change fails that check like any failing source (the error
  of `tcb load`, or `poll_failed`, ENG-21), and the next check tries it again; the old code is never
  used in its place.
- Verified by: `sources: a changed plugin and its helper are loaded again, after a reload too`

### WF-34 · Tickets can bring their order

A source may say which of its other tickets a ticket runs after, and Towercab makes the item waiting
(ENG-32).

- A plugin or mock ticket may have `after`, a list of ticket ids of the same source: the `ref` it
  gives a ticket, or its `key` when it has no `ref`. The list also stays readable as `item.after`,
  for example in `accept`. A value that is not a list is a field like any other.
- An id counts as finished when its item is finished, or when it has no item and the source no
  longer lists it or says that it was finished (WF-41). A listed ticket without an item (not ready, WF-38, or refused by `accept`) keeps the
  item waiting. What a source listed is kept from its last reading that worked (`meta`), so a failed
  check or a restart starts nothing early.
- A ticket whose order goes in a circle is refused with the reason (CLI-5). When the source's plugin
  takes changes back (WF-39), a later change of `after` reaches an item that still waits (ENG-47).
  Without that it does not, and the person can change the order on the item (ENG-34).
- Verified by: `sources: a ticket brings its order`, `sources: a listed ticket without an item keeps the other waiting`,
  `sources: tickets in a circle are refused`

### WF-36 · Facts from outside, and what a number stands for

A flow can bring in incidents and findings with a plugin that is checked like a ticket source, and
can say which metric of the playbook a step's number stands for.

- Version 3, in `settings.yaml`: `facts: { <name>: { plugin, title, check_every } }` and
  `numbers: { <number>: <metric> }`. Version 2, at the top level: `facts: { <name>: { module, title,
  options, poll } }` and the same `numbers`. The interval is 15 minutes unless given, at least one.
- The plugin exports `facts(options, {home, mode})` and gives a list of `{ref, kind, at}` with, where
  known, `repo` (`owner/name`), `task`, `fixed_by`, `title`, `url`, `type`, `found_by` and `resolved_at`.
  `ref` stays the same each time, `kind` is `incident` or `finding`, times are ISO 8601 or
  milliseconds. MET-73 says how tasks are named.
- `<number>` is the name in the step's report (MET-43), or `<step>.<name>` for that step only.
  `<metric>` is `plan_match`, `policy_findings`, `eval_pass_rate` or `findings_per_scan`; anything else
  is an error that lists them.
- Verified by: `workflow: facts plugins and what a number stands for are read and checked`,
  `v3: settings.yaml names facts plugins and what a number stands for`

### WF-37 · Offer the figures to your own Grafana

One setting, `offer_metrics: true`, lets a collector on this computer read the flow's figures; without
it nobody can.

- It is a top-level key of `settings.yaml` in version 3 and of the flow file in version 2: `true` or
  `false`, `false` when it is not there. It works from the next load of the flow, without a restart.
- What can be read then: numbers, and the names of flows, steps, approvals, agents, levels,
  repositories, sources and the numbers that steps report (MET-43). Towercab sends them nowhere, but
  those names leave the computer if the person's own collector sends them on. No titles of items,
  reasons, prompts or code (MET-84).
- MET-80..MET-85 say what is offered, SAF-9 who can read it.
- Verified by: `workflow: offer_metrics is read and checked`,
  `v3: settings.yaml switches the figures for a collector on`

### WF-38 · A ticket can say why it is not ready

A source may list a ticket that cannot become an item yet and say why; it holds back the work that runs
after it, and that work says what it waits for.

- A plugin or mock ticket may have `not_ready`, words that complete "which is …", such as `not merged
  yet`. While it is there the ticket never becomes an item. It is not an error: `tcb load` counts and
  lists it as not ready (`not_ready: [{ref, reason}]` in `--json`), apart from refused tickets. A ticket
  that has an item already keeps it. Text is needed; any other value than an empty one or false is
  refused.
- Once the source lists the same `ref` without `not_ready`, it becomes an item as usual, and what waited
  for the ticket waits for that item. A ticket that was turned down must stay listed, with that as its
  `not_ready`: one that is no longer listed counts as finished (WF-34). `offer: false` beside `not_ready`
  keeps it out of the list to pick from (UI-51).
- The reason of a waiting item gives the ticket's title and what holds it up: `waits for 'Sign in',
  which is not merged yet`, or `which is not in Towercab yet: <why it was refused>`. The ticket's `url`
  (http or https) goes with it as `url`, and the page links to it. Title, `key`, `url` and the reason are
  kept with the list from the last reading that worked.
- Verified by: `sources: a ticket that is not ready holds back later work and never becomes an item`,
  `sources: a listed ticket without an item keeps the other waiting`

### WF-39 · A plugin can take changes back

A source's plugin can carry what happens to an item back to its ticket.

- Next to `load` the plugin exports `update(options, change, ctx)` and `handles`, the list of the
  changes it understands (WF-40). A name in `handles` that Towercab does not know is an error that
  lists the known ones. A plugin without `update` works as before.
- `change`: `id` (the same on every try), `what`, `reason`, `at`, `asked_again` (how often the person
  chose Try again), `ticket` (as Towercab last read it, with `closed` as in WF-41 or null) and `item`: `id`, `title`, `level`, `after` (a
  list of `{ref, item, title}`, `ref` null for an item from elsewhere) and `pull_requests` (addresses).
- `ctx`: `home`, `mode` and `signal`, which is aborted when the call takes too long or Towercab
  stops. `load` gets the same, and `open` (WF-41).
- The answer is `done`, `on_its_way`, `conflict` or `refused`, as a word or as `{state, link, reason,
  ticket}`. `link` is used only when it is a web address. `ticket`, with `done`, is the ticket as it
  is after the change, so the next change is compared with that. Any other answer is an error (ENG-45).
- A sign-in never reaches Towercab's records or messages: the plugin's errors, reasons and links are
  kept without the values of secret settings and variables, passwords in addresses and known kinds of tokens.
- With mock agents nothing is sent. Towercab names no tracker and ships no plugin for one;
  `docs/plugins.md` explains how to write one, and `examples/plugin` keeps its tickets in a file.
- Verified by: `tickets: the example plugin takes back every change`,
  `tickets: a change says what, why and for which item`,
  `tickets: a plugin says which changes it handles, and one without update works as before`,
  `tickets: changes that follow each other quickly are no conflict`,
  `tickets: with mock agents nothing is written`, `tickets: a sign-in of a plugin is in no message or record`,
  `tickets: a version 3 source gives its plugin options`

### WF-40 · The changes Towercab reports

Towercab reports a short, fixed list of changes, and the plugin decides how each looks in the tracker.

- `started` (the item enters its first stage of the flow), `finished`, `closed` (cancelled or
  dropped, with the reason), `reopened`, `level_changed`, `order_changed`.
- A change that the plugin does not handle stays on the item only.
- `start_now` (ENG-34) never changes the order in the tracker: `item.after` still has it.
- When a ticket has more than one item, it is not closed while one of them is open, and one finished
  item makes it `finished`.
- Verified by: `tickets: the example plugin takes back every change`,
  `tickets: Start now leaves the order of the ticket alone`,
  `tickets: one finished item makes the ticket finished, and an open one keeps it open`

### WF-41 · A closed ticket says how it ended

A ticket that is closed says whether it was finished or dropped, and only a finished one lets later
work start.

- A ticket may have `closed`: `finished`, `dropped` or `unknown`. With a plugin that has `update`, any
  other value than empty counts as `unknown`; without, it is a field like any other.
- A closed ticket never becomes an item; `tcb load` counts it under `closed`.
- An item that runs after a dropped or unknown one keeps waiting, and the reason says so: `waits for
  'Sign in', which was dropped`, or `which was closed without saying whether it was finished`. A closed
  ticket is not in the list to pick from (UI-51). When the ticket has an item, the state of that item counts.
- `load` gets `ctx.open`: the tickets that Towercab has open items for, as last read, so a plugin that
  lists only open tickets can look those up. A ticket that is merely missing closes nothing.
- Verified by: `tickets: a closed ticket makes no item, and only a finished one lets later work start`,
  `tickets: load gets the open tickets, and a missing one closes nothing`,
  `tickets: a ticket that an item wrote may be closed when it is first listed`,
  `tickets: work that waited stays waiting when what it waited for was dropped`

### WF-42 · A step names its artifacts

An agent or script step of a version 3 flow can say which files it makes for the person, and Towercab
keeps those (ENG-48).

- `artifacts` on a step: a list of file patterns, for example `artifacts: [social/**]`, read from the top
  of the workspace; with several repositories, from the top of each checkout.
- `*` and `?` stand for any characters within one name, `{png,svg}` for one of these words, `**` for any
  number of folders. A folder's name alone means everything in it. Signs other than these stand for
  themselves. `*`, `?` and `**` leave out names that start with a dot and `node_modules`, unless the
  pattern writes the name.
- A pattern that is absolute or has `..` is an error. A step with `github`, and version 2, do not have the
  key. A flow without it is the same version as before.
- Verified by: `v3: agent and script steps name their artifacts, and a pattern stays in the workspace`,
  `artifacts: patterns find files, and no link leads out of the workspace`

### WF-45 · How many waiting agents are left out of the count

`waiting_agents` under `limits` says how many agents that wait for the person may give their place to
other work (ENG-51), so memory stays bounded.

- In `settings.yaml` in version 3 and in the flow file in version 2: a whole number, 0 or more, 2 when it
  is not there. With 0 every agent keeps its place while it waits. Anything else is an error (E103).
- Verified by: `workflow: waiting_agents is read and checked, and left out when not given`,
  `v3: limits take waiting_agents, 0 or more`

### WF-46 · Where an agent works

`where: cloud` lets agents work in Claude's cloud, for one item, one agent or a whole flow. Without it they
work on this computer, as before.

- Version 3 flows only.
- `where` is `cloud` or `computer`. The most specific one wins: the item's own (a field of a plugin's ticket,
  or `tcb create --where`, also with `--line`), then the agent's (`agents/<agent>.md`), then the flow's (`flows.<flow>.where`),
  then `computer`. So an item set to `cloud` has all its agents there. Any other word is an error (E103);
  from a ticket it keeps the item from starting, with the reason.
- It is settled when a step starts and stays for that step's tries, unless you choose `Run on this computer`
  (SAF-10).
- Only agents on `runs_on: claude` that work without you can work in the cloud. For one that runs on something else or
  has `talks_to_me: true`, `where: cloud` in its own file is an error, and `where: cloud` for its flow is one
  too unless its file says `where: computer`.
- An item set to `cloud` whose flow has such an agent stops before its first step and names the agent. It never
  works here by itself: you choose `Run on this computer` for that agent, which says that the project's code will
  then run here (SAF-10), or cancel the item.
- The coordinator and its helpers always work on this computer, whatever `where` says, and start as
  `coordinator.start` says (AGT-9). They are not agents of a step: they never count as an agent that was set to
  run here (SAF-10).
- In the cloud `network`, `sandbox`, `keep_env`, `caches`, `may_push`, `allowed_commands` and `personal_setup` have no effect:
  Claude's cloud settings decide there. `tcb validate` says so for an agent that has both.
- An item needs exactly one repository, on GitHub, for the cloud. One with several stops before its first step
  and says that a cloud session takes only one. You can then run it on this computer, or change its
  repositories (`tcb op <item> set_repo`).
- Cloud agents do not count towards `limits.running_agents`. `limits.cloud_agents` (default 4) says how many
  run at once, and `limits.cloud_silence` (default 1h) when a silent one needs you (AGT-18).
- Verified by: `where: the item's word wins over the agent's, and that over the flow's`,
  `where: a wrong word in a ticket keeps the item from starting, with the reason`,
  `where: an item that cannot work in the cloud stops before its first step and names the agent`,
  `cli: create --where goes with a title and with a line`,
  `v3: where is read for agents and flows, and what cannot work in the cloud is an error`,
  `v3: limits take cloud_agents and cloud_silence, and are left out when not given`,
  `cloud: limits.cloud_silence says when a silent agent needs me, and limits.cloud_agents how many run`

### WF-47 · An agent can get the personal setup

`personal_setup: true` gives an agent the setup the person made for their own Claude Code sessions, for one agent or for all.
Without it no agent has it (AGT-20).

- Version 3: `personal_setup` between the `---` lines of `agents/<agent>.md`, or in `settings.yaml` for every agent. Version 2:
  on an actor, or under `security`. The agent's own word wins, so `false` leaves one agent out.
- It is `true` or `false`. Anything else is an error (E103) that names the agent or the file: `The agent 'builder':
  personal_setup must be true or false.`
- It loads everything of the person's: instructions, skills, hooks, plugins, memory and settings, also what those allow.
  Towercab's own refusals (SAF-2, SAF-3) and the sandbox (SAF-7) stay.
- It matters only for agents on `claude` on this computer. In the cloud it has no effect, and `tcb validate` says so (WF-46).
- It is left out of the flow version unless it is on, so an update of Towercab alone makes no new version.
- Verified by: `setup: a flow turns the personal setup on for one agent or for all, and a wrong value is refused`

## Out of scope

- Migrating items between workflow versions.
- Making a ticket from a new item; bringing notes, comments or attachments to a ticket; webhooks.

## Decisions

- YAML is read with the `yaml` package so errors carry positions; schemas with `ajv`.
- Version 3 is read into the same model as version 2 (one stage per step, one route per flow), so
  the engine changes little: the approval before a step, a "no" going to `on_fail` with feedback,
  retries and the "Your call" stop are the only version 3 paths in it.
- In version 3 a step name is also its stage id, so step names are unique across flows; `ask_me_before`
  then names one step wherever it is.
- "Try again" after `max_tries` gives the step and the steps after it their full number of tries
  back, so the person is not asked again after the very next failure, nor at each following step.
