# CSV files as a scrollable table: design

Status: approved by the user on 2026-12-13 (approach A, spreadsheet view). Everything marked *(my call)* was decided by Claude and is open to correction.

> Two details changed while building: widths also measure the last 200 rows, and the `▶` mark sits in the left margin, not in the first cell. The README and the changelog describe what shipped.

## Why
The request: "We already have tables. make it scrollable." Today a CSV opens as plain text, so columns don't line up and the header scrolls away. The use assumed is reading and looking things up, not editing.

## Evidence
- Typical CSV files hold around a thousand rows and a handful of columns; some have twenty columns or more. Uneven rows, quoted cells, CRLF and cells longer than a column are all common enough to design for. Line breaks inside cells are rare but real.
- `drawTable` makes a Box, a Button and a Text per cell plus a rule per row, so it would reach the 20,000-node limit at roughly 1,000 rows of 4 columns.
- The terminal can't scroll sideways: `overflowX: 'scroll'` cuts each line at the edge there.
- `readBody` keeps only the last 95,000 bytes of a longer file, which would lose a CSV's header.
- The API's `ui.scroll` event is documented for "a hook drawing its own rows under a header". A live test on 2026-12-13 confirmed it works (see "Proven live").

## Goals
- `.csv` and `.tsv` files open as a table: one line per row, with the header always visible.
- Up and down scrolling covers every loaded row. Sideways movement covers every column.
- A cell's full text can always be copied.

## Non-goals
Editing, sorting, column filters, sums, charts, spreadsheets such as .xlsx, and changes to Markdown tables.

## Anti-goals (failure even if it "works")
- The pane blanks or freezes on a large file.
- Data is silently wrong or missing: a shifted column, a dropped row, or a cut that isn't marked.

## Approaches considered
- **A. Spreadsheet view. Chosen.** Rows stay comparable and any width works, at the cost of cutting long cells.
- **B. Today's wrapped table.** Less work, but unreadable past about 6 columns.
- **C. One card per row.** Good for very wide files, but rows can't be compared.

## What the user sees
```
 name        │ city      │ plan    │ joined       ‹ cols 1–4 of 11 ›
 ────────────┼───────────┼─────────┼───────────
 Asha Rao    │ Pune      │ pro     │ 2026-01-04
 Carla Mend… │ Lisbon    │ pro     │ 2026-02-19
                                          rows 1–40 of 1,001
```
- **Rows.** Each is exactly one line. A line break inside a cell shows as a dim `⏎`. Only the rows on screen are drawn.
- **Header.** The first row is the header *(my call)*; there is no guessing. It and the rule under it stay put while rows scroll.
- **Scrolling.** The wheel, arrows, PageUp/PageDown and Home/End behave as in any other file. Home is the first row and End the last.
- **Columns.**
  - The first column is pinned. `‹` and `›` in the content, or `<` and `>`, move the other columns by one.
  - The controls and the `cols` count appear only when not every column fits.
  - The last column on screen is cut to the space left if at least 8 characters fit; otherwise it isn't drawn.
- **Widths** *(my call)*. Each column is as wide as its longest cell in the header and the first 200 rows, between 3 and 32 characters, and the pinned column takes at most a third of the pane. Widths don't change while scrolling. Columns where every non-empty cell in that sample is a number align right.
- **Cells.** Longer text is cut with `…`. Clicking a cell copies its full text, with today's `Copied: …` toast. Clicking a header copies the column name.
- **Uneven rows** *(my call)*. A short row shows empty cells. Extra cells get their own columns headed `(col N)`. Nothing is dropped.
- **Find.** `/` searches the full text of every loaded row, including cut cells. `n` and `p` move both the rows and the columns so the matching cell is on screen and marked.
- **Raw.** `r` or the `raw` chip shows the file as plain text, as today.
- **Opening at a line.** `/view <file>:40` shows the row that holds file line 40, marked.
- **Refresh.** When the file changes it redraws and keeps the row and column position where they still exist.
- **Footer.** The existing size and date line, plus `rows A–B of N`.

## Reading the file
- CSV quoting rules: quoted cells may hold commas, doubled quotes and line breaks. CRLF, a byte-order mark and a missing final newline are accepted.
- `.tsv` uses tabs. `.csv` uses a comma, unless the header line has no comma but has semicolons or tabs *(my call)*.
- The first 2 MB is read *(my call)*. Past that the view ends at the last whole row and says `first 2 MB of 40 MB`, and the row count reads `of N loaded`.
- A quote that never closes must not swallow the file silently: the view shows the raw text with `Couldn't read this as a table: a quote on line N is never closed`.
- An empty file says `This file is empty`. A header with no rows shows the header and `no rows`.
- The parsed table is cached by path, size and modified time, so scrolling never parses again.

## Constraints
- Ships as its own release after folders, so 0.13.0 if folders are 0.12.0.
- Every release updates the README table and Use list, CHANGELOG.md, `/view --help`, VERSION and WHATS_NEW, and VERSION equals plugin.json.
- No new top-row buttons. New keys are `<` and `>`; `.` and `,` belong to the folder design.
- Per drawing: 100,000 characters, 20,000 nodes, 32 levels.
- All text goes through `clean()`. Files are only read. Nothing leaves the machine.
- Tests use made-up data, never real files.

## Surfaces
In VS Code and the phone apps the whole tree scrolls and a header can't be pinned. There, show the first 200 rows with the same column controls and a `… N more rows` button *(my call)*.

## Proven live
A throwaway mod in a real session, 1,001 rows: the wheel, arrows, page keys and Home/End all reach the hook; a burst of 60 wheel ticks redrew without falling behind; a click lands on the row under the pointer. The first-choice shape is used: the viewer owns the row window.

## Left to the builder
Where parsing and the row window live, state shape, and how find positions are stored.

## Builder check: answers (all Claude's calls)
1. **Which scrolling shape to plan for.** Run the live test before writing the plan, so the plan covers one shape only. First choice: the viewer owns the row window and moves it from `ui.scroll`. Fallback: the engine scrolls a few hundred drawn rows. Either way the header, rule and column controls sit outside the scrolling Box, as siblings above it. Keep the position as "first visible row" plus "first visible column" in both shapes, so find, line jumps and refresh don't depend on the choice.
2. **Keys.** `<` and `>` exist only on a CSV table page and do nothing in raw view or elsewhere. CSV uses none of the folder keys (`.`, `,`, `-`, `h`), so those keep working while a CSV is open. Typing any of them into the find field must not trigger them; a test pins this.
3. **Find.** Same find bar, counter and case rule as text find. One hit per matching cell, however many times the text appears in it, ordered by row then column. The header row is searched too. In raw view, find works on lines as today.
4. **Line jumps.** The parser records the first and last file line of each row. A jump to any line inside a multi-line row lands on that row. The mark follows today's line-jump behaviour. A line past the loaded part shows the last loaded row and a toast saying so.
5. **Cache and refresh.** Session-wide, the 3 most recently used files, holding at most 8 MB of source text in total. After a change, the position is kept by row number and column number, clamped to the new size. An insert above therefore shifts what is on screen; matching rows by content is not attempted.
6. **Reading.** CSV has its own read path from the start of the file and does not use `readBody`'s keep-the-end cut. The read is cut back to the last complete row, which also removes a half-read character. The binary (NUL) check stays.
7. **Copying while scrolling.** A cell's click handler carries that cell's own text, taken when it was drawn, so a click never copies a different row. A test pins this.
