# Folder tree in the pane: design

Status: approved by the user on 2026-12-13 (approach A). Everything marked *(my call)* was decided by Claude and is open to correction.

## Why
The user wants to **go through files**: open a folder, read one file, move to the next, and come back to the tree, without typing paths. Scope is **browse and open only** for now, with no create, rename, move or delete.

## Goals
- `/view <folder>` shows the folder as a tree in the pane.
- Folders expand and collapse in place. A file opens in the pane, using every existing reader: Markdown, code, Mermaid, binary message.
- While reading a file you can step to the next or previous file in its folder, and go back up to the tree at the same spot.
- It works from the keyboard and the mouse, and adds no new top-row buttons.

## Non-goals
- File operations of any kind.
- `.gitignore` parsing.
- Search across file contents.
- A side-by-side tree and file (approach B).
- Watching the whole tree live.

## Anti-goals (failure even if it "works")
- The pane blanks or freezes on a big folder such as `~`, a monorepo, or `node_modules`. The engine's limits are 100,000 characters, 20,000 nodes and 32 levels deep per drawing, and listing must never block for long.
- Paths or file names leak into anything sent off the machine. Nothing is sent anywhere.
- It changes how files open today.

## Approaches considered
- **A. Tree page.** The tree takes the whole pane; next and previous file keys work while reading. **Chosen.** It gives the most room to read and the fastest way through a folder.
- **B. Tree and file side by side.** Rejected: the pane is 60–80 columns wide, so both halves are cramped, and it uses double the drawing budget.
- **C. Pop-up folder list, like the bookmarks list.** Rejected: one level only, so it isn't a tree.

## What the user sees
```
 🔖  ←  →  ⌕  ❝                                   ☆  ?  ✕
 ~/code/claude-file-viewer/                         (path row; click copies)
 ▾ hooks/
   ▸ vendor/                         42 items
     mermaid.ts                        12 KB
   ✎ register.tsx                     180 KB
 ▸ tests/                             5 items
   README.md                            9 KB
   … 3 hidden (h shows them)
```
- **Opening.**
  - `/view <folder>` works with an absolute path, `~`, a relative path, or `.` for the session's folder. A folder is no longer refused with "Not a file".
  - The tree's root is that folder. It opens with the root's own entries shown and every subfolder collapsed.
- **Rows.**
  - Each row is one clickable Button, indented two spaces per level.
  - Folders show `▸` when collapsed and `▾` when expanded, then the name with `/`, then a dim count of items once listed.
  - Files show the name and a dim size.
  - Folders come first, then files. Within each group the sort is case-insensitive and natural, so `file2` comes before `file10`.
  - *(my call)* `✎` marks files Claude read or changed in this session, from the existing touched list.
- **Click or Enter on a row.**
  - A folder toggles open or closed.
  - A file opens it in the pane, exactly as `/view <file>` would. The tree remembers it as the last opened file.
- **Keyboard.** Tab walks the rows and Enter presses one, which is the existing behaviour for Buttons. The arrows, PageUp/PageDown and Home/End keep scrolling.
- **Hidden entries.**
  - Hidden by default *(my call)*: names starting with `.`, plus `node_modules`, `.git`, `__pycache__`, `.DS_Store` and `dist`. Build output folders like `out` and `build` stay visible.
  - A dim last row in each folder says `… N hidden (h shows them)`.
  - `h` toggles hidden entries for the whole session.
- **Big folders.**
  - A folder shows at most 300 entries, then a `… N more` Button that shows 300 more.
  - The whole tree draws at most about 2,000 rows. Past that, the deepest expanded folders show `… folded to fit; collapse something`.
  - Listing happens only for expanded folders, never recursively.
- **Reading files from the tree.**
  - `.` goes to the next file and `,` to the previous one in the current file's folder, in the tree's order with the hidden rule applied.
  - Binary files are skipped *(my call)*.
  - At either end, a toast says `Last file in this folder` or `First file in this folder`, and the view stays put.
