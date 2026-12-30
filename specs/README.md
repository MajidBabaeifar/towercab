# Specs

These files say what Towercab does (its command is `tcb`, and the specs call the program tcb). They are the source of truth: the code follows them, and a behaviour
change starts here, in the same commit as the code.

This is Towercab from version 4 on; the pipeline of version 3 is on the `v3` branch.

## tcb and your flow

tcb is Software Factory as Code: a user's factory is a flow file in their own repository, and tcb
runs it. No flow fits every team, so tcb ships no house flow; each user brings their own factory:
the flow file, prompts, scripts and ticket-source plugins. tcb's own maintainers are users too, and
their factory lives in its own repository, not here.

So every change starts with one question: does everyone need this, or only one flow? Only the first
belongs in tcb (engine, flow-file keys, safety, the source plugin interface, repositories, the
interview, the app and the CLI). The second is a setting, prompt, script or plugin in that user's
flow. A ticket tracker, for example, is a plugin in the user's flow; tcb ships none.

## How a requirement is written

Each requirement is a `### <ID> · <name>` heading, one plain sentence a person can follow, then the
technical detail and how it is verified. IDs are never reused; a dropped row says `Removed: <why>`.
`Verified by` names test titles in `tests/` (exact `test(...)` names), a command, or `manual`.

Status line: `Draft` = agreed, not built. `Live: <IDs>` lists the built rows.

## Areas

| Spec | Prefix | Covers |
|---|---|---|
| [workflow.md](workflow.md) | WF | The workflow YAML: keys, sources, actors, routes, stages, steps, gates, edges, expressions, validation |
| [engine.md](engine.md) | ENG | Items, stage runs, failures, workspaces, admission, timers, versions, restart, sections, operator actions |
| [agents.md](agents.md) | AGT | Sessions and adapters, the coordinator, MCP tools, the owner's-word rule |
| [ui.md](ui.md) | UI | The page (desktop app or browser): sidebar, header, terminal, shortcuts, deep links |
| [cli.md](cli.md) | CLI | The `tcb` command |
| [repos.md](repos.md) | REPO | Naming repositories, git hosts, the clone cache, worktree cleanup |
| [safety.md](safety.md) | SAF | Local-only server, token, the key for the figures, what each agent may reach (push, network, secrets), env filtering |
| [metrics.md](metrics.md) | MET | Where a flow is stuck and why, from what tcb records, GitHub and the flow's plugins, what Towercab itself uses, and the figures for the person's own Grafana |
| [docs.md](docs.md) | DOC | The README, the documentation in `docs/` and their pictures |
| [delivery.md](delivery.md) | DEL | The delivery example in `examples/delivery` |
