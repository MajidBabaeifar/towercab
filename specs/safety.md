# Safety

Status: Live
Prefix: SAF

## Purpose

tcb runs on one machine for one person. By default its agents cannot push, reach the network or see
secrets; the flow file opens each of these per actor or for all of them (SAF-5, SAF-6). A flow can
also run its agents in a sandbox, where the operating system keeps them inside their workspace
(SAF-7).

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
- What the person's own Claude Code settings refuse is refused for agents too, although they start without the rest of
  that setup (AGT-20).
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

### SAF-7 · A sandbox for agents

A flow can run its agents in a sandbox: the agent can change only its own workspace, and it cannot
read the keys and sign-ins on the machine. The operating system enforces this for everything the
agent starts, so it does not depend on the agent or its CLI following a rule.

- `security.sandbox: {agents, write, hide}`. `agents: true` puts every agent actor in the sandbox
  (default false); an agent actor's own `sandbox: true | false` wins over it. The coordinator and
  its helpers follow the coordinator's actor. Script actors are the flow owner's own code and are
  never sandboxed.
- A sandboxed session's command runs under bubblewrap (`bwrap`, Linux) in its own process and IPC
  namespaces, with these rules, in this order:
  - The whole filesystem is read-only. `/tmp` and `/var/tmp` are empty and private to the session.
  - Empty inside: the places secrets live under the home folder (`.ssh`, `.gnupg`, `.aws`, `.azure`,
    `.kube`, `.docker`, `.config/gcloud`, `.config/gh`, `.config/sops`, `.config/op`, git and
    package-registry credential files, `.netrc`, password stores, keyrings and browser profiles),
    every `hide` entry, the per-user runtime folder (`/run/user/<uid>`: the desktop bus and key
    agents) and the Docker and Podman sockets. The variables that reach the desktop session
    (`DBUS_SESSION_BUS_ADDRESS`, `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY`, the key-agent ones)
    are unset.
  - Writable: the session's working folder (the item's workspace), the git folder of that checkout
    and of its repository (so the agent can commit; of every checkout in it when the item has several
    repositories, REPO-8), a cache folder (`<home>/run/sandbox-cache`,
    given to npm as `npm_config_cache`), every `write` entry and, for the `claude` adapter, Claude
    Code's own folder (`$CLAUDE_CONFIG_DIR`, else `~/.claude`).
  - Read-only again, because they would run or steer something outside the sandbox later: the git
    folder's `hooks` and `config`; in Claude Code's folder `settings.json`, `settings.local.json`,
    `CLAUDE.md`, `keybindings.json`, `commands`, `agents`, `skills`, `hooks`, `plugins` and
    `output-styles`; and Claude Code's `.claude.json`.
- `write` and `hide` entries are paths: `~/x` under the home folder, absolute, or relative to the
  flow's home. A path that does not exist is left out. A `hide` entry wins over a `write` entry
  around it.
- An actor with `push: true` (SAF-5) keeps what git and gh sign in with: `.ssh`, `.config/gh`, the
  git credential files, `.netrc` and the ssh agent's socket. An actor with `secrets: true` (SAF-6)
  keeps every secret place. `hide` entries stay hidden for both.
- Network and remote tools are not changed by the sandbox: SAF-3 and SAF-6 still decide them.
- A sandboxed agent starts inside the sandbox or not at all. Before the first one starts, tcb runs
  a small test under the real rules (a planted key is unreadable, a file outside and a git hook
  cannot be written, the workspace can). When bubblewrap is missing, the test fails or cannot run
  (the home folder is read-only, as it is for tcb inside its own sandbox), or the machine
  is not Linux, the step fails with a sentence that says why and what to do (install bubblewrap,
  allow it to create user namespaces, or set `sandbox: false`), and no session runs. A pass is
  kept while tcb runs; a failure is tried again after a minute. `$TCB_BWRAP` names the `bwrap` to
  use instead of the one on PATH.
