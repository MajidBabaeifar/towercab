# Metrics

Status: Live: MET-35..MET-52, MET-60..MET-66, MET-68, MET-71..MET-84. MET-85 is built and tested in a self-hosted Grafana;
its test in Grafana Cloud through Alloy has not been done.
Prefix: MET

## Purpose

The owner sees where a flow is stuck and why, whatever steps it has, so they know which agent to
improve, where they are the bottleneck, and when a level can be loosened. They also see what Towercab
itself takes from their computer (MET-49..MET-52). Who has a Grafana can see the same figures there
(MET-80..MET-85).

The page shows it on its Observability tab (UI-40..UI-49), `tcb stats` as text (CLI-18). The six
panels go from where to why: A where it is stuck, B where the time goes, C whether work piles up,
D why work comes back, E whether the owner is the bottleneck, F what happened after merge.

The ideas come from the "How to measure it" sections of Anthropic's AI-native SDLC playbook, made
general. The playbook measures fixed stages such as Plan, Build and Test; Towercab has no fixed
steps. So nothing here assumes a step with a particular name: everything is measured per flow, per
step, per approval, per agent and per level, under the names the owner gave them, and a new flow or
step is measured from its first run with nothing to configure.

Numbers MET-1..MET-34 belonged to an earlier version of Towercab and are not used again.

## Requirements

### MET-35 · Measured only from what is recorded by itself

Every metric is read from what Towercab already keeps for each item, what GitHub says (MET-71) and
what the flow's plugins bring in (MET-73), so nobody fills anything in and past items count from
their first day.

- The sources are the tables Towercab writes as it runs: `items`, `trail`, `step_runs`, `decisions`,
  `events`, `sessions`, `owner_prompts`, `versions` and `waits` (ENG-40), and for some metrics
  `pull_requests`, `deployments`, `task_links` and `outside_facts`. No metric depends on a habit or a
  field a person fills in. `src/facts.ts` reads them once per request.
- An item counts under the flow and the step names it ran with: its route and the stage ids of its
  trail. A renamed step is a new row that starts from nothing; the old name keeps its history.
- A step is a stage of the flow: in version 3 each step is its own stage, so the two are the same; in
  version 2 a stage (its steps and its gate together) counts as one step. Towercab's own stages
  (the form, "Your call") are not steps.
- One run of a step is one entry into it (a trail row). It ends when the item enters its next
  stage, and that next row says how it ended: **yes** when the item went on to a later step of its
  flow or finished, **sent back** when it went to the same or an earlier step, **no** when it
  stopped at "Your call" or was dropped, and **moved** when someone else moved it (an operator
  action, a cancel); moved runs count in no share.
- Each record counts at the moment it was known: a run when it ended, an approval when it was
  answered, an item when it finished.
- Verified by: `metrics: a version 2 flow and a version 3 flow are measured from their records`,
  `metrics: a flow with made-up step names is measured under those names`,
  `metrics: a renamed step starts anew`

### MET-36 · Right first time, per step

For each step: the share of items whose first run of it said yes.

