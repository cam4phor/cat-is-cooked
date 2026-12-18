import { expect, test } from 'claude-code/testing'
import { EMPTY_STATUS, addAsked, applyReport, askedIn, clearDone, foldersIn, isAsked, noteWork, progressText, repoFrom, reportLine, reportText, settleAsked, splitStatus, statusHint, takeDown } from '../hooks/status'

const report = (input: unknown, page = EMPTY_STATUS) => applyReport(page, input)

test('a report replaces the parts it names and keeps the rest', () => {
  const first = report({ needs: ['Pick A or B?'], sticky: ['Goal: ship it'], where: [{ label: 'PR', target: 'https://x.test/1' }], now: 'Writing tests' }).page
  expect(first.needs).toEqual([{ text: 'Pick A or B?' }])
  const second = report({ now: 'Fixing a bug' }, first).page
  expect(second).toEqual({ ...first, now: 'Fixing a bug' })
  expect(report({ needs: [] }, second).page.needs).toEqual([])
})

test('a line is one clean line of at most 120 characters, and the same line shows once', () => {
  const { page } = report({ needs: ['  two\n lines\u001b[31m ', 'x'.repeat(300), 'Same?', 'same?', '', 7, null] })
  expect(page.needs.map(n => n.text.length)).toEqual([9, 120, 5])
  expect(page.needs[0]?.text).toBe('two lines')
  expect(page.needs[1]?.text.endsWith('…')).toBe(true)
})

test('what is not a list, or not an object, changes nothing', () => {
  for (const input of [undefined, null, 'x', { needs: 'Pick?' }, { where: {} }, { sticky: 4 }, { now: 5 }, { progress: 3 }, { progress: { done: 'x', total: 2 } }]) expect(report(input).page).toEqual(EMPTY_STATUS)
})

test('three lines are sticky at most, the questions among them counted, and the report says which are not', () => {
  const { page, notes } = report({ sticky: ['one', 'two'], needs: [{ text: 'A?', sticky: true }, { text: 'B?', sticky: true }, 'C?'] })
  const { top, rest } = splitStatus(page)
  expect(top.map(l => l.text)).toEqual(['A?', 'one', 'two'])
  expect(rest.map(l => l.text)).toEqual(['B?', 'C?'])
  expect(notes.join(' ')).toContain('B?')
  const four = report({ sticky: ['1', '2', '3', '4'] })
  expect(four.page.sticky).toEqual(['1', '2', '3'])
  expect(four.notes.join(' ')).toContain('4')
})

test('a line the person took down does not come back', () => {
  let page = report({ sticky: ['Goal: ship it'], needs: ['Merge?'] }).page
  page = takeDown(takeDown(page, 'Goal: ship it'), 'Merge?')
  expect([page.sticky, page.needs]).toEqual([[], []])
  const again = report({ sticky: ['goal:  SHIP it', 'New'], needs: ['Merge?', 'Push?'] }, page)
  expect(again.page.sticky).toEqual(['New'])
  expect(again.page.needs).toEqual([{ text: 'Push?' }])
  expect(again.notes.join(' ')).toContain('took down')
})

test('a place is a web address or a path; anything else is left out', () => {
  const { page } = report({ where: [{ label: 'PR', target: 'https://x.test/1' }, { label: 'Code', target: '~/code/x' }, { label: 'Odd', target: 'javascript:alert(1)' }, { label: '', target: '/a/b.md' }, { target: 3 }] })
  expect(page.places).toEqual([{ label: 'PR', target: 'https://x.test/1' }, { label: 'Code', target: '~/code/x' }, { label: 'b.md', target: '/a/b.md' }])
})

test('the question a reply ends with', () => {
  const asks: [string, string | undefined][] = [
    ['Done.\n\nWant me to merge it?', 'Want me to merge it?'],
    ['Done. Ship 0.15.0 now, or wait?', 'Ship 0.15.0 now, or wait?'],
    ['Text\n\nneeds input: Which way: A, B or **C**?', 'Which way: A, B or C?'],
    ['Which one?\n\n- A: fast\n- B: safe', 'Which one?'],
    ['Is it done? Yes.\n\nAll tests pass.', undefined],
    ['Run this:\n\n```\nls a?\n```', undefined],
    ['Want the fix?\n\nresult: fixed it', 'Want the fix?'],
    ['', undefined],
  ]
  for (const [reply, ask] of asks) expect([reply, askedIn(reply)]).toEqual([reply, ask])
})

