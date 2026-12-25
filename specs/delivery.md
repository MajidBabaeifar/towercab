# Delivery example

Status: Live
Prefix: DEL

## Purpose

`examples/delivery` shows a full software delivery flow, runnable with mock agents and fixtures.

## Requirements

### DEL-1 · Flow

Spec, plan and build each loop with a verifier, with person gates, then a merge and a staging watch.

- Builder stage + verifier stage, at most 3 rounds each, person gates G1 (spec), G2 (plan), G3
  (build); then a merge request, a person's merge and a staging watch.
- Verified by: `delivery: example validates`, `delivery: direct route reaches done with mocks`,
  `e2e: every delivery fixture reaches its end with mock agents`

### DEL-2 · Sources

Demo items come from fixtures or are typed in, and must carry an autonomy label.

- `mock` (23 fixtures in `fixtures/items`) and `manual`. Items need an `ai-a1..a4` label; mock items
  must also be `Ready to Start` and AI-compliant, or are refused with a reason.
- Verified by: `delivery: fixtures load and refusals carry a reason`

### DEL-3 · Routes

The route depends on the item's type and autonomy.

- `docs` (label type-docs): build, verify, G3, merge. `full` (a1): spec, plan, build, merge,
  staging. `combined` (a2): spec_plan, build, merge, staging. `direct` (a3/a4, fallback): build,
  verify, G3, merge, staging; G3 skipped at a4 on a clean pass.
- Verified by: `delivery: routes by label and autonomy`

### DEL-4 · Other stages and loops

Failures loop back or go to the owner.

- `fix`: one attempt after a bad staging check, then `@start`. `owner`: a person decides where to
  go. Red pipeline at G3 or new MR comments → build (comments carried); closed MR, failed/stale
  staging or exhausted rounds → owner. Builder `question` → owner, `plan_wrong` → replan,
  `scope_grew` → `@start`.
- Verified by: `delivery: scope_grew restarts the route`

### DEL-5 · Scripts

The example's scripts only write local records and replay fixtures in mock mode.

- `mr`, `tracker`, `pipeline`, `staging`, `run-checks`, `test-guard`, `rebranch` write JSONL under
  `run/records/`; with `TCB_MODE=mock` they print fixture values.
- Verified by: `delivery: scripts write jsonl records`

## Out of scope

- Real GitLab/Jira; in real mode, settle polls with `tcb op <item> force <outcome>`.

## Decisions

- The example stays on version 2. It picks its route by level, skips G3 with a condition on a
  clean first pass, has the owner as a step and waits on a merge with person outcomes; version 3
  has none of these (WF-23). `examples/plain` is the version 3 example.