- Per item, the first run of the step that has ended (yes, sent back or no). A run the person sent
  back before the step started (version 3's approval before a step) is not the step's run, so the
  next one counts.
- From the playbook's first-pass success rate.
- Verified by: `metrics: a version 2 flow and a version 3 flow are measured from their records`

### MET-37 · Sent back, per step

For each step: how many items it sent back, where to, and why.

- The share (`step_sent_back`) is items the step sent back at least once out of the items it
  answered; `sent_back_to` counts how many times work went from each step to each other. The reason
  is that of the `sent_back` event in version 3, and in version 2 the outcome with the notes or
  `why` of the run's report; alike ones are counted together (MET-68).
- A send back by the person at an approval before a step is not the step's; it shows under that
  approval (MET-39).
- From the playbook's rework cycles per change.
- Verified by: `metrics: a version 2 flow and a version 3 flow are measured from their records`

### MET-38 · Time, per step

For each step: how long an item stays in it each time, as the median, the middle half and the
slowest with its item, and what that time went to (MET-63).

- Waiting for the person is the time, within the run, that a question to them was open (an approval,
  a question, a person step, a hold), the item was at a form or "Your call", an agent stood at a
  prompt in its terminal (ENG-40), or the item was blocked until they acted. Only ended runs count.
- From the playbook's time between two artifacts.
- Verified by: `metrics: a version 2 flow and a version 3 flow are measured from their records`,
  `metrics: every moment of a task counts once: you, a queue, another system, or work`

### MET-39 · Waiting for you, per approval

For each approval: how often a level or a remembered answer passed it, how long the person took to
answer, and how often they approved it as it was.

- Answered by the person means closed with a choice, not by a level (`autonomy <level>`), a
  remembered answer or a standing order. Approved as it was means the `approve` choice (the first
  choice for an approval without one). An approval that the person always approves as it was is the
  sign that a level can stop asking there.
- From the playbook's wait time per gate.
- Verified by: `metrics: a version 2 flow and a version 3 flow are measured from their records`

### MET-40 · Without your help

The share of finished items where nobody did more than the approvals their level asks for; the
level filter gives it per level.

- A finished item had help when any of these happened to it: an approval answered with anything but
  approve, an answered question, person step or hold, a wait the person settled, a stop at "Your
  call", a block, an operator action by the person (not a note, a name, an upgrade or a change of what it runs after), or the person
  typing to one of its agents or its coordinator. Moving the mouse or scrolling over a terminal is
  not typing (AGT-14): a line that held only terminal reports is no help.
- From the playbook's share resolved without a human.
- Verified by: `metrics: without your help counts only finished tasks nobody helped`

### MET-41 · Finished or dropped, and finished per week

How many items ended as finished, dropped and cancelled, and how many finished per week, always
beside how many finished items were sent back at least once, because speed alone misleads.

- From the playbook's survival rate and throughput.
- Verified by: `metrics: a version 2 flow and a version 3 flow are measured from their records`

### MET-42 · Tokens, per agent and per finished item

For each agent: how many of its runs ended in a technical problem, and the tokens it wrote per run
and in all; for the flow: the tokens a finished item used (median). Tokens, never money.

- Tokens are those AGT-11 keeps with each session (`flags.usage`). A conversation continued by
  several runs is counted once: each session counts what it added to the conversation. The figure
  is tokens written.
- Verified by: `metrics: tokens count a continued conversation once`

### MET-43 · A step's own numbers

A step may report numbers of its own, and they appear under that step by the same rules (median,
latest, trend) with no setup.

- An agent's or a script's report may carry `numbers: {<name>: <number>}`, at the top of its
  outputs or inside one of them (`report.numbers`). A version 3 script prints a line
  `numbers: {"findings": 3}` before its last line. Values that are not finite numbers are left out.
- Verified by: `metrics: a step's own numbers show with median, latest and trend`,
  `v3: a script's numbers line is kept with its run`

### MET-44 · Did my change help: the time before, or the flow before its change

Every figure is shown with what it was in the time before, or for the items of the flow before its
last change, so the owner can see whether a change helped.

- By period (the default): the last `since` (30 days) against the same length before it.
- By change (`since=change`): the items on the flow versions since the flow last changed against
  those on earlier versions, whenever they ran. A flow changed when a new version changed its steps, their agents or their instructions
  (ENG-12); a change elsewhere (another flow, the sources) is not a change of this flow. A flow that
  never changed says so and shows no comparison.
- Shares, medians and averages compare whatever the length of the two times. A total compares only with
  the full length before, never by change; a rate per week only when both times are at least a week;
  and a figure Towercab records since a known day (MET-79) only when that day is before both. Otherwise
  no "was" is shown.
- Verified by: `metrics: compare by period and by change of the flow`,
  `metrics: totals and rates are compared only over times of the same kind`

### MET-45 · Few items: counts, not percentages

With fewer than five items behind a figure, it shows the count and no percentage or trend.

- It is the items that count, not the runs: eleven runs of three items are few. A share of fewer than five shows `2 of 3`; from five on `67% (8 of 12)`. A trend ("was 40%")
  shows only when both periods have at least five.
- Verified by: `metrics: under five shows counts and no trend`

### MET-46 · What stands out comes first

Each panel starts with a plain sentence or two that say what stands out, then the charts.

- A: the bottleneck (MET-64). B: how long a finished item took on average and where most of it went.
  D: the step that sends work back most, and the most frequent reason. E: the approval where items
  wait longest, and one the person always approved as it was (five or more items). F: how many
  merged pull requests were reverted. A panel with nothing to say starts with its charts.
- No scores and no grades for people. Tokens, never money.
- Verified by: `metrics: the first sentences say what stands out`

### MET-47 · Measures are one list

Removed: replaced by MET-60, whose metrics have a stable name, a unit and are a series over time.

### MET-48 · Fast with a thousand items

The measures for a thousand items are ready in well under a second.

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
- The period is `since` (MET-44). It says from when
  there are readings when they do not reach that far back.
- A figure without a reading is a dash, never a zero.
- An agent is named by its item and step (`WI-7, build`).
- When the flows are compared by change it covers the time since that change.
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

### MET-60 · Each metric has one definition

Every metric is defined once, with a name that never changes, its unit and its labels, and the page
and `tcb stats` both read that definition, so they always say the same.

- `src/metrics.ts` has `METRICS`: `{name, title, text, unit, kind, by, panel, from, playbook?, of(facts)}`.
  `of` gives samples `{ts, v, item, row}`: when, how much, whose, and the row's labels. `kind` says
  how samples become a figure: `count`, `share`, `time` (median, middle half, slowest), `average`,
  `amount` (median, latest, total), `per_week`, or `level` (how many at a moment; it has stretches
  in place of samples). `by` are the labels of its rows; flow, level and repository come from the
  item, and `agent: true` says the samples name their agents.
- `src/observe.ts` filters, cuts the time into at most 14 equal stretches (45 for a level), and gives
  each figure its value, what it was before, its series and the items behind each point. `GET
  /api/stats` answers with that report. Adding a metric is one entry; it shows in its panel and in
  the command without other code.
- The charts start with the range, or at the first item when that is later. When GitHub or a plugin knows
  of something older in the range, they start there, and a rate per week counts the weeks since then.
- Verified by: `metrics: every metric has one definition with a stable name, a unit and its labels`,
  `metrics: every figure is a series over time with the tasks behind each point`,
  `metrics: what is older than the first task stands at its own time in the charts`,
  `cli: stats shows the panels of the Observability tab from the server`

### MET-61 · One time range and one set of filters

One time range and one set of filters (flow, level, repository, agent) apply to every figure, and a
figure that cannot follow a filter says so.

- `GET /api/stats?since=30d|change&flow=&level=&repo=&agent=`. Level and repository are the item's
  own; a repository shows as `owner/name`, or as its folder's name for a local one. The report lists
  what each filter can be, from all items.
- The agent filter applies to figures about runs. Panels C, E and F and the diagram of A are about
  items, so they say that they do not follow it; a single figure in B or D that does not says so
  itself. An item that changes several repositories (REPO-7) matches the filter of each of them, and counts
  whole: its times and what became of it are those of the item. Its pull requests count only under
  their own repository. A deployment, or a fact without an item, has only its repository: it follows the flow and
  level filters by the repositories of the items they leave.
- With several flows, a step's row names its flow.
- Verified by: `metrics: one set of filters narrows every figure, and a figure that cannot follow says so`,
  `metrics: a task with pull requests in two repositories is merged at the last one`

### MET-62 · A change of the flow is a mark in time

A change of a flow's steps, or of the instructions or settings of an agent in it, is a mark in time,
so a bend in a line can be read beside it.

- Marks come from comparing each flow version with the one before it. Changes of anything else
  (another flow, a level, a source) are none. Changes closer together than a sixtieth of the time
  shown share one mark that lists them.
- Verified by: `metrics: a change of the flow or of the instructions of an agent is a mark`

### MET-63 · Where the time of an item goes

The time from start to finish is split into agents working, waiting for the person, waiting for
checks or other systems, and waiting in a queue, over time and per step.

- An item that runs after others (ENG-32) starts when they are finished. Before that it is in no step and
  its time counts nowhere, also not in the other times from the start of an item.
- Every moment counts once. When several are true, waiting for the person comes first, then the
  queue, then another system; the rest is work.
- Another system: the runs of a step that only waits (`github: wait_for_checks`, a version 2 `wait`
  that is not on the person, a script with `repeat_every`).
- Queue: the waits of ENG-40. For runs from before waits were recorded it is the time from the run's
  start to its agent session's start, when that is over 5 seconds, and panel B says that this is a
  rough figure and until when.
- `task_time_split` is the average finished item, `step_time_split` the average run of each step.
- Verified by: `metrics: every moment of a task counts once: you, a queue, another system, or work`,
  `metrics: the time a task waited for other tasks is no time in the flow`,
  `metrics: queue time from before waits were recorded is rough and says so`

### MET-64 · The bottleneck, with one sentence why

Panel A marks one step of each flow as the bottleneck and says why in one sentence.

- An item is late in a step when it has been there over one and a half times the step's usual time,
  and at least five minutes more. The bottleneck is the step whose late items are over the usual
  time by most in all. The sentence names how many, the longest, the usual time and what they wait
  for. An item at "Your call" counts at the step it got stuck in.
- A step that no run ever ended in has no usual time, so nothing there is called late or within it. The
  sentence says how long the longest such item has been there, what it waits for, and that there is
  nothing to compare with yet; only the other open items can be within the usual time. With no late
  item that step is marked once the item is there for over a day and longer than any step usually takes.
- Otherwise, with no late item, the sentence says that nothing is stuck, or that no item is in the flow, and the
  step where most time went in the range is marked.
- The usual time is the median in the range, or of all time when no run of the step ended in it.
- Verified by: `metrics: the bottleneck is the step whose tasks wait longest beyond its usual time, with one sentence why`,
  `metrics: a task in a step that nobody finished yet is never called within the usual time`

### MET-65 · Is work piling up

Panel C shows how many items are in each step over time, and how many agents run at once beside how
much work is sent back.

- `tasks_in_step` is the number at the end of each stretch; the steps on top of each other are a
  cumulative flow diagram. `agents_at_once` is the most in each stretch, of all flows and whatever
  the filter. `sent_back_by_agents_at_once` is the share of runs that sent work back, by how many
  agents ran when the run started (1, 2, 3, 4 or more).
- Verified by: `metrics: tasks in each step and agents at once, moment by moment`

### MET-66 · Fixed without the person

Of the times work was sent back, and of the failed checks and technical problems, the report says how
many the agents solved without the person.

- Solved means the same step said yes later, or in the same run. Without the person means they did
  nothing on the item from the start of the failed run until then: no answer, message or operator
  action. An item that ended without solving it counts as not solved; one still being fixed is not
  counted.
- Verified by: `metrics: a failure fixed without the person counts, one they helped with does not`

### MET-68 · Alike reasons are counted together

Reasons for sending work back that say the same count as one, and the reasons in their own words are
always there to read.

- By simple rules, in this order, within one step: the same failed checks; a conflict with the main
  branch; or at least 60% of their words in common, leaving out numbers, commits, addresses and
  small words. No agent reads them. `src/reasons.ts`.
- The report has the twenty most frequent of the range with up to ten originals each, newest first.
  `repeated_reasons` is the share of send backs whose reason another item had before, and
  `reason_to_new_instructions` the time from the second such item to the next change of the
  instructions of the agent the work went back to.
- A reason is shown in one line without the marks of Markdown; its originals keep them.
- Verified by: `metrics: a reason is one line without marks`,
  `metrics: alike reasons are counted together and keep their own words`

### MET-71 · What happened after merge

Panel F shows how finished work held up: merged, closed, reverted, deployed.

- An item with several pull requests (REPO-9) is merged when the last of them is. While one is open, or
  GitHub has not said yet, no figure counts it as merged. An incident got out from the first merge on.
- From what GitHub says (ENG-41). A change failed when it was reverted or an incident names its
  item. Deployments that worked count; when a repository has an environment whose name starts with
  "prod", only those of it count. The time to deployment is from the merge to the deployment of the
  merge commit, or else to the repository's next one.
- Verified by: `metrics: what happened after merge comes from GitHub and the flow’s plugins`,
  `metrics: a task with pull requests in two repositories is merged at the last one`

### MET-72 · An item built on the result of another

An item is linked to an earlier one when its ticket points to a file that the earlier item's pull
request added, so time and changes can be followed from one item to the next.

- The ticket's reference or a short field of it (up to 500 characters without spaces: a path or an
  address) ends in the file's path, and the item was made after the merge.
