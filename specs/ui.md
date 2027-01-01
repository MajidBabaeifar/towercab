# UI

Status: Live
Prefix: UI

## Purpose

One person runs many agents from this page. It answers three questions without making them read
terminals: what needs me, what is moving, and what happened while I was away. Everything an item
needs from the person can be answered where it is shown. It opens in the desktop app or a browser.

## Requirements

### UI-1 · Layout

The page is a rail of items on the left and, on the right, either the home page or one item.

- The rail can be resized by dragging its edge; the width is remembered in the browser.
- With no item chosen the right side is the home page (UI-18).
- Verified by: `manual: open serve URL; drag the rail edge`

### UI-2 · The rail

The rail lists every item under who has to act, and each row says where the item is and why.

- Top to bottom: the name, a search button (UI-22), a link to the home page with the counts of
  items that need you and items in progress, a link to Observability (UI-40), a filter field, the sections, and New item (a plain button, UI-33).
- Four sections with counts: Needs you, Working, Waiting, Done (collapsed). Needs you and the
  working sections are sorted oldest first (time in the section), Done newest first. Done leaves
  out items cancelled or dropped more than a day ago until you click `Show n older` (CLI-13). A
  section with more than 20 rows starts with 20 and has Show more (UI-35).
- A row: a state dot (UI-9), the title, a dot when it changed since you last opened it (UI-21),
  the time in its section; under it the item's key, the stage title (with `×n` when the stage was
  entered more than once) and the reason, which does not name the stage again (`build`, `running`;
  `merge`, `waits for your approval`) but does name a step or gate called something else. An item
  that waits for others (UI-31) shows only that reason, without a stage; then a thin strip with one segment per stage.
- The filter field narrows the rows by title, key, repository or stage; it is in the address (UI-35).
- A red notice when the flow file is invalid (the last valid version keeps running), an amber one
  when the running server is older than its code (CLI-7), a red one when the page lost the server.
- Verified by: `api: state lists sections and invalid banner`

### UI-3 · Creating an item

New item opens a small form: what you want, how to start, and optionally the repository and
autonomy level.

- Opened by the button, the `N` key or the palette. Fields: the request (one line is enough),
  how to start when the flow has more than one manual source (each with its own `title` and
  `description`, WF-5), a repository (typed, with the flow's `repos` as suggestions; any
  `github:<owner>/<name>` or a bare name, WF-27), and an autonomy level with its description (the
  empty choice says which level is the default, or that none is and the item is asked before every
  step, WF-20). A source's `choose` (`ask_for` in version 3) says which of the last two are asked;
  with `choose: []` the agent asks for everything. The item's header says "No level" for an item without one. Ctrl+Enter creates it and opens the item, or its agent's terminal
  when nothing was asked.
- `tcb create --line "[<level>] [<KEY>] <title>"` still creates one from a single line.
- Verified by: `cli: create line parses level, key and title`

### UI-4 · The item's header

The header says what the item is and where it stands.

- A link back to Today and the key; the title, of which a long one (a whole paragraph) shows its
  first two lines with `Show all` to read the rest, its full text also on hover; then one line of
  plain text: the state (Working, Waiting or how it ended; Needs you and Blocked are badges), the
  visit count from the second visit on, the reason when nothing is asked of you (left out when it
  only says that the current stage runs), the repository, the
  level (its description behind a hint, UI-34), the command mode (ENG-18), and the links its steps
  reported (UI-19). The stage is named only when the row of stages below does not show it.
- Under it, how the item's ticket stands (UI-53).
- Then the stages of the item's route in order, each done, current or still to come; the
  name of a stage where you decide has a hint that says so.
- At the end of the line, how long the item's agents worked and how many tokens they wrote
  (AGT-11); each agent's own count is in the Agents view.
- An Actions menu with: Try again (when blocked), Run a step again, Move to another stage, Change its
  level, Use the latest flow, Add a note, Cancel this item. Each opens a small
  form with the choices to pick from and an optional reason; none uses a browser prompt.
- Verified by: `explain: a decision says why the item is there and where each choice leads`,
  `manual: a paragraph-long title shows two lines and opens in full, light and dark`

### UI-5 · Agents and their terminals

The Agents view lists the item's agents; choosing one shows its real terminal.

- The list shows the latest session of each agent, running ones first, with its state dot, role
  and how long it has run or when it ended, and `Sandboxed` when it runs in the sandbox (SAF-7). It opens on the agent that waits for you, else a
  running one.
- When the chosen agent has asked a question through tcb, its card (UI-11) is shown in full above
  the terminal, where the question itself is only a folded line.
- The terminal fills the rest. A line above it names the agent, what it may do, whether you
  can type, and the tokens it wrote (AGT-11). An asleep or crashed session has a Wake agent or Restart agent button there; tcb never prints its
  own text into the terminal. Typing wakes a hibernated agent.
- A terminal open in several places at once (the app and `tcb attach`, say) takes the smallest
  columns and rows among them, so it reads well in each; when one closes, it grows back.
- When the flow has a coordinator and the item has not started one, the list offers to start it
  (AGT-9).
- Verified by: `manual: type in an agent's terminal`, `manual: wake an asleep coordinator`,
  `server: a terminal open twice fits the smaller viewer`

### UI-6 · Shortcuts

Keyboard shortcuts move between items and views, also while a terminal has the focus.

- Ctrl+K search and commands (UI-22); Ctrl+Shift+Y next item that needs you; Ctrl+Shift+Up/Down
  previous or next row; Ctrl+Shift+H Today; Alt+1..4 Overview, Changes, Agents, History;
  Alt+5 Artifacts, on an item that has them (UI-54);
  Ctrl+Enter sends a reply. When not typing: `N` new item, `?` lists the shortcuts.
- Verified by: `manual: shortcuts`

### UI-7 · Deep links and title

Links open an item's view directly, and the tab title counts items waiting on you.

- `#/` (Today), `#/<item>`, `#/<item>/overview|changes|artifacts|agents|history`,
  `#/<item>/agents/<session>`. Older links (`#/<item>/outputs`, `#/<item>/<session>`) still open
  the matching view. Title `(n) Towercab`.
