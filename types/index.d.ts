// kind: 'dir' for a folder, shown as a tree; absent for a file or a page of the viewer's own.
export type Viewed = { path: string; mtimeMs: number; kind?: 'dir' }
// The folder trees, by root: what is expanded, how many more pages of entries each folder
// shows, and the highlighted entry. Raw absolute paths; `last` is the root shown last.
export type Trees = { showHidden: boolean; last: string; roots: Record<string, { open: string[]; more: Record<string, number>; at: string }> }
// rawFor: the diagram file a line jump or find shows as code, that file only ('' for none).
export type Overlays = { list: boolean; help: boolean; raw: boolean; outline: boolean; rawFor: string }
export type Touched = { path: string; isWrite: boolean }
export type Trail = { back: string[]; forward: string[] }
// The find bar: whether it shows, what it looks for, and which match is current.
export type Finder = { isOpen: boolean; query: string; at: number }
// Per file, the fingerprints of its blocks when the person last looked.
export type Seen = Record<string, string[]>
// Which of Claude's replies the pane shows: '' for the latest, else the first row's id.
export type ReplyAt = { uuid: string }
// Where to land in a file opened as path:line or path#heading; line -1 for none.
export type Goto = { path: string; line: number }
// An instruction file the session loaded: where, which tier, who imported it, its size as loaded.
export type Instruction = { path: string; kind: string; parent?: string; loadedChars: number }

// Where a table (.csv, .tsv) stands: its first visible body row, its first scrolling column (from
// 1: column 0 is pinned), the rows drawn outside the terminal, and what is marked: a cell that find
// jumped to, and the text it looked for, or with col -1 the whole row of a line jump; row -1 is the
// header. `isCentred`: `row` belongs in the middle instead, until the terminal draws it and knows how
// many rows show. `isAwaited`: another surface has yet to scroll to a line jump.
export type TableAt = {
  path: string; row: number; col: number; shown: number
  mark: { row: number; col: number; query?: string } | null
  isCentred?: boolean; isAwaited?: boolean
}

// The status page. A question Claude waits on; `isAuto`: the viewer took it from the end of a reply.
export type Need = { text: string; isSticky?: true; isAuto?: true }
export type Place = { label: string; target: string }
// `dropped`: the sticky lines that the person took down, which don't come back. `settled`: the
// questions taken down since Claude last listed its needs. `written` and `dirs`: the
// files Claude wrote and the folders it works in, newest first. Kept with the conversation.
// `progress`: the steps done of the work under way, when it began, and when Claude last said so.
export type Progress = { done: number; total: number; since: number; at: number }
export type StatusPage = { sticky: string[]; needs: Need[]; places: Place[]; now: string; progress: Progress | null; dropped: string[]; settled: string[]; written: string[]; dirs: string[] }
// `changed`: how many files are not committed; absent where git was not asked, or didn't say.
export type Repo = { root: string; branch: string; changed?: number }

declare module 'claude-code' {
  interface PluginState {
    'file-viewer': {
      viewed: Shaped<Viewed>
      bookmarks: Shaped<string[]>
      overlays: Shaped<Overlays>
      trail: Shaped<Trail>
      recent: Shaped<Touched[]>
      finder: Shaped<Finder>
      seen: Shaped<Seen>
      mermaidCode: Shaped<Record<string, true>>
      mermaidTick: Shaped<number>
      replyAt: Shaped<ReplyAt>
      replyTick: Shaped<number>
      goto: Shaped<Goto>
      instructions: Shaped<Instruction[]>
      histTick: Shaped<number>
      trees: Shaped<Trees>
      treeTick: Shaped<number>
      pictureTick: Shaped<number>
      pictureWorker: Shaped<number>
      tableAt: Shaped<TableAt>
      status: Shaped<StatusPage>
      statusRepos: Shaped<Repo[]>
      statusOpen: Shaped<string[]>
      isWorking: Shaped<boolean>
      statusMinute: Shaped<number>
    }
  }
}