- Verified by: `metrics: a task built on the result of another is linked to it`,
  `engine: what became of the pull requests Towercab opened is read from GitHub`

### MET-73 · Incidents and findings from outside

Incidents and findings that the flow's plugins bring in (WF-36) count in panel F, tied to an item
when the plugin names it.

- An item is named as `WI-<n>`, by its key, its ticket's reference or address, or its pull request's
  address. The item made for a fact is the one the plugin names in `fixed_by`, or one whose ticket
  is the fact itself.
- Verified by: `metrics: what happened after merge comes from GitHub and the flow’s plugins`

### MET-74 · Every metric of the playbook has a place

Each of the 36 metrics of the owner's playbook is in a panel, in a form that fits any flow.

- `src/playbook.ts` lists them; the entry in `METRICS` that stands for one carries its number. No
  metric assumes a step called build, review or merge: a review is a step where an agent can say no,
  and a pipeline check a step that waits for a pull request's checks.
- One applies to nobody here and says so: a new team member's first change, since a Towercab serves
  one owner.
- Verified by: `metrics: each of the 36 playbook metrics has a place, and one without data says what is missing`

### MET-75 · A metric without data says what is missing

A metric that cannot be measured says in plain words what is missing and how to supply it. It is
never a zero, an invented figure or an empty chart without a word.

