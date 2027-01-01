# Towercab

Software Factory as Code: a person's factory is a flow file (`workflow.yaml`) in their own repository,
saying the stages an item goes through. Towercab runs it, ships no house flow, and brings the person
only what needs them on one page.
TypeScript on Node 24, run straight from this checkout; only the page has a build step.
The command is `tcb`. Earlier versions: branch `v3` (pipeline with live deploy checks), `rust` (v1).

## Commands

- `npm run check` = typecheck + page build + all tests + the e2e run. `npm run typecheck`, `npm test`
  and `node --test tests/<file>` run parts of it.
- `npm run build` bundles the page into `ui/dist`; `npm run dev:ui` serves it with hot reload against
  a running server.
- A scratch instance: `node src/cli/tcb.ts --home <folder with a workflow.yaml> serve --port 7431`.
  `examples/delivery` with `--adapter-override '*=mock'` needs no model.

## Conventions

- `specs/*.md` are the truth. A behaviour change starts with a spec row; update the row and its
  `Verified by` in the same commit as the code. Test titles are the `Verified by` names, and
  `tests/specs.test.ts` fails when one is missing. IDs are never reused; a dropped row says `Removed`.
- Towercab is a general product; a user's flow (prompts, scripts, tracker plugins) lives in their own
  repository. Before a change, decide which side it belongs to (`specs/README.md`).
- Erasable TypeScript only; relative imports end in `.ts`.
- Tests are hermetic: temp folders, local git repos, mock agents (`adapter: mock`). Never the
  network, GitHub or a real `claude`.
- Text a person reads (the page, messages, errors) is plain sentences: say what happened and what
  to do next. No raw ids or JSON where a sentence fits.
- Conventional Commits, small commits. Squash merges; the PR title is the commit.

## The website stays true

[towercab.com](https://towercab.com) (repository `MajidBabaeifar/towercab-site`) must describe Towercab as it
is now. Check it with every change to what a person sees, writes or installs: the page, the flow file, the
command, the safety defaults, the requirements.

- Most of its text is this README, read when the site is built: How it works, the opening paragraph of
  Safety, Status, Requirements and Quickstart, plus the screenshots in `docs/assets/`. Update them in the
  same pull request as the code.
- The headline, the lead paragraph and the search description are written in the site's own repository
  (`src/pages/index.astro`, `src/seo.ts`). When a change makes one of them untrue, open a pull request there
  too and link the two.
- The pull request says under "Website" what changes there, or that nothing does.
- The site looks for a new README once a day, and only at the README: new screenshots alone do not trigger it.
  After the merge, run `gh workflow run readme-sync.yml -R MajidBabaeifar/towercab-site` when the README
  changed. For screenshots alone, the site needs a rebuild of its own. Then read the live page.

## Architecture

- `src/config/` reads and validates the flow file; `v3.ts` reads a version 3 flow (`workflow.yaml`,
  `settings.yaml`, `agents/*.md`) into the same model. `src/engine/engine.ts` moves items through
  stages, steps and gates. `src/artifacts.ts` keeps the files a step made for the person. `src/github.ts` does the GitHub steps of version 3. `src/engine/hub.ts` holds agents' tools, the coordinator, replies and the
  item view. `src/engine/explain.ts` writes the plain-language layer (what needs you, history).
- `src/facts.ts` reads what Towercab recorded; `src/metrics.ts` holds `METRICS`, one definition per metric
  (specs/metrics.md); `src/observe.ts` makes the report that the page (`ui/src/observability.tsx`) and
  `tcb stats` show. `src/prometheus.ts` offers the same metrics to a collector (`docs/grafana/`).
  `src/engine/github-watch.ts` and `facts-poller.ts` bring in what happens outside; `merged.ts` takes a merge on
  GitHub as the person's approval. `src/engine/tickets.ts`
  tells a source's plugin what happened to its items, and lets items follow their tickets.
- `src/engine/cloud.ts` runs a step's agent in Claude's cloud (what it is told and what its report may hold:
  `cloud-text.ts`; which agents: `src/config/where.ts`; what other agents get of its words: `outside.ts`). `src/engine/forks.ts` is for projects that are not the
  person's: the fork, their rules.
- `src/server/server.ts` is the local HTTP and WebSocket API. `src/cli/` is the `tcb` command.
- `ui/src/` is the page (Preact): `main.tsx` the shell, `home.tsx` Today, `item.tsx` one item,
  `needs.tsx` the card that takes answers. `desktop/` is the window of `tcb app`.

## Things that go wrong here

- Typing text and Enter to a terminal in one write: a terminal UI takes it as a paste. Use
  `Sessions.type` (AGT-12).
- Answering a permission or trust prompt for the person. Never; only noise dialogs are closed (AGT-10).
- Adding a test title to a spec row without the test.
- Making the person read a terminal for something a card could ask (UI-16).
