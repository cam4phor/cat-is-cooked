import { expect, test } from 'claude-code/testing'
import { daysLeft, metaFrom, sessionRows, sessionsBanner, type SessionMeta } from '../hooks/sessions'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 10, 12)
const meta = (id: string, daysOld: number, title = id): SessionMeta => ({ id, path: `/p/${id}.jsonl`, title, size: 41 * 1024 * 1024, mtimeMs: NOW - daysOld * DAY })

test('daysLeft counts down from the cleanup period', async () => {
  expect(daysLeft(NOW - 10 * DAY, NOW, 30)).toBe(20)
  expect(daysLeft(NOW - 31 * DAY, NOW, 30)).toBe(0)
})

test('rows put the newest first and mark close and current ones', async () => {
  const rows = sessionRows([meta('old', 25, 'Old one'), meta('mid', 5, 'Mid'), meta('cur', 29, 'Now')], 30, 'cur', NOW)
  expect(rows.map(r => r.id)).toEqual(['mid', 'old', 'cur'])
  expect(rows.map(r => r.isClose)).toEqual([false, true, false])   // 5 days left is not close; the current one never is
  expect(rows[1]!.label).toMatch(/^Old one · \d+ \w{3} · 41 MB · 5 days left$/)
  expect(rows[2]!.label).toContain('(this one)')
  expect(rows[2]!.isCurrent).toBe(true)
})

test('the banner names the setting and the default', async () => {
  const rows = sessionRows([meta('a', 25)], 30, 'x', NOW)
  const banner = sessionsBanner(rows, 30, true)!
  expect(banner).toContain('cleanupPeriodDays')
  expect(banner).toContain('now 30, the default')
  expect(sessionsBanner(rows, 30, false)).toContain('(now 30).')
  expect(sessionsBanner(sessionRows([meta('a', 1)], 30, 'x', NOW), 30, true)).toBeUndefined()
})

test('metaFrom falls back to the first prompt', async () => {
  const J = JSON.stringify
  const t1 = '2026-12-03T10:00:00.000Z'
  const t2 = '2026-12-04T11:00:00.000Z'
  const head = [J({ type: 'user', isMeta: true, message: { content: 'meta' } }), J({ type: 'user', timestamp: t1, message: { content: 'x'.repeat(80) } })].join('\n')
  const tail = J({ type: 'assistant', timestamp: t2, message: { content: [] } })
  const m = metaFrom(head, tail)
  expect(m.title).toBeUndefined()
  expect(m.firstPrompt).toBe('x'.repeat(60))
  expect(m.start).toBe(t1)
  expect(m.end).toBe(t2)
  expect(metaFrom(head, J({ type: 'ai-title', aiTitle: 'AI' }) + '\n' + J({ type: 'custom-title', customTitle: 'Mine' })).title).toBe('Mine')
})

test('the first-prompt title skips what the person did not type, and keeps whole characters', async () => {
  const J = JSON.stringify
  const head = [
    J({ type: 'user', origin: { kind: 'task-notification' }, message: { content: '<task-notification>done</task-notification>' } }),
    J({ type: 'user', message: { content: '<local-command-stdout>Bye</local-command-stdout>' } }),
    J({ type: 'user', message: { content: '<command-name>/exit</command-name>\n<command-message>exit</command-message>\n<command-args></command-args>' } }),
  ].join('\n')
  expect(metaFrom(head, '').firstPrompt).toBe('/exit')
  const emoji = J({ type: 'user', message: { content: [{ type: 'text', text: `${'x'.repeat(59)}🎉 more` }, { type: 'image' }] } })
  expect(metaFrom(emoji, '').firstPrompt).toBe(`${'x'.repeat(59)}🎉`)
})