- Before the `#`, `?filter=<text>` is the item filter; after it, `#/observability?since=<7d>&flow=<flow>`
  and its other filters are what Observability shows (UI-41).
- Verified by: `manual: deep link and title`

### UI-8 · Overview

The Overview is the item's digest: what it needs, what is new, what was asked, and what each
step produced, readable without a terminal.

- In order: the card for what needs you (UI-11); what happened since you last looked (UI-21);
  the brief (the item's description and what done means, when it has them); the conversation
  (UI-17): what you said and what the agents said, without anything a terminal sent by itself
  (AGT-14); the results.
- Results are the step runs grouped by stage entry, newest first; the two latest entries are
  open, older ones fold to one line. A run shows the step (unless the stage has the same name),
  its status unless it simply finished (running, failed, or its outcome), the actor, the try, when it
  ran and for how long, a verdict with its notes (a badge only when it is not a pass), a report's summary as formatted text with its other fields under
  it, its error, and a link to its terminal.
- Text agents write is shown formatted (paragraphs, lists, bold, code, links) and long text is
  folded until asked for. It is built as elements, never as HTML, so nothing in it can run.
- Verified by: `manual: read a verdict and a report on the Overview`,
  `input: a stored entry full of terminal reports reads clean`

### UI-9 · State dots

One set of dots for items and sessions shows who has to act.

- Amber: needs you. Indigo: working. Hollow: waiting or quiet. Green: done. Dashed: asleep. Red:
  stopped unexpectedly. The dots do not move and have no halo (UI-33); each has its state as a label.
- A session needs you for as long as its terminal shows one of its adapter's prompt patterns (AGT-2)
  and no longer: once the prompt is answered, its item leaves Needs you and the page hears it within
  a second.
  - tcb decides from what the screen shows now (`Live.screen()`, ENG-22), never from the raw output,
    so a prompt stays found however long the agent redraws around it (Claude Code blinks a dot).
  - Only the last 12 rows with text count (`PROMPT_ROWS`, `atPrompt` in `src/engine/ops.ts`): a
    prompt ends in its question, choices and hint. The same words higher up, such as a file the agent
    printed, are not a prompt. Spaces are ignored and patterns are case-insensitive regexes.
  - The one test everywhere: an item's section and reason, the coordinator's, the step timer
    (ENG-19), the session dots, the coordinator's inform about a child's prompt (UI-13) and the
    dialogs tcb closes (AGT-10).
- Verified by: `sessions: a waiting Claude prompt is detected even without spaces`,
  `sections: a prompt stays in Needs you while the terminal only redraws`,
  `sections: an answered prompt leaves Needs you at once`,
  `sections: text that only mentions a prompt higher up is not one`,
  `sections: only the bottom of the screen can be a prompt`

### UI-10 · Desktop app

`tcb app` opens the page in its own window, where every key reaches the terminal.

- An Electron window (`desktop/main.mjs`; `electron` is an optional dependency) around the same
  page. It starts the server first when none runs (as `tcb start`). It has no menu, so keys such as
  Ctrl+W, Ctrl+T and Ctrl+R reach the focused terminal instead of a browser.
- It only shows tcb's own local address; any other link opens in the system browser. No Node in the
  page (context isolation, no node integration).
- When an item newly needs you, the app shows a system notification (the browser page does too,
  once notifications are allowed; the rail offers to turn them on). Clicking it opens the item.
  - It goes away as soon as the item no longer needs you, wherever you handled the item: in the window, in a
    browser, in a terminal or on GitHub. If the item needs you again later, you get a new one. Items that
    already need you when Towercab opens are not announced.
  - `desktop/notices.mjs` decides this, for the window and for the page in a browser. In the app the page hands
    its whole Needs you list to the window (`window.towercab.needsYou`, the only bridge, in `desktop/preload.cjs`)
    and the window owns the notifications, so it can take them back after the page was loaded again.
  - Closing the window or the browser's page takes its notifications back, since nothing could do so later.
    GNOME also removes them when the window died, so none are left from before a restart.
- `tcb app` never ends in silence. It waits up to 5 seconds for the window to show the page
  (`desktop/main.mjs` writes the file named by `TCB_READY_FILE` once it does) or for Electron to exit.
  - Window up: it returns at once, exit 0, as before.
  - Electron missing, failing to start or exiting first: it opens the same address in the default
    browser (`xdg-open`, `open` on macOS, `start` on Windows) and says in plain sentences that the
    window could not open and what to do. When no browser opens either, it prints the address and
    exits 1; that is the only failure.
  - Neither within 5 seconds: Electron is left to start, and it prints the address to open if no
    window appears.
- Each home has one window. Starting the app again while it is open brings that window to the front
  and opens no other; `tcb app` returns at once, exit 0.
  - `desktop/main.mjs` takes Electron's single-instance lock in the home's own folder `run/window`
    (`TCB_LOCK_DIR`), so homes do not share it. A start that finds it taken passes its address and
    `TCB_READY_FILE` to the open window over the lock's private socket and exits 0. The open window
    writes that file, which is what `tcb app` waits for; with no answer in the 5 seconds, the browser
    opens as above for an Electron that exited.
  - The open window is restored if minimised, shown and focused. If it does not have the focus half a
    second later, because the desktop does not allow it, it asks for attention (`flashFrame`) until it does.
  - The page stays as it is. It is loaded again only when the address or token changed, or when the
    page had failed to load or its process had died.
  - Closing the window releases the lock, and a lock left by a crash is taken over, so the next start
    opens a window as usual.
- When the cause is AppArmor (Electron died of its sandbox: `SIGTRAP`, or `sandbox` in what it
  wrote; on Linux with `kernel.apparmor_restrict_unprivileged_userns = 1` and no profile under
  `/etc/apparmor.d` naming this Electron binary), the message says so and gives the
  profile that allows user namespaces for exactly this binary (`profile towercab-electron
  "<real path>" flags=(unconfined) { userns, }`) and the one command that installs it with `sudo tee`
  and `sudo apparmor_parser -r`. Towercab never runs `sudo` or changes a system setting, never starts
  Electron with `--no-sandbox`, and never suggests turning the restriction off for the whole system.
- What Electron writes goes to `run/app.log`, which the message names. The address goes to
  Electron in `TCB_URL`, not on its command line, and the token is taken out of the log after a
  failure; it is printed only as part of the address the person needs. Electron's own warnings are
  written without addresses, since they name the page that did not load.
- The window carries Towercab's own name and icon in the dock, the window switcher and the app
  list. `desktop/main.mjs` calls `app.setDesktopName('towercab.desktop')` before the app is ready, so
  the window's app id is `towercab` (Wayland finds a window's icon only through the `.desktop` file
  named after its app id), and names the app and window Towercab; the page's stored settings stay
  where they were (Electron's `userData` folder is still `tcb`).
- On Linux, before it starts the window, `tcb app` makes sure the person's own data folder
  (`$XDG_DATA_HOME`, else `~/.local/share`) holds `applications/towercab.desktop` and
  `icons/hicolor/scalable/apps/towercab.svg`, a copy of the page's icon `ui/public/favicon.svg`.
  - The entry has `Name=Towercab`, `Icon=towercab`, `StartupWMClass=towercab`, `Terminal=false`,
    `StartupNotify=true` (the desktop then passes the start the permission to raise the window), the
    line `X-Towercab=true` that marks it as Towercab's own, and an `Exec` that runs `tcb app` with absolute paths to node, `tcb` and the `--home` it was started with, each quoted by the
    Desktop Entry rules (spaces, `%`, quotes, backslashes).
  - The entry keeps the PATH `tcb app` was started with, so a server started from the app list
    finds the same tools (node, npm, `claude`, `gh`) as one started from a terminal, not the desktop
    session's shorter PATH: `Exec=env "PATH=<that PATH>" "<node>" …`, quoted by the same rules, with
    the folder of the node binary added in front when it is missing. Started from the entry, the
    PATH is the recorded one, so the entry stays the same: it neither shrinks nor keeps growing.
    When terminals have different PATHs, the last `tcb app` from a terminal wins. So Towercab can also be started from the
    app list and pinned; started there, with no terminal, a window that cannot open still opens the
    browser as above.
  - A file is written only when its content differs. A `towercab.desktop` without the mark is never
    overwritten (nor the icon beside it). A folder that cannot be written is skipped in silence and
    never stops the window. Nothing is written outside the data folder, nothing with `sudo`, nothing
    on macOS or Windows, and the token never goes into the entry.
- Verified by: `desktop: a notification goes away when its item no longer needs you, and comes back when it does`,
  `desktop: a click on a notification opens its item in the window`,
  `desktop: the window keeps to tcb's own address`, `manual: tcb app opens and a terminal gets Ctrl+W`,
  `desktop: tcb app puts Towercab's entry and icon in the person's data folder`,
  `desktop: tcb app keeps a towercab.desktop it did not write and never stops for a folder`,
  `desktop: the entry starts tcb app with the PATH of the terminal it was last started from`,
  `manual: on Linux the window shows Towercab's icon and name in the dock`,
  `desktop: tcb app returns once the window is up`,
  `desktop: a second start raises the open window and ends well`,
  `desktop: a second start that gets no answer from the open window opens the browser`,
  `desktop: the open window loads again only when the address changed or the page is gone`,
  `desktop: the window's lock is the home's own and is released when it closes`,
  `desktop: a warning about a page that did not load names no address`,
  `manual: tcb app with a window open, also minimised, brings it to the front`,
  `desktop: tcb app opens the browser and says how to allow the window when AppArmor stops it`,
  `desktop: tcb app prints the address and fails only when nothing opens`

### UI-11 · The card that says what needs you

When an item needs you, one card says what is asked, by whom and why, and takes the answer.

- The server computes it as `attention` in the item view (`attentionOf`): `kind`, `what` (a
  headline), `who`, `why` (the text behind it), `session` (the agent involved), `decision`,
  `choices` (id, label, which one is the usual yes), `comment_for` (choices that need a note) and
  `reply` (a written answer is taken). The kinds, in this order: `blocked`; `prompt` (an agent
  stopped at a permission prompt in its terminal, UI-9); `approval`; `person` (where next);
  `proposal`; `held`; `question` (an agent asks); `ask` (the coordinator asks); `interview`;
  (a form for what the flow needs before work starts, ENG-16); `talk` (a step that must talk with
  you first); `idle` (an agent gone quiet); `other`.
- The same card is shown on the home page and at the top of the item's Overview.
- Verified by: `coordinator: a relayed answer closes the question, is recorded and clears the box`,
  `explain: an output says what it meant for the item`

### UI-12 · The card goes away once you have answered

As soon as your answer is taken, the card goes away and a short confirmation says what happened.

- The card shows only what is still open. The page reloads on every change; a confirmation
  (`Approve: <title>`, `Reply sent to <agent>`) appears for a few seconds.
- Verified by: `coordinator: a relayed answer closes the question, is recorded and clears the box`,
  `coordinator: on demand, an item starts without one and its question reaches the person at once`

### UI-13 · You talk only to the coordinator

Removed: replaced by UI-16 and UI-17. Answers go straight to the agent that asked and are kept in
the item's history, so they no longer pass through a coordinator.

### UI-14 · Other agents show their outputs first

Removed: an agent's results are on the Overview (UI-8) and its terminal in Agents (UI-5).

### UI-15 · Results explain themselves

Each result says which step produced it, when, and what it meant for the item.

- Under each run, one sentence from the server (`runMeaning`): what the step did (`It finished`,
  `It gave the verdict fail`, `It ended with question`, `It failed (…)`) and what followed (`so
  the item went to Review`, `so Towercab tried it again`, `Build ran again`, `the item was done`,
  `Build is still open`, or a later operator move with its reason). A running step says `Still
  running; <stage> goes on when it finishes.`
- Verified by: `explain: an output says what it meant for the item`

### UI-16 · Answer where you are asked

Every decision and question can be answered on its card, without opening a terminal.

- An approval, a where-next decision, a proposal or a held agent shows one button per choice,
  labelled with where it leads (`Rework → Build`). A choice that needs a note opens a text field
  first; any choice can carry one. The card also shows what you are deciding on: the last report,
  the last verdict with its notes, the reported links, a link to the changes and one to
  the artifacts when the item has any (UI-54).
- A question shows a reply field. When the question lists two to five options (`1. …`, `(a) …`),
  each is offered as a button that puts it into the reply. The reply goes to the agent that asked
  (`POST /api/items/<id>/answer`, also `tcb answer`), which closes the question.
- An interview shows a form with one field per missing detail and Start work; the coordinator
  can ask instead.
- An agent that has gone quiet shows what it said last (UI-57) and offers `Tell it to carry on`; a blocked item offers `Try again`.
- A permission prompt is never answered from the card: it links to the agent's terminal, where
  only the person answers it.
- Verified by: `coordinator: on demand, an item starts without one and its question reaches the person at once`,
  `coordinator: tcb_decide settles an approval with the owner's words`

### UI-17 · Talk to any agent, and it is kept

You can write to any running agent of an item, and what you tell it is part of the item's history.

- The question open in the card (UI-11) is not repeated in the conversation until it is answered.
- The Overview's conversation lists, oldest first, what agents asked, what was answered, the
  notes you wrote with decisions, what a coordinator passed on, and what you told an agent. Under it, a field sends a
  message to a running agent (`POST /api/sessions/<id>/tell`); with several running, you pick one.
- Every agent's terminal takes typing from the page. A line you send there, a reply or a message
  is stored as a `relayed` event `{from: 'you', to, text}`; a message of several lines is pasted as
  one, so the agent does not get the first line alone. For `talk: required` it counts as the
  person talking to the agent.
- A line is what the person typed (AGT-14), never what the terminal sent by itself. An answer
  picked in a menu of the terminal, a single key and Enter, is kept as keys (`keys: true`) and not
  shown as a message. It still answers an open question, as any line does: the agent's question
  closes and the coordinator's ask is settled (UI-12). This is for typing in a terminal only: a
  reply sent from the page (a card or the field under the conversation) or with `tcb answer` is
  marked `page: true` and always shown, however short.
- For an agent that talks with the person in its terminal (`talks_to_me`, `talk: required`) on the
  `claude` adapter, the conversation also shows what the agent said, so a short answer has its
  question before it: the text of its replies from the conversation file Claude Code keeps (AGT-11),
  not its thinking, tool calls, sub-agents or the prompt tcb wrote. It is kept with the session
  when the session ends (`flags.said`, the latest 60 messages), since the file can disappear. Long
  messages are folded. An agent without such a file shows as before.
- Verified by: `server: the page types into any agent, and it is kept in the history`,
  `talk: what an agent that talks with you said is part of the conversation`,
  `input: a one-key answer closes the question and is not shown as a message`,
  `input: a one-character reply sent from the page is shown`,
  `coordinator: on demand, an item starts without one and its question reaches the person at once`

### UI-18 · Home: Today

The home page is what you read when you come back: what needs you, what is moving, what finished.

- A summary in short sentences (`3 items need you. 2 items are in progress. 4 finished since you last
  looked.`), and under it a link to Observability (UI-40). Then Needs you: the card of every such item
  (UI-11), answerable in place; the main choice of the first card is the page's one filled button. Then In
  progress: each item with its stage, reason, the last thing an agent did and its stage strip.
  Then Recently finished: up to eight, each with its last report and first link.
- At the bottom: agents running out of the most allowed, steps waiting for a slot, when each
  polled source was last checked (or why it failed), and the flow's name and version.
- When you come back, While you were away lists what happened across items since
  you last looked at this page, the latest eight first (UI-35): items that finished, failed or were blocked, and verdicts.
  What waits for you is left out, since its card is right below.
- `GET /api/state` carries it: `inbox` (full item views), `running` and `finished` (briefs),
  `feed` and `system`.
- Verified by: `explain: the history reads as sentences, with links and the last summary`

### UI-19 · An item at a glance

Lists show the last thing an item reported and the links it produced.

- `summary` is the `summary` of the item's latest passed report. `links` are the web addresses
  found in its steps' outputs, newest first, each once, at most six, labelled `Pull request #n`
  or `Merge request !n` when they are one, else by host.
- Verified by: `explain: the history reads as sentences, with links and the last summary`

### UI-20 · History

The History view tells what happened to the item as sentences, newest first, grouped by day.

- The server writes it (`activityOf`): who (`you`, an agent, or tcb), what, a tone (good, bad,
  yours, a question) and the longer text behind it (a question, an answer, a failure), folded.
  Bookkeeping events (repository syncs, polls) are left out. `tcb log` still shows every event.
- What you told an agent and its answers read as the conversation does (UI-17): clean of terminal
  reports (AGT-14), with what an agent that talks with you said (`<agent> said`) in its place,
  and without menu picks.
- Verified by: `explain: the history reads as sentences, with links and the last summary`,
  `input: a stored entry full of terminal reports reads clean`,
  `talk: what an agent that talks with you said is part of the conversation`

### UI-21 · Since you last looked

Opening an item shows what happened since you last opened it.

- The browser remembers when you last looked at each item and at the home page. The Overview
  lists up to six things others did since then, with a link to the rest; a row in the rail has a
  dot while it has changes you have not seen.
- Verified by: `manual: leave an item, let it move, open it again`

### UI-22 · Search and commands

Ctrl+K opens one field that jumps to any item or runs a command.

- It lists Today, Observability (UI-40), the next item that needs you, New item, the theme switch, notifications, the
  shortcuts, the open item's actions, and every item with its key and stage. Typing narrows it;
  arrows and Enter choose; Escape closes.
- Verified by: `manual: Ctrl+K, type part of a title, Enter`

### UI-23 · Changes

The Changes view shows what the item changed, file by file, grouped by repository (UI-52).

- The files that differ from the base branch, each with lines added and removed and its diff,
  folded when there are more than twelve. The first 20 files and 400 lines of a file show at once. An item whose workspace is gone points to its links.
- Verified by: `manual: open Changes on an item with a workspace`

### UI-24 · Light and dark

The page has a dark and a light theme.

- It follows the system until you switch it with the button in the rail or the palette; the
  choice is remembered in the browser. Terminals stay dark in both.
- Verified by: `manual: switch the theme`

### UI-25 · Narrow windows

The page stays usable in a narrow window, such as half a screen.

- Under 820 px the rail becomes a drawer opened by a button at the top right, which also shows
  how many items need you; choosing an item closes it. Cards and tables stack in one column.
- Verified by: `manual: narrow the window to half the screen`

### UI-26 · The next thing that needs you

When the item you are on needs nothing from you and others do, a bar on top names the next one.

- It shows how many other items need you and the title of the oldest; clicking it, or
  Ctrl+Shift+Y, opens that item. It is not shown while the open item still needs you.
- Verified by: `manual: answer an item while another waits`

### UI-27 · Several repositories on the page

An item with several repositories shows its changes and links per repository, and says when only
some of its pull requests are merged.

- The header lists the repositories in merge order, each with its pull request and "Merged" or "No
  changes". Once one is merged, every pull request that is not shows a red "Not merged".
- Changes has a group per repository (UI-52), in merge order.
- Today and the sidebar's search know an item by each of its repositories. Its row on Today links
  their pull requests only, and in a narrow window puts them under the title and summary. The card that needs you
  names the repository on each link (`shop #12`), and history on each merge.
- `GET /api/items/<id>` adds `repos: [{name, pull_request, state}]` (`open`, `merged`, `unchanged`, or
  null before the pull requests are opened), and `tcb diff` starts each repository's part with
  `# <name>`. An item with one repository has neither.
- Where a repository is asked for, a line says how to name several.
- Verified by: `server: the changes and links of an item are kept apart per repository`,
  `manual: open an item with several repositories, half merged, at phone and desktop width`

### UI-52 · Which repository each change is in

Changes groups the files by repository, also when the item has only one, and says how much changed in each.

- Each group starts with the repository's name, a link to its pull request once there is one, the number
  of files, and the lines added and removed. A repository without changes says "No changes" in place of
  the numbers. The total of the item is on top only when it has several repositories.
- A click anywhere on that line but the link folds the whole repository and opens it again; which files
  were open stays as it was. "Open all files" also opens the folded repositories.
- `GET /api/items/<id>/diff` answers `{diff, repos: [{name, diff, pull_request}]}`, worked out when asked, so
  items from before this have it too. With one repository, `pull_request` is the one Towercab opened, else
  the newest pull or merge request in a repository of that name among the item's links (UI-19). An item
  without a repository has an empty `repos`.
- Verified by: `server: the changes of an item name their repository and its pull request`,
  `server: the changes and links of an item are kept apart per repository`,
  `manual: open Changes with one and with several repositories, one unchanged, fold one, at phone and desktop width`

### UI-29 · Schedules on the page

Where you start work, each schedule says when it runs next and can start its item at once, and an
item a schedule started says so.

- The home page has a Schedules block (when the flow has version 3 schedules, WF-30), and New item
  lists them under "Or start a schedule now". Each shows its name, its `every` as written,
  the next run in words (`Next: Today 14:30`, `Tomorrow 09:00`, `Monday 09:00`, `Monday 4 January
  09:00` beyond a week), or `Paused`, why its last run could not start, and a skipped run
  (ENG-31). Start now makes the item and opens it.
- The item's header says `Started by the schedule <name>`, and its history starts with the same
  sentence instead of `Created`.
- `GET /api/state` carries them in `system.schedules`; `tcb status` lists them under `schedules`
  with `paused`, `next_words` and `skipped` besides ENG-23's fields. A version 2 schedule shows as
  before.
- Verified by: `schedule: the page shows the next run in words and who started a task`

### UI-30 · How it's going

Removed: replaced by the Observability tab (UI-40..UI-49).

### UI-31 · The order shows

The page says what an item waits for, and what waits for it.

- A waiting item sits under Waiting (ENG-33); in the rail, on Today and in its header, each item in
  its reason links to that item, and a ticket without an item to its own page (WF-38). In `WI-5, which
  wrote 'Export orders', which is not merged yet` (ENG-44), `WI-5` links to that item and the rest to the
  ticket's item or page. Runs after links the same way.
- Its Overview has a block Order: Runs after (each item with how it stands) and Waits for this (the
  items that still wait for it). An item without an order has no such block. The server sends
  `waits_for`, `runs_after` and `waited_by` only when there is something in them.
- Verified by: `order: the page is told what an item runs after and what waits for it`,
  `order: an item that wrote a ticket links to itself, and the ticket to its item or page`,
  `manual: the reason of a waiting item opens the item it waits for`

### UI-32 · Setting the order on the page

You can say what an item runs after when you make it, and set or change it while it waits for
others or for its first place (ENG-52).

- New item has an optional field Run after, with the unfinished items to pick from, and tickets without
  an item (UI-51); several can be picked and removed again. With nothing to pick there is no such field.
- The field opens a list that is exactly as wide as itself, over the page and inside the window. Typing
  narrows it by title or item number; an item whose number is what you typed comes first.
- A title in the list takes at most two lines. The row under the mouse or reached by keyboard shows its
  whole title in place, over its neighbours, so no row moves. On a screen without a mouse (`hover: none`)
  every title is whole. The title of a picked item wraps.
- A title taller than the list scrolls in place, with the wheel or the arrow keys, before the list goes on.
- A click picks the item whose title you see there. Only the arrow keys and typing scroll the list to the
  chosen row; Show more and news from the server leave it where you scrolled it.
- The arrow keys, Enter and Escape work in the list; Escape or a click elsewhere closes only the list, not
  the dialog. The field is a `combobox` and the list a `listbox` with a label.
- While an item waits, its Actions menu and the palette have Change what it runs after (the same
  field, filled with the list as it is) and Start now. A refusal, such as a circle, shows in the form.
- Change its level, in the same menu, opens on the level the item has. If the flow does not have that
  level, none is chosen.
- Verified by: `order: the page is told what an item runs after and what waits for it`,
  `ui: typing in Run after finds items by title or number`,
  `ui: Change its level opens on the item's level`,
  `manual: Run after in New item and in the Actions menu, with long titles, by mouse, keyboard and touch, at 1280 px and 360 px, light and dark`,
  `manual: scroll the Run after list, make an item with tcb, then click a row; type a letter, scroll to the end and press Show more`

### UI-36 · Towercab itself

Removed: replaced by UI-49.

### UI-37 · How it's going, from anywhere

Removed: replaced by UI-40.

### UI-40 · Observability

The Observability tab, one click away in the left column, shows where the flow is stuck and why, in
seven panels from "where" to "why".

- `#/observability`, linked in the rail right under Today, under Today's summary and in Ctrl+K; the
  rail marks it while it is open. It reads `GET /api/stats` (MET-60) when it opens and when a filter
  changes, and starts no measuring. It says when it was read, and a button reads it again.
- The panels are A Where is it stuck, B Where does the time go, C Is work piling up, D Why does work
  come back, E Am I the bottleneck, F What happened after merge, G Towercab itself; the letters are for
  this spec only. Each starts with
  its sentences (MET-46), then its charts, then its other figures; a title's hint (UI-34) says what the figure means and
  its name in the playbook.
  Every text comes from the server, so `tcb stats` (CLI-18) says the same.
- A figure without data is in a folded list at the end of its panel, "Not measured yet", which says
  what is missing and how to supply it (MET-75).
- Verified by: `cli: stats shows the panels of the Observability tab from the server`,
  `manual: open Observability, choose a filter, click a box, a bar and a point`

### UI-41 · One time range and one row of filters, in the address

One row at the top holds the time range, the flow, the level, the repository and the agent, for the
whole page, and the address holds what is chosen.

- Ranges: 7, 30 and 90 days, and since the flow last changed. A filter with a single choice is not
  shown. The address is `#/observability?since=7d&flow=…&level=…&repo=…&agent=…`, without what was not
  chosen, so it can be kept as a bookmark, and the browser's back button undoes a choice.
- A panel or figure that does not follow a chosen filter says so (MET-61).
- Verified by: `page: the time range and the filters are part of the address, and old links still work`

### UI-42 · The flow as a diagram

Panel A draws each flow as its steps, one box each under the owner's names, with arrows back to
where work returns.

- A box has the items there now, the usual time and the share sent back. The bottleneck has a thick
  border and the word "Bottleneck", and its sentence (MET-64) stands above. An arrow back has the
  number of times on it; it is thicker the more often.
- Clicking a box lists the items there now and what each waits for; clicking an arrow or the share
  lists the items sent back.
- In a narrow window the steps stand below each other and the arrows are a line of words under the
  box.
- Verified by: `page: the steps stand side by side when they fit, and arrows back do not cross`,
  `manual: open Observability, choose a filter, click a box, a bar and a point`,
  `manual: open Observability in light, dark and at 400 px wide`

### UI-43 · Charts that read easily

The charts are plain lines and bars with their unit, a legend for more than one series, and each
value on hover, focus or touch.

- B: a bar per stretch of time and a bar per step, split in the four parts. C: items in each step on
  top of each other, agents at once, and the share sent back by agents at once. D: the share sent
  back per step over time as one small chart per step, from where to where, and the reasons with
  their originals. E: per approval the middle half, the median and the slowest wait, and beside it
  how often it was approved as it was. F: per stretch of time the pull requests merged, closed and
  reverted, with the other figures.
- `ui/src/plot.ts` works out the shapes, without a chart library.
- Seven steps have a color of their own, in the order of the flow; more are drawn as "Other steps".
  Colors stay with their step whatever the filter. Color is never the only sign: every series is
  named in the legend and in the values.
- Every chart has its numbers as a table, one click away.
- Verified by: `page: steps keep their color and place, and the eighth and later ones share a band`,
  `page: an axis ends at a round value above the highest`,
  `manual: open Observability in light, dark and at 400 px wide`

### UI-44 · The items behind a figure

Clicking a bar, a point, a box or a figure opens the list of the items behind it, each a link to the
item.

- The list says what was clicked. It closes with Escape. Buttons, so the keyboard reaches them too.
- Verified by: `manual: open Observability, choose a filter, click a box, a bar and a point`

### UI-45 · Changes of the flow on the charts

A thin dashed line on every chart over time marks when the flow or an agent's instructions changed
(MET-62), and says what changed.

- The changes are also listed in words under the filters.
- Verified by: `manual: change a prompt, open Observability and read the mark`

### UI-46 · Light, dark and narrow

The tab is readable in light and dark and as narrow as a phone.

- The chart colors are chosen for each theme and checked for color blindness and contrast. Charts
  take the width there is and keep the size of their words; the page never scrolls sideways.
- Verified by: `manual: open Observability in light, dark and at 400 px wide`

### UI-47 · No items, or few

With no items the tab says that it fills by itself; with fewer than five behind a figure it shows
counts in place of percentages and trends (MET-45).

- A chart over time of fewer than five items is replaced by its counts. Panel G shows also with no
  items.
- Verified by: `metrics: under five shows counts and no trend`,
  `footprint: the section comes with no tasks and no readings, from the server and in tcb stats`

### UI-48 · Old links still work

A link to How it's going (`#/stats`) opens the Observability tab.

- Verified by: `page: the time range and the filters are part of the address, and old links still work`

### UI-49 · Towercab itself, small and last

The last panel shows how much CPU and memory Towercab itself and the agents use, small and apart from
the flow's figures, and says that no filter but the time range applies to it.

- First the sentences (MET-52), then four small line charts, one line each: CPU and memory of
  Towercab's own part (server and helpers), and of all agents together. The table with a row for the
  server, the helpers, all agents and each running agent (now, usual and highest, MET-51) is folded
  below.
- A line shows averages of about 200 equal stretches of time at most, each of at least five minutes.
  Time without readings is a gap; no agents running is a true zero. The axis covers the chosen
  range, or the time since the first reading when that is shorter.
- The page shows what was read when it was opened; it asks for no reading. Below the table it says when
  the last reading was, and the hint there (UI-34) says how the figures are counted.
- Verified by: `footprint: the charts have hours or days on the axis and one point per stretch`,
  `footprint: the section comes with no tasks and no readings, from the server and in tcb stats`,
  `manual: open Observability in light, dark and at 400 px wide`

### UI-51 · Waiting for work that has no item yet

Run after also offers the tickets that have no item yet, each with why.

- They come after the unfinished items, in New item and in Change what it runs after (UI-32), with the
  title and under it the reason in grey: `not merged yet`, `parked (priority 3)`. Typing finds them by
  title or id. A picked one keeps its reason.
- `GET /api/state` has them as `tickets: [{id, key, title, why}]`, only when there are any: what the
  flow's sources listed when last read, without the tickets that have an item and those with
  `offer: false` (WF-38). `id` is `<source>:<ref>` (ENG-43).
- Verified by: `order: the page is offered the tickets that have no item yet, with why`,
  `manual: pick a ticket without an item in New item and in Change what it runs after, and open its link from the reason, at 1280 px and 390 px`

### UI-54 · The artifacts of an item

An item whose steps made files for you (ENG-48) has an Artifacts view, where you can open, copy and
download each of them.

- It stands next to Changes and only on an item that has or had artifacts; its address is
  `#/<item>/artifacts`. Each artifact shows its name (its path in the workspace), the step that made it and
  Download; with several repositories they are grouped by repository.
- A picture (PNG, JPEG, GIF, WebP, AVIF, SVG) is shown and opens in full size. Text is shown as text, also
  HTML, and Copy copies the file's text exactly. Markdown is shown formatted, and Copy gives its source:
  headings, tables (scrolling in their own box), nested lists that keep their numbers, quotes, rules, code,
  bold, italic, and front matter as code. Only `-`, `*`, `+`, `1.` and `1)` start a list. A picture in it is
  named, and linked when it has a web address, but never loaded.
  Anything else shows its size.
- A file that was not kept is named with the reason. When the artifacts were removed, one sentence says so.
- Nothing in an artifact can run in the page: a picture is only ever an `<img>`, and Markdown is built without
  HTML. `GET /api/items/<id>/artifacts` lists them and `/artifacts/<artifact>` gives one (`?download=1` as a
  download), with the token like everything else (SAF-1), as `text/plain` unless it is a picture or unknown,
  with `nosniff` and a content security policy that allows no scripts and gives it an origin of its own.
- Verified by: `server: an artifact is served as it is, and nothing in it can run`,
  `page: the artifacts have an address, and Copy gives the text exactly`,
  `page: a Markdown file keeps its tables, lists and quotes, and loses no text`,
  `engine: only the last finished items of a flow keep their artifacts`,
  `manual: open, copy and download a picture, a text and a Markdown file at 375 px and at desktop width`

### UI-33 · The page looks calm

Colour and badges mean that something needs you or went wrong; everything else is plain text.

- No text in capitals, nothing that pulses, no halos, gradients or coloured left borders, and no
  bordered box inside another. A field or button in a card keeps its outline.
- Amber is for what needs you and red for what went wrong, each with words beside it: colour is never
  the only sign. The state dots (UI-9) keep their colours and shapes. Links, focus and the filled button
  use the accent; the added and removed lines of a diff are tinted and the charts (UI-43) and the bottleneck's border (UI-42) keep their
  colours. What is selected or done is shown in gray.
- Each view, and each dialog, has at most one filled button. On Today it is the main choice of the
  first card; on an item, that of its card, else Send message. New item is a plain button.
- Verified by: `ui: the page has no capitals, movement, gradients or coloured left borders`,
  `manual: open every view at 375 px and at desktop width, light and dark, with a long list and with nothing to show`

### UI-34 · The page says only what you need

Text you can act without is left out, and each thing has one name.

- A second explanation that is still useful is behind the words it explains (dotted underline). It opens
  by click, tap or keyboard over the page, inside the window, and closes with Escape or a click elsewhere.
- Facts side by side are kept apart by spacing or put in a short sentence, never joined by "·". This
  includes the sentences the server writes for the page and for `tcb stats`.
- A button names its action (`Create item`, `Change level`, `Send message`).
- One piece of work is an item everywhere on the page, never a task or a thing. A schedule's `task:`
  setting and the field names of the API keep their names.
- Verified by: `ui: facts are not joined by a dot, and an item is called an item`,
  `metrics: the first sentences say what stands out`, `manual: tap a chart's title in Observability on a phone`

### UI-35 · Long lists and links

A long list starts short, and the address says what you see.

- Lists start with a part and have Show more: a rail section (20), cards, items and schedules on Today
  (8 each), history (30 entries), stages in the results (6), messages (the latest 10), changed files
  (20), the lines of a file's diff (400), agents (10), artifacts (10 for each
  repository) and the text of one (60 lines or about 6000 characters), the bars of a chart by row (12), reasons (8), the
  items behind a figure (20), search (40) and the items to run after (40).
  The open item and the chosen agent are always among those shown.