- The session row carries `flags.sandbox`; the Agents view marks the agent as sandboxed (UI-5), and
  the agent is told it runs in a sandbox, so it does not waste turns on writes that cannot work.
- `tcb doctor` runs the same test when the flow sandboxes any agent (CLI-8).
- Verified by: `sandbox: the flow file turns it on for every agent or for one`,
  `sandbox: secrets are hidden, and git hooks and Claude settings stay read-only`,
  `sandbox: inside it a secret cannot be read and nothing outside the workspace can be written`,
  `sandbox: a sandboxed agent works with tcb as before`,
  `sandbox: an agent that must be sandboxed does not start without one`,
  `sandbox: a home folder that cannot be written fails the test with a sentence`,
  `sandbox: doctor checks it only for a flow that uses it`

### SAF-8 · What version 3 agents may do without asking

In a version 3 flow every agent runs in the sandbox unless its file says `sandbox: false`, and it
may run a fixed set of harmless commands and local git work without asking.

- Always allowed: the harmless commands (ENG-20) plus `npx vitest`, `npx biome`, `gofmt`, `mkdir`
  and local git work: `git checkout -b`, `git switch`, `git restore`, `git stash`, `git rebase`,
  `git merge`, `git cherry-pick`. `allowed_commands` in `settings.yaml` adds to it for every agent,
  and an agent's own `allowed_commands` for that agent only.
- Pushing stays refused (SAF-2) unless the agent has `may_push: true` (SAF-5), and the remote tools
  stay denied unless it has `network: true` (SAF-3, SAF-6). An agent can still use the network for
  anything else, its model first; only these tools are refused (SAF-7, Out of scope).
- The sandbox (SAF-7) is on for every version 3 agent unless `sandbox: false`.
- Verified by: `v3: always allowed commands and allowed_commands`, `v3: an agent sandbox is on unless sandbox: false`

### SAF-9 · The figures are read with a key of their own

The address with the figures (MET-81) answers on this computer only, refuses web pages of other
addresses, and asks for a key that can read the figures and do nothing else.

- `Host` and `Origin` are checked as in SAF-1. The key is a Bearer token in the `Authorization` header;
  in the address it is refused, because addresses end up in logs. The page's token does not open the
  figures, and this key opens nothing but them.
- The key is `run/metrics.key` (0600), beside `run/server.token`: outside the flow file, in the folder
  a flow keeps out of git. It is made when the flow switches the figures on (WF-37) and kept
  across restarts. Permissions that were opened are closed again at the next reading. Delete the file
  for a new key: the old one stops working at once, and a new file is there within two seconds, because
  a collector that cannot read the file asks for nothing. The server looks for it while the figures are
  switched on. Towercab never prints or logs it.
- Verified by: `offered: only with its own key, which opens nothing else`,
  `offered: a deleted key comes back before anybody reads`,
  `offered: off until the flow switches it on`

### SAF-10 · Cloud work never runs the project's code here

When an agent works in the cloud, nothing of the project runs on your computer, also when something goes
wrong. Only you can move the work here.

- An item whose agents all run in the cloud gets a workspace without the project's files: a git folder with
  the branch and its history, nothing checked out. `repos.<name>.setup` (REPO-6) does not run. Comparing,
  combining with the base and the Changes view use git alone, with hooks and filters off.
- Claude Code is started and messaged from a launch folder of its own, `run/ws/WI-<n>.cloud`: a git folder on the
  session's branch, with nothing checked out, whose `origin` is the repository the session works in. In a
  checkout Claude Code would read the project's own `.claude` settings and could run its hooks here, and the
  workspace becomes a checkout once an agent works here. It goes when the item ends.
- The flow's scripts still run here, as the flow owner's code, in that folder, where they find no project
  files to run. A script that needs them fails with a sentence that says so.
