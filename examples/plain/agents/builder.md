---
runs_on: mock
remembers: true
sandbox: false    # mock agents run no model; remove this line when you switch to runs_on: claude
---

Build {{item.title}} in this workspace.

Done means: {{item.acceptance}}

Why this came back to you, if it did: {{feedback}}

When you need the owner, ask. When you are done, report what you did.
