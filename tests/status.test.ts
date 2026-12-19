import { expect, test } from 'claude-code/testing'
import { EMPTY_STATUS, addAsked, applyReport, askedIn, clearBar, clearDone, foldersIn, isAsked, noteWork, ownFilters, progressText, reportLine, reportText, settleAsked, splitStatus, statusHint, takeDown } from '../hooks/status'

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
  page = takeDown(takeDown(page, 'Goal: ship it', false), 'Merge?', true)
  expect([page.sticky, page.needs]).toEqual([[], []])
  const again = report({ sticky: ['goal:  SHIP it', 'New'], needs: ['Merge?', 'Push?'] }, page)
  expect(again.page.sticky).toEqual(['New'])
  expect(again.page.needs).toEqual([{ text: 'Push?' }])
  expect(again.notes).toEqual(['The person took down, so left out: Merge?. List it again only if you ask it anew', 'The person took down, so left out: goal: SHIP it'])
  // A question is left out once, and Claude is told how to ask it anew; a sticky line for good.
  const later = report({ sticky: ['Goal: ship it'], needs: [{ text: 'Merge?' }] }, again.page)
  expect([later.page.needs, later.page.sticky]).toEqual([[{ text: 'Merge?' }], []])
})

test('lines that differ in a sign are two lines', () => {
  expect(report({ needs: ['Use C++?', 'Use C?', 'Use C#?', 'use c++'] }).page.needs.map(n => n.text)).toEqual(['Use C++?', 'Use C?', 'Use C#?'])
})

test('a place may name a line; what is left out is said', () => {
  const { page, notes } = report({ where: [{ label: 'A', target: 'README.md:40' }, { label: 'B', target: 'src/a.ts:7' }, { label: 'C', target: 'javascript:1' }, { label: 'D', target: 'localhost:3000' }] })
  expect(page.places.map(p => p.target)).toEqual(['README.md:40', 'src/a.ts:7'])
  expect(notes.join(' ')).toContain('javascript:1 | localhost:3000')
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
    ['Want me to run this?\n\n```\nls\n```', 'Want me to run this?'],
    ['Ready. Merge it?\n\n---', 'Ready. Merge it?'.slice(7)],
    ['マージしますか？', 'マージしますか?'],
    ['Want me to merge it? If so, I also tag it.', 'Want me to merge it?'],
    ['Which one fits you?\n\n| a | b? |\n| - | - |\n| 1 | 2 |', 'Which one fits you?'],
    ['Which one?\n- A\n- B', 'Which one?'],
    ['Why did it fail? The cache was stale. Fixed now.', undefined],
    ['You asked "does it retry?" It does.', undefined],
    ['Why did I change this? The old name was wrong.', undefined],
    ['Merge it now? CI is green.', 'Merge it now?'],
    ['OK to publish 0.15.0? The tag is ready.', 'OK to publish 0.15.0?'],
    ['What should I do next? Both are ready.', 'What should I do next?'],
    ['Are we good to merge? CI is green.', 'Are we good to merge?'],
    ['Is it OK if I push? CI is green.', 'Is it OK if I push?'],
    ['All pass.\n\n| check | ok? |\n| - | - |\n| a | yes |', undefined],
    ['- fixed a\n- fixed b', undefined],
  ]
  for (const [reply, ask] of asks) expect([reply, askedIn(reply)]).toEqual([reply, ask === undefined ? [] : [ask]])
})

test('a closing list of questions is several', () => {
  const two = ['Merge PR 17?', 'Publish 0.15.0?']
  expect(askedIn('Two things need you:\n\n1. Merge PR 17?\n2. Publish **0.15.0**?')).toEqual(two)
  expect(askedIn('Two things need you:\n\n1. Merge PR 17?\n\n2. Publish 0.15.0?')).toEqual(two)
  expect(askedIn('Two things need you:\n1. Merge PR 17?\n2. Publish 0.15.0?')).toEqual(two)
  expect(addAsked(EMPTY_STATUS, 'So:\n\n- Merge PR 17?\n- Publish 0.15.0?', false).needs).toEqual(two.map(text => ({ text, isAuto: true })))
})

