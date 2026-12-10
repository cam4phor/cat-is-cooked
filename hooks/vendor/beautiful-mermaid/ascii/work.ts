// ============================================================================
// Work budget (added for claude-file-viewer; not in upstream, see VENDORED.md)
//
// The engine runs synchronously inside the host's UI process, so a slow draw
// freezes the app and no timer can interrupt it. Every render therefore gets a
// fixed, deterministic budget of work units. Canvas allocation charges one unit
// per cell (drawing cost is dominated by full-size canvases per edge), and each
// A* step charges PATH_STEP_COST units (in the mod's runtime an A* step costs
// about 4 µs, as much as ~230 cells). Past the budget the render throws
// WORK_LIMIT_MESSAGE.
//
// Scans that the layout repeats per node or per edge are charged too: one unit
// per array element and MAP_STEP_COST per Map entry (JSC walks a Map at ~300 ns
// an entry).
//
// Canvases are arrays of columns, so each column also costs COLUMN_COST units.
// Turning the final canvas into text costs one more unit per cell.
//
// Measured in the mod's runtime with colours off, a unit costs 17–27 ns, so
// WORK_LIMIT is about 0.35–0.55 s of drawing at most. Everyday diagrams use far
// less: a 60-node chain about 1.8M units, a 100-node chain 4.9M, 120 ER
// entities 3.2M. The plan's large diagram (a 120-node chain with 50 cross
// edges) needs 18.08M, 84% of the limit.
// ============================================================================

/** Units per render, or per withWorkBudget call. */
export const WORK_LIMIT = 21_500_000
/** Units charged per A* step. */
export const PATH_STEP_COST = 256
/** Units charged per canvas column, on top of its cells (a column is one array). */
export const COLUMN_COST = 2
/** Units charged per Map entry visited in a repeated scan. */
export const MAP_STEP_COST = 16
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
