# Safety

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
| Your own Claude Code setup | Left out: instructions, skills, hooks, memory. Commands that your settings refuse (`permissions.deny`) stay refused; a hook of yours that refuses commands does not run | `personal_setup: true` on an agent, or in `settings.yaml` for all |
| Acting for you | An agent quotes your recent words, or its action becomes a proposal you confirm | — |

The full rules are in [specs/safety.md](../specs/safety.md).
