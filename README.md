<h1 align="center">cat-is-cooked</h1>

<p align="center"><b>Claude Code just got a second screen. <code>cat</code> is cooked.</b></p>

<p align="center">
  <a href="https://github.com/cam4phor/cat-is-cooked/blob/main/CHANGELOG.md"><img alt="version" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fcam4phor%2Fcat-is-cooked%2Fmain%2F.claude-plugin%2Fplugin.json&query=%24.version&label=version&color=D97757"></a>
  <img alt="Claude Code mod" src="https://img.shields.io/badge/Claude%20Code-mod-D97757?logo=claude&logoColor=white">
  <img alt="tested on Ghostty" src="https://img.shields.io/badge/tested%20on-Ghostty-3551F3">
  <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/github/license/cam4phor/cat-is-cooked?color=blue"></a>
  <a href="https://github.com/cam4phor/cat-is-cooked/stargazers"><img alt="stars" src="https://img.shields.io/github/stars/cam4phor/cat-is-cooked?style=flat&color=yellow"></a>
</p>

<p align="center">
  <a href="#what-it-does">What it does</a> ·
  <a href="#see-it">See it</a> ·
  <a href="#install">Install</a> ·
  <a href="#use">Use</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center"><img src="docs/media/hero.gif" alt="Claude writes a plan; it opens in the pane beside the chat, and Claude's later edits are marked with green bars" width="900"></p>

The plugin is called `file-viewer`. It is a Claude Code mod that adds `/view <path>`: it shows a file in a pane beside the chat and redraws it when the file changes on disk. `/view <folder>` shows a folder as a tree to browse.

I use it to keep a plan, report or design doc open while Claude keeps editing it, without leaving the terminal.

## What it does

| | |
| --- | --- |
| 📖 **Read** | Markdown rendered, code with syntax colours and line numbers, wide tables wrapped, CSV and TSV files as a table you can scroll, pictures (files, and local pictures in Markdown) in terminals that can draw them, front matter and `> [!NOTE]` callouts drawn as boxes, Mermaid diagrams drawn as box-drawing art (flowchart, state, sequence, class, ER, xychart). Redraws when the file changes. |
| 🧭 **Move around** | Folder trees (`/view <folder>`, then `.` `,` `-` through its files; `.` and `,` stop at pictures), outline (`o`), find (`/`), open at a line or heading (`/view file.md:40`, `#heading`), follow links, back and forward (`[` `]`), full window (`f`). |
| 🤖 **Keep up with Claude** | New Markdown files Claude writes open by themselves; a green bar marks what Claude changed; `❝` reads Claude's replies; questions show the reply the dialog hides. |
| 🚦 **Know where you stand** | `/view --status` (or `s`): what Claude needs from you, a progress bar, the lines it keeps in view, and where things are. The bar and the count show under the prompt too. |
| 📋 **Copy and ask** | Click a paragraph, list item or quote to copy it as plain text; copy a code block, a table cell, a section as Markdown or the path; `@ ask` puts a section's lines in your prompt. |
| 🕰 **Look back** | `/view --history` shows this session as it was, with what compaction folded away; `↩ put back` returns a part to your prompt; `/view --sessions` lists this project's sessions and the days left before Claude Code deletes them. |
| 🔖 **Organise** | Bookmarks shared across sessions, a list of files Claude touched, and `/view --memory` for the instruction files the session loaded. |

Type `?` in the pane or `/view --help` for every key and flag. [CHANGELOG.md](CHANGELOG.md) lists what each version added.

## See it

<table>
<tr>
<td width="50%"><img src="docs/media/navigate.gif" alt="Outline, jump to a heading, find with n for next"><br><b>Outline and find.</b> <code>o</code> lists the headings with their sizes; <code>/</code> finds, <code>n</code> goes to the next match.</td>
<td width="50%"><img src="docs/media/reply.gif" alt="Claude's reply shown formatted in the pane, with its outline"><br><b>Read Claude's reply.</b> <code>❝</code> shows the last reply in the pane, with the outline, find and section copy.</td>
</tr>
<tr>
<td colspan="2"><img src="docs/media/read.gif" alt="A code file with line numbers, then a note with front matter, a callout and a table, then the full window"><br><b>Code, callouts and the full window.</b> Code gets colours and line numbers; front matter and <code>&gt; [!WARNING]</code> notes draw as boxes; <code>f</code> fills the window.</td>
</tr>
</table>

