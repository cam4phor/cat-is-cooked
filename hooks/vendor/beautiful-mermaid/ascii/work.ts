// ============================================================================
// Work budget (added for claude-file-viewer; not in upstream, see VENDORED.md)
//
// The engine runs synchronously inside the host's UI process, so a slow draw
// freezes the app and no timer can interrupt it. Every render therefore gets a
// fixed, deterministic budget of work units. Past the budget the render throws
// WORK_LIMIT_MESSAGE.
//
// A unit is calibrated to time: each kind of work is charged what it costs in
// the mod's runtime (`claude plugin test`, colours off), at about 9 ns a unit:
//   - making a canvas cell: 1 (8–11 ns), plus COLUMN_COST per column array;
//   - turning a cell into text: TEXT_CELL_COST (12–19 ns, plus ~5 ns for the
//     wrapper to trim and measure that text);
//   - copying a cell (a canvas grows, or a merge copies its base):
//     COPY_CELL_COST (~13-15 ns);
//   - reading an overlay cell to merge canvases: MERGE_CELL_COST (5–10 ns);
//   - an A* step: PATH_STEP_COST (2.6–4.2 µs, the most on wide grids);
//   - a character written by the sequence, class, ER or xychart renderer:
//     WRITE_COST (~65 ns);
//   - a Map entry in a repeated layout scan: MAP_STEP_COST (~275 ns), a
//     subgraph scanned for a node: SUBGRAPH_SCAN_COST (~100 ns), and an array
//     element or step: 1;
//   - a flowchart edge: EDGE_COST when parsed, BUNDLE_EDGE_COST when grouped
//     into bundles, and JUNCTION_NODE_COST per node a junction is placed among.
// A NaN charge, and a loop that stops advancing (noProgress), also throw.
//
// Whole diagrams then cost 0.85–1.13 times the plan's large diagram's time
// per unit (9.0 ns), whatever their kind, so WORK_LIMIT is about 0.4 s of
// drawing: unloaded, every shape at the limit's cliff drew in 229–431 ms.
// Tests check the cliffs in units, which are deterministic. Everyday
// diagrams use far less: a 60-node chain about 4.0M units, a 100-node chain
// 10.9M, 120 ER entities 9.7M. The plan's large diagram (a 120-node chain
// with 50 cross edges) needs 36.42M, 83.7% of the limit.
// ============================================================================

/** Units per render, or per withWorkBudget call. */
export const WORK_LIMIT = 43_500_000
/** Units charged per A* step. */
export const PATH_STEP_COST = 448
/** Units charged per canvas column, on top of its cells (a column is one array). */
export const COLUMN_COST = 2
/** Units charged per Map entry visited in a repeated scan. */
export const MAP_STEP_COST = 32
/** Units charged per cell when a canvas becomes text (the wrapper then trims and measures that text). */
export const TEXT_CELL_COST = 3
/** Units charged per cell copied when a canvas grows, on top of the new canvas's own cells. */
export const COPY_CELL_COST = 2
/** Units charged per overlay cell read when canvases are merged (the base's cells are copied: COPY_CELL_COST). */
export const MERGE_CELL_COST = 1
/** Units charged per character written by the sequence, class, ER and xychart renderers (~65 ns each). */
export const WRITE_COST = 7
/** Units charged per subgraph scanned for a node, on top of one per node in it (~100 ns a subgraph). */
export const SUBGRAPH_SCAN_COST = 10
/** Units charged per edge the flowchart parser emits (~0.35 µs to parse and convert it): `A & B --> C & D` makes 4, and 1 KB of `&` groups makes 62,001. */
export const EDGE_COST = 100
/** Units charged per edge when TD edges are grouped into bundles (~0.9 µs: two groupings, the subgraph checks, the marking). */
export const BUNDLE_EDGE_COST = 100
/** Units charged per node a bundle's junction is placed among (~0.4 µs: four min/max spreads and a map). */
export const JUNCTION_NODE_COST = 50
export const WORK_LIMIT_MESSAGE = 'mermaid: work limit'

let left = WORK_LIMIT
let held = false

/** Start a fresh budget. renderMermaidASCII calls this on entry; inside withWorkBudget it does nothing. */
export function resetWork(): void {
  if (!held) left = WORK_LIMIT
}

/** Run `fn` with one budget of `limit` units shared by every render inside it. Nests: the outer budget is restored after. */
export function withWorkBudget<T>(limit: number, fn: () => T): T {
  const outerLeft = left
  const outerHeld = held
  left = limit
  held = true
  try {
    return fn()
  } finally {
    left = outerLeft
    held = outerHeld
  }
}

/** Charge `units` of work, throwing once the budget is spent. A NaN charge spends it all (it would otherwise turn the budget off). */
export function spendWork(units: number): void {
  left -= units
  if (!(left >= 0)) throw new Error(WORK_LIMIT_MESSAGE)
}

/** For a loop that has stopped making progress (a floating-point step too small to change its value): give up as if out of work. */
export function noProgress(): never {
  throw new Error(WORK_LIMIT_MESSAGE)
}

/** Units left in the current budget. */
export function workLeft(): number {
  return left
}