- It tells apart what the flow lacks (no pull request step, no plugin, no number that stands for it)
  from "nothing of it happened in this time".
- Verified by: `metrics: each of the 36 playbook metrics has a place, and one without data says what is missing`

### MET-76 · A step's number can stand for a playbook metric

A flow can say that a number a step reports (MET-43) is one of the playbook's.

- The names are `plan_match`, `policy_findings`, `eval_pass_rate` and `findings_per_scan` (WF-36). The
  flow as it is now decides, also for past numbers.
- Verified by: `metrics: a number of a step stands for the playbook metric the flow names`

### MET-77 · How old the figures from elsewhere are

Every panel that shows a figure read from GitHub says when GitHub last answered, and when a try failed
since, why. Panel F also says it for each plugin.

- Panels B and D say it only while they show such a figure; F always does. A figure of another panel
  never comes from a plugin.
- While older commits of a main branch are still to be read (ENG-41), F says that a revert can be missing.
- Verified by: `metrics: the panel says how old the figures from GitHub and the plugins are`,
  `engine: when GitHub does not answer, the figures stay and the panel says how old they are`

### MET-78 · Your part of the day

Panel E shows how often the person acted on items beside how long finished items waited for them, and
says that the time they spend reading is not known.

- An action is an answer, a message to an agent, or an operator action. It is a count, never a
  grade.
