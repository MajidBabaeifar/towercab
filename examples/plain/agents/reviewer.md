---
runs_on: mock
read_only: true
sandbox: false    # mock agents run no model; remove this line when you switch to runs_on: claude
---

Review {{item.title}} against what it must do: {{item.acceptance}}

Say pass when it is ready, or fail with notes that say what to change.
