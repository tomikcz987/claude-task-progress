import { expect, mock, test } from 'claude-code/testing'
const NAME = 'task-progress'
const PANE = 'progress-settings'
const NOW = 1_000 * 3_600_000
async function open($: any, on: any, answer: any, stored: Record<string, unknown> = {}) {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on, stored)
  on('command.register', (_: any, e: any) => ({ value: { command: e.name } }))
  on('command.run', () => ({}))
  on('tool.register', (_: any, e: any) => ({ value: { tool: e.name } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('config.list', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.invalidate', () => ({ value: undefined }))
  on('fs.read', () => ({ value: JSON.stringify({ version: '1.2.0' }) }))
  on('http.fetch', () => (answer.version ? { value: { ok: true, status: 200, headers: {}, text: JSON.stringify(answer) } } : { deny: 'offline' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'progress' })
  const ui = await $.ui.mount({ plugin: NAME, component: 'Pane', requestId: PANE, surface: 'terminal', props: { placement: 'dock', bodyColumns: 70 } })
  const text = async () => ((await ui.findAll({ type: 'Text' })) as any[]).map(x => x.text).join('|')
  return { ui, text, clock }
}
test('the pane shows the versions and checks when asked', async ($, on) => {
  const { ui, text, clock } = await open($, on, { version: '1.3.0' })
  expect(/Installed 1\.2\.0 · GitHub \? · not checked yet/.test(await text())).toBe(true)
  await ui.press({ key: 'check' })
  expect(/Installed 1\.2\.0 · GitHub 1\.3\.0 · checked just now/.test(await text())).toBe(true)
  expect(/Version 1\.3\.0 is available/.test(await text())).toBe(true)
  await clock.advance(5 * 60_000)
  await ui.press({ key: 'reset' })
  expect(/checked 5 min ago/.test(await text())).toBe(true)
})
test('a failed check says so and keeps the version it knew', async ($, on) => {
  const { ui, text } = await open($, on, {}, { lastUpdateCheck: { latest: '1.2.0', checkedAt: NOW - 3 * 3_600_000, hasFailed: false } })
  expect(/GitHub 1\.2\.0 · checked 3 h ago/.test(await text())).toBe(true)
  expect(/Up to date/.test(await text())).toBe(true)
  await ui.press({ key: 'check' })
  expect(/The last check failed/.test(await text())).toBe(true)
  expect(/GitHub 1\.2\.0 · checked just now/.test(await text())).toBe(true)
})
