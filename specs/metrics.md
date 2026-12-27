# Metrics

Status: Live: MET-35..MET-52
Prefix: MET

## Purpose

The owner sees how a flow is doing over time, whatever steps it has, so they know which agent to
improve, where they are the bottleneck, and when a level can be loosened. They also see what Towercab
itself takes from their computer (MET-49..MET-52).

The ideas come from the "How to measure it" sections of Anthropic's AI-native SDLC playbook, made
general. The playbook measures fixed stages such as Plan, Build and Test; Towercab has no fixed
steps. So nothing here assumes a step with a particular name: everything is measured per flow, per
step, per approval, per agent and per level, under the names the owner gave them, and a new flow or
step is measured from its first run with nothing to configure.

Numbers MET-1..MET-34 belonged to an earlier version of Towercab and are not used again.

## Requirements

### MET-35 · Measured only from what Towercab records by itself

Every measure is read from what Towercab already keeps for each task, so nobody fills anything in
and tasks from before this feature count from their first day.

- The sources are the tables Towercab writes as it runs: `items`, `trail`, `step_runs`, `decisions`,
  `events`, `sessions`, `owner_prompts` and `versions`. No measure depends on a habit, a field a
  person fills in, or an outside system.
- A task counts under the flow and the step names it ran with: its route and the stage ids of its
  trail. A renamed step is a new row that starts from nothing; the old name keeps its history.
- A step is a stage of the flow: in version 3 each step is its own stage, so the two are the same; in
  version 2 a stage (its steps and its gate together) counts as one step. Towercab's own stages
  (the form, "Your call") are not steps.
- One run of a step is one entry into it (a trail row). It ends when the task enters its next
  stage, and that next row says how it ended: **yes** when the task went on to a later step of its
  flow or finished, **sent back** when it went to the same or an earlier step, **no** when it
  stopped at "Your call" or was dropped, and **moved** when someone else moved it (an operator
  action, a cancel); moved runs count in no share.
- Each record counts in the period it happened: a run when it started, an approval when it was
  asked, a task's end when it finished.
- Verified by: `metrics: a version 2 flow and a version 3 flow are measured from their records`,
  `metrics: a flow with made-up step names is measured under those names`,
  `metrics: a renamed step starts anew`

### MET-36 · Right first time, per step

For each step: the share of tasks whose first run of it said yes.

