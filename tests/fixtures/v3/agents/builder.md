---
runs_on: claude
model: opus
remembers: true    # keeps its conversation when work comes back
caches:            # tools that need a writable folder inside the sandbox
  - cargo
  - go
  - zig            # this laptop's C compiler; Rust needs it too
---

Build {{item.title}} in this workspace. Commit your work on the current branch; do not push
(Towercab does that).

Done means: {{item.acceptance}}

Why this came back to you, if it did: {{feedback}}

- After failed checks, the failing jobs' logs are in `.tcb/ci-failure.txt` in this workspace. Read
  it first and fix what it shows.
- After a conflict, rebase onto `origin/<base>`, which is already fetched. Resolve the conflicts
  keeping what both sides meant, and run the checks.

When you need the owner, ask. When you are done, report what you did and write the pull request:
a title in Conventional Commits, and a body that says what changed and why.
