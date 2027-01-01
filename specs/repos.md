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

### REPO-7 · Naming several repositories

An item can name several repositories, the main one first, when one change touches all of them.

- Wherever an item's `repo` is given (a plugin's ticket, New item, `tcb create --repo`, the interview,
  `set_repo`), it can be a list of names, or text with commas or lines between them. Each is a name
  as in REPO-1 and WF-27. A folder whose own name has a comma is still one repository.
- `item.repo` and `item.base_branch` are the main one's. `item.repos` holds all of them in order
  (`named`, `repo`, `base_branch`, `name`, `workspace`, `stage_base`, `ready`), and is empty for an
  item with one repository, which works exactly as without this row. Two names for the same
  repository are one.
- The base branch an item or source gives is the main one's; the others use `repos.<name>.base_branch`,
  the flow's default, or in version 3 the main branch GitHub reports.
- When one of the names matches no repository, the form asks for all of them again and says which
  were named and which one matched nothing.
- Verified by: `repos: a task names several repositories, the main one first`,
  `repos: two names for one repository are one repository`, `ops: set_repo gives a task several repositories`

### REPO-8 · One workspace, a checkout of each

The workspace of an item with several repositories holds a checkout of each, side by side, on the
same branch.

- The workspace `<run>/ws/<item>` is a plain folder with one worktree per repository in it, named
  after the repository (`shop`), or `<owner>-<name>` when two share a name. Every repository is
  cloned or fetched before the first checkout is made. If one cannot be had, the item blocks naming it.
- Each repository's `setup` (REPO-6) runs in its own checkout. One that fails blocks the item, naming the
  repository; resuming runs it again, without repeating those that passed.
- Agents start in the workspace. Their instructions list the folders with their base branches and say to
  commit in every repository they change and leave the others alone. In a sandbox they can write in
  every checkout and commit to each repository (SAF-7).
- Scripts and agents get `TCB_REPOS`, a JSON list of `{name, repo, base_branch, workspace}`; `TCB_REPO`
  is the main one. `GIT_CEILING_DIRECTORIES` keeps git, run in the workspace itself, from finding a
  repository around it. Instructions in Markdown can use `{{item.repos}}`.
- When the item ends, each cached repository's checkout is removed as in REPO-4, and the workspace
  with the last of them.
- Verified by: `repos: one workspace holds a checkout of each repository on the same branch`,
  `repos: each repository runs its own setup, and one that failed runs again`,
  `sandbox: an agent of a task with several repositories can commit in each of them`

### REPO-9 · One pull request per repository changed

Each repository the item changed gets its own pull request, and the pull requests link to each other.

- Changed means its checkout has commits its base branch does not. An unchanged repository gets no
  branch on GitHub and no pull request. Files changed without a commit in a repository that would get
  no pull request are a "no" before anything is pushed, so no work is left out unseen.
- The title and body are the agent's (AGT-13). It can write `pull_requests: {<folder>: {title, body}}`
  in its report to give a repository its own.
- With more than one pull request, each body ends with the list of all of them in merge order.
- When no repository changed, or a changed one is not on GitHub, the step is a technical problem that
  says so. So is a repository whose changes were undone while its pull request is still open.
- Verified by: `v3: each changed repository gets its own pull request, linked to the others, merged in order`,
  `v3: an unchanged repository gets no pull request, and files without a commit go back first`

### REPO-10 · Merged together, in order

Nothing merges until every pull request of the item can; then they merge in the order the item lists.

- Before the first merge, Towercab looks at every pull request: its checks passed on the pushed commit
  (or the person skipped them, ENG-30), it is open, has no conflict, and GitHub does not hold it back
  (`mergeStateStatus` BLOCKED, DRAFT or BEHIND). Otherwise none is merged.
- GitHub cannot merge several repositories at once, so a later merge can still fail after an earlier
  one went through; ENG-25 says what happens then.
- The approval before the merge names the repositories in the order they merge.
- Verified by: `v3: nothing merges until every pull request is green and GitHub would take it`,
  `v3: each changed repository gets its own pull request, linked to the others, merged in order`

### REPO-11 · Working on a project that isn't yours

When you may not push to a repository, Towercab works in a fork under your GitHub account. It makes one, or
updates the one you have.

- It works the same with agents here and in the cloud.
- Before the workspace is made, Towercab asks GitHub whether the sign-in may push (`viewerPermission`: WRITE,
  MAINTAIN or ADMIN). If so, nothing changes. If GitHub does not say, the item blocks; Towercab never guesses.
- It looks for a fork of that repository under the person's account, whatever its name. Without one it makes
  one (`gh repo fork --clone=false`) and waits up to 5 minutes until it can be fetched. A project that allows
  no forks or is archived blocks the item with the reason.
- The item starts from the newest base of the original project. The fork's base branch is brought up to date
  only when that loses nothing: commits of your own on it are never overwritten, and the item does not need it.
- The item's branch is pushed to the fork, only after your approval (ENG-57), and nothing is ever pushed to the
  original. Cloud sessions work on branches of their own in the fork and find a moved base there too (AGT-17), so
  they need only the fork.
- The cache holds one repository for both: `origin` is the original project and `fork` the fork. `item.repo`
  stays the original, and the item says which fork it uses.
- An item with several repositories can have forks for some of them; each follows its own rules.
- A fork stays when the item ends. The branches Towercab made for the item are deleted once the item has
  ended and its pull request is merged or closed.
- Verified by: `forks: a repository the sign-in may push to is worked on as before`,
  `forks: a project without push rights gets a fork, and nothing reaches the original`,
  `forks: a fork with another name is found, and none is made`,
  `forks: an old fork gets the newest base, and one with commits of its own keeps them`,
  `forks: no word about rights, no forks allowed or an archived project blocks the item with the reason`,
  `forks: several repositories follow their own rules`,
  `forks: the item's branch in the fork goes once the pull request is merged`

## Out of scope

- Adding a repository while the agent works: it asks the owner first, and the item is started again
  with the full list. Undoing merges that went through when a later one fails.

- GitLab and other hosts: the next host kinds behind REPO-2.
- Removing repositories from the cache; shallow or partial clones.

## Decisions

- One bare clone per repository plus a worktree per item, not a clone per item: one download, shared
  objects, and fetches that only bring what is new.
- The `gh` sign-in instead of tokens in the flow file, so a flow can be shared without secrets.
- The cache lives under the tcb home, like the rest of its state.
