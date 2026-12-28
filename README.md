<p align="center">
  <img src="ui/public/favicon.svg" width="96" height="96" alt="Towercab logo: a control tower under a beacon">
</p>

<h1 align="center">Towercab</h1>

<p align="center">
  <strong>Software Factory as Code</strong><br>
  Run a team of coding agents from one page.
</p>

<p align="center">
  Your factory is a YAML file in your own repository: the steps work goes through, the agents that do
  them and where you want to be asked. Towercab runs it on your machine and comes to you only for
  the decisions that are yours.
</p>

<p align="center">
  <a href="#your-factory-is-code">Your factory is code</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#safety">Safety</a> ·
  <a href="#docs">Docs</a>
</p>

## Your factory is code

A software factory is the way a piece of work becomes shipped software: who builds it, who reviews
it, which checks it must pass and where a person decides. Choosing one is like choosing a tech
stack: the right one depends on what you build and who builds it. No flow fits every company, or
even every team in the same company, so Towercab ships no house flow. You write your own.

With Towercab your factory is a YAML file and a few Markdown files in your own repository. You change
the flow, an agent's model or the guidelines it follows by changing a few lines, in a pull request,
like any other code. Using it comes down to three things:

```mermaid
flowchart LR
  F["Step 1 · Write your factory<br/>workflow.yaml and agents/<br/>in your repository"] --> T["Step 2 · Run it<br/>tcb app, on your machine"]
  T --> A["Agents build, review<br/>and check each task<br/>in its own worktree"]
  A --> P(["Pull requests,<br/>merged"])
  A -- "a question, an approval" --> Y["Step 3 · Answer<br/>on one page"]
  Y -- "your answer" --> A
```

### A whole factory

Here is a complete factory. A builder agent does the work, then Towercab opens the pull request,
waits for its checks and, once you approve, merges:

```mermaid
flowchart LR
  B["build<br/>builder, sonnet"] --> O["open pull request"] --> C["checks"] --> Y{"you approve"} --> M(["merge"])
  C -- "red" --> B
```

The flow, in `workflow.yaml`:

```yaml
version: 3
name: my factory

autonomy:
  normal:
    default: true
    ask_me_before: [merge]

flows:
  ship a change:
    starts_from: [new item]
    steps:
      - name: build
        agent: builder
      - name: open pull request
        github: open_pull_request
      - name: checks
        github: wait_for_checks
      - name: merge
        github: merge
    on_fail: build
```

Where its tasks come from, in `settings.yaml`:

```yaml
sources:
  new item:
    title: New item
```

The builder, in `agents/builder.md`:

```markdown
---
model: sonnet
---

Build {{item.title}}. Follow the guidelines in CONTRIBUTING.md.

Why this came back to you, if it did: {{feedback}}
```

### Change it in a few lines

Now your team wants a second pair of eyes before anything merges, a stronger model for the build,
and the backend guidelines instead of the general ones:

```mermaid
flowchart LR
  B["build<br/>builder, now opus"] --> R["review (new)<br/>reviewer"] --> O["open pull request"] --> C["checks"] --> Y{"you approve"} --> M(["merge"])
  R -- "fail, with notes" --> B
  C -- "red" --> B
```

A review step in `workflow.yaml`:

```diff
     steps:
       - name: build
         agent: builder
+      - name: review
+        agent: reviewer
       - name: open pull request
         github: open_pull_request
```

The reviewer, a new file `agents/reviewer.md` that may read but never edit:

```markdown
---
read_only: true
---

Review {{item.title}} against docs/backend-guidelines.md. Say pass, or fail with what to change.
```

And in `agents/builder.md`, another model and other guidelines:

```diff
 ---
-model: sonnet
+model: opus
 ---

-Build {{item.title}}. Follow the guidelines in CONTRIBUTING.md.
+Build {{item.title}}. Follow the guidelines in docs/backend-guidelines.md.
```

