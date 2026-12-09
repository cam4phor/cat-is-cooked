export type Viewed = { path: string; mtimeMs: number }
export type Overlays = { list: boolean; help: boolean; raw: boolean; outline: boolean }
export type Touched = { path: string; isWrite: boolean }
export type Trail = { back: string[]; forward: string[] }
// The find bar: whether it shows, what it looks for, and which match is current.
export type Finder = { isOpen: boolean; query: string; at: number }
// Per file, the fingerprints of its blocks when the person last looked.
export type Seen = Record<string, string[]>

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
    }
  }
}