- The item filter and the filters of Observability (UI-41) are in the address (UI-7), so a reload or a shared
  link shows the same view. The filter stays while you move between items, also
  with the browser's Back and Forward.
- A row that opens something opens it wherever you click; a link or button inside the row does its own.
- Nothing changes its place or size under the mouse; a menu closes by a click elsewhere or Escape.
- Verified by: `ui: the item filter is read from the address and kept in it`,
  `page: the time range and the filters are part of the address, and old links still work`,
  `manual: filter the items, open one, reload, go back; show more of a long history`

### UI-53 · An item says how its ticket stands

One line on an item says whether its ticket is up to date, and Cancel this item says whether the
ticket closes too.

- The line is under the header, on the newest item of a ticket whose plugin takes changes back
  (WF-39): `The ticket is up to date`, `The ticket update is on its way` (with a link to where),
  `The ticket is not updated yet` (with the last error), `The ticket was not updated` (with the
  reason), `The ticket and this item differ in level`, `The ticket was closed as dropped, unlike this
  item` (or `…, but WI-1 finished` when an older item did), `The ticket is still open` for an item that ended before (CLI-20), or `The ticket is closed`
  for an item that kept working. The line is left out while the card about a closed ticket is open (ENG-47). Only a refusal and a difference are badges.
