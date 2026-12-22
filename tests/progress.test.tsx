import { expect, mock, test } from 'claude-code/testing'

const TOOL = 'mcp__task-progress__update_steps'
const SPINNER = {
  plugin: 'task-progress',
  component: 'Spinner',
  requestId: 'main',
  surface: 'terminal',
  viewport: { columns: 120, rows: 40 },
  props: { word: 'Cogitating', message: null, suffix: '…', mode: 'thinking' },
} as const

// Without a plan: the moving bar, then the engine's own word.
const NO_PLAN = /^▕(?=.{10}▏)░*█░*▏ · Cogitating$/

const plan = (...status: string[]) => ({
  steps: status.map((s, i) => ({ title: `Step ${'ABCDE'[i]}`, status: s })),
})

function engine(on: any) {
  const clock = mock.clock(on, { now: 1000 })
  on('tool.register', (_: any, e: any) => ({ value: { tool: `mcp__task-progress__${e.name}` } }))
  const redraws = { count: 0 }
  on('ui.invalidate', () => (redraws.count++, { value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  const closes = { count: 0 }
  on('ui.close', () => (closes.count++, { value: undefined }))
  const disk = { settings: undefined as any }
  on('store.get', () => ({ value: disk.settings }))
  on('store.set', (_: any, e: any) => ((disk.settings = e.value), { value: undefined }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('session.end', () => ({}))
  on('ui.render', { component: 'Spinner' }, ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.message ?? e.props.word}</Text>
  })
  return { advance: (ms: number) => clock.advance(ms), disk, redraws, closes }
}

async function drawn($: any, change = {}) {
  const ui = await $.ui.mount({ ...SPINNER, ...change })
  const text = (await ui.find({ type: 'Text' }))?.text
  await ui.unmount()
  return text
}

test('no plan shows the moving bar, without a number', async ($, on) => {
  engine(on)
  expect(await drawn($)).toMatch(NO_PLAN)
})

test('shows the bar, the step and its time, which restarts with a new step', async ($, on) => {
  const clock = engine(on)
  await $.tool.run({ tool: TOOL, ...plan('completed', 'in_progress', 'pending') } as any)
  await clock.advance(65_000)
  expect(await drawn($)).toBe('▕█████░░░░░▏ 2/3 · Step B · 1m 05s')
  await $.tool.run({ tool: TOOL, ...plan('completed', 'completed', 'in_progress') } as any)
  await clock.advance(3000)
  expect(await drawn($)).toBe('▕████████░░▏ 3/3 · Step C · 3s')
})

test('the time between turns does not count', async ($, on) => {
  const clock = engine(on)
  await $.tool.run({ tool: TOOL, ...plan('in_progress', 'pending') } as any)
  await clock.advance(10_000)
  await $.turn.complete({ reason: 'answer', text: '', turnId: 't1' } as any)
  await clock.advance(600_000)
  await $.turn.start({ text: 'go on', turnId: 't2' })
  await clock.advance(5000)
  expect(await drawn($)).toBe('▕██░░░░░░░░▏ 1/2 · Step A · 15s')
})

test('a finished plan goes with its turn, an empty list at once', async ($, on) => {
  engine(on)
  await $.tool.run({ tool: TOOL, ...plan('completed', 'completed') } as any)
  expect(await drawn($)).toBe('▕█████████░▏ 2/2')
  await $.turn.complete({ reason: 'answer', text: '', turnId: 't1' } as any)
  expect(await drawn($)).toMatch(NO_PLAN)
  await $.tool.run({ tool: TOOL, ...plan('in_progress') } as any)
  await $.tool.run({ tool: TOOL, steps: [] } as any)
  expect(await drawn($)).toMatch(NO_PLAN)
})

test('the closing line of a finished plan keeps the bar, others do not', async ($, on) => {
  engine(on)
  on('ui.render', { component: 'TurnDuration' }, ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.word}</Text>
  })
  await $.tool.run({ tool: TOOL, ...plan('completed', 'completed') } as any)
  await $.turn.complete({ reason: 'answer', answer: '', durationMs: 12_345, isAborted: false, turnId: 't1' } as any)
  const closing = (durationMs: number) =>
    drawn($, { component: 'TurnDuration', props: { word: 'Baked', durationMs } })
  expect(await closing(12_345)).toBe('▕██████████▏ 2/2 · Baked')
  expect(await closing(999)).toBe('Baked')
})

test('the closing line of an unfinished plan names the step it paused at', async ($, on) => {
  engine(on)
  on('ui.render', { component: 'TurnDuration' }, ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.word}</Text>
  })
  await $.tool.run({ tool: TOOL, ...plan('completed', 'in_progress', 'pending') } as any)
  await $.turn.complete({ reason: 'answer', answer: '', durationMs: 5000, isAborted: false, turnId: 't1' } as any)
  expect(await drawn($, { component: 'TurnDuration', props: { word: 'Baked', durationMs: 5000 } })).toBe(
    '▕█████░░░░░▏ paused at 2/3: Step B · Baked',
  )
})

