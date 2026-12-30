# README and documentation

Status: Live: DOC-1..DOC-5
Prefix: DOC

## Purpose

The README welcomes someone who sees Towercab for the first time and gets them to a running example.
Everything deeper is in `docs/`, one page per subject, so a detail is easy to find and never in the way.

## Requirements

### DOC-1 · The README is a doorway

A new user reads the README in a few minutes, and it says what Towercab does, what a factory looks like,
how it works and how to try it, in that order.

- At most 700 words, code included and HTML tags left out.
- First two plain sentences on what Towercab does for you, and one picture of the page (`overview`). Then
  the sections, by these names and in this order: Your factory is code, How it works, Quickstart,
  Requirements, Safety, Status, Docs.
- "Software Factory as Code" is explained in plain words where it first appears.
- It promises no time that was not measured, and has no numbers, logos or claims Towercab cannot back.
- Verified by: `docs: the README is short and says things in order`

### DOC-2 · A small factory and a quickstart that work

The factory the README shows is complete, and its quickstart runs without a model.

- "Your factory is code" shows `workflow.yaml`, `settings.yaml` and one agent file, each after a sentence
  that names it. Saved as they are, they pass `tcb validate` without a warning.
- "Quickstart" has three steps, each with a result the reader can see. It uses `examples/plain`, whose
  agents are mocks, and one line says how to switch to real agents.
- Verified by: `docs: the factory in the README is valid`, `docs: the quickstart runs on mock agents`

### DOC-3 · The documentation in docs/

Each subject has one page, and `docs/README.md` lists them all.

- `install.md` (what you need, first run, real agents, troubleshooting), `flow-file.md` (the files, changing
  them, the terms), `page.md` (the page, and the same from a shell), `observability.md` (the tab, figures of
  your own, Grafana), `check-on-pull-requests.md` (CLI-14), `safety.md`, `compare.md`, and `grafana/`.
- The README links to every page. A link to a file or a heading in this repository leads to one that exists.
- Verified by: `docs: every page is listed and every link leads somewhere`

### DOC-4 · Pictures of the page as it is

The pictures show the current page, light and dark, with made-up data.

- In `docs/assets/`, `<name>-light.png` and `<name>-dark.png` of the same size: `overview`, `item`, `question`
  and `observability`. Each is shown with `<picture>`, follows the reader's light or dark setting and has a
  text that says what is on it.
- The data is a made-up shop. No picture shows a real person's items or repositories.
- A change to the page that a picture shows takes that picture again, in the same pull request.
- Verified by: `docs: every picture has a light and a dark version and a text`,
  `manual: compare each picture with the page` (done on 2026-12-30; all four taken that day)

### DOC-5 · What towercab.com reads from here

The website builds its page from this repository, so the parts it reads keep their names.

- From the README: the sections Your factory is code (its first paragraph, and the first three code blocks with
  the line before each), How it works (its numbered list), Safety (its text above any table), Status (which
  mentions cost or usage), Requirements, Quickstart and Docs (the target of the website's link).
- From `docs/page.md` and `docs/observability.md`: the pictures, and the first paragraph of the latter.
- A rename here goes with a change in `MajidBabaeifar/towercab-site`.
- Verified by: `docs: the parts the website reads are there`

## Out of scope

- The documentation as pages on the website, and a video.

## Decisions

- 2026-12-30: the README had about 4,000 words, and its first command came after 350 lines. It became a
  doorway, and the rest moved to `docs/`.
- 2026-12-30: the pictures come from a version 3 flow, like the README's, so an approval offers Send back.
