# How Towercab compares

Warp's Factories also describe a factory as YAML in a repository, so the idea is not Towercab's
alone. If you are choosing, these are the things Towercab is built around:

- **It runs on your machine.** The server listens only on 127.0.0.1, agents work in local
  worktrees inside a sandbox, and nothing about your code or your factory goes to a Towercab
  service, because there is none.
- **Agents run through your own Claude Code**, on your own subscription or API key. Towercab is
  free and MIT-licensed, and shows the time and tokens each item used.
- **One page for one person running many agents.** Questions and approvals come to you as cards
  you answer in place, and your levels decide where you are asked at all.
- **The factory is checked like code.** `tcb validate` names each problem at its line, on your
  machine and on every pull request.