test('an interrupted turn leaves a line of its own', async ($, on) => {
  engine(on)
  const lines: string[] = []
  on('ui.log', (_: any, e: any) => (lines.push(e.text), { value: undefined }))
  await $.tool.run({ tool: TOOL, ...plan('completed', 'in_progress', 'pending') } as any)
  await $.turn.complete({ reason: 'aborted', answer: '', durationMs: 5000, isAborted: true, turnId: 't1' } as any)
  expect(lines).toEqual(['▕█████░░░░░▏ paused at 2/3: Step B'])
})

test('an interrupted plan does not come back in the next turn', async ($, on) => {
  engine(on)
  await $.tool.run({ tool: TOOL, ...plan('completed', 'in_progress', 'pending') } as any)
  await $.turn.complete({ reason: 'aborted', text: '', turnId: 't1' } as any)
  await $.turn.start({ text: 'something else', turnId: 't2' })
  expect(await drawn($)).toMatch(NO_PLAN)
})

test('a state message, bad input and a narrow window are handled', async ($, on) => {
  engine(on)
  const bad = await $.tool.run({ tool: TOOL, steps: [{ title: 'x' }] } as any)
  expect(typeof (bad as any).deny).toBe('string')
  const steps = [{ title: 'A very long title of a step that cannot fit', status: 'in_progress' }]
  await $.tool.run({ tool: TOOL, steps } as any)
  expect(await drawn($, { viewport: { columns: 60, rows: 40 } })).toBe('▕█████░░░░░▏ 1/1 · A very long… · 0s')
  expect(await drawn($, { props: { ...SPINNER.props, message: 'Compacting' } })).toBe('Compacting')
})

const PANE = {
  plugin: 'task-progress',
  component: 'Pane',
  requestId: 'progress-settings',
  surface: 'terminal',
  viewport: { columns: 120, rows: 40 },
  props: { title: '', isFocused: true, bodyColumns: 100, placement: 'inline', scroll: { offset: 0, bodyRows: 12 }, view: {} },
} as const

// Presses a row of the pane `times` times, as Enter does.
async function press($: any, key: string, times = 1, confirm = 'all') {
  const ui = await $.ui.mount(PANE)
  for (let i = 0; i < times; i++) await ui.press({ key })
  if (confirm) await ui.press({ key: confirm })
  await ui.unmount()
}

