export type Viewed = { path: string; mtimeMs: number }
export type Overlays = { list: boolean; help: boolean; raw: boolean }
export type Touched = { path: string; isWrite: boolean }
export type Trail = { back: string[]; forward: string[] }

declare module 'claude-code' {
  interface PluginState {
    'file-viewer': { viewed: Shaped<Viewed>; bookmarks: Shaped<string[]>; overlays: Shaped<Overlays>; trail: Shaped<Trail>; recent: Shaped<Touched[]> }
  }
}
