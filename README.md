<p align="center">
  <img src="ui/public/favicon.svg" width="96" height="96" alt="Towercab logo: a control tower under a beacon">
</p>

<h1 align="center">Towercab</h1>

Towercab runs a team of coding agents on your machine: they build, review and ship the work you
describe. Their questions and approvals come to you on one page, so you decide without reading terminals.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png">
  <img src="docs/assets/overview-light.png" alt="Towercab's Today page: three items need you, each as a card you can answer in place. A blocked item with a Try again button, a question from an agent with three options to pick from, and an approval. The rail on the left lists every item by who has to act.">
</picture>

## Your factory is code

The way work becomes shipped software is your factory: who builds, who reviews, which checks must pass
and where you decide. Towercab calls this **Software Factory as Code**: you write it down in two short YAML
files and a Markdown file per agent, keep them in your repository and change them like any other code.

This is a whole factory. The steps, in `workflow.yaml`:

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

Where work comes from, in `settings.yaml`:

```yaml
sources:
  new item:
    title: New item
```

The agent that builds, in `agents/builder.md`:

```markdown
---
model: sonnet
---

Build {{item.title}}. Follow the guidelines in CONTRIBUTING.md.

Why this came back to you, if it did: {{feedback}}
```

## How it works

1. **You describe the work.** One line is enough to start.
2. **Agents work through your steps.** Each item gets its own copy of the code. A failed review or a red
   check sends the work back with the reason.
3. **You answer on one page.** Questions and approvals are cards with buttons or a reply field.
4. **Towercab finishes the job.** It opens the pull request, waits for the checks and merges, after your
   approval where you asked for one.

## Quickstart

The example runs with mock agents, so you need no model and no account.

1. Install Towercab. `tcb --help` then lists its commands.

   ```sh
   git clone https://github.com/MajidBabaeifar/towercab && cd towercab
   npm ci && npm run build && npm link
   ```

2. Copy the example factory and check it. It answers `ok: plain example (3 steps, 1 flow)`.

   ```sh
   cp -r examples/plain ~/my-factory
   tcb --home ~/my-factory validate
   ```

3. Open the page, click **New item**, describe a change and what done means. Mock agents build
   and review it, and a card asks for your approval.

   ```sh
   tcb --home ~/my-factory app
   ```

For real agents, set `runs_on: claude` and remove `sandbox: false` in each file in `agents/`.

## Requirements

- Linux, Node.js 24 or newer, and git. macOS should work but is untested.
- For real agents: [Claude Code](https://claude.com/claude-code), signed in, and
  [bubblewrap](https://github.com/containers/bubblewrap) for their sandbox.
- For GitHub steps: the GitHub CLI, signed in.

## Safety

Towercab listens only on your own machine. By default an agent works in its own copy of the code, in a
sandbox. It cannot push, cannot run remote tools such as `gh`, `curl` or `ssh`, and does not see your
secrets. It can still reach the network in other ways, starting with its model. You open each limit per
agent, and only you answer permission prompts.

Agents get their file, the item and the repository's `CLAUDE.md` or `AGENTS.md`, not your own Claude Code setup.
`personal_setup: true` in that file or `settings.yaml` [adds it](docs/flow-file.md#what-an-agent-gets).

### Work in Claude's cloud

For a project you don't know, `where: cloud` on an agent, a flow or one item (`tcb create --where cloud`) keeps
its code off your computer. Towercab sends the instructions, the item, your replies and failed logs, without
anything that looks like a key. Sign-ins, variables and files stay here. It takes one GitHub
repository and agents that work alone. [How it works](docs/flow-file.md#work-in-claudes-cloud).

## Status

Early: it works daily for its author on Linux; expect rough edges and breaking changes. Towercab is
free. Agents run through your Claude Code, so their usage counts against your subscription or API key.

## Docs

- [Installing and troubleshooting](docs/install.md)
- [The flow file and its terms](docs/flow-file.md)
- [The page](docs/page.md), also from a shell
- [Observability](docs/observability.md), and your own [Grafana](docs/grafana/README.md)
- [Writing a plugin](docs/plugins.md) for your tracker
- [Checking a flow on pull requests](docs/check-on-pull-requests.md)
- [Safety](docs/safety.md)
- [How Towercab compares](docs/compare.md)
- [Specs](specs/README.md) and [contributing](CONTRIBUTING.md)

Website: [towercab.com](https://towercab.com). Inspired by Anthropic's AI-Native SDLC Playbook, not
affiliated with or endorsed by Anthropic. [MIT License](LICENSE).
