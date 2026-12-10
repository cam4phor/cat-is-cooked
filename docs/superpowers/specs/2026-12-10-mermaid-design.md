# Mermaid diagrams in the pane: design

Date: 2026-12-10 · Version target: 0.11.0 · Status: user asked to "do the mermaid plan and build it using superpowers in subagent mode". Everything marked *my call* was decided by Claude on the user's behalf, because the user handed those decisions over.

## Intent
The user asked for "a mermaid viewer built into this, with a raw and a diagram view". Today `/view` shows Mermaid as code. Claude Code itself can't draw Mermaid either (anthropics/claude-code#14375).

On this Mac the diagrams come from:
- 50 Markdown files with ```` ```mermaid ```` blocks, mostly AI-written reports and handoffs;
- 32 `.mmd` / `.mermaid` files;
- Claude's own replies (16 sessions in this project mention Mermaid).

Of the 92 diagrams found, 83% are flowcharts (`flowchart` / `graph`). The rest are 8 class diagrams, 2 pie charts, and one each of sequence, state and xychart. The median is 8 lines long and the largest 174.

Success: opening any of those shows the diagram drawn in the pane, with a one-click way to see the code, and nothing has to be installed.

## Goals
- Draw Mermaid **in the pane as box-drawing text** for every `mermaid` fence in Markdown (files, the ❝ reply view, history and session pages) and for whole `.mmd` / `.mermaid` files.
- A **diagram / code** switch per diagram. Diagram is the default.
- Local and offline. No network, no install, no new runtime dependency.
- Clear fallbacks: syntax errors, unsupported kinds and diagrams too wide for the pane all show the code with one dim line saying why.

## Non-goals
- Pixel images (PNG via mmdc / mmdr). This is a possible later tier; see "Later".
- Editing diagrams, exporting SVG/PNG, and mermaid.live links. The live link would put the diagram text in a URL and send it off the machine.
- Pie, gantt, mindmap, git graph, timeline and other kinds the text engine can't draw. These show as code with a note.

## Anti-goals
- Sending diagram text anywhere off the machine.
- A new top-row button. The pane's top row stays as it is; the switch lives next to each diagram.
- Garbled output. A diagram that would wrap must never be drawn wrapped. It falls back to code instead.

## Constraints
- **Mod runtime.** The mod runs TypeScript with relative imports, and has no DOM and no Node APIs. A `Button` card may hold only strings, `Text`, `Box`, `Image` and `Svg`. The terminal draws no `Svg`.
- **Engine limits.**
  - One drawing holds at most 100,000 characters and 20,000 nodes, nested at most 32 deep.
  - Click-to-copy (0.10.0) budgets cards against these limits. Diagrams must join that budget.
- **Text, paths and pages.** Every drawn string goes through `clean()`. Home paths show as `~`. Page ids, `isPage` and the existing raw toggle (`raw` chip) for files keep working.

## Approaches considered
1. **Vendor beautiful-mermaid's text engine (chosen, *my call*).**
   - lukilabs/beautiful-mermaid, MIT, about 11k stars. It is a TypeScript port of AlexanderGrooff/mermaid-ascii (MIT) with its own regex parser.
   - It has no npm dependencies on its text path and no Node or DOM use, apart from two guarded environment probes in `ansi.ts`.
   - The API is `renderMermaidASCII(text, { useAscii:false, colorMode:'none', paddingX, paddingY })`, which returns a string.
   - It supports flowchart / graph (TD, TB, LR, BT, RL; subgraphs; 14 shapes; edge labels; dotted and thick edges), stateDiagram, sequenceDiagram, classDiagram, erDiagram and xychart. That is every kind found locally except pie.
   - About 8k lines in all, or about 5.5k for flowcharts only. 63 golden files ship with it.
2. **Call a local renderer program** (mermaid-ascii, mermaid-text or mmdflux via `$.process.run`). None is installed here. Using one would make every user install a binary, and adds a process round trip on every draw.
3. **Pixel images** via mmdc (needs Chrome, about 2 s per diagram) or mmdr (a Rust binary). Best fidelity on Ghostty, kitty and iTerm2, but it needs an install and only works in image-capable terminals. Deferred to "Later".
4. **Write our own layout.** Weeks of work to reach what option 1 already does. Rejected.

## Design
### Engine
- Vendor the text engine into `hooks/vendor/beautiful-mermaid/`.
  - Copy only what the text path needs.
  - Keep the upstream file layout.
  - Add a `LICENSE` holding both copyright notices: "Copyright (c) 2026 Craft Docs" and "Copyright (c) 2023 Alexander Grooff".
  - Add a `VENDORED.md` with the upstream URL, commit hash, and every local edit made.
- Edits to the vendored code are limited to:
  - neutralising the `document` / `process` probes in `ansi.ts`;
  - import-path suffixes, if the mod runtime needs them;
  - anything the mod's type check refuses.
  Each edit is listed in `VENDORED.md`.
- Wrap the engine in `hooks/mermaid.ts`. This module is pure and exposes:
  - `kindOf(source)`, which returns the diagram kind or `undefined`;
  - `drawMermaid(source, { width })`, which returns `{ ok: true, lines } | { ok: false, reason }`. It never throws.
  - Results are cached by `source + width`, with a bounded cache.
  - Sources over 20 KB are not drawn; the reason is "too long to draw".
  - Every drawn character passes through `clean()`.
- Width fitting, in order:
  1. Draw with the default padding.
  2. If the widest line is wider than the pane, draw again with `paddingX: 1`.
  3. If it is still too wide, return `{ ok: false, reason: 'too wide for the pane (N columns, the pane has M) — f gives it the whole window' }`.
- Display width is counted per code point. Box-drawing characters are one column wide. CJK labels may misalign; that is accepted for now (*my call*).

### Where it shows
- **A `mermaid` fence in Markdown.** The code block segment whose language is `mermaid` draws as a diagram block.
  - First a small dim row: the kind (e.g. `flowchart`), then the buttons `◇ diagram`, `‹› code` and `⧉ copy`. These are in-content buttons; the current view is shown bold, the other dim. `⧉ copy` copies the Mermaid source.
  - Then the drawn lines, each as one non-wrapping `Text` (truncate, never wrap). Or, in code view, the existing code-block drawing.
- **`.mmd` and `.mermaid` files.** The whole file is one diagram.
  - The file's existing top-row `raw` chip is the switch. Diagram is the default; raw shows the code with line numbers as raw does for every file.
  - The kind row appears above the diagram without the switch buttons, keeping `⧉ copy`.
- **Fallback.** When the diagram can't be drawn, the code is shown as a code block, with a dim warning line above it: `Couldn't draw this diagram: <reason>`. Reasons: a syntax error with the parser's message, an unsupported kind (`pie diagrams aren't drawn yet`), too wide, or too long.
- **Pages.** This works on the ❝ reply view, history and session pages too. A Claude reply holding a diagram is the case anthropics/claude-code#14375 asks for.
- **Switch state.** Kept per diagram in an atom keyed by `path + fence index`, for the session. The default is diagram.
- **Click to copy.** A diagram block is not a click target. Its `⧉ copy` copies the source. When click-to-copy is off, behaviour is the same.
- **Limits.** The node and character budget counts each diagram's drawn characters and its lines, which is about one node per line. A diagram that doesn't fit in what is left shows its code with the reason `the pane is full`.

