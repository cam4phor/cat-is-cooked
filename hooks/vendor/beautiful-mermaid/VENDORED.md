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
   - New file `ascii/work.ts` (not upstream). It defines `WORK_LIMIT = 18_500_000` units, `PATH_STEP_COST = 256`, `MAP_STEP_COST = 16`, `resetWork()`, `spendWork()` and `withWorkBudget(limit, fn)`. Spending past the budget throws `Error('mermaid: work limit')`. `withWorkBudget` nests: the outer budget is restored afterwards.
   - `ascii/canvas.ts`: `mkCanvas()` and `mkRoleCanvas()` charge one unit per cell. Every canvas, including copies, merges and growth, is made by these two. Drawing makes a full-size canvas per edge, so its cost grows with edges × area.
   - `ascii/pathfinder.ts`: each A* step charges `PATH_STEP_COST`.
   - `ascii/index.ts`: `renderMermaidASCII()` calls `resetWork()` on entry. Inside `withWorkBudget()` that does nothing, so the mod's wrapper spends one budget across all its padding and direction retries.
   - Scans that the layout repeats per node, per edge or per cell, which used to run unbudgeted:
     - `ascii/class-diagram.ts` `isInsideBox()`: `placed.size × MAP_STEP_COST` per call. A 1,600-class inheritance chain spent 2.2 s here.
     - `ascii/converter.ts`: the subgraph dedupe's `nodeMap` scan costs `MAP_STEP_COST` per entry, and the parent-subgraph `includes` costs `sg.nodes.length + 1`. 600 nested subgraphs with one edge spent 27 s here.
     - `ascii/grid.ts` `getNodeSubgraph()` / `isNodeInAnySubgraph()`: `sg.nodes.length + 1` per subgraph scanned.
   - Sizing, measured in the mod's runtime (`claude plugin test`, JSC) with colours off (edit 7):
     - A canvas cell costs 17–27 ns, an A* step about 4.2 µs (hence 256), and a Map entry about 290 ns (hence 16).
     - The limit fits the plan's large diagram (a 120-node chain with 50 cross edges needs 18.0M units at default padding), and a render that hits it stops after 0.3–0.54 s.
     - Everyday diagrams use far less: a 60-node chain 1.8M, a 100-node chain 4.9M, 120 ER entities 3.2M.
     - Across 459 corpus renders, no drawing changed: complete graphs of 30+ nodes throw, and three larger diagrams that the old 12M limit refused now draw.

7. `ascii/canvas.ts`, `ascii/draw.ts`, `ascii/index.ts`: role tracking (which character is a border, line, arrow or text) only feeds coloured output. With `colorMode: 'none'`, `renderMermaidASCII()` turns it off: `setRole()` returns at once, and `fillRolesFromCanvas()` / `fillRolesForNodeBox()` skip their full-canvas passes. That is about a third of flowchart drawing time. The text is unchanged: a test checks that plain output equals coloured output with its ANSI codes stripped. The mod always passes `colorMode: 'none'`.

Not changed, for the record:
- `analyzeEdgeBundles()` returns early unless the layout is TD (BT is laid out as TD), so edit 4 never touches LR/RL. A test pins two LR drawings to upstream's output.
- Upstream also throws `TypeError: Cannot set properties of undefined` at `paddingX: 1` for some back-edge graphs (e.g. `N0 --> N1; N1 --> N2; N1 --> N0; N2 --> N0`). The stock engine fails on these at that padding too. This is not fixed here.

Upstream code is otherwise unchanged, and tsconfig.json is unchanged.
