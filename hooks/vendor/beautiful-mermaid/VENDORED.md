# Vendored: beautiful-mermaid (text engine only)

- Upstream: https://github.com/lukilabs/beautiful-mermaid
- Commit: 2ac8bbbb060ca0a65a6a21f3200bd99b1587b488 (2026-05-06, v1.1.3)
- Licence: MIT (see LICENSE). Upstream's LICENSE file holds only the Craft Docs notice; ours appends the mermaid-ascii (Alexander Grooff, MIT) notice, which upstream gives in its README's attribution, since the ASCII layout is a port of it.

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
   - New file `ascii/work.ts` (not upstream). It defines `WORK_LIMIT = 43_500_000` units, the charges below, `resetWork()`, `spendWork()`, `noProgress()`, `workLeft()` and `withWorkBudget(limit, fn)`. Spending past the budget throws `Error('mermaid: work limit')`, and so does a NaN charge (it would otherwise turn the budget off) and `noProgress()`. `withWorkBudget` nests: the outer budget is restored afterwards.
   - Each kind of work is charged what it costs in the mod's runtime (`claude plugin test`, colours off), at about 9 ns a unit:
     - `ascii/canvas.ts` `mkCanvas()` and `mkRoleCanvas()`: one unit per cell (8–11 ns), plus `COLUMN_COST = 2` per column (each column is its own array, and a 30,000 × 1 canvas costs twice as much per cell as a square one). Every canvas, including copies, merges and growth, is made by these two. Drawing makes a full-size canvas per edge, so its cost grows with edges × area.
     - `ascii/canvas.ts` `canvasToString()`: `TEXT_CELL_COST = 3` per cell. Reading the canvas a row at a time across column arrays costs 12–19 ns a cell, and the wrapper then trims and measures the text, ~5 ns a cell.
     - `ascii/canvas.ts` `increaseSize()` and `increaseRoleCanvasSize()`: `COPY_CELL_COST = 2` per cell copied (~13 ns), on top of the new canvas. Class and ER diagrams grow their canvas once per relationship label or detour.
     - `ascii/canvas.ts` `mergeCanvases()`: the base's cells are copied, `COPY_CELL_COST` each (~15 ns), and each overlay's cells read, `MERGE_CELL_COST = 1` each (5–10 ns). A subgraph or node box merged onto the whole drawing is mostly the base's copy.
     - `ascii/pathfinder.ts`: each A* step charges `PATH_STEP_COST = 448` (2.6–4.2 µs; the most on wide grids, such as one node with 299 children).
     - `ascii/sequence.ts`, `ascii/class-diagram.ts`, `ascii/er-diagram.ts` `setC()` and `ascii/xychart.ts` `set()`: `WRITE_COST = 7` per character written (~65 ns). Writes can outnumber cells: 700 nested sequence loops redraw the same border columns 2M times.
     - Scans that the layout repeats per node, per edge or per cell charge `MAP_STEP_COST = 32` per Map entry (~275 ns), `SUBGRAPH_SCAN_COST = 10` per subgraph scanned for a node (~100 ns), and 1 per array element or step. The audit table below lists each one.
   - `ascii/index.ts`: `renderMermaidASCII()` calls `resetWork()` on entry. Inside `withWorkBudget()` that does nothing, so the mod's wrapper spends one budget across the first render and its top-down retry.
   - Sizing:
     - With these charges a whole diagram costs 0.85–1.13 times the plan's large diagram's time per unit (9.0 ns), whatever its kind (before this calibration, 16–27 ns; before edits 9 and 10, a flowchart of 5,000 ids ran at 3.4 times). The limit is therefore about 0.4 s of drawing.
     - Tests check this in units, which are deterministic: for ten costly shapes at the limit's cliff (a sequence fan-out and fan-in, a class tree with members, a class inheritance chain, an ER chain, a chain of subgraphs, nested subgraphs, a state chain, a chain with cross edges, and flowchart fan-out and fan-in), the largest size costs at most `WORK_LIMIT` (98–100% of it) and the next size more. Each shape's time per unit must stay within 1.5 times the large diagram's, measured in the same run, and so must six shapes that once spent their time before the budget counted it (5,000 ids, 3,000 LR boxes, a fork of 1,500 states, 600 subgraphs, a chain declared in reverse, and four lines of 249 & 249 groups). Under ten busy processes they still pass. The suite's one wall-clock check is the large diagram within 1.5 s.
     - The strict check, every cliff draw within 600 ms, is timing, so it runs only with `MERMAID_BENCH=1` (or `BENCH` set by hand: `claude plugin test` gives tests no environment). Unloaded, each `drawMermaid` call took 229–431 ms; the slowest was a fan-out of 106.
     - The limit fits the plan's large diagram with 16.3% to spare: a 120-node chain with 50 cross edges needs 36.42M units (36.38M before edit 11).
     - Everyday diagrams use far less: a 60-node chain 4.0M, a 100-node chain 10.9M, 120 ER entities 9.7M, a one-bar xychart 14K.
     - Charges change no drawing, only where each shape stops: sequence fan-out and fan-in at 323 participants, class tree 109, class inheritance chain 669, ER chain 255, chain of subgraphs 66, nested subgraphs 59, state chain 186 (187 before edit 11), 120-node chain plus 88 cross edges, flowchart fan-out 106 and fan-in 115.