test('other questions are not taken for one on the list', () => {
  for (const [listed, ask] of [['Should I merge PR 12?', 'Should I merge PR 17?'], ['Do you want me to push the branch?', 'Do you want me to delete the old backups?'], ['Do you want dark mode?', 'Do you want me to commit this?'], ['Approve the plan?', 'Commit this?'], ['Should I push the docs branch?', 'Should I delete the docs branch?'], ['Merge PR 17?', 'Close PR 17?'], ['Delete the old backup files?', 'Keep the old backup files?']])
    expect([ask, isAsked(ask!, [{ text: listed! }])]).toEqual([ask, false])
  for (const [listed, ask] of [['Merge PR #17?', 'Want me to merge PR 17?'], ['Commit this', 'Should I commit it?'], ['Merge PR 17 once the tests pass', 'Merge PR 17?']])
    expect([ask, isAsked(ask!, [{ text: listed! }])]).toEqual([ask, true])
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
  // Taken down, and asked again by a later reply: it is asked again.
  expect(addAsked(takeDown(page, 'Want me to merge it?', true), 'Want me to merge it?', false).needs.length).toBe(1)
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
  expect([page.written.length, page.dirs.length]).toEqual([30, 24])
  expect(noteWork(page, { dirs: ['/d59'] })).toBe(page)
})

test('filters: the person\'s own by name, and none when a repository may bring one', () => {
  const list = (...parts: string[]) => parts.map(t => `${t}\0`).join('')
  expect(ownFilters(list('system', 'core.x', 'global', 'filter.lfs.clean', 'global', 'filter.lfs.process', 'local', 'core.bare'))).toEqual(['filter.lfs'])
  expect(ownFilters('')).toEqual([])
  for (const odd of [list('local', 'filter.x.clean'), list('worktree', 'Filter.x.process'), list('command', 'filter..clean'), list('global', 'filter.x\uFFFDy.clean'), list('global', 'a.b', 'local'), 'local\0core.bare\0local\0filt'])
    expect([odd, ownFilters(odd)]).toEqual([odd, undefined])
})

test('the line under the prompt, and what Claude reads back', () => {
  expect(statusHint(EMPTY_STATUS)).toBeUndefined()
  const { page, notes } = report({ needs: ['A?', 'B?'], sticky: ['Goal'] })
  expect(statusHint(page)).toBe('● 2 need you · /view --status')
  expect(statusHint(takeDown(page, 'A?', true))).toBe('● 1 needs you · /view --status')
  expect(reportText(page, notes)).toContain('A?')
})

test('the progress bar: real steps, with a clock that starts over with other work', () => {
  const at = (done: number, total: number, page = EMPTY_STATUS, time = 0) => applyReport(page, { progress: { done, total }, now: 'Testing' }, time).page
  const one = at(1, 8, EMPTY_STATUS, 1000)
  expect(one.progress).toEqual({ done: 1, total: 8, since: 1000, at: 1000 })
  expect(at(5, 8, one, 9000).progress).toEqual({ done: 5, total: 8, since: 1000, at: 9000 })
  expect(at(0, 3, one, 9000).progress).toEqual({ done: 0, total: 3, since: 9000, at: 9000 })
  expect(at(12, 8, one).progress?.done).toBe(8)
  expect(at(0, 0, one).progress).toBeNull()
  expect(clearDone(at(8, 8, one)).progress).toBeNull()
  expect(clearDone(one)).toBe(one)
  expect([clearDone(at(8, 8, one)).now, clearBar(one).now, clearBar(one).progress]).toEqual(['', '', null])
  expect(clearBar(EMPTY_STATUS)).toBe(EMPTY_STATUS)
  const text = (done: number, total: number, minutes = 0) => progressText({ done, total, since: 0, at: Math.max(0, minutes - 5) * 60000 }, 10, minutes * 60000)
  expect(text(5, 10)).toBe('▰▰▰▰▰▱▱▱▱▱ 5 of 10')
  // Never full before the end, nor empty after the first step.
  expect(text(999, 1000)).toBe('▰▰▰▰▰▰▰▰▰▱ 999 of 1000')
  expect(text(1, 1000)).toBe('▰▱▱▱▱▱▱▱▱▱ 1 of 1000')
  expect(text(2, 2, 75)).toBe('▰▰▰▰▰▰▰▰▰▰ 2 of 2 · 1 h 15 min')
  // An hour without a report is said: the work may have stopped.
  expect(progressText({ done: 3, total: 6, since: 0, at: 0 }, 6, 15 * 3600000)).toBe('▰▰▰▱▱▱ 3 of 6 · last step 15 h ago')
  expect(statusHint(at(5, 10), 4 * 60000)).toBe('▰▰▰▰▰▱▱▱▱▱ 5 of 10 · 4 min · Testing')
})

test('a report is one line in the chat', () => {
  expect(reportLine({ progress: { done: 3, total: 8 }, now: 'Running\nthe tests', needs: ['A?', 'B?'] })).toBe('status page · 3 of 8 · Running the tests · needs you: 2')
  for (const odd of [undefined, {}, { progress: { total: 0 } }, { needs: [] }]) expect(reportLine(odd)).toBe('status page')
})
