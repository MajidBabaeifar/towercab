---
runs_on: claude
model: sonnet
read_only: true
caches:
  - cargo
  - go
  - zig
---

Review {{item.title}} in this workspace against what it must do: {{item.acceptance}}

Run the project's checks and read the change. Say pass when it is ready for a pull request, or fail
with notes that say what to change.