7. `ascii/canvas.ts`, `ascii/draw.ts`, `ascii/index.ts`: role tracking (which character is a border, line, arrow or text) only feeds coloured output. With `colorMode: 'none'`, `renderMermaidASCII()` turns it off: `setRole()` returns at once, and `fillRolesFromCanvas()` / `fillRolesForNodeBox()` skip their full-canvas passes. That is about a third of flowchart drawing time. The text is unchanged: a test checks that plain output equals coloured output with its ANSI codes stripped. The mod always passes `colorMode: 'none'`.

8. `ascii/grid.ts`, `increaseGridSizeForPath()`: a column that only an edge passes through is at least 1 wide: `Math.max(1, floor(paddingX / 2))`. With `paddingX: 1` it was `floor(1/2) = 0`. A self-loop or back edge that leaves a node and comes back runs up such a column on the right edge of the drawing. A width of 0 put that column one past the last canvas column, so `drawLine()` threw `TypeError: Cannot set properties of undefined`. Any self-loop threw this at `paddingX: 1`. The mod now draws only at default padding, where this edit changes nothing (byte-identical across 1,500 renders); it stays because it is harmless and fixes the engine for any other caller. Rows are left as they are: with a 0-high row the line shares a row with its neighbour, which the canvas has room for, and a 1-high row would change 63 of 400 random tight drawings. Across 400 random flowcharts at 3 paddings, no drawing that worked before changed, and the 147 that threw at each tight padding now draw. 3,000 random flowchart, state, class, ER and sequence diagrams then gave no throw at tight padding unless default padding also threw.

9. `ascii/xychart.ts`:
   - Data values are drawn clamped to the axis range (`clampToRange()`, through `dataRow()` / `dataCol()`), and so is the bar baseline, so bars and lines stop at the plot's edge. Unclamped, a value outside the range looped once per row or column up to it: `bar [10000000]` on a `0 --> 1` axis took 30 s, a horizontal one 9.6 s, `line [0, 10000000]` 2.9 s. The rows past the plot were never on the canvas, except the title and legend rows, which bars past the top used to overwrite. Ticks are not clamped.
   - `niceTickValues()`: when adding the tick step no longer changes the value (past 2^53, e.g. `y-axis 100000000000000000 --> 100000000000000016`, where the step is 2 and doubles are 16 apart), it calls `noProgress()`, which reads as too big to draw. It used to push ticks forever. An infinite or NaN range, a range so small its step underflows, or no ticks at all now give the range's finite ends as ticks (or `0`). With no ticks, the gutter width was `Math.max()` of nothing and the chart threw.
   - Its three canvases, its text and every write are charged (edit 6). Across 500 random in-range charts the output is unchanged.

10. Layout made linear, output byte-identical (3,700 random flowchart, state, class, ER, sequence and xychart renders, Unicode and ASCII, compared with the previous engine):
    - `ascii/grid.ts` `gridToDrawingCoord()`: summed column widths and row heights with a loop per call, and is called per node and per path point. `createMapping()` now builds prefix sums once the grid's sizes are final (`freezeGridSums()`; nothing writes them later), and the function reads them. A flowchart of 5,000 ids spent 0.8 s here.
    - `ascii/grid.ts` `getChildren()`: filtered every edge per call. It now reads an index of children by source name, built once per edge list, in the same order. A fork of 1,500 states spent 0.2 s here.
    - `ascii/draw.ts` `sortSubgraphsByDepth()`: worked out each depth once, not per comparison. The sort is stable, so the order is the same.

11. Work budget, flowchart edges (after a review found `&` groups uncharged):
    - `parser.ts` `parseEdgeLine()`: each edge the parser emits charges `EDGE_COST = 100` (parsing and converting one takes ~0.35 µs; the rest covers its later linear passes). `A & B --> C & D` emits 4 edges, so 4 lines of `a&a&…&a --> b&b&…&b` (249 × 249 each, 4 KB) emit 248,004.
    - `ascii/edge-bundling.ts` `analyzeEdgeBundles()`: `BUNDLE_EDGE_COST = 100` per edge for a TD layout (two groupings, the subgraph checks and the marking, ~0.9 µs an edge), charged on entry. `calculateJunctionPoint()`: `JUNCTION_NODE_COST = 50` per node of the bundle (four min/max spreads and a map, ~0.4 µs a node).
    - `ascii/grid.ts` `getChildren()`: the copy it returns charges its length.
    - Before, those 4 lines ran 534–614 ms before "too big to draw": parsing was charged nothing and bundling ~0.6 s of uncharged work. Now they stop at the bundling charge, in 153–170 ms. Drawings are unchanged; only where shapes stop moves (the state chain's cliff, 187 → 186; the plan's large diagram, 36.38M → 36.42M units).

