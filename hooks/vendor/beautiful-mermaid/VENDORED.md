# Vendored: beautiful-mermaid (text engine only)

- Upstream: https://github.com/lukilabs/beautiful-mermaid
- Commit: 2ac8bbbb060ca0a65a6a21f3200bd99b1587b488 (2026-05-06, v1.1.3)
- Licence: MIT (see LICENSE)

## Files copied (42, unchanged except as listed below; `ascii/work.ts` is ours)
- `ascii/*.ts` and `ascii/shapes/*.ts` (the whole text engine, without its tests)
- `parser.ts`, `types.ts`, `multiline-utils.ts`, `text-metrics.ts`, `theme.ts`
- `class/{parser,types}.ts`, `er/{parser,types}.ts`, `sequence/{parser,types}.ts`, `xychart/{parser,colors,types}.ts`
- `LICENSE`

Left out: SVG renderer, ELK layout, `entities`, styles, and all tests.

## Edits
1. `ascii/ansi.ts`: `detectColorMode()` now returns `'none'` without probing `process` or `document`, and the `declare const document` line is removed. The mod always passes `colorMode: 'none'`.

2. Every relative import drops its `.ts` suffix (`from '../parser.ts'` becomes `from '../parser'`), so `tsc -p .` and `claude plugin validate .` accept it without `allowImportingTsExtensions`. The mod runtime resolves both forms.

3. `ascii/grid.ts`, `createMapping()`: reads of `highestPositionPerLevel[level]` fall back to `0` (`?? 0`). The array has 100 entries, so the 26th node of a chain (level 100) got an `undefined` coordinate. The A* target then had a `NaN` side and could never be reached, and the search ran forever. In the 120-node chain with cross edges, `reserveSpotInGrid` instead recursed on `NaN` until the stack overflowed. This is the 24-vs-26 cliff: a chain draws at 25 nodes and hangs from 26.

4. `ascii/edge-bundling.ts`, `analyzeEdgeBundles()`: a fan-in bundle whose target is on the top row (grid y = 0) is skipped, and so is a fan-out bundle with any target on the top row. Those edges are routed one by one, like unbundled edges. The fan-in junction would sit at y = -1, and a top-row node's top entry can only be reached from y = -1. The pathfinder never enters negative cells, so both targets were unreachable and the search ran forever. Upstream hangs on inputs as small as `flowchart TD; A --> B; B --> C; B --> A`. These are exactly the bundles that could never be routed, so no diagram that drew before changes.

5. `ascii/pathfinder.ts`, `getPath()`: the A* search stays within 2 cells past the largest occupied grid x/y (and `from`/`to`). The extent is cached per grid in a `WeakMap`. The grid used to be open-ended (only x, y >= 0 was blocked), so any unreachable target meant a search that never ended. A shortest path never needs to leave that box, since the column and row just past the grid are empty. Unreachable targets now return `null`, and upstream's existing fallbacks take over. The second spare cell keeps tie-breaking the same as upstream's: with only 1 spare cell, one of 258 corpus renders took a different equal-length route.

