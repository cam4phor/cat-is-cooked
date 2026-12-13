# Changelog

What each version of `file-viewer` added. After an update, the first session shows a one-line note of what is new; `/view --help` lists everything.

## 0.12.0 (2026-12-13)
- `/view <folder>` (or `/view .`) shows a folder as a tree you can browse. Click a row, or move to it and press Enter: a folder opens or closes, a file opens in the pane. Folders come first, then files, in natural order (`file2` before `file10`). Clicking a row gives the pane the keyboard, so the keys work straight away; Esc goes back to the prompt.
- It is for browsing only: you can't create, rename, move or delete anything from it.
- `.` opens the next file of the folder the open file is in, and `,` the one before. They skip binary files and stop at the ends of the folder with a toast. A file reached this way, or with `[` or `]`, starts at its top, and the full window stays full while you step. `-` goes up: from a file to its tree, from a folder to its parent (`Already at the top` at `/`).
- Hidden by default: names starting with `.`, and `node_modules`, `__pycache__` and `dist`. `h` shows them, and a footer counts what is hidden. A file you are standing on always shows.
- A folder shows its first 300 entries, then `… N more`; clicking that shows 300 more. The tree draws at most about 2,000 rows; past that it says `… folded to fit; collapse something`.
- `/` filters the tree by name. It looks only through folders already listed (open one to search inside it), and says how many it searches. With no match the tree says `no names match`. Enter opens the first match.
- Files Claude read or changed are marked `✎`. A linked entry shows `↪` after its name, and a broken link says `(broken link)`. A folder that can't be listed, or takes more than 5 seconds, says so.
- A link in a document that leads to a folder opens its tree, where it used to say "Not a file".
- Binary-file and "File not found" pages now have the navigation keys, so stepping never dead-ends there.
- Fixed: `❝` on Claude's reply goes back to the file where you were reading, not to its top.
- Reads only: the tree lists one folder at a time and never writes.

## 0.11.0 (2026-12-10)
- Mermaid diagrams: a ```` ```mermaid ```` fence in Markdown, in the history or in a reply is drawn as a box-drawing diagram. A row under each one shows its kind and `◇ diagram` / `‹› code` / `⧉ copy`. Flowchart/graph, state, sequence, class, ER and xychart are drawn.
- A left-to-right (or right-to-left) flowchart that is too wide is drawn top-down, and its row says "drawn top-down to fit".
- A diagram that can't be drawn shows its code under a dim `Couldn't draw this diagram: <reason>`: a syntax error, the first line doesn't name a diagram kind, `<kind> diagrams aren't drawn yet` (pie, gantt and the others), too wide for the pane (`f` gives it the whole window), too long (over 20 KB), too big to draw, the pane is full, or drawn before (reopen the file to draw it again). Past what the pane can hold, diagrams show as plain code.
- A file with many diagrams fills them in one at a time (`drawing…`), so the pane never stalls.
- `.mmd` and `.mermaid` files open as a diagram. `r` (or the `raw` chip) shows the code with line numbers; `/view file.mmd:40` and find (`/`) open the code of that file only. Find already open when a diagram file opens shows its code too.
- Very large ER diagrams (about 150 or more linked entities with attributes) are "too big to draw", by design: it keeps every draw under about half a second. Most other very large ER and class diagrams reach the 20 KB limit first.
- The engine is the text renderer of beautiful-mermaid (MIT, Craft Docs), a port of mermaid-ascii (MIT, Alexander Grooff), vendored with fixes for hangs on deep chains and on back edges to the top row, and a work limit (`hooks/vendor/beautiful-mermaid/VENDORED.md`). It runs offline; nothing is installed or sent anywhere.

## 0.10.0 (2026-12-10)
- Click to copy: click any paragraph, list item or quote in the pane to copy it as plain text, as a click on a table cell copies the cell. The copy is the text as drawn, line breaks included: Markdown marks are taken off (code keeps its own), and web links are written as "label (url)"; a list item comes without its bullet or number, with its sub-items under it, indented; a callout's text is one block. A toast confirms it.
- The pane draws these blocks itself: bold, italic, `code`, underlined links, strikethrough, bullets and numbers indented by level, and a dim `▎` bar for quotes. Code blocks, tables, headings, front matter and the history's `## You · …` headings keep what they had. A quote or callout holding code, a heading or a table, and a list nested more than six levels, stay Markdown as before.
- The `⧉ text` buttons (a section's on hover, the reply view's) are gone while it is on. **Click to copy** in the plugin's settings turns it off, and the pane draws as in 0.9.0, the `⧉ text` buttons included. VS Code and the mobile apps keep the 0.9.0 drawing either way, since they draw a clickable block as its label alone.
- A very long file keeps within the drawing's limits: blocks past what it has room for are drawn as Markdown, as before, without the click.

