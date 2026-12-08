export type Viewed = { path: string; mtimeMs: number }
export type Overlays = { list: boolean; help: boolean }

declare module 'claude-code' {
  interface PluginState {
    'file-viewer': { viewed: Shaped<Viewed>; bookmarks: Shaped<string[]>; overlays: Shaped<Overlays> }
  }
}
