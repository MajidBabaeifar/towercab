# The page where you answer agents

It is built for one person running many agents. You do not read terminals to stay in control: one
page answers three questions, what needs me, what is moving, and what happened while I was away.
The terminals are still there, one click away, and you can type into any of them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/overview-dark.png">
  <img src="assets/overview-light.png" alt="Towercab's Today page: three items need you, each as a card you can answer in place. A blocked item with a Try again button, a question from an agent with three options to pick from, and an approval. The rail on the left lists every item by who has to act.">
</picture>

The Today page shows every question and approval as a card: buttons for a decision, a reply field for a
question. Your answer goes straight to the agent that asked. One key takes you to the next item that needs you.

## An item that waits for your approval

An approval shows what was done, the review's verdict and the changes. Every item shows where it stands,
what happened since you last looked, its history in plain sentences, how long its agents worked and how
many tokens they wrote.

Merging the pull request on GitHub, from your phone for example, counts as your approval too: within about a
minute the card goes away and the item goes on.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/item-dark.png">
  <img src="assets/item-light.png" alt="An item waiting for approval: its stages with plan, build, review and checks done, and a card asking to approve the merge that shows what was done, the review's verdict, the pull request and Approve and Send back buttons.">
</picture>

## A question from an agent

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/question-dark.png">
  <img src="assets/question-light.png" alt="An agent's question on its item: three numbered options offered as quick replies, a reply field, and a link to the agent's terminal.">
</picture>

## Files made for you

When a step [names its artifacts](flow-file.md#files-a-step-makes-for-you), the item has an Artifacts view next to Changes:
pictures, texts and formatted Markdown to look at, copy or download. An approval links to them.

## From a shell, or a Claude session

Everything the page does is a command: `tcb items`, `tcb show WI-3`, `tcb answer WI-3 "text"`,
`tcb approve WI-3`, `tcb interview WI-3 repo=shop`, `tcb screen WI-3` (what an agent's terminal
shows), `tcb wait --for your_move`. `tcb skill install` writes `tcb guide` as a Claude Code skill,
so a plain Claude session on the machine can drive Towercab when you ask it to.
