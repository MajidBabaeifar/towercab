# Repositories

Status: Live
Prefix: REPO

## Purpose

tcb gets the repositories its items work on by itself. It clones each one once into its own cache,
fetches before every item, and gives each item its own worktree, so many agents can work on one
repository at once and the person's own checkouts are never touched.

## Requirements

### REPO-1 · Naming a repository

An item names its repository by a short name from the flow, by host and full name, or by a folder.

- An item's `repo` is resolved in this order: a key of `repos` (WF-17); `<host>:<owner>/<name>`
  with a known host (REPO-2); otherwise a folder, relative to the home or absolute, as before.
- `repos.<name>.base_branch` is used when neither the item nor its source gives one.
- A repository that cannot be resolved or reached blocks the item with the reason. A name that is
  not in `repos`, not `<host>:<owner>/<name>` and not a git repository folder says so: "could not get
  repository shop: 'shop' is not one of the flow's repos, and <home>/shop
  is not a git repository". The item is still created in full, with its coordinator, so the person
  sees it blocked rather than stuck on "starting".
- Verified by: `repos: a name, a remote and a folder resolve`,
  `repos: an unknown repo blocks the item with the reason`

### REPO-2 · Git hosts

tcb reaches a git host through a host kind; GitHub is the one built so far.

- `hosts.<id>: {kind: github, url}`. A host `github` with url `https://github.com` exists without
  being declared. Other kinds, such as gitlab, are refused when the file loads (E111).
- tcb uses the person's existing `gh` sign-in and keeps no tokens: for an https url, git runs with
  `credential.helper=!gh auth git-credential`, which is also written into the cache repository's
  config, so actors that may push (SAF-5) push with the same sign-in.
- Verified by: `repos: a github host uses the gh sign-in for https`

### REPO-3 · The cache

Each remote repository is cloned once into tcb's cache and fetched before every item starts.

- Cache: `<home>/run/repos/<host>/<owner>/<name>.git`, a bare clone whose fetch refspec is
  `+refs/heads/*:refs/remotes/origin/*`. The first item clones it; every item fetches it
  (`--prune`) when its workspace is made. Fetches of one repository run one at a time, in the
  background, so the server stays responsive. A failed clone or fetch blocks the item with git's
  message.
- A task cancelled while it waits for another task's download of the same repository stops waiting
  at once; its own fetch is skipped when its turn comes.
- A fetch that was stopped (cancel, restart, crash) can leave git's lock files in the cache, and
  every later fetch would fail on them. Before each fetch, in the repository's queue (so no git
  process of Towercab's is using the cache), Towercab removes the locks a fetch takes
  (`refs/remotes/**/*.lock`, `packed-refs.lock`, `shallow.lock`, `config.lock`) that are older than
  the end of its last git process in that cache, or than its own start. A newer lock may belong to
  someone else's git and is left alone.
- The item's worktree branches from `origin/<base_branch>`; its branch lives in the cache. Diffs use
  `origin/<base_branch>` as their base.
- Verified by: `repos: the first item clones and later items fetch`,
  `repos: the worktree starts from the fetched base`,
  `repos: cancelling a task that waits behind another download of the same repository answers at once`,
  `repos: a lock file left by a stopped fetch is removed, one that may be in use is kept`

### REPO-4 · Cleaning up

When an item ends, its worktree is removed; the cache and the item's branch stay.

- On done, dropped or cancelled, the worktree of an item whose repository is in the cache is
  removed. Its diff still shows, read from its branch in the cache. A local-folder workspace is
  still removed only by `purge`.
- Verified by: `repos: a finished item's worktree is removed and its diff still shows`

### REPO-6 · Setting up a workspace

A repository can name a command that gets each new workspace ready, such as installing its
dependencies, so agents without network still find what they need.

- `repos.<name>.setup: [cmd, args…]` runs once in each new workspace of that repository, after the
  worktree is made and before the first stage. It runs as a script (with network, like tcb's own git
  fetches) for at most 20 minutes, and the item's history notes `setup`.
- If it fails, the item blocks with the command, its exit code and its last lines.
- Verified by: `repos: setup runs in each new workspace`, `repos: a failing setup blocks the item`

## Out of scope

- GitLab and other hosts: the next host kinds behind REPO-2.
- Removing repositories from the cache; shallow or partial clones.

## Decisions

- One bare clone per repository plus a worktree per item, not a clone per item: one download, shared
  objects, and fetches that only bring what is new.
- The `gh` sign-in instead of tokens in the flow file, so a flow can be shared without secrets.
- The cache lives under the tcb home, like the rest of its state.