- **Going up.**
  - `-` from a file shows its folder's tree with that file highlighted (bold) and scrolled into view. The root becomes that folder, unless the file was opened from a tree whose root already contains it; then that tree comes back as it was.
  - `-` on a tree makes the root's parent the new root, with the old root expanded.
- **Back and forward.** `[` and `]` include tree pages. The back trail holds folders as well as files.
- **Freshness.** While a tree is shown, the expanded folders are checked about every 3 s by their modified time and re-listed when that changes, so new files appear.
- **Existing features.**
  - **Bookmarks:** `b` or the star bookmarks a folder too, and the list opens it as a tree.
  - **Find** (`/`) on a tree page filters the shown rows by name. It matches case-insensitively and keeps a match's parent folders. Enter opens the first match that is a file.
  - Outline, raw, `@ ask` and change marks are not shown on tree pages.
  - The footer reads `N folders · M files shown · K hidden`.
- **Surfaces.** In VS Code and the phone app, rows draw as their labels and still open on click. No special casing.

## Constraints
- Version 0.12.0.
- Every release updates the README table and Use list, CHANGELOG.md, `/view --help` (KEYS), VERSION and WHATS_NEW, and VERSION must equal plugin.json.
- No new top-row buttons. New keys are `.`, `,`, `-` and `h`; all four are unused today.
- All names go through `clean()`, and home paths show as `~`.
- Reads only, using `$.fs.list` and `$.fs.stat`. No `$.process`, no network, no writes.
- Real folders are read-only for tests; tests use stubbed file systems.
- It must not change how a file opens or draws.

## Left to the builder
- Internal state shape: tree root, expanded set, listing cache, last-opened file.
- Where folder pages hook into `show`/`step` and the trail.
- How listing is scheduled so a slow folder doesn't block a render. List asynchronously; a folder not listed yet shows `listing…`.

## Later (not now)
- A Finder or Share menu. This is a separate small request (0.11.1 or later) and is still waiting on the user.
- `.gitignore`-aware hiding.
- Content search.
- File operations.

## Builder check: answers (all my calls)
1. **How a tree page is stored.**
   - Trees are plain folder paths: in `viewed` (with a `kind: 'file' | 'dir'` added), in the back/forward trail and in bookmarks. There is no prefix.
   - `show`/`step` accept `kind === 'dir'`, and `isPage` is unchanged.
   - Tree state (expanded folders, highlighted row, "show more" counts) lives in its own atom, keyed by root path and bounded to the last 20 roots.
   - `copyPath`, `titleOf` and `showPath` work on folders as they are.
   - `markSeen` and change marks skip folders.
2. **Restoring a tree, and stepping between files.**
   - Tree state is kept per root for the whole session. `-` from a file goes back to the root's saved state if the file is under that root; otherwise it opens the file's own folder as a new root.
   - `.` and `,` replace the current trail entry instead of pushing a new one, so `[` returns to where you were before you started stepping (usually the tree), not file by file.
3. **Item counts and slow listings.**
   - A folder's count is absent until it has been listed.
   - `$.fs.list` is async and never runs during a render. Each call races a 5 s timer; a timeout shows `couldn't list this folder (took too long)` on that folder's row, and a refusal shows `couldn't list this folder`.
   - A folder that hasn't been listed yet shows `listing…`.
4. **Symlinks.**
   - Each link is resolved with `$.fs.stat(path, { resolve: true })` when its folder is listed.
   - A link to a folder shows as a folder with a dim `↪`. It is never expanded automatically, and because expanding is always manual, a link cycle can't run away.
   - A link to a file shows as a file with `↪`.
   - A broken link shows dim, isn't clickable, and reads `(broken link)`.
5. **Keys while find is open.** The new hotkeys follow the existing ones (`n`, `p`). Typing `.`, `,`, `-` or `h` into the find field must not trigger them, and a test pins this.
6. **Find on a tree.** It filters only folders that are already listed, with no recursive listing (see the anti-goal). The find bar says `searching N listed folders`.
7. **Tab across rows.** Tab over up to about 2,000 rows is fine. The row cap is what bounds the Buttons.