6. Work budget, a backstop that makes every render finish:
   - New file `ascii/work.ts` (not upstream). It defines `WORK_LIMIT = 41_500_000` units, the charges below, `resetWork()`, `spendWork()`, `workLeft()` and `withWorkBudget(limit, fn)`. Spending past the budget throws `Error('mermaid: work limit')`. `withWorkBudget` nests: the outer budget is restored afterwards.
   - Each kind of work is charged what it costs in the mod's runtime (`claude plugin test`, colours off), at about 9 ns a unit:
     - `ascii/canvas.ts` `mkCanvas()` and `mkRoleCanvas()`: one unit per cell (8–11 ns), plus `COLUMN_COST = 2` per column (each column is its own array, and a 30,000 × 1 canvas costs twice as much per cell as a square one). Every canvas, including copies, merges and growth, is made by these two. Drawing makes a full-size canvas per edge, so its cost grows with edges × area.
     - `ascii/canvas.ts` `canvasToString()`: `TEXT_CELL_COST = 3` per cell. Reading the canvas a row at a time across column arrays costs 12–19 ns a cell, and the wrapper then trims and measures the text, ~5 ns a cell. A sequence diagram makes one big canvas, so this is a third of its time.
     - `ascii/canvas.ts` `increaseSize()` and `increaseRoleCanvasSize()`: `COPY_CELL_COST = 2` per cell copied (~13 ns), on top of the new canvas. Class and ER diagrams grow their canvas once per relationship label or detour, and these copies were over half their time, uncharged.
     - `ascii/canvas.ts` `mergeCanvases()`: `MERGE_CELL_COST = 1` per cell read, the base and every overlay (8–10 ns). Merging was half of a flowchart's time, uncharged.
     - `ascii/pathfinder.ts`: each A* step charges `PATH_STEP_COST = 448` (2.6–4.2 µs; the most on wide grids, such as one node with 299 children).
     - Scans that the layout repeats per node, per edge or per cell, which used to run unbudgeted, charge `MAP_STEP_COST = 32` per Map entry (~275 ns) and 1 per array element:
       - `ascii/class-diagram.ts` `isInsideBox()`: `placed.size × MAP_STEP_COST` per call. A 1,600-class inheritance chain spent 2.2 s here.
       - `ascii/converter.ts`: the subgraph dedupe's `nodeMap` scan costs `MAP_STEP_COST` per entry, and the parent-subgraph `includes` costs `sg.nodes.length + 1`. 600 nested subgraphs with one edge spent 27 s here.
       - `ascii/grid.ts` `getNodeSubgraph()` / `isNodeInAnySubgraph()`: `sg.nodes.length + 1` per subgraph scanned.
   - `ascii/index.ts`: `renderMermaidASCII()` calls `resetWork()` on entry. Inside `withWorkBudget()` that does nothing, so the mod's wrapper spends one budget across the first render and its top-down retry.
   - Sizing:
     - With these charges a whole diagram costs 8–11.5 ns a unit, whatever its kind (before, 16–27 ns: an ER chain at the old limit took 563 ms). The limit is therefore at most about 0.5 s of drawing. A test sweeps ten costly shapes at the limit's cliff, the largest size under it (98–100% of it) and the next one up, which is too big: a sequence fan-out and fan-in, a class tree with members, a class inheritance chain, an ER chain, a chain of subgraphs, nested subgraphs, a state chain, a chain with cross edges, and flowchart fan-out and fan-in. In the suite each `drawMermaid` call took 272–474 ms; the slowest was 65 nested subgraphs.
     - The limit fits the plan's large diagram with 16.7% to spare: a 120-node chain with 50 cross edges needs 34.58M units.
     - Everyday diagrams use far less: a 60-node chain 3.7M, a 100-node chain 10.0M, 120 ER entities 9.7M.
     - Charges change no drawing, only where each shape stops. The calibration moved the cliffs (old → new): sequence fan-out and fan-in 344 → 370 participants, class inheritance chain 666 → 654, ER chain 306 → 242 (it took 563 ms at the old limit), chain of subgraphs 70 → 69, nested subgraphs 65 → 65, state chain 192 → 189, 120-node chain plus cross edges 79 → 87.

7. `ascii/canvas.ts`, `ascii/draw.ts`, `ascii/index.ts`: role tracking (which character is a border, line, arrow or text) only feeds coloured output. With `colorMode: 'none'`, `renderMermaidASCII()` turns it off: `setRole()` returns at once, and `fillRolesFromCanvas()` / `fillRolesForNodeBox()` skip their full-canvas passes. That is about a third of flowchart drawing time. The text is unchanged: a test checks that plain output equals coloured output with its ANSI codes stripped. The mod always passes `colorMode: 'none'`.

8. `ascii/grid.ts`, `increaseGridSizeForPath()`: a column that only an edge passes through is at least 1 wide: `Math.max(1, floor(paddingX / 2))`. With `paddingX: 1` it was `floor(1/2) = 0`. A self-loop or back edge that leaves a node and comes back runs up such a column on the right edge of the drawing. A width of 0 put that column one past the last canvas column, so `drawLine()` threw `TypeError: Cannot set properties of undefined`. Any self-loop threw this at `paddingX: 1`. The mod now draws only at default padding, where this edit changes nothing (byte-identical across 1,500 renders); it stays because it is harmless and fixes the engine for any other caller. Rows are left as they are: with a 0-high row the line shares a row with its neighbour, which the canvas has room for, and a 1-high row would change 63 of 400 random tight drawings. Across 400 random flowcharts at 3 paddings, no drawing that worked before changed, and the 147 that threw at each tight padding now draw. 3,000 random flowchart, state, class, ER and sequence diagrams then gave no throw at tight padding unless default padding also threw.

Not changed, for the record:
- `analyzeEdgeBundles()` returns early unless the layout is TD (BT is laid out as TD), so edit 4 never touches LR/RL. A test pins two LR drawings to upstream's output.
- Upstream still throws the same `TypeError` at default padding for a self-loop on a node inside a subgraph of an RL flowchart (e.g. `flowchart RL; N6 --> N0; N0 --> N0; subgraph S; N0; N1; end`). The cause is different from edit 8, and the mod reports it as a syntax error.

Upstream code is otherwise unchanged, and tsconfig.json is unchanged.
