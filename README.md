<p align="center">
  <img src="ui/public/favicon.svg" width="96" height="96" alt="Towercab logo: a control tower under a beacon">
</p>

<h1 align="center">Towercab</h1>

<p align="center">
  <strong>Run a team of coding agents from one page.</strong><br>
  You describe the work. Agents build, review and ship it through the flow you wrote, and come to
  you only for the decisions that are yours.
</p>

<p align="center">
  <a href="#how-it-works">How it works</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#safety">Safety</a> ·
  <a href="#docs">Docs</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png">
  <img src="docs/assets/overview-light.png" alt="Towercab's Today page: three things need you, each as a card you can answer in place. A question from an agent with three options to pick from, a blocked item with a Try again button, and an approval. The rail on the left lists every item by who has to act.">
</picture>

## What it is

Towercab runs AI coding agents on your own machine and keeps you in charge of them. You write a
*flow* in one YAML file: the stages a piece of work goes through, which agents, scripts and people
do each step, and where it waits for you. Towercab runs every item through it, each in its own git
worktree, and brings you one page that answers three questions: what needs me, what is moving, and
what happened while I was away.

It is built for one person running many agents. You do not read terminals to stay in control. An
agent's question arrives as a card with its options; an approval shows what was done, what the
reviewer said and the changes; you answer where you are asked. The terminals are still there, one
click away, and you can type into any of them.