- Per task, the first run of the step that has ended (yes, sent back or no). A run the person sent
  back before the step started (version 3's approval before a step) is not the step's run, so the
  next one counts.
- From the playbook's first-pass success rate.
- Verified by: `metrics: a version 2 flow and a version 3 flow are measured from their records`

### MET-37 · Sent back, per step

For each step: how many tasks it sent back, where to, and why, newest first.

- The share is tasks the step sent back at least once out of the tasks that ran it; beside it, how
  many times work went to each step ("to build 4, to plan 1"). The reasons are listed, up to five per
  step, newest first: the reason of the `sent_back` event in version 3, and in version 2 the
  outcome with the notes or `why` of the run's report.
- A send back by the person at an approval before a step is not the step's; it shows under that
  approval (MET-39).
- From the playbook's rework cycles per change.
- Verified by: `metrics: a version 2 flow and a version 3 flow are measured from their records`

### MET-38 · Time, per step

For each step: how long a run took while working and how long it waited for the person, apart,
each as the median and the slowest, with the task of the slowest.

- Waiting is the time, within the run, that a question to the person was open (an approval, a
  question, a person step, a hold) or the task was blocked until the person acted. Working is the rest
  of the run. Only ended runs count.
- From the playbook's time between two artifacts.
- Verified by: `metrics: a version 2 flow and a version 3 flow are measured from their records`

### MET-39 · Waiting for you, per approval

For each approval: how often it was asked, how often a level or a remembered answer passed it, how
long the person took to answer (median), and how often they approved it as it was.

- Answered by the person means closed with a choice, not by a level (`autonomy <level>`), a
  remembered answer or a standing order. Approved as it was means the `approve` choice (the first
  choice for an approval without one). An approval that the person always approves as it was is the
  sign that a level can stop asking there.
- From the playbook's wait time per gate.
- Verified by: `metrics: a version 2 flow and a version 3 flow are measured from their records`

### MET-40 · Without your help

The share of finished tasks where nobody did more than the approvals their level asks for, for the
flow and per level.

- A finished task had help when any of these happened to it: an approval answered with anything but
  approve, an answered question, person step or hold, a wait the person settled, a stop at "Your
  call", a block, an operator action by the person (not a note, a name or an upgrade), or the person
  typing to one of its agents or its coordinator. Moving the mouse or scrolling over a terminal is
  not typing (AGT-14): a line that held only terminal reports is no help.
- From the playbook's share resolved without a human.
- Verified by: `metrics: without your help counts only finished tasks nobody helped`

### MET-41 · Finished or dropped, and finished per week

How many tasks ended as finished, dropped and cancelled, and how many finished per week, always
beside how many finished tasks were sent back at least once, because speed alone misleads.

- From the playbook's survival rate and throughput.
- Verified by: `metrics: a version 2 flow and a version 3 flow are measured from their records`

### MET-42 · Tokens, per agent and per finished task

For each agent: its runs, how many ended in a technical problem, and the tokens it wrote per run
and in all; for the flow: the tokens a finished task used (median). Tokens, never money.

- Tokens are those AGT-11 keeps with each session (`flags.usage`). A conversation continued by
  several runs is counted once: each session counts what it added to the conversation. The figure
  shown is tokens written; the JSON also has tokens read and read from cache.
- Verified by: `metrics: tokens count a continued conversation once`

### MET-43 · A step's own numbers

A step may report numbers of its own, and they appear under that step by the same rules (median,
latest, trend) with no setup.

- An agent's or a script's report may carry `numbers: {<name>: <number>}`, at the top of its
  outputs or inside one of them (`report.numbers`). A version 3 script prints a line
  `numbers: {"findings": 3}` before its last line. Values that are not finite numbers are left out.
- Verified by: `metrics: a step's own numbers show with median, latest and trend`,
  `v3: a script's numbers line is kept with its run`

### MET-44 · Did my change help: the period before, or the flow before its change

Every measure is shown against the period before, or against the tasks of the flow before its last
change, so the owner can see whether a change helped.

- By period (the default): the last `since` (30 days) against the same length before it.
- By change: the tasks on the flow versions since the flow last changed against those on earlier
  versions. A flow changed when a new version changed its steps, their agents or their instructions
  (ENG-12); a change elsewhere (another flow, the sources) is not a change of this flow. A flow that
  never changed says so and shows no comparison.
- Verified by: `metrics: compare by period and by change of the flow`

### MET-45 · Few tasks: counts, not percentages

With fewer than five tasks behind a figure, it shows the count and no percentage or trend.

- A share of fewer than five shows `2 of 3`; from five on `67% (8 of 12)`. A trend ("was 40%")
  shows only when both periods have at least five.
- Verified by: `metrics: under five shows counts and no trend`

### MET-46 · What stands out comes first

Each flow starts with one or two plain sentences that say what stands out, then the tables.

- In this order, the first two that apply: the step that sends work back most ("checks sends work
  back most: 6 of 14 tasks."), an approval the person always approved as it was (five or more
  times), the step where tasks wait longest for the person, and how many tasks finished. With no
  runs it says there were none in the period.
- No scores, no grades for people, no charts beyond a simple bar, except in the section Towercab
  itself (UI-36).
- Verified by: `metrics: the first sentences say what stands out`

### MET-47 · Measures are one list

Each measure is one small definition in one module, so adding one is one entry with its text and
its query.

- `src/metrics.ts` has `MEASURES`: `{id, title, per, text, of(facts, slice)}`. `per` is `step`,
  `approval`, `flow`, `level`, `agent` or `number`; the page and the command show every entry in
  the table of its `per` without further code. The facts are loaded once per request.
- Verified by: `metrics: every measure has a title, a text and a table`

### MET-48 · Fast with a thousand tasks

The measures for a thousand tasks are ready in well under a second.

- The facts are read with one query per table; the version files are parsed once per store.
- Verified by: `metrics: a thousand tasks are measured in under a second`

### MET-49 · What Towercab itself uses, read about once a minute

While the server runs, it reads about once a minute how much CPU and memory its own processes and
the agents use, so cheaply that measuring does not show in the figures.

- Three kinds of process are told apart:
  - **the server**: its own process, nothing it started;
  - **the helpers beside agents**: every process under an agent that runs `src/cli/mcp.mjs`
    (or `tcb mcp`, which runs the same file);
  - **each running agent**: the process of its session (roles `step`, `coordinator`, `helper` and
    `global`) with everything it started, except the helper. Its sandbox and the short check before
    each command (AGT-15) count with it. A process that left the agent's process tree but stayed in
    its terminal session still counts; one that left both does not.
- Scripts a flow runs, and the git and GitHub commands Towercab starts, are in none of the three.
- On Linux it reads `/proc` and starts no process: `stat` of each process to find the agents' trees
  (only the server's own when no agent runs), then `cmdline` and memory of those that count. Memory
  is `Pss` of `smaps_rollup`, which counts memory that several processes share once, divided among
  them. Where that cannot be read, it is `VmRSS` of `status`, which counts shared memory in full in
  each process, and the section says so.
- On a system without `/proc` it is one `ps -axo pid=,ppid=,rss=,time=,command=` per reading, with
  memory as `rss`. On Windows, or when neither works, the section says that it cannot be measured
  and why. It never shows a zero that was not measured.
- CPU is the time used since the reading before, as a share of one core (200% is two cores busy), so
  there is none until the second reading after the server started. The time between readings is
  taken from a clock that stands still while the computer sleeps. A command that an agent started
  and that ended in between is counted on Linux, once its parent has collected it; with `ps` it is
  missed. What an agent used after its last reading is missed, and so is an agent that started and
  ended between two readings.
- One timer in the server (60 s, not changed by `--time-scale`) takes the readings; opening the page
  or running `tcb stats` reads only what is stored. A reading that is still busy is not started
  twice. A reading that fails is left out, with its reason in the server's log once and in the
  section, and disturbs nothing else.
- `src/processes.ts` reads the processes, `src/engine/meter.ts` takes the readings.
- Verified by: `footprint: /proc is read into server, helpers and agents, with shared memory once`,
  `footprint: without Pss the whole memory counts and the reading says so`,
  `footprint: ps stands in where there is no /proc`,
  `footprint: CPU is the time since the reading before, with commands that ended`,
  `footprint: a failed reading leaves a gap and disturbs nothing`

### MET-50 · Readings are kept for a limited time

Readings are kept by the minute for two days and by the hour for 90 days, so the database stays small.

- Table `readings`: one row per time and part (`server`, `helpers`, `own` = server and helpers
  together, `agents` = all agents together, `agent:<session>`), with average, usual and highest of
  CPU and memory, and how many readings are in it. A part that had no process gets no row; `own` is
  there for every reading, so "no agent ran" and "the server was off" stay different.
- Once an hour, whole hours older than two days become one row per part, and rows older than 90
  days are deleted.
- Verified by: `footprint: old readings fold into hours and then go`

### MET-51 · Now, usual and highest

For the server, the helpers, all agents together and each running agent the report says how much CPU
and memory it uses now, usually and at most over the chosen period.

- Now is the latest reading, if it is less than three minutes old. Usual is the median, over the
  readings in which the part ran; for hours (MET-50) it is the median of the hours' medians, each
  with the weight of its readings. Highest is the highest single reading.
- The period is `since` (MET-44), also when the flows are compared by change. It says from when
  there are readings when they do not reach that far back.
- A figure without a reading is a dash, never a zero.
- An agent is named by its item and step (`WI-7 · build`).
- `GET /api/stats` carries it as `self` (`src/footprint.ts`), whatever flow is asked for.
- Verified by: `footprint: now, usual and highest over the period`,
  `footprint: a gap while the server was off is a gap, not zero`

### MET-52 · In plain words first

The section starts with sentences that say how Towercab is doing, and that the agents' use is not
its own.

- First Towercab's own part: more than usual (CPU over twice the usual and 5 points above it, or
  memory over one and a half times the usual), else light (CPU at most 5% of one core and memory at
  most 300 MB), else working as usual; with its figures now and usually. Then the running agents'
  figures, with the words that this is the agents' own work and not Towercab's.
- Before the first reading it says that one comes about every minute while Towercab runs. Where
  nothing can be measured it says so and why.
- Verified by: `footprint: the first sentence says how it is doing and keeps agents apart`,
  `footprint: with no readings yet, or no way to read, it says so`

## Out of scope

- Money: Towercab starts agent CLIs and never sees a bill (AGT-11).
- Sending metrics elsewhere.
- Agents learning from the results.
- Warnings or limits on CPU and memory, the desktop window's own memory, and the load of the whole computer.

## Decisions

- 2026-12-25: a run's result is read from the trail row that follows it (a later step, the same or
  an earlier one, "Your call"), not from each step's own outcome words, because only the flow's
  order means the same thing in every flow: a version 2 stage may have any outcome names.
- 2026-12-25: `tcb stats` asks the running server like the other item commands, so there is one
  place that reads the flow versions.
- 2026-12-26: readings are stored per part, already added up, and not per process: the page needs no
  more, and the highest of a sum cannot be worked out from the highest of its parts.