- Verified by: `metrics: a failure fixed without the person counts, one they helped with does not`

### MET-79 · Marks for figures recorded late

A figure that Towercab records only from a certain day on says since when.

- The commands refused to agents (ENG-40) and the start and end of waits.
- Verified by: `metrics: a figure recorded only since a day says which`

### MET-80 · Figures for your own Grafana, off by default

Someone who has a Grafana can see Towercab's figures there; until they switch that on, there is
nothing to read and nothing is worked out for it.

- Off unless the flow says `offer_metrics: true` (WF-37). While it is off, `/metrics` answers 404 with
  how to switch it on, and there is no key (SAF-9) and no calculation. No new dependency: the text is
  written by `src/prometheus.ts`.
- Verified by: `offered: off until the flow switches it on`

### MET-81 · An address a collector reads

Prometheus, Grafana Alloy or any collector that reads the Prometheus text format gets the figures at
`/metrics` of the local server, as often as it likes.

- `GET http://127.0.0.1:<port>/metrics` answers in the text format, version 0.0.4. Towercab sends
  nothing by itself.
- Verified by: `offered: a collector reads the figures of a running flow`

### MET-82 · The same metrics as the tab

What a collector reads comes from the same list as the Observability tab (MET-60), so names,
definitions, units and labels are the same and a new metric arrives in both.

- A metric `<name>` is offered as `towercab_<name>` with an ending that says how to read it:

  | Kind (MET-60) | Offered as |
  |---|---|
  | `count`, `per_week` | `_total`, a running total of all time |
  | `share` | `_total` (those that count) and `_of_total` (all), two running totals: the share is one divided by the other |
  | `time` | `_30d_seconds` with `stat` = `median`, `low`, `high` (the middle half) or `slowest` |
  | `average` | `_30d` (`_30d_seconds` for a time) with `stat="average"` |
  | `amount` | `_30d` with `stat` = `median` or `latest`; tokens also as `_total` |
  | `level` | no ending: how many now. Each step of the flow as it is now has a 0 when no item is in it |

  Repositories on a schedule are how it is now, so that pair has no `_total`.
- Labels: the metric's own (`by`), `flow`, `level` and `repository`. A label without a value is left
  out. Every thing is in one series only, so series can be added up: an item that changes several
  repositories counts under its main one, and a pull request, deployment, incident or finding under
  its own.
- The figures of 30 days are those of the tab for that flow and period, and have no `level` or
  `repository`: a median of several cannot be worked out from the median of each, and one for every
  combination would be many series.
- A running total never goes down, because Prometheus takes that for a restart and counts everything
  again. What was offered last is kept in the database (`meta`), and only increases are added.
