# Workflow file

Status: Live
Prefix: WF

## Purpose

One YAML file, `<home>/workflow.yaml`, says which stages a work item goes through, who runs each
step, and where the item goes next. tcb checks it before using it.

## Requirements

### WF-1 · Top-level keys

The file has a fixed set of top-level keys, and a few of them are required.

- Keys: `version` (1 or 2), `name`, `description`, `templates`, `variables`, `sources`, `actors`,
  `adapters`, `autonomy`, `limits`, `security`, `defaults`, `workflows`, `coordinator`, `naming`,
  `stages`, `repos`, `hosts`, `interview`, `commands` (ENG-18). Unknown keys are errors; `global` (the removed global agent) is an error that points to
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
- `limits`: `max_running_sessions` (4), `max_live_coordinators` (8), `finishing_slots` (1, ENG-9).
- A stage may set `finishing: true`: short closing work that may use the finishing slots (ENG-9).
- `security`: `unsafe_agent_args: refuse|allow`, `env_deny` (globs), `agent_disallowed_commands`, `agent_allowed_commands` (ENG-20),
  `pretrust_workspaces`, `agent_access` (SAF-6), `sandbox: {agents, write, hide}` (SAF-7). `security.allow_push` is an error (E108) that says pushing is set per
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
  printed (or its exit code) shows in the item's reason: `polling checks · last said: conflict`.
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

## Out of scope

- Migrating items between workflow versions.

## Decisions

- YAML is read with the `yaml` package so errors carry positions; schemas with `ajv`.
