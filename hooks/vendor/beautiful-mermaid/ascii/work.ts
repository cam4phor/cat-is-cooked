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
//   - copying a cell when a canvas grows: COPY_CELL_COST (~13 ns);
//   - reading a cell to merge canvases: MERGE_CELL_COST (8–10 ns);
//   - an A* step: PATH_STEP_COST (2.6–4.2 µs, the most on wide grids);
//   - a Map entry in a repeated layout scan: MAP_STEP_COST (~275 ns), and an
//     array element: 1.
//
// Whole diagrams then cost 8–11.5 ns a unit, whatever their kind, so
// WORK_LIMIT is at most about 0.5 s of drawing: at the limit's cliff the
// slowest shape (65 nested subgraphs) took 474 ms in the test suite, and
// sequence, class, ER, state, subgraph and flowchart shapes 272–430 ms.
// Everyday diagrams use far less: a 60-node chain about 3.7M units, a
// 100-node chain 10.0M, 120 ER entities 9.7M. The plan's large diagram (a
// 120-node chain with 50 cross edges) needs 34.58M, 83% of the limit.
// ============================================================================

/** Units per render, or per withWorkBudget call. */
export const WORK_LIMIT = 41_500_000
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
/** Units charged per cell read when canvases are merged (the base and every overlay). */
export const MERGE_CELL_COST = 1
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

/** Charge `units` of work, throwing once the budget is spent. */
export function spendWork(units: number): void {
  left -= units
  if (left < 0) throw new Error(WORK_LIMIT_MESSAGE)
}

/** Units left in the current budget. */
export function workLeft(): number {
  return left
}