- An item with some agents here and some in the cloud gets its checkout and setup only when the first step
  whose agent was set to run here starts.
- The coordinator and its helpers never cause a checkout or setup, also with `coordinator.start: always`, which
  starts one with every item (AGT-9). Until a step brings the checkout, they work in the git folder without
  the project's files and read the code through git.
- When an agent cannot work in the cloud (WF-46), or its session cannot start, is lost or stays silent, the item
  asks you (AGT-17, AGT-18). `Run on this computer` is one of the choices and says that the project's code will
  then run here. A retry, a time limit, an autonomy level or a remembered answer never chooses it.
- Towercab sends no sign-in, environment variable (`keep_env` included) or file from this computer, only the
  texts of AGT-19. The session gets the code from GitHub. Towercab never uses `/web-setup`, which gives
  Anthropic the `gh` sign-in.
- Verified by: `cloud safety: nothing of the project runs here through a whole item, whoever coordinates`,
  `cloud safety: nothing of the project runs here through any failure, and only I move the work here`,
  `cloud safety: a retry, a level or a passed time limit never brings the work here`,
  `cloud safety: with some agents here, the files come with the first of them`,
  `cloud safety: a script that needs the project's files says why it cannot have them`,
  `cloud safety: no sign-in, variable or key is in what is sent, and the history keeps what was`

## Out of scope

- Making sure that a cloud agent's report is true. Code in the project can act as the agent there, so it can
  fake a report or a verdict. Behind it stand the project's checks and your approval, which is always asked for
  somebody else's project (ENG-57). In your own, a level that merges without asking relies on the checks.
- Keeping a cloud session from pushing to other branches of the repository it works on. It is told to use only its
  own (AGT-17), but in the trial sessions could push to other branches too, so code in the project could push to an open
  pull request's branch. Towercab never takes such a commit and says that it is there.
- How Anthropic keeps the GitHub access it was given. Whether it holds a `gh` sign-in from an earlier
  `/web-setup` cannot be seen from here. By the documentation, disconnecting GitHub in Claude's settings and
  connecting it again in the browser removes one.
- A sandbox on macOS or Windows: bubblewrap is Linux only. There a sandboxed agent does not start
  (SAF-7).
- Cutting an agent off from the network inside the sandbox. An agent CLI needs the network to
  reach its model, so the sandbox shares the machine's network; which remote tools an agent may
  run stays with SAF-3 and SAF-6. Limiting it to named domains needs a proxy and is not built.
- Sandboxing script actors and gate checks. They are the flow owner's code and run with the
  owner's access; they can still run code an agent wrote in the workspace (a test, a build).

## Decisions

- 2026-12-31: how far a cloud session reaches, from the trial of AGT-17. A startup script in a session on one
  private repository could not read, clone, query or push to a second one of the same owner: Claude's side
  refused all four (one run), although Claude's GitHub app was installed for all repositories. Attaching
  another repository waits for a person's approval (one try). Two sessions opened draft pull requests nobody
  asked for; of 6 told not to, none did. Telling is no protection. The same limit should refuse a pull
  request from a fork's session to the original project, but that is concluded and not tested.
- The sandbox wraps the whole agent process, not only its shell commands. That covers every
  adapter and everything the agent starts (its tools, hooks and MCP servers), and it holds even
  when the agent's own permission rules are bypassed.
- The sandbox is off unless the flow turns it on. It needs Linux and bubblewrap, and a flow that
  worked before must keep working after an update.
- Claude Code's `.claude.json` is read-only inside. It lists the MCP servers and settings of the
  person's own sessions, so a writable copy would be a way out. Claude Code cannot save its own
  preferences from a sandboxed session; tcb writes the folder trust it needs from outside (SAF-4).
- The session keeps its terminal (no `--new-session`), because agents are terminal programs that
  the person can attach to. Pushing input into the terminal from inside (TIOCSTI) is switched off
  by default on current Linux kernels.
