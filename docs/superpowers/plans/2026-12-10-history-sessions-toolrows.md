# History, sessions and folded-row files: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/view --history`, `/view --sessions` and `↗` file buttons under folded tool rows in the file-viewer mod, released as 0.9.0.

**Architecture:** Pure transcript and session logic goes in two new files, `hooks/transcript.ts` and `hooks/sessions.ts`, each tested on its own. `hooks/register.tsx` does the I/O (byte-range reads, listing, settings) and draws the new pages. These reuse the existing page machinery that `claude:reply` and `claude:memory` use: outline, find, section hover buttons and links.

**Tech Stack:** TypeScript/TSX Claude Code mod; `claude plugin test` (bun-style `test`/`expect`); `claude plugin validate`; `npx -p typescript tsc -p . --noEmit`.

**Spec:** `docs/superpowers/specs/2026-12-10-history-sessions-toolrows-design.md`. Read it first; this plan argues from it.

## Global Constraints

- No new top-row buttons. Everything is a `/view` flag, a key, a hover control or in the content.
- Every string drawn passes through `clean()` (`hooks/register.tsx`): a control character blanks the pane.
- Never write to a transcript or to settings; nothing leaves the machine. The only write is the put-back file in the scratchpad or temp folder.
- Reads: at most 4 MiB per `$.fs.read`. Page size `PAGE_BYTES = 2 * 1024 * 1024`. The first view reads at most `FIRST_VIEW_BYTES = 8 * 1024 * 1024` per file.
- Put back: ≤ `PUT_BACK_INLINE = 4000` characters go in as text prefixed `From earlier in this session:`. Longer ones go to a file, `earlier-<HHMMSS>.md`, given as `@<path>`.
- Cleanup period: `$.settings.read({ key: 'cleanupPeriodDays' })`, default `30`. A session counts as "close" at `≤ 7` days left.
- Folded rows: at most `6` file buttons, then `+N more`.
- Page ids: `claude:history` (this session), `claude:session:<id>` (another session), `claude:sessions` (the list). Titles: "This session", the session's title, "Sessions".
- Release: version `0.9.0` in `.claude-plugin/plugin.json` and `VERSION` in `hooks/register.tsx`. Update `WHATS_NEW`, the README table and Use list, CHANGELOG, `KEYS` and `helpText()` (standing rule).
- Test sessions launched by hand use `--settings '{"remoteControlAtStartup": false}'`.

## Review Focus

1. **A multi-byte character at a page edge** (emoji, `é`). Expected: shown intact. Pages start just after a newline byte, found in a `{ as: 'bytes' }` read, so a text read never splits a character. Test in Task 3.
2. **A JSON line longer than a page**: lines reach 1.7 MB, and a page could end mid-line in a longer one. Expected: the line is carried into the next earlier read and parsed whole. Test in Task 3.
3. **A truncated last line in a live session**, where Claude is still writing. Expected: skipped without an error. Test in Task 2.
4. **A parent chain that loops**: `resume` names the session itself, or A→B→A. Expected: each file is read at most once and the reader stops. Test in Task 3.
5. **A brand-new session**: empty `transcriptPath`, or a file with no prompt yet. Expected: the pane says "Nothing in this session yet". Test in Task 3.

---

### Task 1: Unknown options say so

**Files:** Modify `hooks/register.tsx` (the `command.run` handler, before path resolution). Test `tests/pane.test.tsx`.

**Interfaces:** Produces nothing other tasks use.

- [ ] **Step 1: Write the failing test.** Name it `"an unknown --option is named, not looked for as a file"`. `$.command.run({ command: 'view', args: '--histroy', ...typed })` returns text containing `Unknown option --histroy` and `/view --help`. No `fs.stat` call is made for a path ending in `--histroy`; record the stat calls and assert this.
- [ ] **Step 2: Run** `claude plugin test .`. Expected: the new test fails.
- [ ] **Step 3: Implement.** After every known flag is handled, a `typed` that starts with `--` and has no `/` answers `Unknown option ${typed}. /view --help lists them.`
- [ ] **Step 4: Run** `claude plugin test .`. Expected: all pass.
- [ ] **Step 5: Commit** with the message `Name unknown /view options instead of looking for a file`.

### Task 2: Transcript parsing (pure)

**Files:** Create `hooks/transcript.ts` and `tests/transcript.test.ts`.

