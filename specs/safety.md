# Safety

Status: Live
Prefix: SAF

## Purpose

tcb runs on one machine for one person. By default its agents cannot push, reach the network or see
secrets; the flow file opens each of these per actor or for all of them (SAF-5, SAF-6).

## Requirements

### SAF-1 · Local only

The server listens on 127.0.0.1 and only answers requests with its token from a local origin.

- Token in `run/server.token` (0600), made on the first start and kept across restarts, so an
  open window or page keeps working after the server restarts; delete the file for a new one.
  `Host` must be `127.0.0.1:<port>` or `localhost:<port>`; a present `Origin` must match. HTTP and
  WebSocket alike.
- Verified by: `server: wrong token is 401`, `server: foreign host or origin is 403`,
  `server: a restart keeps the token`

### SAF-2 · No pushing by default

No session can push unless its actor has `push: true` (SAF-5).

- Every session tcb starts gets git config through its environment (`GIT_CONFIG_COUNT`, so the
  user's repo config is untouched): `core.hooksPath` pointing at a `pre-push` hook that exits 1,
  `url.no-push-blocked://.pushInsteadOf` for every remote form, and `push.default=nothing`.
- Agents are also denied `git push`, `git fetch`, `git pull` and `git clone` by the Claude Code deny
  list and by tcb's PreToolUse hook (`tcb hook pretool`).
- Verified by: `workspace: push is blocked`

### SAF-3 · No remote tools, no secrets

By default agents cannot run remote tools and do not see secret environment variables (SAF-6 can
open both).

- Denied commands for agents: glab, gh, curl, wget, ssh, scp, rsync, nc, ncat, telnet, ftp, sftp,
  plus `security.agent_disallowed_commands`: in Claude Code's deny list and checked again by the
  PreToolUse hook against every word of a Bash command. Env vars matching `env_deny`
  (default `*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*_KEY`, `AWS_*`) are removed.
- When tcb runs inside a Claude Code session (`CLAUDECODE` set), agents get none of that session's
  `CLAUDE*` variables (ids, sockets, child markers), except `CLAUDE_CONFIG_DIR` and `CLAUDE_CODE_USE_*`.
- `security.unsafe_agent_args: refuse` rejects agent args like `--dangerously-skip-permissions`.
- Verified by: `security: env deny filters secrets`, `security: unsafe agent args are refused`,
  `security: agents do not inherit a parent Claude Code session`

### SAF-4 · Pre-trusted workspaces

Claude Code does not ask whether to trust a folder tcb created for an item.

- Before tcb launches a `claude` session it sets `projects["<cwd>"].hasTrustDialogAccepted = true`
  in Claude Code's config (`$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`), keeping every
  other key. Only for folders tcb owns: item workspaces under `<home>/run/ws/`, the repository caches
  under `<home>/run/repos/` (a worktree's main repository, which Claude Code may check too) and the tcb home. The file is rewritten atomically; an unreadable file is left alone.
- Other running Claude sessions rewrite that file from their own copy and can drop the entry, so tcb
  writes it again every 250 ms for the first 20 seconds of a session, while Claude Code starts and
  reads it. Many agents starting at once all start trusted.
- `security.pretrust_workspaces: false` switches this off; then Claude Code's prompt is detected
  instead (UI-9).
- Verified by: `security: claude sessions start in pre-trusted workspaces`

### SAF-5 · Actors that may push

An actor the workflow file marks with `push: true` can push its branch and use GitHub, so a flow
can open the pull request, follow CI and merge on its own.

- Its sessions get no no-push git config (SAF-2), and `git push`, `git fetch`, `git pull` and `gh`
  are left out of its Claude Code deny list and allowed by the PreToolUse hook. The other remote
  tools (curl, ssh, ...) stay denied. The session row carries `flags.push: true`.
- `keep_env` names are passed through even when `env_deny` matches them, so `GH_TOKEN` can reach
  `gh`. Other actors still see no secrets.
- Verified by: `security: a push actor can push and use gh`, `security: other actors still cannot push`

### SAF-6 · What each agent may reach

The flow file decides, per actor, whether it may push, use the network and see secrets, and can
open all three for every actor at once.

- `security.agent_access: {push, network, secrets}` (each false by default) applies to every agent
  and script actor; an actor's own `push`, `network` or `secrets` key wins over it.
- `network: true`: none of the remote tools (SAF-3) nor WebFetch are denied, and `git fetch`,
  `git pull` and `git clone` are allowed. Pushing still needs `push`.
- `secrets: true`: `env_deny` is not applied, so the actor sees every variable tcb was started with.
- Session rows carry `flags.push` and `flags.network`; the PreToolUse hook checks them.
- Verified by: `security: a network actor can use remote tools`,
  `security: agent_access opens every actor`, `security: a secrets actor sees secret variables`