- Try again is there after an error, a refusal or a conflict, and sends the change again (ENG-45).
- The form of Cancel this item ends with `Its ticket closes too.`, `Its ticket stays open.` or `Its
  ticket is closed already.`
- `tcb show` prints the same line, and the command to try again.
- Verified by: `tickets: a refusal waits for the person`,
  `tickets: a ticket closed while its item is at work asks the person`,
  `tickets: a change on its way is asked about at each check until it is done`,
  `tickets: a plugin says which changes it handles, and one without update works as before`,
  `manual: open an item whose ticket was refused, press Try again, and open Cancel this item, phone and desktop width, light and dark`

### UI-56 · After an unexpected stop

When Towercab starts again after it stopped without you asking, Today says since when it was off, until
when, and which schedules were due in that time.

- One line under the summary, for example `Towercab was off unexpectedly from today 04:26 until 13:20. Due
  then: signals (09:00).`, with Dismiss beside it. It stays until you dismiss it. If Towercab stopped more
  than once before that, `Towercab was off unexpectedly:` is said once, with a short row per stop under it, newest
  first (`today 04:26 until 13:20. Due then: signals (09:00).`): three, then Show more (UI-35). The latest
  five are kept, and Dismiss clears them all.
- The stop was asked for when it came from `tcb stop`, `tcb restart` or Ctrl+C in the terminal of `tcb serve`.
  The first two write the server's pid to `run/stop` before they send the signal. A signal from elsewhere, a crash, a
  kill or a power cut is unexpected. The desktop app never stops the server.