**Interfaces, produced:**
```ts
export type Node = { uuid: string; parent?: string; turn?: Turn }
export type Turn =
  | { kind: 'prompt'; uuid: string; at: string; text: string }
  | { kind: 'reply'; uuid: string; at: string; text: string; tools: string[] }
  | { kind: 'compact'; uuid: string; at: string; trigger: string; pre: number; post: number; keptFrom?: string }
  | { kind: 'summary'; uuid: string; at: string; text: string }
export type Parent = { id: string; via: 'compact' | 'clear' | 'fork' | 'launch' }
export type Parsed = { nodes: Node[]; parents: Parent[]; title?: string; leaf?: string }
export function parseLines(text: string, selfId: string): Parsed
export function walkBack(nodes: Node[], from: string | undefined): { shown: Turn[]; next: string | undefined; rewoundAt: string[] }
export function historyMarkdown(turns: Turn[], rewoundAt: string[], now: number): string
export const compactHeading: (t: Extract<Turn, { kind: 'compact' }>) => string
```

**What each does:**
- **`parseLines`**
  - Gives a node for every JSON line with a `uuid`, in file order. `parent` is `parentUuid ?? logicalParentUuid`.
  - Sets `turn` per the spec's Constraints list. Skipped entries (`isSidechain`, `isMeta`, tool results, thinking blocks, other types) still produce a node, so the chain stays whole.
  - A tool-use block becomes `Name(arg)`, where `arg` is `file_path`, `path`, `pattern` or `command`, whichever comes first, cut to 60 characters.
  - `parents` comes from the first `derived-from` line: entries whose `via` is `compact`, `clear`, `fork` or `launch` and whose `id !== selfId`, in that order.
  - `title`: the last `custom-title` wins, else the last `ai-title`.
  - `leaf`: the last `last-prompt.leafUuid`, else the last node's uuid.
  - Lines that aren't valid JSON are skipped.
- **`walkBack`** walks `nodes` from last to first. It keeps the nodes whose uuid equals the current target, then sets the target to that node's `parent`, and returns their turns oldest-first. `next` is the target still being looked for, which the earlier page continues with. A `prompt` node that is not on the path and whose parent is on the path adds that parent's uuid to `rewoundAt`.
- **`historyMarkdown`**
  - A prompt becomes `## You · 10:52 · <first 50 chars>` and then its text, each line prefixed `> `.
  - Consecutive reply turns form one block that starts `**Claude** · 10:53`, then the text, then each tool as `` `● Read(src/cart.ts)` `` on its own line.
  - A compact turn becomes `---`, then `## ` + `compactHeading(t)`. It goes before the turn whose uuid is `keptFrom` when that turn is shown, else at its own place. The turns between `keptFrom` and the compact turn get a first line `*kept in Claude's memory*`.
  - A summary turn becomes `*Summary written at this point (N characters)*`.
  - `rewoundAt` uuids get `*↺ rewound here · an earlier attempt is not shown*` after their block.
  - Times are local HH:MM. A day heading `# 3 Dec` goes in wherever the date changes.
- **`compactHeading`** returns `` `✂ Compacted · ${d} ${hh:mm} (${trigger}) · Claude's context went from ${k(pre)} to ${k(post)} tokens` ``, where `k(142000) = '142k'`.

- [ ] **Step 1: Write the failing tests** in `tests/transcript.test.ts`. Build fixtures as JSON lines in the test file:
  - `"parseLines keeps the chain and picks turns"`: a prompt, an assistant entry with text, `tool_use(Read file_path:'src/a.ts')` and thinking, a tool_result, an `isMeta` user, a sidechain, and a truncated final line `{"type":"user"`. Expect turns `prompt`, `reply` with `tools: ['Read(src/a.ts)']`, and 6 nodes. No throw.
  - `"parseLines reads parents, title and leaf"`: `derived-from` with `[{id:'self',via:'resume'},{id:'p1',via:'fork'},{id:'p2',via:'compact'}]` gives `parents` equal to `[{id:'p1',via:'fork'},{id:'p2',via:'compact'}]`. `ai-title` followed by `custom-title` gives the custom one. `last-prompt.leafUuid` gives the leaf.
  - `"walkBack follows the path and marks a rewind"`: chain a→b→c, plus x whose parent is a and which is a prompt. `walkBack(nodes, 'c')` gives the turns of a, b, c, `rewoundAt: ['a']` and `next: undefined`. Starting from a node whose parent is missing gives `next` equal to that parent's id.
  - `"the cut line goes where Claude's memory starts"`: turns p1, r1, p2 (= keptFrom), r2, compact. The markdown has the `✂ Compacted` heading before `## You · … p2`. `*kept in Claude's memory*` appears exactly once, under p2. The heading contains `from 142k to 18k tokens` when pre=142000 and post=18000.