test('an unlisted question is added word for word, and goes with the next message', () => {
  const page = addAsked(EMPTY_STATUS, 'Done.\n\nWant me to merge it?', false)
  expect(page.needs).toEqual([{ text: 'Want me to merge it?', isAuto: true }])
  expect(settleAsked(page).needs).toEqual([])
  // Listed in this turn, or in much the same words before: not twice.
  expect(addAsked(EMPTY_STATUS, 'Merge it?', true)).toBe(EMPTY_STATUS)
  const listed = report({ needs: ['Merge PR 17 into main?'] }).page
  expect(addAsked(listed, 'Want me to merge PR 17 into main?', false)).toBe(listed)
  expect(isAsked('Which colour do you want?', listed.needs)).toBe(false)
  // Claude listing the needs itself takes the place of the viewer's guess.
  expect(report({ needs: ['Merge?'] }, page).page.needs).toEqual([{ text: 'Merge?' }])
  // Not one the person took down.
  expect(addAsked(takeDown(page, 'Want me to merge it?'), 'Want me to merge it?', false).needs).toEqual([])
})

test('the folders a command works in', () => {
  expect(foldersIn('cd /a/b && ls; cd "/c d/e"; git -C /f/g status')).toEqual(['/a/b', '/c d/e', '/f/g'])
  expect(foldersIn('echo cd /x; cd rel; cd ~/y; cd $D')).toEqual(['~/y'])
})

test('files and folders Claude works in: newest first, once each, and bounded', () => {
  let page = noteWork(noteWork(EMPTY_STATUS, { file: '/a/1.md' }), { file: '/a/2.ts' })
  page = noteWork(page, { file: '/a/1.md' })
  expect(page.written).toEqual(['/a/1.md', '/a/2.ts'])
  expect(page.dirs).toEqual(['/a'])
  for (let k = 0; k < 60; k++) page = noteWork(page, { file: `/d${k}/f.ts` })
  expect([page.written.length, page.dirs.length]).toEqual([30, 8])
  expect(noteWork(page, { dirs: ['/d59'] })).toBe(page)
})

test('a repository, read from git status', () => {
  expect(repoFrom('/x/app', '## feat/a...origin/feat/a [ahead 1]\n M a.ts\n?? b.ts\n')).toEqual({ root: '/x/app', branch: 'feat/a', changed: 2 })
  expect(repoFrom('/x/app', '## No commits yet on main\n')).toEqual({ root: '/x/app', branch: 'main', changed: 0 })
  expect(repoFrom('/x/app', '## HEAD (no branch)\n')).toEqual({ root: '/x/app', branch: 'no branch', changed: 0 })
})

test('the line under the prompt, and what Claude reads back', () => {
  expect(statusHint(EMPTY_STATUS)).toBeUndefined()
  const { page, notes } = report({ needs: ['A?', 'B?'], sticky: ['Goal'] })
  expect(statusHint(page)).toBe('● 2 need you · /view --status')
  expect(statusHint(takeDown(page, 'A?'))).toBe('● 1 needs you · /view --status')
  expect(reportText(page, notes)).toContain('A?')
})

test('the progress bar: real steps, with a clock that starts over with other work', () => {
  const at = (done: number, total: number, page = EMPTY_STATUS, time = 0) => applyReport(page, { progress: { done, total }, now: 'Testing' }, time).page
  const one = at(1, 8, EMPTY_STATUS, 1000)
  expect(one.progress).toEqual({ done: 1, total: 8, since: 1000 })
  expect(at(5, 8, one, 9000).progress).toEqual({ done: 5, total: 8, since: 1000 })
  expect(at(0, 3, one, 9000).progress).toEqual({ done: 0, total: 3, since: 9000 })
  expect(at(12, 8, one).progress?.done).toBe(8)
  expect(at(0, 0, one).progress).toBeNull()
  expect(clearDone(at(8, 8, one)).progress).toBeNull()
  expect(clearDone(one)).toBe(one)
  const text = (done: number, total: number, minutes = 0) => progressText({ done, total, since: 0 }, 10, minutes * 60000)
  expect(text(5, 10)).toBe('▰▰▰▰▰▱▱▱▱▱ 5 of 10')
  // Never full before the end, nor empty after the first step.
  expect(text(999, 1000)).toBe('▰▰▰▰▰▰▰▰▰▱ 999 of 1000')
  expect(text(1, 1000)).toBe('▰▱▱▱▱▱▱▱▱▱ 1 of 1000')
  expect(text(2, 2, 75)).toBe('▰▰▰▰▰▰▰▰▰▰ 2 of 2 · 1 h 15 min')
  expect(statusHint(at(5, 10), 4 * 60000)).toBe('▰▰▰▰▰▱▱▱▱▱ 5 of 10 · 4 min · Testing')
})

test('a report is one line in the chat', () => {
  expect(reportLine({ progress: { done: 3, total: 8 }, now: 'Running\nthe tests', needs: ['A?', 'B?'] })).toBe('status page · 3 of 8 · Running the tests · needs you: 2')
  for (const odd of [undefined, {}, { progress: { total: 0 } }, { needs: [] }]) expect(reportLine(odd)).toBe('status page')
})
