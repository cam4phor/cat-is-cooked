export type Viewed = { path: string; mtimeMs: number }

declare module 'claude-code' {
  interface PluginState {
    'file-viewer': { viewed: Shaped<Viewed>; bookmarks: Shaped<string[]> }
  }
}
