# Changelog

What each version of `file-viewer` added. After an update, the first session shows a one-line note of what is new; `/view --help` lists everything.

## 0.15.0 (2026-12-19)
- `/view --status`, or `s` in the pane, shows what Claude needs from you, and where things are. Claude fills it in with a small tool of its own, so you don't have to look for its questions in the chat.
- **Needs you**: each question is one line. `answer` puts it in your prompt, `✓` takes it down. If a reply ends with a question, or a list of them, and Claude listed none in that turn, the viewer lists them word for word, and takes them away when you send your next message.
- **Sticky lines**: up to 3 lines that Claude picks (the goal, a rule you set, a deadline, a question) stay in view while the rest scrolls. `✕` takes one down. A line you took down isn't put back.
- **A progress bar**, on the page and under the prompt: the steps done of all there are, with a clock. Claude updates it as each step lands. It counts steps, so it doesn't say how long the rest takes. After an hour without a report it says when the last one was. `✕` takes it away.
- **Where things are**: the repositories Claude works in with their branch and how much is not committed, the files it wrote, and the links it adds. Click a file or folder to open it, a web address to copy it. The viewer doesn't go online for any of it, and runs Git so that a repository's own settings can't start a program.
- The line under the prompt also says how many things wait on you. A report is one dim line in the chat; `ctrl+o` shows it whole.
- The page belongs to one conversation. It survives a restart and compaction; `/clear` starts an empty one.
- The tool's description goes along with every request (about 350 tokens). Turn **Status page** off in the plugin's settings to take the tool away.
- Files in a worktree under `.claude/worktrees/` now count as the project's: a Markdown file Claude writes there can open by itself, like any other.
- Fixed: a table opened at a line could move when rows were added to its file.

## 0.14.0 (2026-12-14)
- `/view photo.jpg` shows the picture, fitted to the pane and never larger than its real size, where it used to show a message about a binary file. The footer gives its size in pixels, format, file size and modified time. Files: `.png .jpg .jpeg .gif .webp .heic .svg .bmp .tif .tiff .ico`.
- In a Markdown file, a picture on a line of its own, starting in the first column, with a local path, shows in place with its caption under it (at most half the pane's height, at most 20 per document). The caption is the alt text, or the file's name where there is none. Click it to open the picture. `←` comes back, or `[` after a click in the pane. An HTML `<img>` works on one line, alone or inside a `<p>`, `<a>`, `<div>` or `<picture>`; one spread over several lines stays text. Pictures in lists, quotes, tables, code and comments stay text.
- Only Ghostty and kitty draw pictures. iTerm2 and tmux show a line of text instead, as do macOS's own Terminal, VS Code, the desktop app and the phone app. Over ssh the pane says so. A background session shows the line of text in any terminal, as Claude Code doesn't pass pictures on from those. VS Code, the desktop app, the phone app and kitty have not been tried. No person has seen pictures in a real Ghostty window yet, only in a test terminal that answers like one.
- A PNG up to 4,096 pixels a side and 20 MB is shown as it is. Every other format is converted with macOS's `sips`, so without macOS only PNGs up to that size show. A file over 50 MB is refused.
- A GIF shows its first frame only. Photos taken with the phone turned show upright. A very small SVG icon is drawn larger than its size.
- Pictures from the web are never downloaded: they stay as text. Your pictures are only read. Converted copies go in a `file-viewer-pictures` folder in the session's temporary folder and are reused; the system clears them.
- An SVG has `raw` (or `r`) for its code. Where pictures can't be drawn (outside the terminal, over ssh, in macOS's own Terminal, or without `sips`), it opens as its code, as before.
- A link to a picture file in a Markdown file gets its `↗` button.
- `.` and `,` stop at pictures.
- Fixed: the bookmark list wouldn't close. A second click on its icon left it open while the pointer stayed there, and Esc or a click elsewhere did nothing. It now opens and closes with a click on the icon (or `l`), and a click on any other button or text in the pane closes it too (the star leaves it open, so you see the change). Esc and clicks on a picture or an empty spot can't: Claude Code doesn't pass those to the viewer. Hovering the icon no longer opens it.