> **Tested only on [Ghostty](https://ghostty.org).** It should work in other terminals that run Claude Code's fullscreen layout, but I have not tried any. Reports are welcome.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install file-viewer --marketplace cam4phor/cat-is-cooked
```

Answer `y` to add the marketplace, then pick a scope (user scope keeps it for every session). From a shell:

```
claude plugin install file-viewer --marketplace cam4phor/cat-is-cooked
```

## Use

```
/view docs/report.md
```

- **Folders**: `/view <folder>` (or `/view .`) shows a folder as a tree.
  - Click a row, or move between rows with Tab and press Enter: a folder opens or closes, a file opens in the pane. Clicking a row gives the pane the keyboard, so the keys work straight away.
  - Folders come first, then files, in natural order. Claude's files are marked `✎`, linked entries `↪`, broken links `(broken link)`.
  - With a file open, `.` opens the next file of its folder and `,` the one before. Binary files are skipped, and a toast says when you reach an end.
  - `-` goes up, from a file to its tree and from a folder to its parent.
  - `.` `,` `[` `]` start a file at its top. They, `-` and `/` keep a full window full.
  - A link in a document that leads to a folder opens its tree.
  - Hidden by default: names starting with `.`, and `node_modules`, `__pycache__` and `dist`. `h` shows them, and a footer counts them.
  - `/` filters the tree by name. It covers only folders already listed, so open a folder to search inside it. With no match it says `no names match`.
  - A folder lists its first 300 entries, then `… N more`, which shows 300 more. The tree draws at most about 2,000 rows; past that it says `… folded to fit; collapse something`.
  - It is for browsing only: you can't create, rename, move or delete from it.
  - It lists only the folders you open, never everything below them. A listing that takes more than 5 seconds says it took too long.
- **CSV and TSV files**: `/view sales.csv` shows the file as a table.
  - Scroll the rows with the wheel, the arrows, PageUp/PageDown and Home/End. The header stays put. The footer says which rows you see and how many there are.
  - `<` and `>` move the columns by one, and so does a click on `‹` or `›` in `‹ cols 2–5 of 11 ›`, which shows when the columns don't all fit. The first column stays put.
  - Click a cell to copy all of its text, also when it is cut on screen. A cut cell ends in `…`.
  - Cells are cut at 32 columns on screen. Widths come from the header, the first 200 rows and the last 200, so a longer cell in between can be cut sooner. So can the first column and the one at the right edge.
  - Find (`/`) counts the matching cells, and `n` and `p` step through them. It also finds text in columns off screen and in the hidden part of a cut cell.
  - `/view sales.csv:40` opens at the row that holds line 40 of the file and marks it `▶` in the left margin.
  - `r` shows the plain file (only its last 93 KB if it is longer), and `r` again the table.
  - The separator is found from the header row: a comma, a semicolon or a tab. A `.tsv` file always uses tabs.
  - If a quote is never closed, the pane says on which line it opens and shows the plain text.
  - It is read only: you can't edit, sort or filter. The first row is always taken as the header.
  - A quote counts only at the very start of a cell, so a cell written with a space before its quote (`1, "a, b"`) is split at the comma inside.
  - In a very large window with very many columns the cells can't be clicked; make the pane smaller to copy one.
  - Of a file over 2 MB only the first 2 MB are read. The footer says so, and find looks only there.
  - Outside the terminal the header scrolls away with the rows, and rows come 200 at a time with a button for more. Only the first few hundred rows can be drawn there (about 570 with 5 columns, 290 with 10); the last line says so, and the terminal shows them all.
  - Only the terminal has been tried live. VS Code, the desktop app and the phone app have not.
- **Pictures**: `/view photo.jpg` shows the picture fitted to the pane, centred, never larger than its real size (a very small SVG icon is drawn larger). The footer gives its size in pixels, its format, its file size and when it was modified.
  - Files: `.png .jpg .jpeg .gif .webp .heic .svg .bmp .tif .tiff .ico`, in any case. A file over 50 MB is refused, with a message.
  - Only the terminal draws them, and only some terminals: **Ghostty and kitty**. iTerm2 and tmux show a line of text instead, as do macOS's own Terminal, VS Code, the desktop app and the phone app. Over ssh the pane says `Pictures don't show over ssh`. A background session (`claude --bg`, or one opened from `claude agents`) shows a line of text too, in any terminal: Claude Code doesn't pass pictures on from those (seen in 2.1.353). An ordinary session shows them. Nothing was tried in VS Code, the desktop app, the phone app or kitty. No person has seen pictures in a real Ghostty window yet, only in a test terminal that answers like one.
  - A PNG up to 4,096 pixels a side and 20 MB is shown as it is. Every other format, and a bigger PNG, is converted with `sips`, which comes with macOS. **Without macOS only PNGs up to 4,096 pixels a side and 20 MB show**, and the pane says so for the others. A PNG marked as turned needs converting too. A converted copy is at most 1,600 pixels on its longer side.
  - A GIF shows its first frame only; it does not move. Photos taken with the phone turned show upright.
  - In a Markdown file, a picture on a line of its own, starting in the first column, with a local path, shows in place, with its caption and size under it. The caption is the alt text, or the file's name where there is none. Click the caption to open the picture as a page. `←` comes back, or `[` after a click in the pane.
  - HTML works on one line: an `<img>`, alone or inside a `<p>`, `<a>`, `<div>` or `<picture>` on that same line. One that is spread over several lines stays text.
  - A picture in a Markdown file is at most half the pane's height, and at most 20 are drawn in one document; later ones show their caption only. Pictures in list items, quotes, tables, code blocks and comments, and pictures inside a sentence, stay text.
  - Pictures from the web (or any address with a scheme, such as `data:`) are never downloaded. They stay as text with their link. The viewer never downloads a web address.
  - Your pictures are only read. Converted copies go in a `file-viewer-pictures` folder in the session's temporary folder and are reused until the original changes; the system clears them, the viewer does not.
  - An SVG has a `raw` button (and `r`) for its code. Where pictures can't be drawn, it opens as its code, with no button: outside the terminal, over ssh, in macOS's own Terminal, and on a system without `sips`. A picture page has no find and no outline.
  - A picture that is still being prepared shows `loading picture…`. A picture that can't be shown says why: the file can't be read as a picture, it is larger than 50 MB, the file is not found, only PNG pictures can be shown on this system, or this PNG needs converting, which works only on macOS.
- Markdown (`.md`, `.markdown`, `.txt`) is rendered; code and other text files are shown with syntax colours and line numbers (Claude Code's own highlighter). Front matter (`---` … `---` at the top) shows as a small box of its keys, and GitHub callouts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`) as coloured boxes.
- Headings are coloured by level (H1, H2 and H3 each in their own theme colour, H4 and below bold), so they read on light and dark themes. A `#` line inside a code fence stays code.
- Other binary files (known by their name, or by a NUL byte near the start) show a short message instead of their bytes. Pictures are the exception: see **Pictures**.
- The pane refreshes about every 1.5 seconds when the file's modified time changes.
- A dim footer gives the file's size, its number of characters, a rough token estimate (about four characters to a token, not a real tokenizer count) and its last-modified time, so you can see when it last changed (a CSV table shows only the size and the time). On macOS the date and time use your System Settings format (the mod runs `osascript` to ask for it); elsewhere they show as year-month-day.
- Tables that are too wide for the pane are redrawn as wrapped columns, or as a stacked list if even that does not fit.
- Click a table cell to copy just that cell's text (a toast confirms it). Selecting with the mouse takes whole screen lines, so it would also take the neighbouring columns of a wrapped cell.
- **Click to copy**: click a paragraph, a list item or a quote (a callout's text too) to copy it as plain text, Markdown marks taken off and links written as "label (url)"; a toast confirms it. A list item comes without its bullet or number, with its sub-items under it, indented. Code blocks, tables, headings and front matter keep their own buttons. The pane draws these blocks itself (bold, italic, `code`, underlined links, strikethrough, bullets by level, a dim `▎` bar for quotes). It is on by default: turn **Click to copy** off in the plugin's settings (the config menu) to get the Markdown drawing and the `⧉ text` buttons back. VS Code and the mobile apps keep the Markdown drawing and the buttons either way.
- **Status page**: `/view --status` (or `s`, and `s` again to go back) shows what Claude needs from you first, then where things are. Claude fills it in with a tool the viewer gives it.
  - `answer` puts a question in your prompt, so you only type the reply. `✓` takes it down; Claude has to ask it anew to bring it back. Claude clears a question once it is settled.
  - A reply that ends with a question, in a turn where Claude listed none, is usually caught: the viewer lists the question word for word until your next message. It goes by the shape of the text, so it can miss one, or list one that isn't for you.
  - Up to 3 lines stay in view at the top while the rest scrolls. Claude picks them; `✕` takes one down, and it isn't put back.
  - The progress bar counts real steps, such as `3 of 8 · 4 min`. It says nothing about the time left. After an hour without a report it shows how long ago the last step was. `✕` takes the bar away.
  - Under "Where things are": up to 4 Git repositories, the session's own and those Claude's commands and files were in, the last 30 files it wrote with its file tools, and the links it adds. The viewer asks Git for the branch and the changes only. It doesn't go online, and it turns off what a repository's own settings could start (filters, hooks, monitors). Where a repository brings filters of its own, the page shows its branch and says that the changes weren't counted. Changes inside submodules aren't counted, and a Git LFS file that was only touched counts as changed.
  - The line under the prompt shows the bar and how many things wait on you.
  - One page per conversation, kept in its transcript: it survives a restart and compaction, and `/clear` empties it. Claude's subagents can't write it.
  - Claude decides what to report, so it can be late or leave something out. The tool's description costs about 350 tokens in every request of an interactive session. To take the tool away, turn **Status page** off in the plugin's settings.
- **Mermaid diagrams**: a ```` ```mermaid ```` fence in Markdown, in the history or in a reply is drawn as a diagram, with a row under it giving the kind and `◇ diagram` / `‹› code` / `⧉ copy`. Flowchart/graph, state, sequence, class, ER and xychart are drawn; a flowchart written left-to-right that is too wide is drawn top-down, and its row says "drawn top-down to fit". When a diagram can't be drawn, its code shows under a dim `Couldn't draw this diagram: <reason>` (a syntax error, the first line doesn't name a diagram kind, a kind not drawn yet such as pie or gantt, too wide for the pane (`f` gives it the whole window), over 20 KB, too big to draw, the pane is full, or drawn before (a file with more diagrams than the cache holds: opening the file again draws it)). Past what the pane can hold, diagrams show as plain code. A file with many diagrams fills them in one at a time (`drawing…`). `.mmd` and `.mermaid` files open as a diagram; `r` (or the `raw` chip) shows the code with line numbers, and `/view file.mmd:40` and find (`/`) open the code of that file only. An ER diagram of about 150 or more linked entities with attributes is "too big to draw" on purpose, so every draw stays under about half a second; most other very large ER and class diagrams reach the 20 KB limit first. It all runs offline: nothing is installed or sent anywhere.
- Bookmarks: the star at the top right of the pane (or `b`) adds or removes the current file; filled means bookmarked. Click the bookmark icon at the top left (or press `l`) to open the list, and click an entry to open it. Click the icon again (or press `l`), or click any other button or text in the pane, to close it; the star leaves it open, so you see the change. Bookmarks are kept across sessions; `/view --bookmark` toggles the current file too.
- Keys, while the pane has the keyboard (click an empty part of it; Esc goes back to the prompt): `f` full window, `o` outline, `/` find, `n`/`p` next/previous match, `.` next file in the folder, `,` previous, `-` up to the folder, `h` hidden files in a tree, `<` and `>` move the columns of a CSV table, `r` raw or formatted, for every file that has both, `b` bookmark, `l` bookmark list, `1`-`9` open a bookmark, `q` close, `?` show the keys. The arrows, PageUp/PageDown and Home/End scroll; Tab walks the table cells (and, with Click to copy on, the paragraphs, list items and quotes) and Enter copies the one it is on. Letters typed at the prompt stay in the prompt.
- `/view --close` closes the pane; `/view` with no path reopens the last file.
- Paths under your home folder are shown from `~` (copying one still copies it whole).
- Paths may be relative to the session's folder, start with `~`, be written as an `@path` mention, or be quoted (`/view "My Notes/plan.md"`) when they hold spaces.

- Under a reply of Claude's that names a file, a `↗` button opens it in the pane (fullscreen layout).
- The bookmark list also shows the files Claude read or changed (`✎`) in this session. `/view` with no path opens the latest one if you haven't viewed anything yet.
- Each code block has a `⧉ copy` button. Click the path (or press `c`) to copy it. `raw` (or `r`) shows the source. Task lists show as `☐` and `☑`.
- **Claude's reply**: `❝` (or `/view --reply`) shows Claude's latest reply in the pane, with the outline, find and section buttons below. It only shows finished replies, so it holds still. `‹` and `›` step through earlier replies; `⧉ md` copies one as Markdown (with Click to copy off, `⧉ text` copies it as plain text with its paragraphs joined). `❝` again goes back to the file.
- **Questions**: when Claude asks you a question, the pane shows the reply it wrote before it, which the question dialog can hide. `/view --questions` turns this off or on again (kept across sessions). The viewer reads this session's transcript for this; nothing leaves your machine.
- **Open at a spot**: `/view notes.md:40`, `/view notes.md#setup` (a heading's anchor) and the `↗` buttons under replies open at that line or heading, marked `▶`.
- **Links**: links in a Markdown file show as buttons under their paragraph: `↗` opens another file here, a picture too (at its `#heading` if given), `↓` jumps to a heading in this file. Web links are left alone.
- **Outline**: `≡` (or `o`) lists every heading with a rough token size for its section. Click one to jump to it.
- **Find**: `⌕` (or `/`) opens a find bar. Type, then Enter (or `n`) goes to the next matching line and `p` to the one before. The match is shown above its paragraph with its line number.
- **Sections**: hover a heading for `⧉ copy`, which copies the whole section as written in Markdown, and `@ ask`, which puts `path:lines (section "…")` in your prompt for you to finish. `@ ask` on the path row does the same for the whole file. With Click to copy off, `⧉ text` copies the section as plain text with paragraphs joined.
- **Full window**: `f` (or `/view --full`) gives the whole window to the pane for reading; Esc brings back the side-by-side view.
- **New files**: when Claude writes a new Markdown file (a report, a plan), it opens in the pane. Files under `~/.claude/` (memory notes, scratch) don't, except plans. `/view --follow` turns this off or on again (kept across sessions).
- **History**: `/view --history` shows this session as it was, including what compaction folded away. Each compaction gets a `✂ Compacted · …` line saying how much context it freed; what Claude still keeps is marked "kept in Claude's memory". It follows earlier session files across compact and clear, opens at the latest compaction, `↑ earlier` loads more and `↻` re-reads. When the earlier part is not in the file before, it says so. A very long history draws its newest part, about 90,000 characters.
- **Put back**: hover a heading in the history for `↩ put back`, which puts that part back into your prompt. A long part goes in as an `@file`.
- **Sessions**: `/view --sessions` lists this project's sessions, newest first, with title, date, size and the days left before Claude Code's cleanup deletes them (7 or fewer show in the warning colour; the `cleanupPeriodDays` setting changes it). Click one to read it the same way as the history.
- **Files under folded rows**: a folded tool row such as "Read 8 files" lists its files as `↗` buttons that open in the pane (fullscreen layout); outside fullscreen it lists them as plain text. Glob and Grep patterns show too.
- **Instructions**: `/view --memory` lists the instruction files this session loaded (CLAUDE.md files, CLAUDE.local.md, the memory index, `@` imports) by tier, with each one's lines and rough tokens, and warns when a file was only partly loaded. `↗` opens one.
- **Missing links**: a link to a file that isn't there shows as `✗ name (missing)`.
- **Changes**: when a Markdown file changes after you open it (Claude edited it, say), a green bar marks each new or changed paragraph. The footer counts them: `↓ next` visits each one and `✓ seen` clears the marks. This is kept for the session only.

`←` and `→` (or `[` and `]`) go back and forward through the files you opened in this session. The buttons on the top row are padded so they are easy to click; their symbols are as big as your terminal font. Bookmarks are shared by all your sessions; an open pane catches up within a couple of seconds.

## Needs

- The pane docks beside the chat in Claude Code's fullscreen layout, in a terminal at least **110 columns** wide. In the classic layout it shows inline above the prompt, and `/view` tells you to run `/tui fullscreen` (Claude Code relaunches in the fullscreen layout and keeps the conversation; `/tui default` switches back). In a narrower terminal `/view` says to widen it.
- If nothing appears, another pane (for example the diff viewer) may be in the same spot. Close it.
- A file longer than about 93 KB shows its last 93 KB (whole lines), with a note saying so, so a growing log stays readable. Files of any size open. A CSV or TSV table is the exception: it shows the first 2 MB.

## Develop

```
git clone https://github.com/cam4phor/cat-is-cooked
claude --plugin-dir ./cat-is-cooked      # run Claude Code with the mod loaded
claude plugin validate ./cat-is-cooked
claude plugin test ./cat-is-cooked
```

The mod API it uses is new and may change between Claude Code versions.

## Licence

MIT, see [LICENSE](LICENSE).

## Credits

Mermaid diagrams are drawn by the text renderer of [beautiful-mermaid](https://github.com/lukilabs/beautiful-mermaid) (MIT, Craft Docs), itself a port of [mermaid-ascii](https://github.com/AlexanderGrooff/mermaid-ascii) (MIT, Alexander Grooff). It is vendored in `hooks/vendor/beautiful-mermaid` with fixes; see its `VENDORED.md`.
