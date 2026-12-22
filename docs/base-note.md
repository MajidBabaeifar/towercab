# wf: short spec (as implemented)

wf is a local workflow manager for AI-assisted software delivery. A YAML file defines the stages a work item goes through; wf runs the agents, scripts and person decisions for each item and shows everything in a browser UI.
Local only, single user, the server binds to 127.0.0.1. MIT licence. Needs Node >= 24.

## Running it

```sh
npm install
npm run build                                   # bundles the UI into ui/dist
node examples/delivery/tools/make-demo-repo.mjs # throwaway git repo for the demo
node src/cli/main.ts --home examples/delivery serve --adapter-override '*=mock'
```

- `serve` prints `http://127.0.0.1:<port>/?token=<t>`. Open it in the browser. The default port is 7420.
- `--adapter-override '*=mock'` runs every agent as a mock, so nothing calls a real model.
- `wf validate` checks a workflow file without starting a server.

## Concepts

| Term | Meaning |
|---|---|
| Work item | One unit of work (`WI-<n>`), for example a ticket. Statuses: active, blocked, done, dropped, cancelled. |
| Workflow (route) | An ordered line of stages. Each item picks one workflow when it is created. |
| Stage | Runs its steps in order, then its gate, then follows an edge based on the outcome. |
| Step | One unit of work: an agent, a script, a person, parallel actors, or a polling wait. |
| Actor | Who runs a step: `agent`, `script` or `human`. |
| Gate | Conditions checked after the steps: check, verdict, any, approval. |
| Autonomy | Ordered levels (for example a1..a4) that steer routes, gates and agent permissions. |
| Coordinator | One supervising agent per item. |
| Global agent | One agent across all items. |

## Workflow YAML

The file is `<home>/workflow.yaml`. Top-level keys: `version` (1 or 2), `name`, `description`, `templates`, `variables`, `sources`, `actors`, `adapters`, `autonomy`, `limits`, `security`, `defaults`, `workflows`, `coordinator`, `global`, `naming`, `stages`.
Required: `version`, `name`, at least one actor, one source and one stage. Version 2 also requires `coordinator` and `global`. A version 1 file is read through a compatibility shim.

```yaml
version: 2
name: demo
sources:
  manual: { kind: manual }
actors:
  builder: { adapter: claude, model: opus, permissions: edit }
  checks:  { run: [node, "${WF_HOME}/scripts/run-checks.mjs"], idempotent: true }
  owner:   { human: true }
coordinator: { actor: builder, prompt: prompts/coordinator.md }
global:      { actor: builder, prompt: prompts/global.md }
defaults:
  session: { context: fresh }
workflows:
  - { id: main, stages: [build, review] }
stages:
  - id: build
    steps:
      - { id: make, actor: builder, prompt: prompts/build.md, output: { report: schemas/report.json } }
      - { id: test, actor: checks }
  - id: review
    gate:
      - approval: { id: ok, prompt: prompts/approval.md, choices: [approve, rework],
                    map: { approve: pass, rework: rework } }
    on: { pass: done, rework: build }
```

### General rules
- Durations are ISO 8601 (`PT30M`, `P2D`). Commands are an argv list or a shell string. Paths are relative to the home and may not leave it.
- Workflows support `variables`, `${WF_*}` placeholders and reusable `templates` via `extends`.

### Sources
- Kinds: `manual`, `mock` (`path` glob of fixture files), `plugin` (`module`, `options`).
- Keys: `autonomy_from` (`{label: regex}` or `{field}`), `require_autonomy`, `accept` (expression) + `accept_reason`, `defaults` (repo, base_branch, priority, labels), `branch` (default `wf/{id}-{slug}`), `actor_overrides` (`<actor>|'*': mock`), `workflow` (forces a route).

### Actors and adapters
The kind follows from the keys an actor has.
- `agent`: adapter, model, `permissions` (read_only | edit | auto), args, `per_level`, command, mock, writes, env.
- `script`: `run`, `timeout` (default PT30M), `idempotent`, writes, env.
- `human`: `human: true`, description.
- `adapters.<id>`: command, extra_args, env, prompt_patterns.

### Autonomy, limits, security, defaults
- `autonomy`: `levels` (lowest first), `default`, `raise_after_start: allow|refuse`.
- `limits`: `max_running_sessions` (4), `max_live_coordinators` (8).
- `security`: `unsafe_agent_args: refuse|allow`, `env_deny` (globs), `agent_disallowed_commands`. `allow_push: true` is rejected.
- `defaults`: fallbacks for session, retries, timeouts, visit caps, workspace, repo/base branch, shell and lint rules, plus `person_quiet` (PT60S) and `output_nudges` (2).