- [ ] **Step 2: Run** `claude plugin test .`. Expected: the 4 new tests fail (the module is missing).
- [ ] **Step 3: Implement** `hooks/transcript.ts` to the interfaces above. Import `clean` is not needed here; register.tsx cleans the result.
- [ ] **Step 4: Run** `claude plugin test .` and `npx -p typescript tsc -p . --noEmit`. Expected: all pass, no type errors.
- [ ] **Step 5: Commit** with the message `Parse transcripts into the path, turns and history Markdown`.

### Task 3: `/view --history` and reading other sessions

**Files:** Modify `hooks/register.tsx`, and `types/index.d.ts` (a `histTick` atom: `Shaped<number>`). Test `tests/pane.test.tsx`.

**Interfaces:**
- Consumes `parseLines`, `walkBack`, `historyMarkdown` and `compactHeading` from Task 2.
- Produces:
```ts
export const HISTORY = 'claude:history'
export const SESSION_PREFIX = 'claude:session:'
const isPage = (p: string) => p === REPLY || p === MEMORY || p === HISTORY || p.startsWith(SESSION_PREFIX)  // Task 5 adds `|| p === SESSIONS`
type Reader = { files: string[]; file: string; end: number; carry: string; target?: string; turns: Turn[]; rewoundAt: string[]; done: boolean; missing: boolean; seen: Set<string>; loadedAt: number; fileSize: number }
async function openHistory($, sessionId?: string): Promise<void>   // sessionId absent = this session
async function loadEarlier($, page: string, maxBytes = PAGE_BYTES): Promise<void>
```
- Readers live in a module-level `Map<string, Reader>`, keyed by page id (they are large, so not in atoms). Each load bumps `histTick`, and the pane reads `histTick` so that it redraws.

**Behaviour:**
- **Reading a page:**
  - Read `[max(0, end − PAGE_BYTES), end)` as bytes and find the first `\n` (byte 10) at index k. When the start is 0, use k = −1.
  - Read the text of `[start + k + 1, end)`, append `carry`, then parse it.
  - The new `carry` is the text of `[start, start + k + 1)`, read as text, and it may be empty. Set `end = start`.
  - With no newline in the page and `start > 0`, set `carry` = the whole page + carry and keep reading earlier: a line longer than a page.
- **The walk:**
  - Run `walkBack` with `target` (starting from `leaf`) and prepend the result to `turns`.
  - At file start (`end === 0`) with `target` still set, take `parents[0]` when its `via` is `compact` or `clear` and it is not in `seen`. Its file is `<dir>/<id>.jsonl`; if `$.fs.stat` fails, set `missing = true` and `done = true`.
  - Otherwise, a `fork` or `launch` parent becomes a link line at the top, `↖ forked from "<title>"`, made a link to `claude:session:<id>` (Task 5 makes `claude:` links open pages).
  - A divider `— continued from the session file before (compacted) —` goes between files.
- **First view:** load pages until a compact turn is among `turns` or `FIRST_VIEW_BYTES` have been read. Then open the pane with `openAt(page, { anchor: slug(compactHeading(latest)) })` when there is one, else at the end.
- **Drawing:** the body is `historyMarkdown(...)` through `clean()`.
  - A Button `↑ earlier (N MB more)` (key `hist-earlier`) above the content while not `done`. If `missing`, show the spec's missing-parent sentence in its place.
  - The footer adds `↻` (key `hist-refresh`) when the current file's size is larger than `fileSize`.
  - The find count gets ``· loaded back to ${day hh:mm}``.
- **Empty states:** an empty `transcriptPath`, or no turns after reading the whole file, shows `Nothing in this session yet.`

