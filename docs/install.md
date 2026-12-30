# Installing

## What you need

- Linux (macOS should work but is untested), Node.js 24 or newer, git.
- [Claude Code](https://claude.com/claude-code) signed in (`claude`), for real agents. The demo
  needs none: it runs with mock agents.
- The GitHub CLI signed in (`gh auth login`), when your flow works on GitHub repositories.
- [bubblewrap](https://github.com/containers/bubblewrap) (`sudo apt install bubblewrap`): agents run
  in a sandbox unless their file says `sandbox: false`, and the sandbox needs it. It is Linux only,
  so on macOS every agent needs `sandbox: false`. `tcb doctor` checks it.

`tcb doctor` says whether the machine is ready and what to do about anything missing.

## Install and first run

The [quickstart](../README.md#quickstart) has the commands. `npm link` puts the `tcb` command on your PATH, and
your factory starts as a copy of [`examples/plain`](../examples/plain), a small flow whose agents are mocks that
call no model. `tcb app` opens the page in its own window; running it again brings the open window to the
front. Use `tcb start` instead to run without a window: it prints the address to open in a browser.
`TCB_HOME` can stand in for `--home`.

On Linux with systemd the server runs in a group of its own, so it keeps running when the terminal or app you
started it from closes or crashes. `tcb doctor` says when that is not possible on your computer.

## Real agents

To put real agents to work, set `runs_on: claude` in each agent's file (or leave the line out) and
remove the `sandbox: false` line, which is there only because the mock agents run no model. Then
change the flow, the models and the instructions to fit your team, and run `tcb validate` again.

Repositories need no list: a task names `github:<owner>/<name>`, or just the name, which Towercab finds
among the repositories your `gh` sign-in reaches. A change that touches several names them all, with
commas between them, and their pull requests merge together.

## When something does not work

- **Something is missing or not signed in.** Run `tcb doctor`; each line that is not `ok` says what to do.
- **The window does not open.** `app` then opens the page in your browser and says why. On Ubuntu 24.04
  and later that is usually AppArmor, and it prints the profile that allows the window for good.
- **An agent does not start on macOS.** The sandbox is Linux only, so every agent's file needs `sandbox: false`.
- **`tcb validate` reports a problem.** It names the file and the line. An unknown key is an error too.

## What it adds to your Linux desktop

`app` writes `applications/towercab.desktop` and `icons/hicolor/scalable/apps/towercab.svg` under
`~/.local/share` (or `$XDG_DATA_HOME`), so the window shows Towercab's icon and you can start it from
the app list (it keeps the PATH of the last terminal you ran `app` from). Delete those two files to
remove them.

## A larger example

A flow in version 2, with spec and plan stages, verifier loops and person gates:

```sh
node examples/delivery/tools/make-demo-repo.mjs
tcb --home examples/delivery app --adapter-override '*=mock' --time-scale 20
tcb --home examples/delivery load tracker
```

## Earlier versions

Version 4 replaced the earlier pipeline (spec, plan and code pull requests with live deploy checks);
that code is on the [`v3`](https://github.com/MajidBabaeifar/towercab/tree/v3) branch.
