// Text made safe and short enough to draw, shared by every page.

// Text safe to draw: terminal escape sequences (colours in a log, a title change) are
// taken out, Windows line ends become plain ones, and any other control character shows
// as U+FFFD. The engine refuses a drawing that holds one, which would blank the pane, and a
// file's own escapes must never reach the terminal.
export const clean = (text: string) => text
  .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
  .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, '')
  .replace(/\u001b[@-Z\\-_]?/g, '')
  .replace(/\r\n?/g, '\n')
  .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '\ufffd')

// Cleaned text on one line: `clean` keeps line breaks and tabs, which a file name can hold.
export const oneLine = (text: string) => text.replace(/[\n\t\u2028\u2029]/g, ' ')

// The columns a character takes in a terminal, about: none for a combining mark, two for
// East Asian text and pictures.
export const cellsOf = (ch: string) =>
  /^[\p{M}\u200b-\u200d]/u.test(ch) ? 0
  : /^[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f000}-\u{3fffd}]/u.test(ch) ? 2 : 1

// A name cut at the end to `width` columns (and characters, which a drawing is limited in).
export const cutCells = (text: string, width: number): string => {
  let cells = 0, end = 0, kept = 0
  for (const ch of text) {
    cells += cellsOf(ch)
    end += ch.length
    if (cells > width || end > width) return `${text.slice(0, kept)}…`
    if (cells < width && end < width) kept = end
  }
  return text
}