Loop audit of the text path (every loop or recursion whose trip count grows with the input): 85 loops, counted as the table lists them; 43 charged (26 of them new in this edit set; edit 11 charged the `&` edges and bundle grouping, and junction placement, not counted before), 21 linear (3 made linear by edit 10), 21 bounded, and 4 that never run with colours off. "Bounded" means limited by something already charged (a canvas, A* steps), by a label's length, or by the source (at most 20 KB, lines at most 1,000 characters, Σ line length² at most 4M: the wrapper refuses anything bigger).

| Where | Loop | Status |
|---|---|---|
| `parser.ts` | per line; chain parsing per line (`while (remaining)`) | bounded (source) |
| `parser.ts` | edges emitted for `&` groups (a product of the groups) | charged (edit 11) |
| `parser.ts` | subgraph membership `includes`, 3 sites | charged (new) |
| `multiline-utils.ts`, `text-metrics.ts`, `ascii/multiline-utils.ts` | per character or line of a label | bounded (label) |
| `class/`, `er/`, `sequence/`, `xychart/parser.ts` | per line, Map and Set lookups | linear |
| `ascii/converter.ts` | nodes, edges, subgraphs, `buildSgMap` | linear |
| `ascii/converter.ts` | child nodes `includes`; dedupe `nodeMap` scan; `isAncestorOrSelf` walk | charged (walk new) |
| `ascii/grid.ts` | `gridToDrawingCoord`; `getChildren` | linear (edit 10); `getChildren`'s copy charged (edit 11) |
| `ascii/grid.ts` | `reserveSpotInGrid` collision retries; `isAncestorOrSelf`; `hasIncomingEdgeFromOutsideSubgraph` (2 edge scans); root-node edge scan; placement passes; `calculateSubgraphBoundingBox` recursion; `ensureSubgraphSpacing` pairs | charged (new) |
| `ascii/grid.ts` | `getNodeSubgraph`, `isNodeInAnySubgraph` | charged (raised to `SUBGRAPH_SCAN_COST`) |
| `ascii/grid.ts` | `setColumnWidth`; `increaseGridSizeForPath`; `offsetDrawingForSubgraphs` | bounded (shape size, A* path), linear |
| `ascii/pathfinder.ts` | A* loop | charged |
| `ascii/pathfinder.ts` | heap sift; path rebuild; `mergePath`; `extentOf` (cached per grid) | bounded (A* steps), linear |
| `ascii/edge-routing.ts` | `determineLabelLine`, `calculateLineWidth` | bounded (path ≤ A* steps) |
| `ascii/edge-bundling.ts` | grouping by source and target; junction placement; bundle routing | charged (edit 11); charged (edit 11); charged (A*) |
| `ascii/draw.ts` | box, line, arrow, corner and label loops; per-edge layers | bounded (charged canvases) |
| `ascii/draw.ts` | `sortSubgraphsByDepth` | linear (edit 10) |
| `ascii/draw.ts` | `fillRolesFromCanvas`, `fillRolesForNodeBox` | skipped with colours off (edit 7) |
| `ascii/canvas.ts` | `mkCanvas`, `mkRoleCanvas`, `increaseSize`, `increaseRoleCanvasSize`, `mergeCanvases`, `canvasToString` | charged |
| `ascii/canvas.ts` | `flipCanvasVertically` (BT); `setCanvasSizeToGrid` | bounded (final canvas); linear |
| `ascii/shapes/*.ts` | box drawing | bounded (charged canvases, label) |
| `ascii/sequence.ts` | gap spread per message; block, divider and note scans per message; block message range; `setC` | charged (new) |
| `ascii/sequence.ts` | lifeline layout; note growth (`increaseSize`) | linear; charged |
| `ascii/class-diagram.ts` | level BFS (a class requeued per level rise); `setC` | charged (new) |
| `ascii/class-diagram.ts` | `isInsideBox`; `findClearColumn` and label search (each step calls `isInsideBox`); `increaseSize` | charged |
| `ascii/er-diagram.ts` | entities per component; `setC` | charged (new) |
| `ascii/er-diagram.ts` | component DFS; `increaseSize` | linear; charged |
| `ascii/xychart.ts` | canvases, text, `set` | charged (new) |
| `ascii/xychart.ts` | bars and lines | bounded (clamped, edit 9) |
| `ascii/xychart.ts` | `niceTickValues` | bounded (≤ ~13 steps) and guarded (edit 9) |
| `ascii/xychart.ts` | category labels | linear |
| `ascii/ansi.ts`, `ascii/validate.ts` | colouring; validation | not run (colours off; unreachable) |
| `hooks/mermaid.ts` (the wrapper) | header scan, `tidy`, width | linear |

Not changed, for the record:
- `analyzeEdgeBundles()` returns early unless the layout is TD (BT is laid out as TD), so edit 4 never touches LR/RL. A test pins two LR drawings to upstream's output.
- Upstream still throws the same `TypeError` at default padding for a self-loop on a node inside a subgraph of an RL flowchart (e.g. `flowchart RL; N6 --> N0; N0 --> N0; subgraph S; N0; N1; end`). The cause is different from edit 8, and the mod reports it as a syntax error.

Upstream code is otherwise unchanged (`parser.ts` imports `ascii/work.ts` for its four charges), and tsconfig.json is unchanged.
