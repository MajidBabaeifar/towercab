# Observability

The Observability tab, in the left column of the page, shows where your flow is stuck and why, from the
question to its cause.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/observability-dark.png">
  <img src="assets/observability-light.png" alt="The Observability tab. The flow as five boxes, plan, build, review, checks and merge, with checks marked as the bottleneck and arrows that show how often review and checks sent work back to build. Below it, charts of where the time goes: agents working and waiting for you.">
</picture>

The panels are:

- **Where is it stuck?** Your flow as a diagram, under your own step names: the items in each step now,
  how long a step usually takes, how much it sends back and to where. The bottleneck is marked, with
  one sentence that says why.
- **Where does the time go?** Agents working, waiting for you, waiting for checks or other systems, and
  waiting in a queue, over time and per step.
- **Is work piling up?** The items in each step over time, and how many agents ran at once.
- **Why does work come back?** What each step sent back and to where, with alike reasons counted together.
- **Am I the bottleneck?** How long each approval waits for you, and which ones you always accept as they are.
- **What happened after merge?** Pull requests merged, closed and reverted, deployments, incidents and findings.
- **Towercab itself**: the CPU and memory that Towercab and your agents use.

One time range and one set of filters (flow, level, repository, agent) apply to the whole tab and are
part of its address, so you can keep or share a view. A dashed line marks when your flow or an
agent's instructions changed. Click a box, a bar or a point to see the items behind it.

`tcb stats` says the same in a shell, from the same definitions: `--since 7d`, `--change` (since the flow
last changed), `--flow`, `--level`, `--repo`, `--agent`, and `--json` for the series.

Nothing needs setting up: the figures come from what Towercab records anyway, and past items count from
their first day. What became of the pull requests that Towercab opened is read from GitHub with the
sign-in you already have. A figure without data is listed under "Not measured yet", with what is missing.
With fewer than five items you see counts, not percentages. Tokens are never turned into money, and
nobody gets a score.

## Figures of your own

A step can report numbers: an agent's report may carry `numbers: {findings: 3}`, and a script may print
`numbers: {"pages": 12}` before its last line. If such a number stands for a metric that Towercab knows, say so in
`settings.yaml`. The metrics are `plan_match`, `policy_findings`, `eval_pass_rate` and `findings_per_scan`:

```yaml
numbers:
  review.matches_plan: plan_match   # <step>.<number>, or only <number> for every step
facts:
  alerts:
    title: Our alerts
    plugin: plugins/alerts.ts
    check_every: 15m
```

`facts` brings in incidents and findings that only other systems know of. The plugin lists them, and
Towercab asks it at that interval:

```ts
import { readFileSync } from 'node:fs';

export function facts(options, { home }) {
  // or ask your alert service; this one reads a file beside the flow
  return JSON.parse(readFileSync(`${home}/alerts.json`, 'utf8'));
}
```

```json
[{ "ref": "INC-7", "kind": "incident", "at": "2026-12-20T10:00:00Z", "resolved_at": "2026-12-20T11:30:00Z",
   "repo": "owner/shop", "task": "WI-12", "type": "checkout down", "title": "The checkout does not load" }]
```

`ref`, `kind` (`incident` or `finding`) and `at` are needed; the rest is optional. `task` is the item
that caused it, `fixed_by` the item that repairs it, `found_by` who found it. See
[specs/metrics.md](../specs/metrics.md).

## See it in your own Grafana

If you already have a Grafana, it can show these figures beside everything else you watch. This is off
until you add one line to `settings.yaml`:

```yaml
offer_metrics: true
```

Prometheus or Grafana Alloy on the same computer can then read numbers and names (of your flows, steps,
approvals, agents, levels, repositories, sources and reported numbers) from Towercab, with a key of its own.
Towercab sends nothing itself, but those names leave your computer if your collector sends them on. Titles,
reasons, prompts and code are never in it. [docs/grafana](grafana/README.md) has the dashboard to
import and the configuration to copy.