test('every bar and counter draws the same plan', async ($, on) => {
  const { disk } = engine(on)
  await $.tool.run({ tool: TOOL, ...plan('completed', 'completed', 'in_progress', 'pending', 'pending') } as any)
  const bars = ['▕█████░░░░░▏', '━━━━━─────', '■ ■ ◧ □ □', '●●◐○○', '[#####-----]', '▕     ●····▏', '⠊⠑']
  for (const look of bars) {
    expect(await drawn($)).toBe(`${look} 3/5 · Step C · 0s`)
    await press($, 'style')
  }
  expect(await drawn($)).toBe('3/5 · Step C · 0s')
  for (const text of ['50% · Step C · 0s', '3/5 · 50% · Step C · 0s', 'Step C · 0s']) {
    await press($, 'counter')
    expect(await drawn($)).toBe(text)
  }
  expect(disk.settings).toEqual({ style: 'none', counter: 'none', quick: 'show', chat: 'show', closing: 'always', updates: 'on' })
  await press($, 'reset')
  expect(await drawn($)).toBe('▕█████░░░░░▏ 3/5 · Step C · 0s')
})

test('the line after the task follows the settings', async ($, on) => {
  engine(on)
  const lines: string[] = []
  on('ui.log', (_: any, e: any) => (lines.push(e.text), { value: undefined }))
  const stop = async () => {
    await $.tool.run({ tool: TOOL, ...plan('completed', 'in_progress') } as any)
    await $.turn.complete({ reason: 'aborted', answer: '', durationMs: 1, isAborted: true, turnId: 't' } as any)
  }
  await press($, 'closing')
  await stop()
  expect(lines.length).toBe(1)
  await press($, 'closing')
  await stop()
  expect(lines.length).toBe(1)
})

test('a plan longer than the bar falls back to blocks', async ($, on) => {
  engine(on)
  await press($, 'style', 2)
  const steps = Array.from({ length: 12 }, (_, i) => ({ title: `S${i}`, status: i < 6 ? 'completed' : 'pending' }))
  await $.tool.run({ tool: TOOL, steps } as any)
  expect(await drawn($)).toBe('▕█████░░░░░▏ 6/12')
})

