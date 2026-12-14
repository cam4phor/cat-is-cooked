# Pictures in the viewer (0.14.0): design

Status: approved on 2026-12-14 (option A). Lines marked *(my call)* were decided by Claude and are easy to change.

## Why
Today a picture file says "a binary file", and a picture in Markdown shows only as text.

## What you'll see

A picture file:

```
 ~/project/media/hero.png                              @ ask
 ┌──────────────────────────────────────────────────┐
 │                                                  │
 │              (the picture, fitted)               │
 │                                                  │
 └──────────────────────────────────────────────────┘
 1748 × 496 · PNG · 84 KB · modified 2 min ago
```

A picture in Markdown:

```
 Some text before it.

 (the picture, at most half the pane's height)
 hero image · 1748 × 496

 Some text after it.
```

## Goals
- `/view picture.png` shows the picture. Also JPG, GIF, WebP, HEIC, SVG, BMP, TIFF and ICO.
- A local picture on its own line in Markdown is drawn there. Clicking its caption opens it as a page.
- `.` and `,` stop at pictures too, instead of skipping them, so you can flip through a folder of them.
- The picture redraws when its file changes.

## How it behaves
- Fitted to the pane, never stretched and never larger than its real size. *(my call)*
- In Markdown, at most half the pane's height and at most 20 pictures in one document; the rest show as captions. *(my call)*
- A GIF shows its first frame only.
- An SVG opens as a picture; `r` shows its code. *(my call)*
- Pictures from the web are not downloaded. They stay as text with their link. *(my call: opening a document should not contact a website)*
- A picture inside a sentence stays as text.

## Limits
- Pictures show in Ghostty and kitty only. *(iTerm2 was left out: it takes only picture bytes, at most 2 MiB a drawing, and couldn't be tested.)* VS Code and the phone app can only show the caption. The desktop app may show PNG pictures; that needs trying.
- Formats other than PNG are converted with `sips`, which comes with macOS. On other systems only PNG shows.
- Converted copies go in a temporary folder and are reused until the original changes. Your files are never modified.

## Options considered
- A: picture files and pictures in Markdown. Chosen by you.
- B: picture files only. Less work, but plans and READMEs stay without their pictures.
- C: PNG only. Simplest, but most photos and screenshots shared around are JPG, HEIC or WebP.

## Proven so far
- In a live session that answers like Ghostty, Claude sent the PNG to the terminal (60 × 20 cells) inside the scrolling part of the pane, and swapped it when the file changed.
- `sips` converted one file each of JPG, GIF, WebP, SVG, HEIC and ICO in under a quarter of a second.
- Not yet seen by eye in a real Ghostty window. That is the first build step.

## Left to the builder
Size reading, the conversion cache, how a picture's height is worked out from the terminal's cell shape, and where the code lives.
