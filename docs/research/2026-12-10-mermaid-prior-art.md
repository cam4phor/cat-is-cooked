# Mermaid in a terminal side-pane viewer: research (2026-12-10)

Only GitHub and mermaid.live details come from search snippets or docs pages that were thin. Items marked (unverified) were not confirmed.

## 1. GUI and web
- **GitHub**: fenced `mermaid` block renders in issues, PRs, wikis and .md files; `info` in a block shows the Mermaid version ([docs](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-diagrams)). The docs page says nothing on toggle, zoom, theme or errors (unverified; I found no changelog entry for source toggle or pan/zoom). Raw source is reached via the file's Raw/Code view.
- **GitLab**: same fence, Mermaid v12; a bad CORP header makes diagrams "silently fail"; docs point to mermaid.live for debugging ([docs](https://docs.gitlab.com/user/markdown/#mermaid)). Other UX unverified.
- **VS Code**: Mermaid is now built in since 1.121 (2026-05-20) as "Mermaid Markdown Features" ([release notes](https://code.visualstudio.com/updates/v1_121)). It absorbed Bierner's extension ([marketplace](https://marketplace.visualstudio.com/items?itemName=bierner.markdown-mermaid), ~5.6M installs, now deprecated). It has separate light/dark theme settings (base, forest, dark, default, neutral), `maxTextSize` 50000, optional mouse navigation (always/alt/never), hover controls and a resizable diagram. The Mermaid Chart extension: not checked.
- **Obsidian**: a `mermaid` code block renders inline; source is the code block itself; the docs cover neither errors nor theming ([help](https://obsidian.md/help/Editing+and+formatting/Advanced+formatting+syntax)).
- **Typora**: needs Diagrams enabled in Preferences; theme via `--mermaid-theme` CSS or `%%{init}%%`; right-click saves SVG/PNG/JPG or copies ([docs](https://support.typora.io/Draw-Diagrams-With-Markdown/)). Error display not documented.
- **Notion**: code block set to Mermaid has a second dropdown with Code, Preview and Split ([release](https://www.notion.com/releases/2021-12-23), reached via search only). Zoom and errors unverified.
- **mermaid.live**: code and diagram side by side, error display, PNG/SVG export and copy, share link, themes, pan/zoom, history ([site](https://mermaid.live)). Repo: [mermaid-live-editor](https://github.com/mermaid-js/mermaid-live-editor).

## 2. Terminal tools
- **mermaid-ascii (Go)**: flowchart, sequence, ER; class and state are TODO. MIT, 1.6k stars, single binary, offline, no release shown on the page. Limits: shapes are all rectangles, `--max-width` never wraps ([repo](https://github.com/AlexanderGrooff/mermaid-ascii)). A Claude Code plugin wraps pgavlin's fork, renders `.mmd` via a PostToolUse hook and downloads the binary on first use ([listing](https://www.claudepluginhub.com/marketplaces/ahonn-claude-mermaid-ascii)).
- **beautiful-mermaid (TS, lukilabs)**: flowchart, state, sequence, class, ER, XY chart. MIT, 11.3k stars, zero DOM. SVG via ELK.js, ASCII engine is a TS port of mermaid-ascii. 15 themes, "100+ diagrams in under 500ms" (its own claim) ([repo](https://github.com/lukilabs/beautiful-mermaid)).
- **mermaid-text (Rust, crates.io 0.58.0, 2026-11-05)**: 18 types including gantt, git graph, mindmap, XY; Unicode or ASCII, optional 24-bit colour from `style`/`classDef`, width limit; MIT; pure Rust, offline ([docs.rs](https://docs.rs/crate/mermaid-text/latest)).
- **mmdflux (Rust)**: flowchart, class, sequence, state; text, SVG and JSON output; MIT; 82 stars; one binary ([repo](https://github.com/kevinswiber/mmdflux)).
- **mdcat** (BIRSAx2 fork, 195 stars, MPL-2.0): fenced mermaid becomes PNG on iTerm2, kitty, WezTerm or Ghostty, and Unicode elsewhere (2.15.0, 2026-08-03). The engine and error handling are not documented (unverified) ([crate](https://docs.rs/crate/mdcat/2.15.0), [repo](https://github.com/BIRSAx2/mdcat)). I couldn't confirm Mermaid support in glow or frogmouth. glowm shows images via Chrome ([results](https://docs.rs/crate/mdcat/2.15.0)).
- **mdfried**: runs a user command that takes diagram text on stdin and returns an image on stdout, or uses built-in mermaid-rs-renderer with resvg. Too-wide SVGs are skipped, and command stderr is discarded ([source](https://docs.rs/crate/mdfried/0.22.1/source/src/worker/mermaid.rs)).
- **presenterm**: mmdc by default (about 2s per image, async, 2 threads); another CLI such as merman can be swapped in; `mermaid.theme`, `background` and `scale` ([docs](https://mfontanini.github.io/presenterm/features/code/mermaid.html)).
- **Neovim**: [diagram.nvim](https://github.com/3rd/diagram.nvim) calls external renderers (mermaid, plantuml, d2) and draws via image.nvim on kitty or ueberzug++; [mermaid.nvim](https://github.com/RokPre/mermaid.nvim) does text diagrams. Emacs ob-mermaid: not researched.
- **Claude/AI-CLI**: Claude Code has no native rendering ([issue 14375](https://claudeissues.com/issue/14375-feature-introduce-mermaid-rendering-support-in-claude-code-for-outputting-diagra)). Skills exist for beautiful-mermaid ([skills.sh](https://skills.sh/tdimino/claude-code-minoan/beautiful-mermaid)), mmdc to PNG shown with imgcat or `kitten icat` ([skills.sh](https://skills.sh/olshansk/agent-skills/mermaid-render)), and mmdc syntax validation ([skills.sh](https://skills.sh/dashed/claude-marketplace/mermaid-cli)).

## 3. Renderer options for us
| Option | Types | Offline | Licence | Notes |
|---|---|---|---|---|
| [mermaid-cli](https://github.com/mermaid-js/mermaid-cli) (5.2k stars) | everything Mermaid supports | yes | MIT | needs Node plus puppeteer/Chromium. Install size not verified (Chromium is large). About 2s per render ([presenterm](https://mfontanini.github.io/presenterm/features/code/mermaid.html)). `-t dark`, `-b transparent`. The only reference-quality output. |
| [mermaid-rs-renderer / mmdr](https://github.com/1jehuang/mermaid-rs-renderer) (1.8k stars, v0.3.1) | 23 types | yes | MIT | SVG and PNG (resvg). Claims 400-700x faster than mmdc, about 3ms cold; admits fidelity gaps. Homebrew or cargo. |
| [merman](https://github.com/latias94/merman) (715 stars, v0.12.3) | 34 families, targets Mermaid 12.4.1 | yes | Apache-2.0 or MIT; bundles EPL-2.0 ELK | SVG, PNG, PDF, ASCII. Fonts and HTML labels can differ from the browser. |
| [selkie-rs](https://docs.rs/selkie-rs) | partial | yes | not checked | 0.1.0, still in development. |
| Port mermaid-ascii / beautiful-mermaid layout | flowchart, sequence, ER, state, class | yes | MIT | The mod runtime is not Node, so beautiful-mermaid can't run unchanged; a port is plausible but is real work. |
| [mermaid.ink](https://mermaid.ink) / [Kroki](https://docs.kroki.io/kroki/setup/install/) | many | no | Kroki MIT | The diagram is sent to a server. mermaid.ink's data handling isn't documented. Kroki can be self-hosted in Docker, but that needs Docker. Reject mermaid.ink by default. |

## 4. UX patterns to copy
- Notion's Code / Preview / Split selector, or mermaid.live's two panes, for the raw/diagram toggle.
- Show a fallback and the parse error. mdfried discards stderr, which is a bad pattern; show it with line numbers instead.
- Keep Typora's right-click save/copy as SVG/PNG, and a mermaid.live link as the escape hatch. A link puts the text in the URL (encoded), so make it opt-in and warn first.
- Detect `.mmd` and `.mermaid` files (the Claude plugin above does `.mmd`); the other tools handle fences only.
- Offer light and dark themes that follow the terminal, as VS Code does.

## Top 3 takeaways for a terminal pane viewer
1. **Two tiers.** Default to an in-process or native text render: mermaid-ascii-style Unicode, or the mermaid-text / mmdflux CLIs as a local process, which are offline and fast (about milliseconds). Upgrade to a PNG on Ghostty, kitty or iTerm2.
2. **Pick the image engine by what's installed.** Use mmdr or merman if present (fast, no browser, MIT or Apache), fall back to mmdc if found, and otherwise stay in text. Make the command configurable like mdfried's stdin/stdout contract and presenterm's `mermaid.cli`.
3. **Local-only by default.** No mermaid.ink or Kroki calls. Offer an explicit "open in mermaid.live" action. Add a Code/Diagram/Split toggle, show parse errors inline, and detect `.mmd` and `.mermaid` files.
