# Status page: design

**Approved 2026-12-19, with sticky lines added.** A page in the viewer that shows what Claude needs from you, then where things are.

```
📌 Goal: ship 0.15.0, the status page            ✕
📌 Don't merge anything without your yes         ✕
──────────────────────────────────────────────────
NEEDS YOU (2)
 ● Editing files in the viewer: A, B or C?     answer  ✓
 ● Merge PRs #14 to #17?                       answer  ✓

WHERE THINGS ARE
 Code        claude-file-viewer · feat/pictures
 PR          #17 pictures + bookmark fix
 Docs        2 files ▸
 Changed     4 files ▸

now: waiting for you
```

## Why

Chat scrolls away, so Claude writes long files to hold the state. This page holds it instead.

## How you use it

- Open it with `/view --status`, or press `s` in the pane.
- A line under the prompt says `● 2 need you`, so you know without opening it.
- `answer` puts the question in your prompt. You type the reply.
- `✓` clears an item. If Claude lists it once more, it is left out and Claude is told; a new question in the same words still shows after that.
- Click a file or folder to open it here. Click a web link to copy it.

## Sticky lines

- Sticky lines stay at the top of the page while the rest scrolls under them.
- Claude decides what is sticky: the goal, a rule you set, a decision that still matters, a deadline.
- At most 3. To add a fourth, Claude must take one down.
- Claude can also make a "needs you" item sticky, so it can't scroll away.
- `✕` takes a line down. Claude can't put that same line back.

## Progress bar

- `▰▰▰▱▱▱ 3 of 6 · 4 min`, at the top of the page and under the prompt.
- Claude updates it as each step lands, instead of writing "still waiting" messages. The clock runs by itself.
- It counts real steps. It never guesses a percentage or the time left.
- A full bar goes when the turn ends. One that isn't full stays, as work may go on in the background. `✕` takes it away.
- After an hour without a report, it says how long ago the last step was.

## Who fills it in

| Part | Filled by |
| --- | --- |
| Sticky lines | Claude, with a small `status` tool |
| Needs you | Claude, with the same tool |
| Where: code, docs, changed files | The viewer |
| Where: PRs and other links | Claude, with the same tool |
| Now, progress | Claude, with the same tool |

**If Claude forgets:** when a reply ends with a question Claude didn't list, the viewer lists that question word for word. It goes away when you send your next message. This is instant and uses no AI.

## Rules

- One chat per page. It survives restarts and compaction. `/clear` empties it.
- An item is one line, at most 120 characters. At most 7 show; the rest fold.
- Claude clears an item once your answer has settled it.
- Only the main Claude can add items, not its helpers.
- The viewer never goes online for this page.
- Git runs with a repository's own filters, hooks and monitors turned off: a folder Claude visits may not be one you trust. If it brings filters along, only its branch shows.
- The tool never asks you for permission. It can only change this page.
- Cost: the tool's description, about 350 tokens, plus a short call when something changes.

## Not in this version

All chats on one page, history of finished items, notifications, and the long-docs ideas (folding, word limit). Those come next.

## Ways considered

- **A. Claude reports with a tool (chosen).** Exact wording. Claude can forget, so the viewer fills the gap.
- **B. A small AI model reads every reply.** Never forgets. Costs on every reply and can misread.
- **C. Pop-up questions only.** Free. Misses questions asked in normal text.

## Smaller decisions

- No new button in the top row: the key, the command and the line under the prompt are enough.
- The page never opens by itself.
- It ships as 0.15.0.

## Done when

1. Sticky lines stay in view while a long page scrolls.
2. Claude asks something, and it shows on the page and in the line under the prompt.
3. An unlisted question at the end of a reply shows up too.
4. `answer`, `✓`, `✕` and every row under "Where" work with a click, in a background session too.
5. The list is still there after a restart.
