# Checking a flow on pull requests

When your flow lives in a GitHub repository, add this file as `.github/workflows/towercab.yml` and
every pull request is checked with `tcb validate`. Each problem shows on its line in the pull
request, and a flow with errors fails the check.

```yaml
name: Towercab

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  validate:
    name: "Towercab: validate the flow"
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: MajidBabaeifar/towercab/validate@main
        # with:
        #   path: flow   # the folder with workflow.yaml, when it is not the repository's root
```

Use `@main` for the latest checks, or a release tag to stay on one version. The check only reads
your flow: it needs no secrets, sign-in or network, and never runs your scripts or plugins, so a
pull request from a stranger is safe to check. Keep the trigger `pull_request` (not
`pull_request_target`), as above.