- An item whose level, repository or flow changes keeps its past in the series it was counted in, and what
  it does from then on counts in the new one. So the sum over the series stays the number of things that
  happened: when, among series that differ only in those labels, one goes down and another goes up at
  the same reading, that much is a move and not an increase.
- A new series of a known metric starts at 0 and has its count at the next answer, so its first event is
  seen as an increase.
- Of Towercab itself (panel G): `towercab_self_cpu_cores` and `towercab_self_memory_bytes`, by `part`
  = `server`, `helpers` or `agents` (all together), from the latest reading when it is under three
  minutes old.
- Verified by: `offered: every metric of the tab, with its figures and labels`,
  `offered: a running total never goes down, and a new one starts at 0`,
  `offered: an item that moves to another level or repository is counted once`,
  `offered: what Towercab itself uses, with all agents together`

### MET-83 · It never disturbs the work

Figures are worked out only when somebody reads them, and readings within 30 seconds of each other
get the same answer.

- No timer works them out. While the computer sleeps the charts have a gap, and the next running total
  includes what finished in between.
- Verified by: `offered: worked out only when read, and once for readings close together`

### MET-84 · Few series, without free text

There is never a label for an item, a pull request or a reason, and Towercab offers at most 5,000
series.

- `towercab_series_limit` is that limit. When it is reached, series already offered stay, new ones are
  left out, and `towercab_series_left_out` says how many; it is 0 otherwise. The limit is fixed.
- Who found a finding (`found_by`) is free text of a plugin and may name a person, so findings are
  offered without it. A name longer than 100 characters is cut.
- Verified by: `offered: few series, with a limit that says what is left out`,
  `offered: no item, reason or other free text is in it`

### MET-85 · A ready-made dashboard

`docs/grafana/towercab.json` is a dashboard to import in Grafana, and `docs/grafana/README.md` says how,
for a self-hosted Grafana and for Grafana Cloud.

- Its rows are the tab's panels A to G. What stays in Towercab: the flow diagram, the bottleneck and its
  sentence, the reasons for sent back work, the full spread of the waiting time, one line per running
  agent, the items behind a point and the marks for a changed flow.
- A panel with a figure that cannot be added up ends its title with "last 30 days", because Grafana's
  time picker cannot recalculate it. Those panels follow the Flow filter only and say so.
- Every bar shows its name, also when it is the only one in its panel.
- Verified by: `offered: the dashboard asks only for figures that exist, and says which are of 30 days`,
  `manual: import it in a self-hosted Grafana with Prometheus` (done on 2026-12-28 with Grafana 13.2.2),
  `manual: import it in Grafana Cloud through Alloy` (not done yet)

## Out of scope

- Money: Towercab starts agent CLIs and never sees a bill (AGT-11).
- Sending metrics elsewhere: Towercab is read (MET-81), it never sends, and it holds no sign-in for Grafana.
- Agents learning from the results.
- Warnings or limits on CPU and memory, the desktop window's own memory, and the load of the whole computer.

- Alerts, logs and traces, and panels the owner builds inside Towercab.
- Reading the figures from another computer, and bringing past items into Grafana: its charts start on
  the day a collector is connected.

## Decisions

- 2026-12-27: the limit on series is 5,000, not the 2,000 first thought of. Each running total exists per
  flow, level and repository, and a made-up installation of 3 flows, 3 levels and 10 repositories in every
  combination came to about 4,800.
- 2026-12-27: a collector reads Towercab; Towercab does not send. That is how Prometheus works, and
  Towercab never handles anybody's Grafana sign-in. The price is a collector on the same computer.
- 2026-12-27: alike reasons are found by rules on their text, not by an agent: it costs nothing, gives
  the same answer each time, and the originals are one click away.
- 2026-12-27: figures count at the moment they were known (a run's end, an answer), so a point of a
  chart never changes later, except when a revert or an incident tells more about a merged change.

- 2026-12-25: a run's result is read from the trail row that follows it (a later step, the same or
  an earlier one, "Your call"), not from each step's own outcome words, because only the flow's
  order means the same thing in every flow: a version 2 stage may have any outcome names.
- 2026-12-25: `tcb stats` asks the running server like the other item commands, so there is one
  place that reads the flow versions.
- 2026-12-26: readings are stored per part, already added up, and not per process: the page needs no
  more, and the highest of a sum cannot be worked out from the highest of its parts.
