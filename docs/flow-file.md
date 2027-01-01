# The flow file

A software factory is the way a piece of work becomes shipped software: who builds it, who reviews
it, which checks it must pass and where a person decides. Choosing one is like choosing a tech
stack: the right one depends on what you build and who builds it. No flow fits every company, or
even every team in the same company, so Towercab ships no house flow. You write your own.

With Towercab your factory is a YAML file and a few Markdown files in your own repository. You change
the flow, an agent's model or the guidelines it follows by changing a few lines, in a pull request,
like any other code. Using it comes down to three things:

```mermaid
flowchart LR
  F["Write your factory<br/>workflow.yaml and agents/<br/>in your repository"] --> T["Run it<br/>tcb app, on your machine"]
  T --> A["Agents build, review<br/>and check each task<br/>in its own worktree"]
  A --> P(["Pull requests,<br/>merged"])
  A -- "a question, an approval" --> Y["Answer<br/>on one page"]
  Y -- "your answer" --> A
```

## The three places

A factory lives in one folder, in three places:

```
workflow.yaml        your levels and flows
settings.yaml        where tasks come from, the coordinator, limits, allowed commands
agents/builder.md    one file per agent: its settings between --- lines, its instructions below
```

A flow is the list of steps a task goes through. Each step is an agent, a script or a GitHub step
that Towercab does itself (open the pull request, wait for its checks, merge), and each one says yes
or no. A level says how much you want to be asked: the steps before which a task waits for your
approval. [The README](../README.md#your-factory-is-code) shows the smallest `workflow.yaml`. A fuller one,
with two levels and a review:

```yaml
version: 3
name: my flow

autonomy:            # how much you want to be asked
  careful:
    ask_me_before: [open pull request, merge]
  normal:
    default: true
    ask_me_before: [merge]

flows:
  ship a change:
    starts_from: [build now]
    steps:
      - name: build
        agent: builder
      - name: review
        agent: reviewer
      - name: open pull request
        github: open_pull_request
      - name: checks
        github: wait_for_checks
      - name: merge
        github: merge
    on_fail: build   # where a "no" goes
    max_tries: 6     # then Towercab asks you: try again, skip or drop
```

Work starts from the sources in `settings.yaml`: New item in the app, a plugin that brings in
tickets, or a schedule (`every: monday 09:00`, `task: Write this week's post about {date}`) that
starts a task on its own. Whichever source it came from, the task then goes through its flow like
any other, with the same steps, approvals and levels.

When work has an order, an item can run after others: pick them under Run after in New item, use
`tcb create --after WI-12`, or let your plugin give a ticket an `after` list of ticket ids. The item
waits, using no agent, until those have reached the end of their flow, and then starts by itself from
the newest version of its repository. While it waits you can change the order or start it now.

An item can also wait for a ticket that has no item yet. A plugin lists such a ticket with `not_ready`
and the reason, such as `not merged yet`; you then find it under Run after, or name its id in `--after`.
When an agent's step writes a ticket, `writes_ticket_for: <source>` on that step makes work that runs
after the item wait for the ticket's item as well.

When checks fail, the work goes back to the agent with `.tcb/ci-failure.txt` in its workspace: the end of
the log of each failed GitHub Actions job, and for any other check, such as a code scanner, what it found,
with file, line and message. Tell your builder to read that file first.

The names (levels, flows, steps, sources, agents) are your words; every other key is Towercab's,
and an unknown one is an error that names it. A technical problem (GitHub unreachable, an agent
that crashed) is not a "no": Towercab tries again three times, then asks you. Agents in parallel,
conditions on steps and a person as a step are not in this format; a flow that needs them stays on
version 2, which keeps working (see [`examples/delivery`](../examples/delivery/workflow.yaml) and
[specs/workflow.md](../specs/workflow.md)).

## What an agent gets

An agent on Claude Code gets four things:

- its instructions, from its file in `agents/`;
- the item: its title, text and fields, and why it came back;
- what the repository says itself: its `CLAUDE.md` or `AGENTS.md`, its skills and its project settings;
- a few lines from Towercab: where to work, how to report and ask, and what is not allowed.

It does not get what you set up for your own sessions: your personal `CLAUDE.md`, skills, hooks, plugins, memory and default model.
So a flow works the same on every computer, and whoever reads it sees why an agent does what it does. Rules that your
agents need, such as how to name a commit, belong in their files. Only your sign-in and the commands that your settings refuse
still count.

To load your personal setup, write this between the `---` lines of one agent's file, or in `settings.yaml` for every agent:

```yaml
personal_setup: true
```

An agent's own `personal_setup: false` wins over `settings.yaml`. A conversation that began with your setup is not
continued without it: the agent starts a new one. An agent that runs another program than Claude Code loads what that program loads.

## Work in Claude's cloud

`where: cloud` lets agents work in Claude's cloud. Without it they work on your computer.

```yaml
flows:
  ship a change:
    where: cloud     # every agent of this flow
```

You can also write it between the `---` lines of one agent's file, or give it to one item with
`tcb create --where cloud` or a plugin's `where` field. The item's word wins, then the agent's, then the flow's;
`where: computer` keeps an agent here.

Towercab stays on your computer. For each agent it pushes a branch named `claude/tcb-…`, starts a session with
your own Claude Code, and looks once a minute at what the session pushed. The item says when the session was last
heard from and links to it. Questions, results and returned work travel as they do for an agent here. The
branches are deleted when the item ends.

- The cloud takes one repository, on GitHub, and Claude needs access to it: connect GitHub in Claude's settings.
- An agent that talks with you, or does not run on Claude, works only here. An item that cannot work in the cloud
  asks you before its first step.
- When all agents are in the cloud, the workspace here has git's history but none of the project's files, and
  its setup does not run. A script of your flow that needs the files says so.
- In the cloud, Claude's own cloud settings decide about the network and permissions. `network`, `sandbox`,
  `keep_env`, `caches`, `may_push`, `allowed_commands` and `personal_setup` have no effect there, and `tcb validate` says so.
- In a public repository everyone can read the branches, and the agent's report on them, until the item ends.
- Text that looks like a password or key is taken out before it is sent. That catches known forms, not every secret.

Under `limits` in `settings.yaml`, `cloud_agents` says how many work there at once (4), and `cloud_silence` after how
long a silent one needs you (`1h`).

## Projects that are not yours

When you may not push to a repository, Towercab works in your fork of it, and makes one if you have none. Nothing
appears in the project before you approve the title, the text and the commit of the pull request, whatever the level
says. The card shows what the project asks of contributors. Work that comes back needs a new approval. Towercab
never merges there: the item waits for the maintainers, and says whether they merged or closed the pull request.

## Files a step makes for you

Not every item ends in code. A step can name the files it makes for you, its artifacts:

```yaml
      - name: write
        agent: writer
        artifacts: [social/**, "*.pdf"]
```

When the step passes, Towercab copies the matching files out of the workspace, and you open, copy or
download them on [the item's page](page.md#files-made-for-you), also after the item has ended. One file can be at most
20 MB, and all files of an item 100 MB. The last 5 finished items of each flow keep theirs; `keep_artifacts_of`
under `limits` in `settings.yaml` sets another number.

## Change it in a few lines

Take the smallest factory: a builder does the work, then Towercab opens the pull request, waits for its
checks and, once you approve, merges.

```mermaid
flowchart LR
  B["build<br/>builder, sonnet"] --> O["open pull request"] --> C["checks"] --> Y{"you approve"} --> M(["merge"])
  C -- "red" --> B
```

Now your team wants a second pair of eyes before anything merges, a stronger model for the build,
and the backend guidelines instead of the general ones:

```mermaid
flowchart LR
  B["build<br/>builder, now opus"] --> R["review (new)<br/>reviewer"] --> O["open pull request"] --> C["checks"] --> Y{"you approve"} --> M(["merge"])
  R -- "fail, with notes" --> B
  C -- "red" --> B
```

A review step in `workflow.yaml`:

```diff
     steps:
       - name: build
         agent: builder
+      - name: review
+        agent: reviewer
       - name: open pull request
         github: open_pull_request
```

The reviewer, a new file `agents/reviewer.md` that may read but never edit:

```markdown
---
read_only: true
---

Review {{item.title}} against docs/backend-guidelines.md. Say pass, or fail with what to change.
```

And in `agents/builder.md`, another model and other guidelines:

```diff
 ---
-model: sonnet
+model: opus
 ---

-Build {{item.title}}. Follow the guidelines in CONTRIBUTING.md.
+Build {{item.title}}. Follow the guidelines in docs/backend-guidelines.md.
```

That is the whole change. A failed review now sends the work back to the builder with the
reviewer's notes. `tcb validate` checks a factory before it runs, and it can
[check every pull request](check-on-pull-requests.md) to your factory, so a change to how your team works is
reviewed like a change to your code.

## Where the factory lives

A factory is a folder. It can sit next to the code it works on, in a folder of its own:

```
my-app/
├── src/                              your code
├── docs/backend-guidelines.md        the guidelines your agents follow
├── factory/                          your factory
│   ├── workflow.yaml                 the flows and levels
│   ├── settings.yaml                 where tasks come from
│   ├── agents/
│   │   ├── builder.md
│   │   └── reviewer.md
│   └── run/                          Towercab's database, logs and worktrees (ignored by git)
└── .github/workflows/towercab.yml    tcb validate on every pull request (path: factory)
```

Or it can be a repository of its own, when one factory works on many repositories. Towercab is built
with Towercab, and this is its maintainer's factory, `tcb-flow`, as it is used every day:

```
tcb-flow/
├── workflow.yaml                     two flows (write an intent, ship a change), three levels
├── settings.yaml                     sources: Brainstorm, Build now, intents; limits; allowed commands
├── agents/
│   ├── builder.md                    Opus: changes the code and commits
│   ├── reviewer.md                   Sonnet, read-only: runs the checks, never edits
│   ├── intent-writer.md              Opus: talks an idea through in its terminal and writes it up
│   └── coordinator.md                Sonnet: the helper started on any task, to ask about it
├── sources/intents.mjs               a plugin that brings in tickets from the intents repository
├── specs/flow.md                     what this factory does, in plain words
├── .github/workflows/towercab.yml    tcb validate on every pull request
└── run/                              Towercab's database, logs and worktrees (ignored by git)
```

Its two flows, and where their work comes from:

```mermaid
flowchart LR
  BS["Brainstorm"] --> W["shape the intent<br/>intent-writer, talks with you"] --> WO(["open intent pull request"])
  BN["Build now"] --> B
  IN["intents plugin<br/>checks every 5 minutes"] --> B
  B["build<br/>builder"] --> R["review<br/>reviewer"] --> O["open pull request"] --> C["checks"] --> M(["merge"])
  R -- "fail" --> B
  C -- "red, conflict" --> B
```

A task at the level `careful` waits for approval before the pull request opens and before it
merges, `normal` only before it merges, and `hands_off` never waits.

Your factory holds everything that is yours: the flow file, the prompts and scripts your steps run,
and plugins that bring in tickets from your tracker. Towercab ships no tracker; the
[`examples/`](../examples) are there to learn from. [`specs/README.md`](../specs/README.md) says how to
tell whether a change belongs in Towercab or in your factory.

## How a task moves

```mermaid
flowchart LR
  I["An item<br/>one line, or a ticket"] --> Q["Details<br/>a short form, only if needed"]
  Q --> B["Build<br/>an agent in its own worktree"]
  B --> R["Review<br/>another agent, read-only"]
  R -- "fail" --> B
  R -- "pass" --> G{"Your approval<br/>if your level asks"}
  G -- "send back" --> B
  G -- "approve" --> M(["Pull request, checks, merge"])
  M -- "red checks, conflict" --> B
```

1. **You describe the work.** One line is enough: type it in the app, run `tcb create`, or let a
   plugin bring in tickets from your tracker. If the flow needs something the item lacks, such as
   which repository or what done means, you fill in a short form before work starts.
2. **Agents work through your flow.** Each step runs in turn. A "no" (a failed review, red checks,
   a conflict, your "send back") goes back to the step your flow names, with the reason in words.
   When other work is merged meanwhile, Towercab brings the branch up to date before the next agent looks
   at it and before the merge, and runs the checks again. A conflict goes back without using up a try.
   An agent that needs you asks once, with the options and a recommendation, and keeps working on
   the rest.
3. **You answer where you are asked.** The Today page shows every question and approval as a card:
   buttons for a decision, a reply field for a question. An approval shows what was done, the
   review's verdict and the changes. Your answer goes straight to the agent that asked.
4. **You stay oriented.** Every item shows where it stands, what happened since you last looked,
   its history in plain sentences, how long its agents worked and how many tokens they wrote. One
   key takes you to the next item that needs you.

## The words Towercab uses

| Term | Meaning |
|---|---|
| Factory | Your flow folder (`workflow.yaml`, `settings.yaml`, `agents/`), kept in your own repository. |
| Flow | The steps an item goes through, from the sources it starts from. |
| Step | One agent, one script or one GitHub action. It says yes or no. |
| Level | How much you want to be asked: the steps before which an item at that level waits for your approval. |
| Source | Where items come from: New item, a plugin that brings in tickets, or a schedule. |
| Item | One piece of work (`WI-<n>`): active, blocked, done, dropped or cancelled. |
| Run | One time an item goes through a step. Observability counts how runs ended: yes, sent back or no. |
| Artifact | A file that a step made for you, kept with the item. |
| Coordinator | An agent that knows one item. It runs only when you start it, to talk an item through or act on your word. |