- The server notes that it is alive every 15 seconds and when it stops (`meta.alive`), so the time it went
  off is at most 15 seconds early. The first start with this version says nothing.
- A schedule is listed once, with its latest due time in that period. Paused schedules, and those new or changed
  since, are left out. Towercab catches up on them as after any start (ENG-23, ENG-31).
- `GET /api/state` and `GET /api/status` carry `off: [{ from, until, due: [{ source, at }], text }]`, newest first,
  with the row as `text`; `POST /api/off/dismiss` clears it. `tcb status` prints the same.
- Verified by: `schedule: after an unexpected stop the page says since when Towercab was off and what was due`,
  `cli: status says when Towercab was off unexpectedly`, `manual: kill the server, start it, dismiss the line on Today`

### UI-57 · A quiet agent's card shows what it said last

The card of an agent that has gone quiet shows the last thing the agent said, in full, above the reply
field, so you can answer without opening its terminal.

- `attention.said` is the text of the agent's last message, without its thinking and tool calls, from
  the conversation file Claude Code keeps (AGT-11). The card shows it as formatted text under `It said last`,
  folded with Show all when it is long.
- When a command of the agent hangs (AGT-16), the card says so above that: `A command it started 3 h ago
  writes nothing.`
- For other adapters, or before the first message, the card says that the agent is running but has not
  written anything for a while.