### Docs and release
- Version 0.11.0.
- `WHATS_NEW`: "Mermaid diagrams draw in the pane (◇ diagram / ‹› code), in Markdown and .mmd files".
- Update the README "What it does" table, the Use list, CHANGELOG, `/view --help` KEYS and the credits. The README gets a "Credits" line for beautiful-mermaid and mermaid-ascii.

## Testing
- Unit tests for `hooks/mermaid.ts`:
  - kind detection;
  - flowchart TD and LR;
  - subgraph;
  - sequence;
  - class;
  - syntax error gives `ok:false`;
  - pie gives `ok:false` "aren't drawn yet";
  - the width fallback;
  - the cache;
  - the never-throws guarantee.
- 6–10 upstream golden files are ported as inline strings, to prove the vendored copy matches upstream output.
- Pane tests:
  - a fence draws diagram lines;
  - `‹› code` switches to code and `◇ diagram` back;
  - `⧉ copy` copies the source;
  - a `.mmd` file draws, and `raw` shows the code;
  - a fence with an error shows the reason and the code;
  - a reply-view diagram;
  - the budget fallback.
- Real-data check: run `drawMermaid` over the 92 local diagrams (read-only). Report how many draw, how many fall back, and why.

## Later (not in 0.11.0)
- An image tier: if `mmdr` or `mmdc` is on PATH, or a command is set in the settings, draw a PNG via `Image` on Ghostty, kitty and iTerm2.
- Pie charts as text bars.
- Colours from `classDef` / `style` (the engine supports ANSI colour modes; the pane would need per-run colours).