### Workflows (routes)
`workflows` is an ordered list of `{id, title, when, type, stages}`. An item takes the first one whose `when` is true. The last one has no `when` and is the fallback. A source's `workflow` key or an explicit choice at creation wins.

### Stages
Keys: `id`, `title`, `phase` (progress bar label, default title), `description`, `progress: show|hide`, `steps`, `gate`, `on`, `max_visits`, `on_exhausted`. Stages are a library: each workflow picks which ones are on its line.

### Steps
Each step has exactly one of:
- `actor: <agent>`: agent step, needs `prompt` and a `session`: `context` (fresh, continue, or resume another step's session; required, on the step or in `defaults.session`), `talk: required` (a person must talk to the agent before it can finish), `complete: person` (the person clicks Done), `available.until` (how long the session stays open to talk to).
- `actor: <script>`: script step with `args`.
- `actor: <human>`: person decision. Its one enum output lists the outcomes.
- `actors: [a, b]`: parallel agents or scripts, aggregate `all_pass`.
- `wait:`: polling step:
  - `until` (command), `every` (min PT10S)
  - `outcomes`, `person_outcomes`
  - `timeout: {after, outcome}`, `retry`
  - `on: person|system`

- Steps can have `when`, `retry`, `timeout`, `allow_failure` and `on_restart` (rerun|resume|block).
- Steps can declare JSON-schema-validated outputs, or an outcome enum. Later steps and stages read outputs through `inputs` and edge `carry`.

### Gates
A list of conditions, each with an optional `when`:
- `check: <command>` (+ `else`, `timeout`)
- `verdict: <step>` or `verdict: {step, output, field}` (output and field default to `verdict`), plus `map: value -> outcome`
- `any: [checks/verdicts]` (+ `else`)
- `approval: {id, prompt, choices, map, comment: optional|required|{required_if}, by: person}`

### Edges (`on:`)
- `on: {outcome: target}`. The target can be written as a string, as `{to, carry, reset_visits}`, or as a list of `{if, to, ...}` branches (first match wins).
- Targets: any stage (back-edges allowed), `@start` (pick the route again and enter its first stage), `done`, `dropped`, `blocked`.
- Without an edge: `pass` goes to the next stage on the item's line, `error` blocks the item, and `default` catches all other outcomes.
- `max_visits` (int or `unbounded`) caps how often a stage is entered. When the cap is hit, `on_exhausted` is taken; without it the item is blocked.

### Coordinator, global, naming
- `coordinator`:
  - `actor`, `prompt`
  - `inform` (subset of gate_opened, blocked, step_failed, verdict, child_question, talk_required, done)
  - `debounce`, `relay_timeout`, `hibernate_after`, `final_grace`
  - `own_initiative`, `max_own_actions_per_hour`, `edits: never|while_no_writer`
- `global`:
  - `actor`, `prompt`
  - `inform`, `debounce`, `hibernate_after`
  - `own_initiative`, `max_own_actions_per_hour`
- `naming`: `key.field`, `type` (labels regex, field map, default), `hint` (field, `refine: coordinator|none`). Names look like `<hint> - <type>(<KEY>)`.

### Expressions
Literals, lists, dotted names, `! && ||`, `== != < <= > >=`, `in`, `exists(ref)` and `visits('stage')`. Names: `item.*`, `autonomy` (compared by level order), `mode`, `var.*`, `stage`, `visit`, `carried.*`, and step or approval references.

### Validation
`wf validate` reports errors with file positions; warnings are lint rules you can switch off in `defaults.lint`. Each valid load becomes a new workflow version.

## Engine behaviour

- **Create:** an item pins the latest valid workflow version, picks its route, creates its workspace, starts its coordinator and enters the first stage. A second open item for the same source ref is refused.
- **Stage run:** steps run in order (`when` false = skipped). Then the gate runs, and a passing gate gives the outcome `pass`. The outcome follows `on`.
- **Failures:** a failed step is retried `retry` times. After that the stage outcome is `error`, unless the step has `allow_failure`.
- **Blocked:** an unhandled outcome, an edge to `blocked`, an expression error or a reached visit cap blocks the item, with a reason.
- **Invalid agent outputs:** the agent is told what is wrong and asked to fix them (`output_nudges`, default 2), then the step fails. An agent that finishes while a person is typing is held (`person_quiet`).
- **Trail:** every stage entry is logged with the attempt number and the reason.
- **Progress bar:** one segment per phase (done/current/to-do), with marks at person gates.
- **Workspaces:** `worktree` (default) runs `git worktree add` on branch `wf/{id}-{slug}` from a local repo. `none` uses a plain folder. wf never clones, fetches, commits or pushes.
- **Diffs:** per attempt (since stage entry) or per item (since the base branch).
- **Admission:** a FIFO queue limits running agent sessions to `max_running_sessions`. Steps waiting for a slot show as `queued`.
- **Cancellation:** sessions stop after `cancel_grace`, then are killed.
- **Timers:** timers survive restarts. `idle_timeout` only flags an agent as possibly waiting for input; `timeout` fails the step. `serve --time-scale f` speeds timers up for tests.
- **Versions:** an item keeps its pinned flow. Global keys (sources, adapters, limits, coordinator, ...) come from the latest valid version. Changes take effect with `wf reload`.
- **State and restart:** state lives in SQLite under `run/`. After a restart, agents resume their sessions, idempotent scripts rerun, and anything unsafe blocks the item.

### Sections
Every item sits in exactly one section, computed live and checked in this order:
1. **🫵 Your move**: blocked, an approval or person step is open, an agent asks, an agent waits for a permission or seems idle, a finished agent is held for a person, the coordinator is down, a proposal waits for confirmation, or talk is required.
2. **🤖 Agent working**: an agent, gate check, system wait or the coordinator is working.
3. **💤 Waiting**: a person-side poll, or queued for a session slot.
4. **✅ Done**: done, dropped or cancelled.

Each row shows a short reason.

### Operator actions
- Run them with `wf op`, through the API, or through agent tools. Each needs a reason and is rejected with 409 if the item changed.
- Final items accept only `note` and `name`.

| Action | Effect |
|---|---|
| `resume` | Unblock: rerun the halted step or gate |
| `goto <stage> [--carry n=ref]` | Jump to a stage |
| `rerun <step>` / `start <step>` | Run a step again / start a cancelled or skipped step |
| `force <outcome>` | Settle the open wait, approval, check or outcome step |
| `set_autonomy <level>` | Change the level (raising may be refused) |
| `reroute <workflow> [--to stage]` | Switch route |
| `cancel`, `stop <session>` | Cancel the item / stop a session |
| `note`, `ask`, `ask_clear`, `name`, `escalate` | Annotate, ask the owner, rename, force the next approval to open |
| `standing_order <stage> <choice> [--if verdict_pass\|always]`, `standing_order_clear` | Pre-decide the next approval of a stage |

## Coordinator and global agent

- Each item has one coordinator session; there is one global agent. Both are long-lived terminal sessions.
- **Informs:** selected events (`inform`) are sent to the coordinator when it is idle and nobody is typing.
- **Hibernate and wake:** idle, unviewed agents hibernate and wake on demand (selecting the row, attaching, typing, important informs).
- **Limits:** at most `max_live_coordinators` coordinators are live at once. A crashed agent restarts automatically.
- **Child questions:** they go to the coordinator first. They reach Your move only if the coordinator is down or does not respond within `relay_timeout`.
- **Helpers:** `wf_spawn`, or a message to an ended child agent, starts a read-only helper session (at most 2 per item).
- **Writer lock:** coordinator edits are denied (`edits: never`) or allowed only while no builder runs (`while_no_writer`).
- **Tools (MCP, via `wf mcp`):**
  - Step agents: read context, submit outputs, local git (+ peer messaging).
  - Coordinator: read the item and run the operator actions, ask/propose to the owner, spawn helpers.
  - Global agent: the same for any item, plus list/create/load items and reload.

### Owner's-word rule
- On their own, agents may only read, message, ask, note, rename, escalate, rerun failed steps or lower autonomy (rate-limited).
- Any other change must quote a recent owner prompt that asks for it, or go through a proposal the owner confirms.
- Agents that cannot see owner prompts always propose.

## Sessions and adapters

- **PTY:** every agent and script runs in its own PTY that can be attached and typed into.
- **claude:** real Claude Code sessions with wf tools and permission levels read_only/edit/auto.
- **shell:** any agent CLI from an argv template (no resume, no tools).
- **mock:** scripted fake agents for demos and tests (`--adapter-override` or a source's `actor_overrides`).

## UI

- **Layout:** one screen. The left sidebar can be resized. On the right is a one-line header above a live xterm terminal.
- **Sidebar:**
  - A pinned global row.
  - The four sections with counts; Done is collapsed.
  - Each row shows a status dot, the name and the segmented route bar.
  - A red banner appears when the workflow is invalid.
- **`+` field:** at the bottom of the sidebar. Typing `[<level>] [<KEY>] <title>` (for example `a2 PBE-65 orders paging`) creates an item.
- **Header:** the name; for Your move items the reason and controls (approve, Rework with a comment, more choices, a Decide menu, Done, Confirm/Dismiss for proposals); at the right a session switcher whenever the item has child sessions.
- **Terminal:** live and typeable. Typing wakes a hibernated agent. Checks, polls and scripts are read-only replays.
- **Shortcuts:**

| Keys | Action |
|---|---|
| Ctrl+Shift+Y | Next Your-move item |
| Ctrl+Shift+Up / Down | Previous / next row |
| Ctrl+Shift+G | Global agent |
| Ctrl+Shift+0 | Coordinator |
| Ctrl+Shift+1..9 | Child sessions |

- **Deep links and tab title:** `#/<item>`, `#/<item>/<child>` and `#/global` open a session directly. The tab title shows `(n) wf`, where n is the number of items waiting on you.

## CLI

`wf [--home dir] [--json] <command>`. Exit codes: 0 ok, 1 server error, 2 usage, 3 no server running.

| Command | Purpose |
|---|---|
| `serve [--port] [--open] [--time-scale f] [--adapter-override a=mock] [--workflow f]` | Run the server |
| `validate [--workflow f]` | Check the workflow file |
| `reload`, `status` | Reload the workflow, show server status |
| `items [--section s] [--stage s] [--status s]` | List items with their route bar and reason |
| `show <item>` | Item details: route, steps, gate, open decision, sessions |
| `create --title T [...]` or `create --line "a3 KEY title"` | Create an item |
| `load <source> [--repo p]` | Load items from a source |
| `attach <item\|session\|global> [--child step] [--ro]` | Attach a terminal (Ctrl-] detaches) |
| `send <target> "text" [--child step] [--no-submit]` | Type into a session |
| `approve`, `reject --comment`, `decide <choice>`, `done` | Settle a person decision |
| `op <item> <action> ... --reason r` | Operator actions |
| `log <item> [-f]`, `diff <item> [--attempt] [--stat]` | Event log, git diff |
| `purge <item> --yes` | Remove a final item's worktree (branch kept) |

## Delivery example (`examples/delivery`)

- **Flow:** spec, plan and build. Each is a builder stage that loops with a verifier stage (at most 3 rounds), with person gates G1, G2 and G3. Then a merge request, a person's merge and a staging watch.
- **Sources:** `mock` (fixtures in `fixtures/items`, 23 demo items) and `manual`. Items need an `ai-a1..a4` label; mock items must also be 'Ready to Start' and AI-compliant, or they are refused with a reason.
- **Routes:**

| Route | Used for | Main stages | Person decides at |
|---|---|---|---|
| `docs` | label type-docs | build, verify, G3, merge | G3 |
| `full` | a1 | spec, plan, build, merge, staging | G1, G2, G3 |
| `combined` | a2 | spec_plan, build, merge, staging | G2, G3 |
| `direct` | a3/a4 (fallback) | build, verify, G3, merge, staging | G3, skipped at a4 on a clean pass |

- **Other stages:**
  - `fix`: one fix attempt after a bad staging check, then back to `@start`.
  - `owner`: a person decides where to go next.
  - Loops: red pipeline at G3 or new MR review comments go back to build (comments carried); closed MR, failed/stale staging or exhausted rounds go to `owner`.
  - Builder reports `question`, `plan_wrong` or `scope_grew` to send the item to owner, replan or `@start`.
- **Scripts** (`mr`, `tracker`, `pipeline`, `staging`, `run-checks`, `test-guard`, `rebranch`):
  - They only write local JSONL records.
  - In mock mode they play back fixture values.

## Safety

- Local only: 127.0.0.1, with a token and a Host/Origin check.
- The UI and CLI use a local HTTP/WebSocket API, authenticated with a per-launch token from `run/server.token`.
- Pushing is blocked in every worktree in several ways.
- Agents cannot run remote tools (glab, gh, curl, ssh, ...) and secret env vars are filtered out.

## Tests

- `npm test`: unit and integration tests (node --test).
- `npm run test:e2e`: mock-agent scenarios on a copy of the delivery example.
- `npm run typecheck`: TypeScript check.

## Not built yet / limits

- `codex` and `opencode` adapters (declared, but they refuse to launch).
- Reserved future keys are rejected (E900).
- No migration of items between workflow versions.
- Example scripts do not touch real GitLab/Jira; in real mode, settle polls with `wf op <item> force <outcome>`.