- Verified by: `busy: the card of a quiet agent shows the last thing it said`,
  `manual: open Today with a quiet agent, phone and desktop width, light and dark`

### UI-58 · Where the work runs

An item with an agent in the cloud says so, links to its session, and shows its question like any other.

- The agent's line reads `Runs in Claude's cloud` with the link `Open session`, and says when Towercab last
  heard from it (AGT-18). It is plain text, no badge. An agent on this computer has no such line.
- A question is the usual card with a reply field (UI-16); the answer goes to the session.
- The card of a session that is silent, gone or did not start says what is known and offers `Open session`,
  `Ask for its report`, `Wait longer`, `Start again` and `Run on this computer`, each only where it can work.
  `Run on this computer` says first that the project's code will then run here (SAF-10). After it or `Start again`,
  the agent's line keeps a link to the old session until the step ends, with the words to stop it there.
- The card of an item with an agent that cannot work in the cloud (WF-46) names the agent and offers `Run on this
  computer` and `Cancel this item`.
- There is no terminal for a cloud agent. In its place are the tasks and messages Towercab sent, and the link.
- The card before a pull request to somebody else's project (ENG-57) has the title and text in fields, the
  project's rules folded under them, and one filled button, `Open pull request`. An item on a fork names the
  original project and the fork.
- `tcb show` prints where each agent runs and the link.
- Verified by: `cloud: the item says where each agent runs, with the link, and has what was sent in place of a terminal`,
  `cloud: work on a project that is not mine goes through my fork, and the item names both`,
  `cloud: an old session that pushes after Start again never reaches the item`,
  `where: an item that cannot work in the cloud stops before its first step and names the agent`,
  `manual: open an item in each of these states at phone and desktop width, light and dark`

### UI-59 · The number on the icon

On Linux, the number on Towercab's icon is the number of items under Needs you, and there is none when nothing needs you.

- It changes as soon as the list does. Dismissing a notification does not change it, and it is right again as soon
  as the window is open after a restart.
- `desktop/main.mjs` sends it with Electron's `app.setBadgeCount` (the `com.canonical.Unity.LauncherEntry` signal), for
  docks that show numbers, such as Ubuntu's. Without a number from the app, Ubuntu's dock counts the notifications.
- It is never the sum of Towercab's count and the dock's. The dock adds the two when its setting
  `application-counter-overrides-notifications` is off (and `show-icons-notifications-counter` is on); the window then
  sends the number less its own notifications in the list. It reads the settings with `gsettings` when the number
  or its notifications change and when the window gets the focus.
- The dock forgets the number when it starts, which it also does after the screen was locked. `gdbus monitor` tells the
  window when the dock takes the name `com.canonical.Unity`, and the window sends the number again.
- On a desktop that shows no numbers, or without `gsettings` or `gdbus`, nothing else changes and there is no error.
- While the window is closed or its page is gone, there is no number.
- Verified by: `desktop: the icon shows how many items need you`,
  `desktop: the number is right in a dock that adds its own count`,
  `desktop: the number is sent again when the dock starts`,
  `desktop: a desktop without numbers or notifications works without errors`,
  `manual: on Ubuntu, let two items need you and answer one in a terminal: the icon shows 1; lock and unlock the screen: still 1`

## Out of scope

- A number on the icon while the window is closed, and on macOS and Windows (UI-59).
- Several people on one tcb, sign-in, roles: one person runs it on their own machine (SAF-1).
- Money: tcb starts agent CLIs and does not see their billing. It shows tokens and time (AGT-11).

## Decisions

- 2026-12-27: decoration and joined-up facts went (UI-33 to UI-35). When every fact had a pill, a colour
  or a badge, none of them said "look here" any more. "How it's going" became
  Observability (UI-40), so the name Statistics planned for it was not used.
- 2026-12-22: the page was rebuilt around answering in place. Before, every answer went through
  a per-item coordinator's terminal, which cost a running agent per item, added a slow hop that
  could lose or reword the answer, and made the person read terminals. Now buttons and reply
  fields act directly and the coordinator is on call (AGT-9).