## 0.13.0 (2026-12-13)
- `.csv` and `.tsv` files open as a table, where they used to open as plain text. Scroll the rows with the wheel, the arrows, PageUp/PageDown and Home/End: the header stays put, and the footer says which rows you see and how many there are. `r` shows the plain file.
- `<` and `>` move the columns by one while the first column stays put. `‹ cols 2–5 of 11 ›` shows when the columns don't all fit, and its arrows can be clicked.
- Cells are cut at 32 columns on screen. A cut cell ends in `…`, and a click on it copies all of its text. Line breaks in a cell show as `⏎`, and numbers align right.
- Column widths come from the header, the first 200 rows and the last 200, so a longer cell in between can be cut sooner than at 32. So can the first column and the one at the right edge.
- The separator is found from the header row: a comma, a semicolon or a tab (always a tab in a `.tsv` file). A column the header doesn't name is called `(col 4)`, after its place.
- If a quote is never closed, the pane says on which line it opens and shows the plain text.
- `/` counts the matching cells, and `n` and `p` step through them, also in columns off screen and in the hidden part of a cut cell.
- `/view sales.csv:40` opens at the row that holds line 40 of the file and marks it `▶` in the left margin.
- It is read only: you can't edit, sort or filter. The first row is always taken as the header.
- A quote counts only at the very start of a cell, so a cell written with a space before its quote (`1, "a, b"`) is split at the comma inside.
- In a very large window with very many columns the cells can't be clicked; make the pane smaller to copy one.
- Of a file over 2 MB only the first 2 MB are read, and the footer says so. A line past that part opens the last row that was read, with a toast.
- Outside the terminal the header scrolls away with the rows, and rows come 200 at a time with a button for more. Only the first few hundred rows can be drawn there (about 570 with 5 columns, 290 with 10); the last line says so, and the terminal shows them all. Only the terminal has been tried live: VS Code, the desktop app and the phone app have not.

## 0.12.0 (2026-12-13)
- `/view <folder>` (or `/view .`) shows a folder as a tree you can browse. Click a row, or move between rows with Tab and press Enter: a folder opens or closes, a file opens in the pane. Folders come first, then files, in natural order (`file2` before `file10`). Clicking a row gives the pane the keyboard, so the keys work straight away; Esc goes back to the prompt.
- It is for browsing only: you can't create, rename, move or delete anything from it.
- It lists only the folders you open, never everything below them.
- `.` opens the next file of the folder the open file is in, and `,` the one before. They skip binary files and stop at the ends of the folder with a toast. A file reached this way starts at its top. `-` goes up: from a file to its tree, from a folder to its parent (`Already at the top` at `/`).
- `[` and `]` now start a file at its top. They and `/` now keep a full window full, as `.` `,` `-` do.
- Hidden by default: names starting with `.`, and `node_modules`, `__pycache__` and `dist`. `h` shows them, and a footer counts what is hidden. A file you are standing on always shows.
- A folder shows its first 300 entries, then `… N more`; clicking that shows 300 more. The tree draws at most about 2,000 rows; past that it says `… folded to fit; collapse something`.
- `/` filters the tree by name. It looks only through folders already listed (open one to search inside it), and says how many it searches. With no match the tree says `no names match`. Enter opens the first match.
- Files Claude read or changed are marked `✎`. A linked entry shows `↪` after its name, and a broken link says `(broken link)`. A folder that can't be listed, or takes more than 5 seconds, says so.
- A link in a document that leads to a folder opens its tree, where it used to say "Not a file".
- Binary-file and "File not found" pages now have the navigation keys, so stepping never dead-ends there.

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