test('stored settings are read at the start, broken ones ignored', async ($, on) => {
  const { disk } = engine(on)
  disk.settings = { style: 'line', counter: 'nonsense', extra: 1 }
  on('command.register', () => ({ value: { command: 'progress' } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await $.tool.run({ tool: TOOL, ...plan('in_progress') } as any)
  expect(await drawn($)).toBe('━━━━━───── 1/1 · Step A · 0s')
})

test('a change counts only once it is applied', async ($, on) => {
  const { disk } = engine(on)
  await $.tool.run({ tool: TOOL, ...plan('in_progress') } as any)
  await press($, 'style', 1, '')
  expect(await drawn($)).toBe('▕█████░░░░░▏ 1/1 · Step A · 0s')
  await press($, 'style', 1, 'cancel')
  // The edit was dropped, so the next one starts from what is in use.
  await press($, 'style', 1, 'this')
  expect(await drawn($)).toBe('━━━━━───── 1/1 · Step A · 0s')
  expect(disk.settings).toBe(undefined)
})

test('a chat with its own settings keeps them, the others follow the shared ones', async ($, on) => {
  const { disk } = engine(on)
  await $.tool.run({ tool: TOOL, ...plan('in_progress') } as any)
  disk.settings = { style: 'ascii' }
  await $.turn.start({ text: 'go on', turnId: 't1' })
  expect(await drawn($)).toBe('[#####-----] 1/1 · Step A · 0s')
  await press($, 'counter', 1, 'this')
  disk.settings = { style: 'line' }
  await $.turn.start({ text: 'go on', turnId: 't2' })
  expect(await drawn($)).toBe('[#####-----] 50% · Step A · 0s')
  await press($, 'follow', 1, '')
  expect(await drawn($)).toBe('━━━━━───── 1/1 · Step A · 0s')
  disk.settings = { style: 'ascii' }
  await $.turn.start({ text: 'go on', turnId: 't3' })
  await press($, 'counter', 1, 'all')
  expect(disk.settings.style).toBe('ascii')
})

test('the spinning dots turn twice a second and rest as a ring', async ($, on) => {
  const clock = engine(on)
  const lines: string[] = []
  on('ui.log', (_: any, e: any) => (lines.push(e.text), { value: undefined }))
  await press($, 'style', 6)
  await $.tool.run({ tool: TOOL, ...plan('completed', 'in_progress') } as any)
  const seen: string[] = []
  for (let i = 0; i < 9; i++) {
    seen.push((await drawn($))!.slice(0, 2))
    await clock.advance(500)
  }
  expect(new Set(seen).size).toBe(8)
  expect(seen[8]).toBe(seen[0])
  await $.turn.complete({ reason: 'aborted', answer: '', durationMs: 1, isAborted: true, turnId: 't' } as any)
  expect(lines).toEqual(['⢎⡱ paused at 2/2: Step B'])
})

test('the apps get the same settings with menus, and the bar', async ($, on) => {
  const { disk } = engine(on)
  await $.tool.run({ tool: TOOL, ...plan('completed', 'in_progress', 'pending') } as any)
  for (const surface of ['desktop', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, placement: 'dock' } } as any)
    expect(((await ui.find({ type: 'Text', text: /^Steps in history$/ })) as any).props.color).toBe('text')
    await ui.select({ key: 'style', value: surface === 'desktop' ? 'line' : 'ascii' })
    expect(await ui.find({ type: 'Text', text: /not applied yet/ })).toBeTruthy()
    await ui.press({ key: 'all' })
    await ui.unmount()
  }
  expect(disk.settings.style).toBe('ascii')
  expect(await drawn($, { surface: 'desktop' })).toBe('[#####-----] 2/3 · Step B · 0s')
  expect(await drawn($, { surface: 'vscode' })).toBe('Cogitating')
})

// A redraw of the pane would move the mark in an open menu there.
test('in the desktop app the preview moves by itself, the pane is not redrawn', async ($, on) => {
  const clock = engine(on)
  await press($, 'style', 6)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, placement: 'dock' } } as any)
  const { frames } = ((await ui.find({ type: 'Client' })) as any).props.props
  expect(frames.length).toBe(24)
  expect(new Set(frames.map((f: string) => f.slice(0, 2))).size).toBe(8)
  expect(frames.at(-1)).toContain('5/5')
  const asked = clock.redraws.count
  await clock.advance(5000)
  expect(clock.redraws.count).toBe(asked)
  await ui.unmount()
})

test('the preview ends with a full bar', async ($, on) => {
  const clock = engine(on)
  await clock.advance(9000)
  for (const surface of ['terminal']) {
    const ui = await $.ui.mount({ ...PANE, surface } as any)
    expect((await ui.find({ type: 'Text', text: /██████████▏ 5\/5$/ }))?.text).toBeTruthy()
    await ui.unmount()
  }
})

test('only Quit closes the pane, and it says that Esc does too', async ($, on) => {
  const { closes } = engine(on)
  for (const [surface, placement] of [['terminal', 'inline'], ['terminal', 'dock'], ['desktop', 'dock']]) {
    const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, placement } } as any)
    for (const key of ['reset', 'all', 'this']) await ui.press({ key })
    expect(await ui.find({ type: 'Text', text: /own settings/ })).toBeTruthy()
    expect(await ui.find({ type: placement === 'inline' ? 'Text' : 'Button', text: /Esc close|\(ESC\)/ } as any)).toBeTruthy()
    await ui.press({ key: 'follow' })
    await ui.unmount()
  }
  expect(closes.count).toBe(0)
  await press($, 'style', 1, 'cancel')
  expect(closes.count).toBe(1)
})

test('subagents are not offered the tool', async ($, on) => {
  engine(on)
  on('tool.offer', () => ({ isOffered: true }))
  const ask = (more: object) => $.tool.offer({ tool: TOOL, for: 'list', provider: { kind: 'plugin' }, ...more } as any)
  expect(await ask({})).toEqual({ isOffered: true })
  expect(await ask({ agentId: 'a1' })).toEqual({ isOffered: false })
})

