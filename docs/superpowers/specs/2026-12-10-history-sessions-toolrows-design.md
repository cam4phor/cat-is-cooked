# History, sessions and folded-row files: design

Date: 2026-12-10. Mod: `file-viewer` (this repo), next version 0.9.0.

## Why

Three of the most-wanted Claude Code requests that fit a file viewer:

1. **What compaction hid** (anthropics/claude-code #27242 +93, #7502 +39, #26771 +23, #17428 +92). After compaction, or after plan mode's "clear context", the earlier conversation vanishes from the screen; ctrl+o shows only what came after. The full text is still in the session's transcript file. People want to read this session as it really was, and get specific lost material back into the conversation (#26771: a pasted block of HTML that the summary only mentions).
2. **Sessions vanish, and can't be tidied** (#59248 +49, #62476 +37). Claude Code deletes transcripts older than `cleanupPeriodDays` (default 30) at startup, silently. People lost months of history without knowing the setting existed.
3. **Folded rows hide what was read** (#21151 +186). "Read 3 files" doesn't say which files.

The user reshaped the earlier "session library" idea after reading the issues: nobody asked to search across old sessions; they asked to see what compaction hid and not to lose sessions.

## Goals

- `/view --history`: this session's whole conversation in the pane, including everything before each compaction and the session a plan-mode clear started from, with find, and a way to put any part back into the prompt.
- `/view --sessions`: this project's sessions with date, size, title and the days left before cleanup deletes each; a warning when any are close, naming the setting; open one to read it the same way as `--history`.
- Under a folded tool-call row (`ToolGroup`), the files and patterns it holds as `↗` buttons that open the file in the pane.

## Non-goals

- Searching across all sessions at once.
- Deleting, renaming or backing up session files. (Deleting is irreversible; renaming is #25045, a different ask; backups of gigabytes are out of scope. The cleanup warning plus the setting's name covers the loss problem.)
- Changing what Claude remembers automatically. Putting material back is always the user's action, into their own prompt.

## Anti-goals (failure even if it works)

- Opening a large session freezes the terminal or balloons memory. This project has a session of 815 MB; the viewer must stay responsive at any size.
- New top-row buttons. The user asked to keep the top row as it is; everything here is a `/view` flag, a key, or in the content.
- A large section pasted into the prompt box.
- Any write to a transcript file, or to settings.
- Anything leaving the machine.

## Constraints (from the mod API and the data)

- Transcript of the current session: `$.session.info().transcriptPath`. The project's sessions are the `*.jsonl` files in that folder (`$.fs.list`). Subagent transcripts live in subfolders and are left out.
- Files are read in byte ranges: `$.fs.read(path, { as: 'text', offset, length })`. A range can start or end mid-line; partial lines at the edges are dropped and picked up by the next page.
- Each line is one JSON entry. Ones that matter:
  - `type: "user"`, `message.content` a string: the person's prompt. `isMeta: true` ones are skipped. `message.content` as an array starting with `tool_result`: a tool result, skipped.
  - `type: "assistant"`, `message.content` an array of blocks: `text` blocks are shown; `tool_use` blocks are one dim line each (`● Read(src/cart.ts)`); `thinking` is skipped.
  - `isSidechain: true`: subagent traffic, skipped.
  - `type: "system", subtype: "compact_boundary"` with `timestamp` and `compactMetadata.preTokens` / `trigger`: a compaction point.
  - `isCompactSummary: true` user entry: the summary written at that point; shown folded, as one line ("Summary written at this point ▸").
  - `type: "custom-title"` (`customTitle`) and `type: "ai-title"` (`aiTitle`): the session's title; the last one wins, custom over ai.
  - `type: "derived-from"` with `sessions: [{ id, via }]`, where `via` is `compact`, `clear`, `fork`, `launch` or `resume`. It can name several sessions and is repeated mid-file. A `compact` child starts with its compaction point; what was hidden is in the parent file.
  - `parentUuid` makes each file a tree: a rewind or an edited prompt leaves a branch the user went back from.
  - `compactMetadata.preservedSegment.headUuid`: the messages from there up to the boundary were kept in Claude's memory. They sit before the boundary in the file and are not repeated after it.
- `$.fs.read` answers at most 4 MiB at a time; single lines reach 1.7 MB.
- Cleanup period: `$.settings.read({ key: 'cleanupPeriodDays' })`, default 30 when unset. Days left for a session = period − days since its file's modified time.
- Opening a file in the pane, the outline, find, section copy and `@ ask` already exist and are reused. Clicks need the fullscreen layout, as today.
- Text drawn must go through `clean()` (control characters blank the pane).

## Approaches considered

- **A. Read backwards from the end a page at a time** (chosen by the user). The pane opens at the end of the session, with an "↑ earlier" control that loads the page before. Fast at any size; find covers only the loaded pages and says how far back it has searched.
- **B. Read the whole file once and index it.** Whole-session find and chapter list, but the first open of a large session could take 10 s or more and a lot of memory, and a live session's growth means reading again. Rejected: makes the common case slow.
- **C. A helper program (Python, jq).** Fastest, but the viewer is public and depends on nothing beyond Claude Code today. Rejected.

## The design

### `/view --history` (this session)

- Opens a page `claude:history` (like `claude:reply`), titled "This session".
- Reads the transcript backwards in pages of about 2 MB of file, turning each page into Markdown:
  - a prompt: `### You · 10:52` then its text, quoted;
  - Claude's text as written, under `### Claude · 10:53`;
  - tool calls: one dim line each;
  - a compaction point: a rule and a line `✂ Compacted · 3 Dec 11:02 (auto) · Claude's context went from 142k to 18k tokens`, using `preTokens` and `postTokens`. **(Builder check; my call.)** The line goes at the start of the preserved part (`preservedSegment.headUuid`), not at the boundary. Everything above it is what Claude lost. The preserved messages between it and the boundary get a dim `kept in Claude's memory` mark, so nothing Claude still has is labelled hidden.
- First view: the newest page, scrolled to the end, plus enough earlier pages to show the most recent compaction point if it is within ~8 MB of the end; the pane scrolls to that point, so what compaction just hid is on screen first.
- At the top: `↑ earlier (N MB more)`.
- **Earlier files (builder check; my call).**
  - **`compact` and `clear` parents:** the session continues there, so when the reader reaches the top of this file, `↑ earlier` keeps going into the parent file as if it were the same session. A divider reads `— continued from the session file before (compacted / cleared) —`.
  - **Choosing the parent:** use the first `derived-from` entry in the file; from its `sessions`, take the first whose `via` is `compact` or `clear` and whose id is not this session's own.
  - **`fork` and `launch`:** a link at the top, `↖ forked from "<title>"`, opens that session. **`resume`** entries are ignored.
  - **Missing parent:** if the parent file is gone or in another project folder, the top reads `The earlier part of this session was in a file that no longer exists (Claude Code's cleanup may have deleted it).`
- **Branches (builder check; my call).** Show the path that leads to the session's current end, following `parentUuid` while reading backwards (and `logicalParentUuid` across a compaction point). Where a rewind or edited prompt left a branch, a dim line reads `↺ rewound here · an earlier attempt is not shown`. Find covers only the shown path.
- The outline (`o`, `≡`) lists prompts and compaction points as headings, so jumping between them works with the existing outline.
- Find works on the loaded pages; the find bar's count ends with `· loaded back to 3 Dec 10:40 · ↑ load earlier`.
- **Put back:** a section (a prompt, a reply) gets, on hover, the existing `⧉ copy` / `⧉ text` and a new `↩ put back`:
  - up to 4,000 characters: inserted into the prompt as text, prefixed `From earlier in this session:`;
  - longer: written to a file in the session's scratchpad (`$.session.info().scratchpadDir`), or the system temp folder when there is none, named `earlier-<time>.md`; the prompt gets `@<that file>`.
  - Never sent by itself: the user finishes and sends the prompt.
- Live: a page view of the current session does not re-read while open; a `↻` in the footer re-reads the newest page when the file grew.

### `/view --sessions`

- Page `claude:sessions`, titled "Sessions".
- For each `*.jsonl` in the project folder, newest first: read only the first 64 KB and the last 256 KB to get title, first prompt (fallback title), start and end times; size and modified time from `stat`.
- One row each: `title · 3 Dec · 41 MB · 12 days left` with `↗ read` (opens it like `--history`, page `claude:session:<id>`), and `(this one)` on the current session.
- Days left from the cleanup period. A session with ≤ 7 days left shows in the warning colour. At the top, when any have ≤ 7 days: `⚠ 3 sessions will be deleted by Claude Code within a week. "cleanupPeriodDays" in settings keeps them longer (now 30).`
- When the setting is unset, say the default is 30.

### Folded-row files

- A `ui.render` hook on `ToolGroup`: when `isExpanded` is false, draw the group's own row (`await next(e)`) and under it one dim line of `↗ name` buttons (fullscreen; outside it, the same names as plain dim text, since #21151 asks to *see* them; **builder check, my call**), one per distinct file path in the calls' input (`file_path`, `path`, `notebook_path`); patterns (`Glob`/`Grep` `pattern`) as plain dim text, not buttons. At most 6 buttons, then `+N more`.
- A button opens the file in the pane (existing `openInPane`). Nothing is drawn while the group `isActive` and has no calls yet, nor when no call has a path.
- When `isExpanded` is true (ctrl+o, verbose), nothing is added; each call's own row shows its path.

### Visibility

Per the standing rule: README table and Use list, CHANGELOG, `/view --help` and `?` keys list, `WHATS_NEW`, version 0.9.0. A README GIF for `--history` if time allows.

## Left to the builder

- Exact page size and how many pages to load first, within the "responsive at any size" rule.
- How the Markdown for a turn is laid out beyond the above, and how long tool-call lines are cut.
- The scratchpad file name format and when old ones are removed (never removing anything outside that folder).
- Test structure; the project uses `claude plugin test` with `tests/pane.test.tsx`.