## Left to the builder
- How to split the vendored files: full engine or flowchart-plus-others.
- The exact non-wrapping `Text` prop, taken from TextProps.
- Where the kind/switch row sits relative to the hover-row conventions.
- How the code view reuses the code-block drawing.

## Builder check: answers (all *my call*; the user handed these over)
1. **Width rescue and target.**
   - Fitting goes in this order:
     1. Draw with the default padding.
     2. Draw with `paddingX: 1`.
     3. Draw with `paddingX: 1, paddingY: 0, boxBorderPadding: 0`.
     4. For `LR`/`RL` flowcharts and graphs, draw again top-down by rewriting only the header direction to `TD`. The kind row then says `drawn top-down to fit`.
     5. Otherwise fall back to the code.
   - No clipping and no horizontal scroll: a cut diagram misleads.
   - The real-data check reports draw / fallback counts at a 76-column document (a 80-column pane) and at a 140-column one. The target is at least 80% of the 92 local diagrams drawing at 140 columns. Missing it is reported, not a blocker.
2. **Width.** M is the document width the pane already computes (`width = columns - 4`, register.tsx ~2140). Fences are their own segments, never indented inside a list item's drawing, so no further indent is taken off. `f` already exists (0.8.0, hotkey `f`, full window). It redraws with the larger `columns`, so caching by `source + width` is correct.
3. **The `raw` chip.**
   - The chip exists today only for Markdown files (`isMarkdown`, register.tsx ~1864; the `r` key ~2030). Other text files draw as code.
   - Add `.mmd` and `.mermaid` to the files that have a formatted view: formatted means the diagram, raw means the code with line numbers.
   - `.mmd` only ever opens as a file. Pages hold Markdown, so a page's diagrams come from fences.
4. **Switch-state key.**
   - The key is the page id or the file path, plus a short hash of the diagram source. Page ids are stable: `claude:reply`, `claude:history`, `claude:session:<id>`.
   - A streaming reply's diagram changes hash as it grows and falls back to the default (diagram), which is fine.
   - The fence index is not used, because indexes shift.
5. **Budget order.**
   - One pass, top to bottom, in the same order as the click-to-copy cards; history pages go newest first, as they already do.
   - A diagram's cost is its characters plus one node per line plus 4.
   - A diagram that doesn't fit shows its code with `the pane is full`. Once there is no room even for that row, it is a plain code block.
   - Every block is charged up front, a diagram as the plain code block it can fall back to, so nodes past the limit can't blank the pane.
   - Diagrams take their share before paragraph cards do (ruling R15, revised from "no reserve ahead of cards"). The two lose differently: a diagram that loses falls back to its code, while a paragraph that loses still draws, as Markdown, and only loses its click target. So the budget goes to the one whose loss shows.
6. **The code-block drawing.** Touching it is allowed. Non-Mermaid code blocks must look and behave exactly as before. The Mermaid row and the warning line are drawn by the new diagram block, which reuses the code drawing for its code view.