test('a value turned back to what it was is not a change', async ($, on) => {
  engine(on)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'chat' })
  expect(await ui.find({ type: 'Text', text: /not applied yet/ })).toBeTruthy()
  await ui.press({ key: 'chat' })
  expect(await ui.find({ type: 'Text', text: /not applied yet/ })).toBeFalsy()
  await ui.unmount()
})

test('99% until the turn ends, 100% in its closing line', async ($, on) => {
  engine(on)
  on('ui.render', { component: 'TurnDuration' }, ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.word}</Text>
  })
  await press($, 'counter', 2)
  await $.tool.run({ tool: TOOL, ...plan('completed', 'completed') } as any)
  expect(await drawn($)).toBe('▕█████████░▏ 2/2 · 99%')
  await $.turn.complete({ reason: 'answer', answer: '', durationMs: 77, isAborted: false, turnId: 't1' } as any)
  expect(await drawn($, { component: 'TurnDuration', props: { word: 'Baked', durationMs: 77 } })).toBe('▕██████████▏ 2/2 · 100% · Baked')
})

test('the bar without steps moves, gives way to a plan and can be hidden', async ($, on) => {
  const clock = engine(on)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const seen = new Set<string>()
  for (let i = 0; i < 10; i++) {
    seen.add((await drawn($))!)
    await clock.advance(500)
  }
  expect(seen.size).toBe(10)
  expect(clock.redraws.count).toBe(10)
  await $.tool.run({ tool: TOOL, ...plan('in_progress', 'pending') } as any)
  expect(await drawn($)).toBe('▕██░░░░░░░░▏ 1/2 · Step A · 0s')
  await $.tool.run({ tool: TOOL, steps: [] } as any)
  await press($, 'quick')
  expect(await drawn($)).toBe('Cogitating')
})

test('in the terminal the buttons stand in angle brackets, a value follows its name', async ($, on) => {
  engine(on)
  for (const placement of ['inline', 'dock']) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, placement } } as any)
    expect((await ui.find({ key: 'cancel' } as any))?.text).toBe('<Quit (ESC)>')
    expect((await ui.find({ key: 'counter' } as any))?.text).toBe('Counter: current step/all steps')
    await ui.unmount()
  }
})

test('a paused plan is dropped after a turn that did not touch it', async ($, on) => {
  engine(on)
  on('ui.render', { component: 'TurnDuration' }, ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.word}</Text>
  })
  const end = (durationMs: number) =>
    $.turn.complete({ reason: 'answer', answer: '', durationMs, isAborted: false, turnId: 't' } as any)
  const closing = (durationMs: number) => drawn($, { component: 'TurnDuration', props: { word: 'Baked', durationMs } })
  await $.tool.run({ tool: TOOL, ...plan('completed', 'in_progress') } as any)
  await end(11)
  // Reported on in the next turn: still the plan.
  await $.turn.start({ text: 'go on', turnId: 't2' })
  await $.tool.run({ tool: TOOL, ...plan('completed', 'in_progress') } as any)
  await end(22)
  expect(await closing(22)).toBe('▕███████░░░▏ paused at 2/2: Step B · Baked')
  await $.turn.start({ text: 'something else', turnId: 't3' })
  expect(await drawn($)).toContain('2/2 · Step B')
  await end(33)
  expect(await closing(33)).toBe('Baked')
  expect(await drawn($)).toMatch(NO_PLAN)
})

test('an answer cut short is not shown as finished', async ($, on) => {
  engine(on)
  const lines: string[] = []
  on('ui.log', (_: any, e: any) => (lines.push(e.text), { value: undefined }))
  await $.tool.run({ tool: TOOL, ...plan('completed', 'completed') } as any)
  await $.turn.complete({ reason: 'aborted', answer: '', durationMs: 5, isAborted: true, turnId: 't' } as any)
  expect(lines).toEqual(['▕█████████░▏ paused at 2/2'])
})