That is the whole change. A failed review now sends the work back to the builder with the
reviewer's notes. `tcb validate` checks a factory before it runs (both versions above pass), and it
can [check every pull request](#check-your-flow-on-every-pull-request) to your factory, so a change
to how your team works is reviewed like a change to your code.

### Where the factory lives

A factory is a folder. It can sit next to the code it works on, in a folder of its own:

```
my-app/
├── src/                              your code
├── docs/backend-guidelines.md        the guidelines your agents follow
├── factory/                          your factory
│   ├── workflow.yaml                 the flows and levels
│   ├── settings.yaml                 where tasks come from
│   ├── agents/
│   │   ├── builder.md
│   │   └── reviewer.md
│   └── run/                          Towercab's database, logs and worktrees (ignored by git)
└── .github/workflows/towercab.yml    tcb validate on every pull request (path: factory)
```

Or it can be a repository of its own, when one factory works on many repositories. Towercab is built
with Towercab, and this is its maintainer's factory, `tcb-flow`, as it is used every day:

```
tcb-flow/
├── workflow.yaml                     two flows (write an intent, ship a change), three levels
├── settings.yaml                     sources: Brainstorm, Build now, intents; limits; allowed commands
├── agents/
│   ├── builder.md                    Opus: changes the code and commits
│   ├── reviewer.md                   Sonnet, read-only: runs the checks, never edits
│   ├── intent-writer.md              Opus: talks an idea through in its terminal and writes it up
│   └── coordinator.md                Sonnet: the helper started on any task, to ask about it
├── sources/intents.mjs               a plugin that brings in tickets from the intents repository
├── specs/flow.md                     what this factory does, in plain words
├── .github/workflows/towercab.yml    tcb validate on every pull request
└── run/                              Towercab's database, logs and worktrees (ignored by git)
```

Its two flows, and where their work comes from:

```mermaid
flowchart LR
  BS["Brainstorm"] --> W["shape the intent<br/>intent-writer, talks with you"] --> WO(["open intent pull request"])
  BN["Build now"] --> B
  IN["intents plugin<br/>checks every 5 minutes"] --> B
  B["build<br/>builder"] --> R["review<br/>reviewer"] --> O["open pull request"] --> C["checks"] --> M(["merge"])
  R -- "fail" --> B
  C -- "red, conflict" --> B
```

A task at the level `careful` waits for approval before the pull request opens and before it
merges, `normal` only before it merges, and `hands_off` never waits.

Your factory holds everything that is yours: the flow file, the prompts and scripts your steps run,
and plugins that bring in tickets from your tracker. Towercab ships no tracker; the
[`examples/`](examples) are there to learn from. [`specs/README.md`](specs/README.md) says how to
tell whether a change belongs in Towercab or in your factory.

The command is `tcb`. The website is [towercab.com](https://towercab.com).

## How it works

### The flow file

A factory lives in one folder, in three places:

```
workflow.yaml        your levels and flows
settings.yaml        where tasks come from, the coordinator, limits, allowed commands
agents/builder.md    one file per agent: its settings between --- lines, its instructions below
```

A flow is the list of steps a task goes through. Each step is an agent, a script or a GitHub step
that Towercab does itself (open the pull request, wait for its checks, merge), and each one says yes
or no. A level says how much you want to be asked: the steps before which a task waits for your
approval. A fuller `workflow.yaml`, with two levels and a review:

```yaml
version: 3
name: my flow

autonomy:            # how much you want to be asked
  careful:
    ask_me_before: [open pull request, merge]
  normal:
    default: true
    ask_me_before: [merge]

flows:
  ship a change:
    starts_from: [build now]
    steps:
      - name: build
        agent: builder
      - name: review
        agent: reviewer
      - name: open pull request
        github: open_pull_request
      - name: checks
        github: wait_for_checks
      - name: merge
        github: merge
    on_fail: build   # where a "no" goes
    max_tries: 6     # then Towercab asks you: try again, skip or drop
```

Work starts from the sources in `settings.yaml`: New item in the app, a plugin that brings in
tickets, or a schedule (`every: monday 09:00`, `task: Write this week's post about {date}`) that
starts a task on its own. Whichever source it came from, the task then goes through its flow like
any other, with the same steps, approvals and levels.

When work has an order, an item can run after others: pick them under Run after in New item, use
`tcb create --after WI-12`, or let your plugin give a ticket an `after` list of ticket ids. The item
waits, using no agent, until those have reached the end of their flow, and then starts by itself from
the newest version of its repository. While it waits you can change the order or start it now.

The names (levels, flows, steps, sources, agents) are your words; every other key is Towercab's,
and an unknown one is an error that names it. A technical problem (GitHub unreachable, an agent
that crashed) is not a "no": Towercab tries again three times, then asks you. Agents in parallel,
conditions on steps and a person as a step are not in this format; a flow that needs them stays on
version 2, which keeps working (see [`examples/delivery`](examples/delivery/workflow.yaml) and
[specs/workflow.md](specs/workflow.md)).

### A task through the flow

```mermaid
flowchart LR
  I["An item<br/>one line, or a ticket"] --> Q["Details<br/>a short form, only if needed"]
  Q --> B["Build<br/>an agent in its own worktree"]
  B --> R["Review<br/>another agent, read-only"]
  R -- "fail" --> B
  R -- "pass" --> G{"Your approval<br/>if your level asks"}
  G -- "send back" --> B
  G -- "approve" --> M(["Pull request, checks, merge"])
  M -- "red checks, conflict" --> B
```

1. **You describe the work.** One line is enough: type it in the app, run `tcb create`, or let a
   plugin bring in tickets from your tracker. If the flow needs something the item lacks, such as
   which repository or what done means, you fill in a short form before work starts.
2. **Agents work through your flow.** Each step runs in turn. A "no" (a failed review, red checks,
   a conflict, your "send back") goes back to the step your flow names, with the reason in words.
   An agent that needs you asks once, with the options and a recommendation, and keeps working on
   the rest.

### The page where you answer agents

It is built for one person running many agents. You do not read terminals to stay in control: one
page answers three questions, what needs me, what is moving, and what happened while I was away.
The terminals are still there, one click away, and you can type into any of them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png">
  <img src="docs/assets/overview-light.png" alt="Towercab's Today page: three items need you, each as a card you can answer in place. A blocked item with a Try again button, a question from an agent with three options to pick from, and an approval. The rail on the left lists every item by who has to act.">
</picture>

3. **You answer where you are asked.** The Today page shows every question and approval as a card:
   buttons for a decision, a reply field for a question. An approval shows what was done, the
   review's verdict and the changes. Your answer goes straight to the agent that asked.
4. **You stay oriented.** Every item shows where it stands, what happened since you last looked,
   its history in plain sentences, how long its agents worked and how many tokens they wrote. One
   key takes you to the next item that needs you.

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/item-dark.png">
        <img src="docs/assets/item-light.png" alt="An item waiting for approval: its stages with plan, build, review and checks done, and a card asking to approve the merge that shows what was done, the review's verdict, the pull request and Approve and Rework buttons.">
      </picture>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/question-dark.png">
        <img src="docs/assets/question-light.png" alt="An agent's question on its item: three numbered options offered as quick replies, a reply field, and a link to the agent's terminal.">
      </picture>
    </td>
  </tr>
</table>

### The words Towercab uses

| Term | Meaning |
|---|---|
| Factory | Your flow folder (`workflow.yaml`, `settings.yaml`, `agents/`), kept in your own repository. |
| Flow | The steps an item goes through, from the sources it starts from. |
| Step | One agent, one script or one GitHub action. It says yes or no. |
| Level | How much you want to be asked: the steps before which an item at that level waits for your approval. |
| Source | Where items come from: New item, a plugin that brings in tickets, or a schedule. |
| Item | One piece of work (`WI-<n>`): active, blocked, done, dropped or cancelled. |
| Run | One time an item goes through a step. Observability counts how runs ended: yes, sent back or no. |
| Coordinator | An agent that knows one item. It runs only when you start it, to talk an item through or act on your word. |

## Requirements

- Linux (macOS should work but is untested), Node.js 24 or newer, git.
- [Claude Code](https://claude.com/claude-code) signed in (`claude`), for real agents. The demo
  needs none: it runs with mock agents.
- The GitHub CLI signed in (`gh auth login`), when your flow works on GitHub repositories.
- [bubblewrap](https://github.com/containers/bubblewrap) (`sudo apt install bubblewrap`): agents run
  in a sandbox unless their file says `sandbox: false`, and the sandbox needs it. It is Linux only,
  so on macOS every agent needs `sandbox: false`. `tcb doctor` checks it.

## Quickstart

```sh
git clone https://github.com/MajidBabaeifar/towercab && cd towercab
npm ci && npm run build
npm link
```

`npm link` puts the `tcb` command on your PATH. Your factory starts as a copy of
[`examples/plain`](examples/plain), a small flow whose agents are mocks that call no model. Put it in
a repository of your own, check it, and watch it run:

```sh
cp -r examples/plain ~/code/my-repo/factory
tcb --home ~/code/my-repo/factory validate
tcb --home ~/code/my-repo/factory app --time-scale 20
```

Click New item, pick a level and describe a change. `app` opens the page in its own window; use
`start` instead to run without one, and it prints the address to open in a browser. Running `app`
again brings the open window to the front. When the window
cannot start, `app` opens the page in your browser and says why; on Ubuntu 24.04 and later that is
usually AppArmor, and it prints the profile that allows the window for good. On Linux, `app` also
writes `applications/towercab.desktop` and `icons/hicolor/scalable/apps/towercab.svg` under
`~/.local/share` (or `$XDG_DATA_HOME`), so the window shows Towercab's icon and you can start it from
the app list (it keeps the PATH of the last terminal you ran `app` from); delete those two files to
remove them. `tcb doctor`
says whether the machine is ready and what to do about anything missing.

To put real agents to work, set `runs_on: claude` in each agent's file (or leave the line out) and
remove the `sandbox: false` line, which is there only because the mock agents run no model. Then
change the flow, the models and the instructions to fit your team, and run `tcb validate` again.
`TCB_HOME` can stand in for `--home`. Repositories need no list: a task names
`github:<owner>/<name>`, or just the name, which Towercab finds among the repositories your `gh`
sign-in reaches. A change that touches several names them all, with commas between them, and their
pull requests merge together.

A larger flow in version 2, with spec and plan stages, verifier loops and person gates:

```sh
node examples/delivery/tools/make-demo-repo.mjs
tcb --home examples/delivery app --adapter-override '*=mock' --time-scale 20
tcb --home examples/delivery load tracker
```

## Check your flow on every pull request

When your flow lives in a GitHub repository, add this file as `.github/workflows/towercab.yml` and
every pull request is checked with `tcb validate`. Each problem shows on its line in the pull
request, and a flow with errors fails the check.

```yaml
name: Towercab

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  validate:
    name: "Towercab: validate the flow"
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: MajidBabaeifar/towercab/validate@main
        # with:
        #   path: flow   # the folder with workflow.yaml, when it is not the repository's root
```

Use `@main` for the latest checks, or a release tag to stay on one version. The check only reads
your flow: it needs no secrets, sign-in or network, and never runs your scripts or plugins, so a
pull request from a stranger is safe to check. Keep the trigger `pull_request` (not
`pull_request_target`), as above.

## How your flow is doing

**Observability** (in the left column) shows where your flow is stuck and why, from the question to its
cause. The panels are:

- **Where is it stuck?** Your flow as a diagram, under your own step names: the items in each step now,
  how long a step usually takes, how much it sends back and to where. The bottleneck is marked, with
  one sentence that says why.
- **Where does the time go?** Agents working, waiting for you, waiting for checks or other systems, and
  waiting in a queue, over time and per step.
- **Is work piling up?** The items in each step over time, and how many agents ran at once.
- **Why does work come back?** What each step sent back and to where, with alike reasons counted together.
- **Am I the bottleneck?** How long each approval waits for you, and which ones you always accept as they are.
- **What happened after merge?** Pull requests merged, closed and reverted, deployments, incidents and findings.
- **Towercab itself**: the CPU and memory that Towercab and your agents use.

One time range and one set of filters (flow, level, repository, agent) apply to the whole tab and are
part of its address, so you can keep or share a view. A dashed line marks when your flow or an
agent's instructions changed. Click a box, a bar or a point to see the items behind it.

`tcb stats` says the same in a shell, from the same definitions: `--since 7d`, `--change` (since the flow
last changed), `--flow`, `--level`, `--repo`, `--agent`, and `--json` for the series.

Nothing needs setting up: the figures come from what Towercab records anyway, and past items count from
their first day. What became of the pull requests that Towercab opened is read from GitHub with the
sign-in you already have. A figure without data is listed under "Not measured yet", with what is missing.
With fewer than five items you see counts, not percentages. Tokens are never turned into money, and
nobody gets a score.

### Figures of your own

A step can report numbers: an agent's report may carry `numbers: {findings: 3}`, and a script may print
`numbers: {"pages": 12}` before its last line. If such a number stands for a metric that Towercab knows, say so in
`settings.yaml`. The metrics are `plan_match`, `policy_findings`, `eval_pass_rate` and `findings_per_scan`:

```yaml
numbers:
  review.matches_plan: plan_match   # <step>.<number>, or only <number> for every step
facts:
  alerts:
    title: Our alerts
    plugin: plugins/alerts.ts
    check_every: 15m
```

`facts` brings in incidents and findings that only other systems know of. The plugin lists them, and
Towercab asks it at that interval:

```ts
import { readFileSync } from 'node:fs';

export function facts(options, { home }) {
  // or ask your alert service; this one reads a file beside the flow
  return JSON.parse(readFileSync(`${home}/alerts.json`, 'utf8'));
}
```

```json
[{ "ref": "INC-7", "kind": "incident", "at": "2026-12-20T10:00:00Z", "resolved_at": "2026-12-20T11:30:00Z",
   "repo": "owner/shop", "task": "WI-12", "type": "checkout down", "title": "The checkout does not load" }]
```

`ref`, `kind` (`incident` or `finding`) and `at` are needed; the rest is optional. `task` is the item
that caused it, `fixed_by` the item that repairs it, `found_by` who found it. See
[specs/metrics.md](specs/metrics.md).

### See it in your own Grafana

If you already have a Grafana, it can show these figures beside everything else you watch. This is off
until you add one line to `settings.yaml`:

```yaml
offer_metrics: true
```

Prometheus or Grafana Alloy on the same computer can then read numbers and names (of your flows, steps,
approvals, agents, levels, repositories, sources and reported numbers) from Towercab, with a key of its own.
Towercab sends nothing itself, but those names leave your computer if your collector sends them on. Titles,
reasons, prompts and code are never in it. [docs/grafana](docs/grafana/README.md) has the dashboard to
import and the configuration to copy.

## Safety

Towercab runs on your machine and listens only on 127.0.0.1. By default an agent cannot push, cannot
run the remote tools (`gh`, `curl`, `ssh`, …) and does not see your secrets: it works in its own
worktree, in a sandbox, and its result reaches you as a change to approve. An agent can still use
the network for anything else, starting with its model; only the remote tools are refused. Each
agent's file opens these one by one, and your levels decide which steps wait for you. Permission
prompts are only ever answered by you.

| | Default | Opened by |
|---|---|---|
| Pushing | Blocked for every session by git config and a hook; Towercab pushes the branch itself in `open_pull_request` | `may_push: true` on an agent or script |
| Remote tools (`gh`, `curl`, `ssh`, …) | Denied | `network: true` on an agent |
| Secrets in the environment | Filtered out | named with `keep_env` |
| Files outside the workspace | Read-only, and your keys and sign-ins are hidden (a sandbox, Linux) | `sandbox: false` on an agent |
| Commands | Reading, git history, local git work and a project's own tests, checks and builds run without asking | `allowed_commands` in `settings.yaml`, or in one agent's file |
| Edits | Every agent edits in Claude's auto mode, with its safety check | `read_only: true` on an agent: never edits, runs commands without stopping |
| Acting for you | An agent quotes your recent words, or its action becomes a proposal you confirm | — |

The full rules are in [specs/safety.md](specs/safety.md).

## Headless, and from a Claude session

Everything the page does is a command: `tcb items`, `tcb show WI-3`, `tcb answer WI-3 "text"`,
`tcb approve WI-3`, `tcb interview WI-3 repo=shop`, `tcb screen WI-3` (what an agent's terminal
shows), `tcb wait --for your_move`. `tcb skill install` writes `tcb guide` as a Claude Code skill,
so a plain Claude session on the machine can drive Towercab when you ask it to.

## How Towercab compares

Warp's Factories also describe a factory as YAML in a repository, so the idea is not Towercab's
alone. If you are choosing, these are the things Towercab is built around:

- **It runs on your machine.** The server listens only on 127.0.0.1, agents work in local
  worktrees inside a sandbox, and nothing about your code or your factory goes to a Towercab
  service, because there is none.
- **Agents run through your own Claude Code**, on your own subscription or API key. Towercab is
  free and MIT-licensed, and shows the time and tokens each item used.
- **One page for one person running many agents.** Questions and approvals come to you as cards
  you answer in place, and your levels decide where you are asked at all.
- **The factory is checked like code.** `tcb validate` names each problem at its line, on your
  machine and on every pull request.

## Status

Early. It works day to day for its author on Linux; expect rough edges and breaking changes.
Towercab is free. Agents run through your own Claude Code, so their usage counts against your own
subscription or API key; Towercab shows the time and tokens each item used, not money.
Version 4 replaced the earlier pipeline (spec, plan and code pull requests with live deploy checks);
that code is on the [`v3`](https://github.com/MajidBabaeifar/towercab/tree/v3) branch.

## Docs

- [`specs/`](specs/README.md): what Towercab does, requirement by requirement. The specs are the
  source of truth; the code follows them.
- [`specs/ui.md`](specs/ui.md) the page, [`specs/workflow.md`](specs/workflow.md) the flow file,
  [`specs/engine.md`](specs/engine.md) how items move, [`specs/agents.md`](specs/agents.md) agents
  and the coordinator, [`specs/cli.md`](specs/cli.md) the command, [`specs/metrics.md`](specs/metrics.md)
  how a flow is doing.

## Development

```sh
npm run typecheck
npm test          # unit and integration tests
npm run test:e2e  # the delivery example driven to its end with mock agents
```

- `src/config/` reads and validates the flow file. `src/engine/` is the engine, the operator
  actions and the agents' tools. `src/metrics.ts` measures how flows do. `src/server/` is the local HTTP and WebSocket API. `src/cli/` is
  the `tcb` command. `ui/` is the page (Preact). `desktop/` is the window of `tcb app`.

Inspired by Anthropic's AI-Native SDLC Playbook. Towercab is not affiliated with or endorsed by
Anthropic. Licensed under the [MIT License](LICENSE).
