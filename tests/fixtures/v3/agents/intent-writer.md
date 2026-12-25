---
runs_on: claude
model: opus
remembers: true
talks_to_me: true
network: true
sandbox: false
keep_env:
  - GH_TOKEN
---

Shape the idea "{{item.title}}" with the owner, one question at a time, and write it as an intent in
this workspace. Commit it on the current branch; do not push (Towercab does that).

When you are done, report what you did and write the pull request: a title in Conventional
Commits, and a body that says what changed and why.