- [ ] **Step 1: Write the failing tests** in `tests/pane.test.tsx`. Stub `session.info` to `{ transcriptPath: '/p/s1.jsonl' }`. Stub `fs.read` to serve byte ranges of in-memory files: `as: 'bytes'` returns `{ base64 }` of the UTF-8 slice, `as: 'text'` returns the decoded slice. Stub `fs.stat` and `fs.list`. Use `PAGE_BYTES` exported and overridable as `setPageBytesForTests(n)`, so small fixtures still span pages.
  - `"--history opens at the latest compaction, and ↑ earlier loads more"`: page size 300 bytes, a 2-page file with a compaction in the newest page. Expect `goto` anchored at the ✂ heading. Press `hist-earlier`, and the earliest prompt's text appears.
  - `"a character split by a page edge is shown whole"`: a prompt `naïve café 🎉` placed so that a page boundary falls inside it. Expect that text exactly.
  - `"a line longer than a page is read whole"`: page size 100, with one prompt line of 250 bytes. Expect its text.
  - `"history continues into the parent file, and a loop stops"`: s1 derives from s0 via `compact`, and s0 derives from s1 via `compact`. Expect s0's prompt, the divider, each file read once (count the text reads per path), and `done`.
  - `"a missing parent says so"`: s1 derives from a deleted s0. Expect the text `no longer exists`.
  - `"an empty session says so"`: `transcriptPath: ''`. Expect `Nothing in this session yet.`
- [ ] **Step 2: Run** `claude plugin test .`. Expected: the new tests fail.
- [ ] **Step 3: Implement** per the behaviour above. Add `--history` to the command, the argument hint, `KEYS` and `helpText()`.
- [ ] **Step 4: Run** `claude plugin test .` and tsc. Expected: all pass.
- [ ] **Step 5: Commit** with the message `Add /view --history: this session as it was, across compactions`.

### Task 4: Put back

**Files:** Modify `hooks/register.tsx` (the heading hover row that holds `sec-copy`, `sec-text` and `sec-ask`). Test `tests/pane.test.tsx`.

**Interfaces:**
- Consumes the history pages from Task 3 and the existing `sourceOf` / section helpers.
- Produces the hover button key `sec-back:<n>`, shown only on `HISTORY` and `SESSION_PREFIX` pages.

**Behaviour:**
- The section's text is its Markdown source with the `> ` quote marks removed.
- Up to `PUT_BACK_INLINE` characters: `$.prompt.fill({ text: 'From earlier in this session:\n\n' + text + '\n\n', mode: 'insert' })`.
- Longer:
  - `dir = (await $.session.info()).scratchpadDir ?? (await $.env.get('TMPDIR')) ?? '/tmp'`.
  - Write `${dir}/earlier-${HHMMSS}.md` with `$.fs.write`.
  - Fill the prompt with `@${path} `.
  - Toast: `Put back as a file: <tilde path>`.

- [ ] **Step 1: Write the failing tests.**
  - `"put back inserts a short section as text"`: expect a fill whose text starts `From earlier in this session:` and contains the prompt's text without the `> ` marks.
  - `"put back hands a long section over as a file"`: a 5,000-character reply. Expect one `fs.write` under the stubbed scratchpad, named `earlier-`, and a fill of `@<that path> `.
  - `"put back is not offered on ordinary files"`: no `sec-back:` key on a `.md` file.
- [ ] **Step 2: Run** the tests. Expected: fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests and tsc. Expected: all pass.
- [ ] **Step 5: Commit** with the message `Add put back: a part of the history goes into the prompt`.

### Task 5: `/view --sessions`

**Files:** Create `hooks/sessions.ts` and `tests/sessions.test.ts`. Modify `hooks/register.tsx` and `tests/pane.test.tsx`.

**Interfaces, produced:**
```ts
export const SESSIONS = 'claude:sessions'
export type SessionMeta = { id: string; path: string; title: string; start?: string; end?: string; size: number; mtimeMs: number }
export function metaFrom(head: string, tail: string): { title?: string; firstPrompt?: string; start?: string; end?: string }
export function daysLeft(mtimeMs: number, now: number, period: number): number   // Math.ceil(period − (now − mtimeMs)/86_400_000), never below 0
export type SessionRow = { id: string; label: string; isClose: boolean; isCurrent: boolean }
export function sessionRows(list: SessionMeta[], period: number, current: string, now: number): SessionRow[]
export function sessionsBanner(rows: SessionRow[], period: number, isDefault: boolean): string | undefined
```