The command is `tcb`. The website is [towercab.com](https://towercab.com).

## How it works

```mermaid
flowchart LR
  I["An item<br/>one line, or a ticket"] --> Q["Details<br/>a short form, only if needed"]
  Q --> B["Build<br/>an agent in its own worktree"]
  B --> R["Review<br/>another agent, read-only"]
  R -- "fail" --> B
  R -- "pass" --> G{"Your approval<br/>by autonomy level"}
  G -- "rework" --> B
  G -- "approve" --> M(["Pull request, checks, merge"])
```

1. **You describe the work.** One line is enough: type it in the app, run `tcb create`, or let a
   plugin bring in tickets from your tracker. If the flow needs something the item lacks, such as
   which repository or what done means, you fill in a short form before work starts.
2. **Agents work through your flow.** Each step is an agent, a script or a person. The example flow
   builds, has a second agent review, opens a pull request and follows its checks. An agent that
   needs you asks once, with the options and a recommendation, and keeps working on the rest.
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
        <img src="docs/assets/item-light.png" alt="An item waiting for approval: its stages with Build, Review and Checks done, and a card asking to approve the merge that shows what was done, the review's verdict, the pull request and Approve and Rework buttons.">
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

The words Towercab uses:

| Term | Meaning |
|---|---|
| Item | One piece of work (`WI-<n>`): active, blocked, done, dropped or cancelled. |
| Flow | Your `workflow.yaml`: sources, actors, routes, stages, autonomy levels. |
| Stage | Runs its steps in order, then its gate, then follows an edge chosen by the outcome. |
| Step | An agent, a script, a person, several in parallel, or a wait that polls. |
| Gate | What must hold after the steps: a check, a verdict, your approval. |
| Autonomy level | Defined in the flow: a description and which approvals it passes on its own. |
| Coordinator | An agent that knows one item. It runs only when you start it, to talk an item through or act on your word. |

## Safety

Towercab runs on your machine and listens only on 127.0.0.1. By default an agent cannot push, use
the network or see your secrets: it works in its own worktree and its result reaches you as a
change to approve. Your flow file opens each of these per agent, and your autonomy levels decide
which approvals wait for you. Permission prompts are only ever answered by you.

| | Default | Opened by |
|---|---|---|
| Pushing | Blocked for every session by git config and a hook | `push: true` on an actor |
| Network and remote tools (`gh`, `curl`, `ssh`, …) | Denied | `network: true` on an actor |
| Secrets in the environment | Filtered out | `secrets: true`, or named with `keep_env` |
| Files outside the workspace | Readable and writable, as far as the agent's permissions allow | Closed by `security.sandbox` (Linux): only the workspace is writable, and your keys and sign-ins are hidden |
| Commands | Read-only ones run; the rest follow the item's command mode | `commands` and `security.agent_allowed_commands` in the flow |
| Edits | Per actor: read-only, edits, or runs on its own with Claude's safety check | `permissions` on an actor |
| Acting for you | An agent quotes your recent words, or its action becomes a proposal you confirm | — |

The full rules are in [specs/safety.md](specs/safety.md).

## Status

Early. It works day to day for its author on Linux; expect rough edges and breaking changes.
Towercab is free. Agents run through your own Claude Code, so their usage counts against your own
subscription or API key; Towercab shows the time and tokens each item used, not money.
Version 4 replaced the earlier pipeline (spec, plan and code pull requests with live deploy checks);
that code is on the [`v3`](https://github.com/MajidBabaeifar/towercab/tree/v3) branch.

## Requirements

- Linux (macOS should work but is untested), Node.js 24 or newer, git.
- [Claude Code](https://claude.com/claude-code) signed in (`claude`), for real agents. The demo
  needs none: it runs with mock agents.
- The GitHub CLI signed in (`gh auth login`), when your flow works on GitHub repositories.

## Quickstart

```sh
git clone https://github.com/MajidBabaeifar/towercab && cd towercab
npm ci && npm run build
npm link
```

`npm link` puts the `tcb` command on your PATH. Then see the demo flow run with mock agents, which
call no model:

```sh
node examples/delivery/tools/make-demo-repo.mjs
tcb --home examples/delivery app --adapter-override '*=mock' --time-scale 20
tcb --home examples/delivery load tracker
```

`app` opens the page in its own window; use `start` instead to run without one, and it prints the
address to open in a browser. `tcb doctor` says whether the machine is ready and what to do about
anything missing.

For your own work, put a `workflow.yaml` in a folder of its own (start from
[`examples/delivery/workflow.yaml`](examples/delivery/workflow.yaml)), point `tcb --home` or
`TCB_HOME` at it, and run `tcb validate`.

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

## Headless, and from a Claude session

Everything the page does is a command: `tcb items`, `tcb show WI-3`, `tcb answer WI-3 "text"`,
`tcb approve WI-3`, `tcb interview WI-3 repo=shop`, `tcb screen WI-3` (what an agent's terminal
shows), `tcb wait --for your_move`. `tcb skill install` writes `tcb guide` as a Claude Code skill,
so a plain Claude session on the machine can drive Towercab when you ask it to.

## Towercab and your flow

Towercab is the engine. You bring the work: your flow file, the prompts and scripts your steps run,
and plugins that bring in tickets from your tracker. Towercab ships no tracker and no house flow;
[`examples/delivery/`](examples/delivery) is a demo to learn from, and your own flow belongs in
your own repository. [`specs/README.md`](specs/README.md) says how to tell which side a change
belongs to.

## Docs

- [`specs/`](specs/README.md): what Towercab does, requirement by requirement. The specs are the
  source of truth; the code follows them.
- [`specs/ui.md`](specs/ui.md) the page, [`specs/workflow.md`](specs/workflow.md) the flow file,
  [`specs/engine.md`](specs/engine.md) how items move, [`specs/agents.md`](specs/agents.md) agents
  and the coordinator, [`specs/cli.md`](specs/cli.md) the command.

## Development

```sh
npm run typecheck
npm test          # unit and integration tests
npm run test:e2e  # the delivery example driven to its end with mock agents
```

- `src/config/` reads and validates the flow file. `src/engine/` is the engine, the operator
  actions and the agents' tools. `src/server/` is the local HTTP and WebSocket API. `src/cli/` is
  the `tcb` command. `ui/` is the page (Preact). `desktop/` is the window of `tcb app`.

Inspired by Anthropic's AI-Native SDLC Playbook. Towercab is not affiliated with or endorsed by
Anthropic. Licensed under the [MIT License](LICENSE).