## 0.9.0 (2026-12-10)
- `/view --history` shows this session as it was, including what compaction folded away. Each compaction gets a `✂ Compacted · …` line saying how much context it freed, and what Claude still keeps is marked "kept in Claude's memory".
- The history follows earlier session files across compact and clear. `↑ earlier` loads more, `↻` re-reads, and it opens at the latest compaction. When the earlier part is not in the file before, it says so. A very long history draws its newest part, about 90,000 characters.
- `↩ put back`: hover a heading in the history to put that part back into your prompt. Long parts go in as an `@file`.
- `/view --sessions` lists this project's sessions, newest first, with title, date, size and the days left before Claude Code's cleanup deletes them. Sessions with 7 days or fewer left show in the warning colour, and a banner names the `cleanupPeriodDays` setting. Opening a session shows it the same way as the history.
- Folded tool rows (for example "Read 8 files") list their files as `↗` buttons that open in the pane (fullscreen layout); outside fullscreen they list them as plain text. Glob and Grep patterns are shown too.
- An unknown `/view --option` now says it is unknown instead of looking for a file.

## 0.8.1 (2026-12-10)
- Paths under your home folder show from `~` in the pane and in `/view` messages: shorter, and a screenshot or stream doesn't show your user name. Copying a path still copies it whole.
- Links written from `~` open.
- The README has badges and demo GIFs.

## 0.8.0 (2026-12-10)
- Code and other text files show with syntax colours and line numbers.
- `f` (or `/view --full`) gives the pane the whole window; Esc goes back.
- A new Markdown file Claude writes opens in the pane by itself. `/view --follow` turns this off or on.
- `/view --memory` lists the instruction files the session loaded, with sizes, and warns when one was only partly loaded.
- Front matter shows as a small box; `> [!NOTE]`-style callouts as coloured boxes.
- A link to a missing file shows as `✗ name (missing)`.
- `/view --help` lists every feature, key and flag.

## 0.7.0 (2026-12-10)
- `❝` (or `/view --reply`) reads Claude's replies in the pane; `‹` `›` step through them.
- When Claude asks you a question, the pane shows the reply the question dialog can hide. `/view --questions` toggles it.
- `⧉ text` copies a section or reply as plain text with its paragraphs joined.
- `/view file.md:40` and `/view file.md#heading` open at that spot, marked `▶`.
- Links in a file open in the pane (`↗` another file, `↓` a heading).
- Security: escape codes and control characters are cleaned before drawing; broken links and crafted files no longer blank or slow the pane.

## 0.6.1 (2026-12-10)
- Fixed: the outline blanked the pane on files with many headings, and a clicked `⌕` did not take the keyboard.

## 0.6.0 (2026-12-09)
- `≡` (or `o`) outline with each section's size in tokens.
- `⌕` (or `/`) find, with `n` and `p` for next and previous.
- Hover a heading to copy its section or `@ ask` about it.
- A green bar marks paragraphs changed since you opened the file.

## 0.5.0 (2026-12-09)
- `⧉ copy` on every code block; click the path (or `c`) to copy it; `raw` (or `r`) shows the source.
- Task lists show as `☐` and `☑`.
- `↗` buttons under Claude's replies open the files they name.
- The bookmark list also shows the files Claude read or changed this session.

## 0.4.0 – 0.4.1 (2026-12-08)
- `←` `→` (or `[` `]`) go back and forward through the files you opened.
- The file name has its own row under the buttons.

## 0.3.0 – 0.3.1 (2026-12-07 – 2026-12-08)
- Bookmarks (`☆`, `b`, `l`, `1`-`9`), kept in step across sessions.
- Coloured headings, keyboard shortcuts (`?` lists them), padded top-row buttons and a close button.
- Click a table cell to copy it.
- The footer counts characters and rough tokens, and shows the date in your system's format on macOS.

## 0.2.0 (2026-12-07)
- `/view <path>` shows a file beside the chat and redraws it when it changes.
- Relative, `~`, `@` and quoted paths; `/view --close`.
- Images and binary files show a message instead of their bytes; a long file shows its end.
- A footer with the file's size and modified time.