**What each does:**
- **`metaFrom`** applies `parseLines`-style title rules to the 64 KiB head and the 256 KiB tail. The first prompt's first 60 characters are the fallback title; when there is none either, the title is `(untitled)`.
- **`label`**: `` `${title} · ${3 Dec} · ${41 MB} · ${n} days left` ``. The current session gets `(this one)` in place of days left.
- **`sessionsBanner`**, when any row is close: `` `⚠ ${n} sessions will be deleted by Claude Code within a week. "cleanupPeriodDays" in settings keeps them longer (now ${period}${isDefault ? ', the default' : ''}).` ``
- **The page draws** the banner in the warning colour, then one row per session: a Button `↗ <label>` (key `sess:<id>`) that opens `claude:session:<id>` through `openHistory($, id)`. Close rows are in the warning colour. Rows are newest first by `mtimeMs`.
- **Links:** links whose target starts with `claude:session:` open that page (used by Task 3's fork link).

- [ ] **Step 1: Write the failing tests.**
  - `"daysLeft counts down from the cleanup period"`: 10 days old with period 30 gives 20; 31 days old gives 0.
  - `"rows put the newest first and mark close and current ones"`.
  - `"the banner names the setting and the default"`: contains `cleanupPeriodDays` and `now 30, the default`.
  - `"metaFrom falls back to the first prompt"`.
  - In pane tests, `"/view --sessions lists sessions and opens one"`: stub `fs.list` of `/p` with two `.jsonl` files and one directory, plus `settings.read`. Expect 2 `sess:` buttons. Pressing one shows that session's prompt.
- [ ] **Step 2: Run** the tests. Expected: fail.
- [ ] **Step 3: Implement.** Add `|| p === SESSIONS` to `isPage`. Use `$.fs.list(dir)` for size and time, so no `stat` call is needed. Read the head and tail with `as: 'text'` ranges, dropping the partial line at the cut.
- [ ] **Step 4: Run** the tests and tsc. Expected: all pass.
- [ ] **Step 5: Commit** with the message `Add /view --sessions with days left before cleanup`.

### Task 6: Files under folded rows

**Files:** Modify `hooks/register.tsx` (a new `ui.render` hook on `{ component: 'ToolGroup' }` next to the `AssistantMessage` one). Test `tests/pane.test.tsx`.

**Interfaces, produced:**
```ts
export function groupTargets(calls: ReadonlyArray<{ tool: string; input: unknown }>): { files: string[]; patterns: string[] }
```
- Files come from `input.file_path` or `input.notebook_path`, distinct and in call order. Patterns come from `input.pattern` for `Glob` and `Grep`. `path` is not used: on `Grep` and `Glob` it is a folder. This narrows the spec's list, since it would otherwise open folders.

**Behaviour:**
- When `e.props.isExpanded`, or there are no files and no patterns, return `next(e)` unchanged.
- Otherwise draw a column: `await next(e)`, then one row.
  - In fullscreen (`e.viewport?.isFullscreen !== false`), up to 6 Buttons `↗ ${baseName}` (keys `grp:<k>`), each calling `openInPane($, path)`. Then dim Text `+N more` when there are more, and dim Text of the patterns.
  - Outside fullscreen, one dim Text line of the names and patterns.
- Every label is cleaned.

- [ ] **Step 1: Write the failing tests.**
  - `"groupTargets takes files and patterns, not folders"`.
  - `"a folded row lists its files as buttons that open them"`: mount a `ToolGroup` render with 8 Read calls. Expect 6 `grp:` buttons and `+2 more`; pressing `grp:0` opens the first file.
  - `"outside fullscreen the names show as text"`.
  - `"an expanded group is left alone"`.
- [ ] **Step 2: Run** the tests. Expected: fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests and tsc. Expected: all pass.
- [ ] **Step 5: Commit** with the message `Show the files under folded tool rows`.

### Task 7: Release 0.9.0 and check it live

**Files:** `.claude-plugin/plugin.json`, `hooks/register.tsx` (`VERSION`, `WHATS_NEW`), `README.md`, `CHANGELOG.md`.

- [ ] **Step 1: Bump** to `0.9.0`.
  - `WHATS_NEW = '/view --history shows this session before compaction, /view --sessions shows days left before cleanup, folded rows list their files'`.
  - README: rows in "What it does" and items in Use.
  - CHANGELOG: an `## 0.9.0` entry.
  - Check that `/view --help` lists `--history` and `--sessions`.
- [ ] **Step 2: Run** `claude plugin validate .`, `claude plugin test .` and tsc. Expected: validation passed, every test passing, no type errors. Check that `VERSION` equals the manifest version.
- [ ] **Step 3: Check live** with the screenshot tool, in this project (it has a real compacted session):
  - `/view --history` lands on a ✂ line, and `↑ earlier` loads more.
  - `/view --sessions` shows days left, and opening a session works.
  - A folded "Read N files" row shows `↗` buttons.
  - Record what each showed.
- [ ] **Step 4: Run the secrets scan** (`scan_secrets` from the plugin-authoring skill) on the repo. If it can't run, don't push.
- [ ] **Step 5: Commit, push** `feat/history-sessions` and open a pull request. Don't merge until the user says so.
