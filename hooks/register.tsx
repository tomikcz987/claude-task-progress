import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Finished, Progress, Settings, Step, StepStatus } from '../types'
import { checkInBackground, checkNow, describeRelease, loadRelease } from './updates'

/**
 * task-progress: the progress of a larger task in Claude Code's working line.
 *
 *   ✻ ▕██████░░░░▏ 4/5 · Running tests · 3m 05s (4m 20s · 3k tokens)
 *
 * Claude reports its plan through the `update_steps` tool this mod adds. The
 * bar counts steps, not time, so the line always names the current step and
 * how long that step has been running. `/progress` opens a pane that changes
 * the look, with a preview.
 */

const TOOL = 'mcp__task-progress__update_steps'
const BAR_CELLS = 10
const MAX_STEPS = 50
// Closing lines that keep their bar, the oldest dropped first.
const MAX_FINISHED = 100
// Columns left for what the engine draws after the text: time, tokens, hints.
const RESERVED_COLUMNS = 50
const MIN_TITLE = 12
const MAX_CLOSING_TITLE = 40

const DESCRIPTION = `Shows the user your progress on a larger task, in the line their terminal draws while you work. The user installed this on purpose and relies on it.

Call it before you start any task that takes 3 or more distinct steps, then again each time a step starts or finishes. Skip it for questions and small tasks.
- Send the whole list every time, in order. It replaces the previous one.
- Report every change of step when it happens: send the list in the same message as the first tool call of the next step. It completes one step and starts the next. A list that jumps over steps shows the user nothing.
- Keep exactly one step in_progress while you work. Mark a step completed only when it is really done: not when it failed, was skipped, or waits for the user.
- Complete the last step before your final answer. If you stop early, to ask the user something or because you are blocked, leave the current step in_progress: the display then says where the work paused.
- Add, drop or rename steps when the plan changes. If the user moves on to something else, send the new plan, or an empty list to clear the display.
- When the user interrupts you, the display is cleared. If you then continue the task, send the steps again.
- Title: what this step does to what, up to 40 characters, in the language of the conversation. "Fixing the login test", not "Working on the task" or "Step 2".
- Call it together with your other tool calls where you can. The user already sees the display, so do not mention it or draw a progress bar in your replies.
- If the user asks: "3/5" means you are working on step 3 of 5; the bar and percentage count steps, not time; without steps an empty bar just runs. They change its look, hide parts or check for updates with /progress, which you cannot run yourself.`

// The README comes with the installed mod, so no search or network is needed.
const readmeNote = (root: string) =>
  ` Only for a question about this mod that nothing here answers, read ${root}/README.md.`

// The tool's description alone is easily passed over, so the system prompt points to it.
const REMINDER = `# Task progress
The user watches your progress in their terminal through the ${TOOL} tool. Before the first tool call of a task with 3 or more distinct steps (such as write, test, document), send the steps; send them again each time the current step changes. If you end your turn waiting for the user, leave that step in_progress. Not for questions and small tasks.`

const PANE = 'progress-settings'

const DEFAULTS: Settings = { style: 'blocks', counter: 'steps', quick: 'show', chat: 'show', closing: 'always', updates: 'on' }

// `group` heads the rows from this one on, `help` says what the row is about.
type Row = { key: keyof Settings; group?: string; title: string; help: string; values: Record<string, string> }

// The rows of the pane: every value with the words shown for it, the default first.
const ROWS: Row[] = [
  {
    key: 'style',
    group: 'Look',
    title: 'Bar',
    help: 'Only pacman and the spinning dots move',
    values: {
      blocks: 'blocks',
      line: 'thin line',
      steps: 'one square per step',
      dots: 'one dot per step',
      ascii: 'plain characters',
      pacman: 'pacman',
      spinner: 'spinning dots',
      none: 'no bar',
    },
  },
  {
    key: 'counter',
    title: 'Counter',
    help: 'Counts steps, not time',
    values: { steps: 'current step/all steps', percent: 'percent of steps', both: 'both', none: 'off' },
  },
  { key: 'quick', title: 'Without steps', help: 'For short tasks, where Claude reports no steps', values: { show: 'moving bar', hide: 'nothing' } },
  { key: 'chat', group: 'In the chat', title: 'Steps in history', help: 'A line such as ▸ 2/3 Running tests for each step', values: { show: 'show', hide: 'hide' } },
  {
    key: 'closing',
    title: 'After the task',
    help: 'What stays in the chat when Claude stops',
    values: { always: 'keep the bar', unfinished: 'only when not finished', never: 'nothing' },
  },
  { key: 'updates', group: 'Updates', title: 'Update check', help: 'Looks for a new version on GitHub, installs nothing', values: { on: 'every 12 hours', off: 'only by hand' } },
]

// Stored values are checked, as another version of the mod may have written them.
function parseSettings(stored: unknown): Settings {
  const from = (stored ?? {}) as Record<string, unknown>
  const out: Record<string, string> = { ...DEFAULTS }
  for (const { key, values } of ROWS) {
    const v = from[key]
    if (typeof v === 'string' && Object.hasOwn(values, v)) out[key] = v
  }
  return out as Settings
}

function nextValue(row: Row, now: string): string {
  const all = Object.keys(row.values)
  return all[(all.indexOf(now) + 1) % all.length]!
}

// One round of the preview: every step for two seconds, then all done.
function previewLine(look: Settings, now: number, columns: number): string {
  return line(samplePlan(Math.floor(now / 2000) % (SAMPLE.length + 1), 60_000 + (now % 2000)), look, now, columns)
}
const previewFrames = (look: Settings) =>
  Array.from({ length: ((SAMPLE.length + 1) * 2000) / SPIN_MS }, (_, i) => previewLine(look, i * SPIN_MS, 100))

const EXAMPLE_NOTE = 'Only an example: in a real task Claude names the steps.'
const CONTROLS = '↑↓ choose · Enter select'
const stateOf = (hasDraft: boolean, hasOwn: boolean) =>
  hasDraft
    ? 'Changed, not applied yet'
    : hasOwn
      ? 'This chat has its own settings'
      : 'This chat uses the settings of all chats'

const settings = atom({ plugin: 'task-progress', key: 'settings' } as const, DEFAULTS)
const own = atom({ plugin: 'task-progress', key: 'own' } as const, null)
const draft = atom({ plugin: 'task-progress', key: 'draft' } as const, null)
const progress = atom({ plugin: 'task-progress', key: 'progress' } as const, null)
const finished = atom({ plugin: 'task-progress', key: 'finished' } as const, [])

const isStatus = (v: unknown): v is StepStatus =>
  v === 'pending' || v === 'in_progress' || v === 'completed'

// The model's input is checked by hand: null when it is not a list of steps.
function parseSteps(input: unknown): Step[] | null {
  const list = (input as { steps?: unknown } | null)?.steps
  if (!Array.isArray(list) || list.length > MAX_STEPS) return null
  const steps: Step[] = []
  for (const item of list as { title?: unknown; status?: unknown }[]) {
    if (typeof item?.title !== 'string' || !isStatus(item.status)) return null
    const title = item.title.replace(/\s+/g, ' ').trim()
    if (!title) return null
    steps.push({ title, status: item.status })
  }
  return steps
}

const currentOf = (steps: Step[]) => steps.findIndex(s => s.status === 'in_progress')
const doneOf = (steps: Step[]) => steps.filter(s => s.status === 'completed').length

function formatTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const two = (n: number) => String(n).padStart(2, '0')
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${two(s % 60)}s`
  return `${Math.floor(s / 3600)}h ${two(Math.floor((s % 3600) / 60))}m`
}

function shorten(text: string, max: number): string {
  const chars = [...text]
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('').trimEnd()}…`
}

// The step in progress counts as half. While Claude still works, even if only on
// its answer, the share stays under 100%: that is for the line that closes the turn.
const shareOf = (steps: Step[], isWorking: boolean) =>
  Math.min((doneOf(steps) + (currentOf(steps) >= 0 ? 0.5 : 0)) / steps.length, isWorking ? 0.99 : 1)

const CELLS: Record<string, [full: string, rest: string, left: string, right: string]> = {
  blocks: ['█', '░', '▕', '▏'],
  line: ['━', '─', '', ''],
  ascii: ['#', '-', '[', ']'],
}
const MARKS: Record<string, Record<StepStatus, string>> = {
  steps: { completed: '■ ', in_progress: '◧ ', pending: '□ ' },
  dots: { completed: '●', in_progress: '◐', pending: '○' },
}

// Two cells of braille dots each: a ring with a gap that goes round.
const SPIN = ['⢎ ', '⠎⠁', '⠊⠑', '⠈⠱', ' ⡱', '⢀⡰', '⢄⡠', '⢆⡀']
const RING = '⢎⡱'
const SPIN_MS = 500

function pacman(at: number, now: number | null): string {
  const mouth = now === null || Math.floor(now / 1000) % 2 === 0 ? 'ᗧ' : '●'
  return `▕${' '.repeat(at)}${mouth}${'·'.repeat(BAR_CELLS - 1 - at)}▏`
}

// `now` moves what is animated; null draws it at rest.
function bar(steps: Step[], style: Settings['style'], now: number | null, isWorking = false): string {
  if (style === 'none') return ''
  if (style === 'spinner') return now === null ? RING : SPIN[Math.floor(now / SPIN_MS) % SPIN.length]!
  const full = Math.floor(shareOf(steps, isWorking) * BAR_CELLS)
  if (style === 'pacman') return pacman(Math.min(full, BAR_CELLS - 1), now)
  // One mark per step only while they fit in the width of the bar.
  const marks = MARKS[style]
  if (marks && steps.length <= BAR_CELLS) return steps.map(s => marks[s.status]).join('').trimEnd()
  const [on, off, left, right] = CELLS[style] ?? CELLS.blocks!
  return `${left}${on.repeat(full)}${off.repeat(BAR_CELLS - full)}${right}`
}

// "4/5" is the step being worked on, or the number done when none is.
const count = (steps: Step[]) => {
  const current = currentOf(steps)
  return `${current >= 0 ? current + 1 : doneOf(steps)}/${steps.length}`
}

function counter(steps: Step[], kind: Settings['counter'], isWorking = false): string {
  const percent = `${Math.floor(shareOf(steps, isWorking) * 100)}%`
  return { steps: count(steps), percent, both: `${count(steps)} · ${percent}`, none: '' }[kind]
}

const join = (parts: (string | false | undefined)[], by: string) => parts.filter(Boolean).join(by)

function line(p: Progress, look: Settings, now: number, columns: number, isWorking = false): string {
  const head = join([bar(p.steps, look.style, now, isWorking), counter(p.steps, look.counter, isWorking)], ' ')
  const step = p.steps[currentOf(p.steps)]
  if (!step) return head || count(p.steps)
  const time = formatTime(p.spentMs + (p.since === null ? 0 : now - p.since))
  const room = columns - RESERVED_COLUMNS - head.length - time.length - 6
  return join([head, shorten(step.title, Math.max(MIN_TITLE, room)), time], ' · ')
}

// Claude has reported no steps, as in a short task: an empty bar with one cell
// running through it, and no number, as nothing is measured. Empty when the
// settings leave nothing to draw.
function quickLine(look: Settings, now: number): string {
  if (look.quick === 'hide') return ''
  if (look.style === 'none' || look.style === 'spinner') return bar([], look.style, now)
  const at = Math.floor(now / SPIN_MS) % BAR_CELLS
  if (look.style === 'pacman') return pacman(at, now)
  const [on, off, left, right] = CELLS[look.style] ?? CELLS.blocks!
  return `${left}${off.repeat(at)}${on}${off.repeat(BAR_CELLS - 1 - at)}${right}`
}
const quickFrames = (look: Settings) =>
  // As many as let the bar, the dots and pacman all end their round.
  Array.from({ length: 40 }, (_, i) => join([quickLine(look, i * SPIN_MS), 'Cogitating…'], ' · '))

// What stays in the transcript when a turn ends: whether the plan was finished,
// and if not, the step it got to. "Paused", as a background task may still run.
// A turn cut short is not finished, even with only the answer missing.
// Null when the settings want nothing there.
function summary(steps: Step[], look: Settings, isCut = false): string | null {
  const isDone = !isCut && doneOf(steps) === steps.length
  if (look.closing === 'never' || (isDone && look.closing === 'unfinished')) return null
  const drawn = bar(steps, look.style, null, isCut)
  // With the counter off the line still has to say how far the plan got.
  const at = counter(steps, look.counter, isCut) || count(steps)
  if (isDone) return join([drawn, at], ' ')
  const step = steps[currentOf(steps)]
  return join([drawn, `paused at ${at}${step ? `: ${shorten(step.title, MAX_CLOSING_TITLE)}` : ''}`], ' ')
}

// The preview walks through a made-up plan, a step every two seconds and then all
// done; the plan that stopped stands still at its middle.
const SAMPLE = ['Reading the code', 'Writing the fix', 'Running tests', 'Fixing a test', 'Final check']
function samplePlan(at: number, spentMs: number): Progress {
  const steps = SAMPLE.map((title, i): Step => ({
    title,
    status: i < at ? 'completed' : i === at ? 'in_progress' : 'pending',
  }))
  return { steps, spentMs, since: null }
}

// Redraws the working line, only while a turn runs: once a second, for the
// spinning dots and the bar without steps twice.
let ticker: { cancel: () => void; ms: number } | undefined
async function startTicking($: EngineInterface) {
  const ms = (await readSettings($)).style === 'spinner' || !(await read($, progress)) ? SPIN_MS : 1000
  if (ticker?.ms === ms) return
  ticker?.cancel()
  const { cancel } = $.clock.every(ms, () => $.ui.invalidate('ui.render'))
  ticker = { cancel, ms }
}
function stopTicking() {
  ticker?.cancel()
  ticker = undefined
}

// The same for the pane's preview, only while the pane is open.
// A pane is drawn once more while it closes, which must not start it again.
let isPaneOpen = false
let previewTicker: { cancel: () => void } | undefined
function startPreview($: EngineInterface) {
  if (!isPaneOpen) return
  previewTicker ??= $.clock.every(SPIN_MS, () => $.ui.invalidate('ui.render'))
}

// This chat's own settings, or those of all chats.
async function readSettings($: EngineInterface): Promise<Settings> {
  return parseSettings((await read($, own)) ?? (await read($, settings)))
}

// Another chat may have changed them since.
async function loadSettings($: EngineInterface) {
  const stored = await $.store.get('settings')
  await update($, settings, () => parseSettings(stored))
}

const readDraft = async ($: EngineInterface) => {
  const value = await read($, draft)
  return value ? parseSettings(value) : readSettings($)
}

// A row turned all the way round is back where it was: nothing to save.
async function isEdited($: EngineInterface): Promise<boolean> {
  const [edit, now] = [await readDraft($), await readSettings($)]
  return ROWS.some(({ key }) => edit[key] !== now[key])
}

// Saving leaves the pane open: only ×, Esc and “Quit” close it.
async function endEdit($: EngineInterface) {
  if (ticker) await startTicking($)
  await update($, draft, () => null)
}

async function leavePane($: EngineInterface) {
  isPaneOpen = false
  previewTicker?.cancel()
  previewTicker = undefined
  await endEdit($)
}

async function checkForUpdates($: EngineInterface) {
  await loadSettings($)
  if ((await readSettings($)).updates === 'on') await checkInBackground($)
}

async function cancelEdit($: EngineInterface) {
  await leavePane($)
  await $.ui.close({ id: PANE })
}

async function openPane($: EngineInterface) {
  isPaneOpen = true
  await loadSettings($)
  await loadRelease($)
  await $.ui.open({ id: PANE, title: 'Task progress', focus: true, closeOnEscape: true, rows: 11 })
}

async function applyToThisChat($: EngineInterface) {
  const value = await readDraft($)
  await update($, own, () => value, { lasts: 'transcript' })
  await endEdit($)
  $.ui.toast('Saved for this chat')
}

// This chat follows the others again, so that it shows what was just saved.
async function applyToAllChats($: EngineInterface) {
  const value = await readDraft($)
  await $.store.set('settings', value)
  await update($, settings, () => value)
  await update($, own, () => null, { lasts: 'transcript' })
  await endEdit($)
  $.ui.toast('Saved for all chats')
}

async function followAllChats($: EngineInterface) {
  await loadSettings($)
  await update($, own, () => null, { lasts: 'transcript' })
  await endEdit($)
  $.ui.toast('This chat uses the settings of all chats')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'update_steps',
      title: 'Steps',
      description: DESCRIPTION + readmeNote($.plugin.root),
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            maxItems: MAX_STEPS,
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
              },
              required: ['title', 'status'],
            },
          },
        },
        required: ['steps'],
      },
    })
    await $.command.register({
      name: 'progress',
      description: '*MOD* Change how the progress of a task looks',
      immediate: true,
    })
    await loadSettings($)
    // A reload of the mod in the middle of a turn has stopped the redraws.
    if ((await read($, progress))?.since != null) await startTicking($)
    const check = () => void checkForUpdates($).catch(() => {})
    $.clock.after(10_000, check)
    $.clock.every(60 * 60_000, check)
    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    const result = await next(e)
    return {
      sections: [...result.sections, { id: 'task-progress:reminder', text: REMINDER, scope: 'session' as const }],
    }
  })

  // A resumed conversation keeps the system prompt it started with, so the
  // section may be missing there: attach it, unseen, to the first prompt typed.
  let isReminded = false
  on('prompt.submit', ($, e, next) => {
    if (isReminded || e.isMeta) return next(e)
    isReminded = true
    return next({ ...e, context: [...(e.context ?? []), REMINDER] })
  })

  // Only the main conversation reports steps: a subagent is spared the tool and
  // the tokens of its description.
  on('tool.offer', { tool: TOOL }, ($, e, next) => (e.agentId === undefined ? next(e) : { isOffered: false }))

  // The tool only changes what this mod draws, so it never needs a permission prompt.
  on('tool.check', { tool: TOOL }, () => ({ decision: 'allow' as const }))

  on('tool.run', { tool: TOOL }, async ($, e) => {
    // The line shows the main conversation's plan; a subagent must not replace it.
    if (e.agentId !== undefined) return { result: 'Ignored: only the main conversation shows steps.' }
    const steps = parseSteps(e)
    if (!steps) return { deny: 'Send steps as a list of { title, status }, at most 50.' }

    const now = await $.clock.now()
    await update($, progress, (old: Progress | null): Progress | null => {
      if (steps.length === 0) return null
      const before = old?.steps[currentOf(old.steps)]?.title
      const isSame = old !== null && before !== undefined && before === steps[currentOf(steps)]?.title
      return isSame ? { ...old, steps, isCarried: false } : { steps, spentMs: 0, since: now }
    })
    await startTicking($)
    return { result: 'ok' }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      await loadSettings($)
      const now = await $.clock.now()
      await update($, progress, (p: Progress | null) => p && { ...p, since: p.since ?? now, isCarried: true })
      if ((await read($, progress)) || (await readSettings($)).quick === 'show') await startTicking($)
    }
    return next(e)
  })

  // Between turns the step's clock stands still; a finished plan is put away,
  // and so is an interrupted one: what the user types next may be something else.
  // One that a whole turn went by without is not said to be paused again, it goes.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      stopTicking()
      const plan: Progress | null = await read($, progress)
      if (plan) {
        const text = plan.isCarried ? null : summary(plan.steps, await readSettings($), e.reason !== 'answer')
        if (text === null) {
          // Nothing new to say, or the person wants no line after the task.
        } else if (e.reason === 'answer') {
          const entry: Finished = { durationMs: e.durationMs, text }
          await update($, finished, (list: Finished[]) => [...list, entry].slice(-MAX_FINISHED))
        } else {
          // An interrupted or failed turn has no closing line, so it gets one here.
          $.ui.log(text)
        }
        const now = await $.clock.now()
        await update($, progress, (p: Progress | null) => {
          if (!p || p.isCarried || e.reason === 'aborted' || doneOf(p.steps) === p.steps.length) return null
          return { ...p, spentMs: p.spentMs + (p.since === null ? 0 : now - p.since), since: null }
        })
      }
    }
    return next(e)
  })

  // After /clear the conversation is new, so the old plan goes.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      stopTicking()
      await update($, progress, () => null)
      await update($, finished, () => [])
    }
    return next(e)
  })

  // Only the words change: the engine keeps its animation, time and tokens.
  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    if ((e.surface !== 'terminal' && e.surface !== 'desktop') || e.props.message !== null) return next(e)
    const p = await read($, progress)
    if (!p) {
      const quick = quickLine(await readSettings($), await $.clock.now())
      return quick ? next({ ...e, props: { ...e.props, word: `${quick} · ${e.props.word}` } }) : next(e)
    }
    const word = line(p, await readSettings($), await $.clock.now(), e.viewport?.columns ?? 100, true)
    return next({ ...e, props: { ...e.props, word, suffix: '' } })
  })

  // The bar stays in the line that closes the turn: "▕██████████▏ 5/5 · Baked for 3m",
  // or "▕█████░░░░░▏ paused at 2/3: Running tests · Baked for 3m".
  on('ui.render', { component: 'TurnDuration' }, async ($, e, next) => {
    const list: Finished[] = await read($, finished)
    const plan = list.find(f => f.durationMs === e.props.durationMs)
    return plan ? next({ ...e, props: { ...e.props, word: `${plan.text} · ${e.props.word}` } }) : next(e)
  })

  // The tool's own row in the transcript: one quiet line instead of raw JSON.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.props.tool !== TOOL || e.props.isExpanded || e.props.isErrored) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    // No step under way: the plan is finished, cleared, or still being written.
    const steps = parseSteps(e.props.input) ?? []
    const step = steps[currentOf(steps)]
    return step && (await readSettings($)).chat === 'show' ? <Text dimColor>{`  ▸ ${count(steps)} ${step.title}`}</Text> : <Box />
  })

  on('ui.render', { component: 'ToolResult' }, ($, e, next) => {
    if (e.props.tool !== TOOL || e.props.isExpanded || e.props.isErrored) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })

  on('command.run', { command: 'progress' }, async $ => {
    await openPane($)
    return {}
  })

  // Esc: what was not applied is dropped.
  on('ui.close', { id: PANE }, async ($, e, next) => {
    await leavePane($)
    return next(e)
  })

  // The apps: menus and native buttons.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.surface === 'terminal') return next(e)
    const { Box, Text, Button, Select } = $.ui.resolve(e)
    const Client = e.surface === 'desktop' ? $.ui.resolve(e).Client : undefined
    const look = await readDraft($)
    const hasOwn = (await read($, own)) !== null
    const hasDraft = await isEdited($)
    const release = await describeRelease($)
    const frames = previewFrames(look)
    const after = summary(samplePlan(2, 0).steps, look)
    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text bold color="suggestion">Preview:</Text>
          <Text dimColor>While Claude works</Text>
          <Box mono>
            {Client ? (
              <Client key="preview" module="./preview.tsx" props={{ frames, ms: SPIN_MS }} />
            ) : (
              <Text>{frames[10]}</Text>
            )}
          </Box>
        </Box>
        <Box flexDirection="column">
          <Text dimColor>When Claude is interrupted</Text>
          <Box mono>
            <Text>{after ?? 'nothing'}</Text>
          </Box>
        </Box>
        <Box flexDirection="column">
          <Text dimColor>When Claude reports no steps</Text>
          <Box mono>
            {Client ? (
              <Client key="quick" module="./preview.tsx" props={{ frames: quickFrames(look), ms: SPIN_MS }} />
            ) : (
              <Text>{quickFrames(look)[0]}</Text>
            )}
          </Box>
          <Text dimColor>{EXAMPLE_NOTE}</Text>
        </Box>
        {ROWS.map(row => (
          <Box key={`r${row.key}`} flexDirection="column">
            {row.group && (
              <Box paddingTop={1} paddingBottom={1}>
                <Text bold>{row.group}</Text>
              </Box>
            )}
            <Box flexDirection="row" flexWrap="wrap" columnGap={1} alignItems="center">
              {/* The apps draw a menu's own label as gray as the help below it. */}
              <Text color="text">{row.title}</Text>
              <Select
                key={row.key}
                value={look[row.key]}
                options={Object.entries(row.values).map(([value, label]) => ({ value, label }))}
                onSelect={async value => {
                  const picked = parseSettings({ ...(await readDraft($)), [row.key]: value })
                  await update($, draft, () => picked)
                }}
              />
            </Box>
            <Text dimColor>{row.help}</Text>
            {row.key === 'updates' && (
              <Box flexWrap="wrap" gap={1} alignItems="center">
                <Button key="check" onPress={() => checkNow($)}>
                  Check for updates
                </Button>
                <Text dimColor>{release.versions}</Text>
              </Box>
            )}
            {row.key === 'updates' && (
              <Text color={release.isNew ? 'warning' : undefined} dimColor={!release.isNew}>{release.verdict || ' '}</Text>
            )}
          </Box>
        ))}
        <Text color={hasDraft ? 'warning' : undefined} dimColor={!hasDraft}>{stateOf(hasDraft, hasOwn)}</Text>
        <Box flexWrap="wrap" gap={1}>
          <Button key="all" variant="primary" onPress={() => applyToAllChats($)}>
            Apply to all chats
          </Button>
          <Button key="this" variant="primary" onPress={() => applyToThisChat($)}>
            Apply to this chat
          </Button>
          <Button key="cancel" onPress={() => cancelEdit($)}>
            Quit (ESC)
          </Button>
          <Button key="reset" onPress={() => update($, draft, () => DEFAULTS)}>
            Reset to defaults
          </Button>
          {hasOwn && (
            <Button key="follow" onPress={() => followAllChats($)}>
              Use the settings of all chats
            </Button>
          )}
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    startPreview($)
    const look = await readDraft($)
    const now = await $.clock.now()
    const width = e.props.bodyColumns + RESERVED_COLUMNS - 4
    const after = summary(samplePlan(2, 0).steps, look)
    const hasOwn = (await read($, own)) !== null
    const hasDraft = await isEdited($)
    const state = stateOf(hasDraft, hasOwn)
    const canFollow = hasOwn && (!hasDraft || e.props.placement === 'dock')
    // Beside the chat there is room for a line each; above the prompt only nine
    // rows are sure, and all the buttons have to be in view.
    const isTall = e.props.placement === 'dock'
    // A low window leaves out what each row is about.
    const isRoomy = isTall && (e.viewport?.rows ?? 50) >= 40
    // The line of the stopped plan goes first when the window is low.
    const hasRoom = isTall || (e.viewport?.rows ?? 50) >= 30
    const gap = isTall ? <Text> </Text> : null
    const release = await describeRelease($)
    const checkButton = (
      <Button key="check" plain onPress={() => checkNow($)}>
        {isTall ? '<Check for updates>' : '<Check now>'}
      </Button>
    )
    return (
      <Box flexDirection="column">
        {isTall && <Text bold color="suggestion">Preview:</Text>}
        <Text color="claude" wrap="truncate-end">{`✻ ${previewLine(look, now, width)}`}</Text>
        {hasRoom && (
          <Text dimColor={!isTall} wrap="truncate-end">
            {`✻ ${after === null ? '' : `${after} · `}Baked for 2m 5s`}
          </Text>
        )}
        {isTall && (
          <Text color="claude" wrap="truncate-end">
            {`✻ ${join([quickLine(look, now), 'Cogitating…'], ' · ')} (4s)`}
          </Text>
        )}
        {isRoomy && <Text dimColor>{EXAMPLE_NOTE}</Text>}
        {gap}
        {ROWS.map((row, i) => (
          <Box key={`r${row.key}`} flexDirection="column">
            {isTall && row.group && <Text bold>{`${i === 0 ? '' : '\n'}${row.group}:`}</Text>}
            <Box flexDirection={isTall ? 'column' : 'row'} columnGap={3} paddingLeft={isTall ? 2 : 0}>
              <Button
                key={row.key}
                plain
                {...(i === 0 ? { autoFocus: true as const } : {})}
                onPress={async () => {
                  const old = await readDraft($)
                  const value = { ...old, [row.key]: nextValue(row, old[row.key]) } as Settings
                  await update($, draft, () => value)
                }}
              >
                {`${row.title}: `}
                <Text color="suggestion">{row.values[look[row.key]]}</Text>
              </Button>
              {isRoomy && <Text dimColor>{`  ${row.help}`}</Text>}
              {row.key === 'updates' && checkButton}
              {!isTall && row.key === 'updates' && <Text dimColor wrap="truncate-end">{release.short}</Text>}
              {isTall && row.key === 'updates' && <Text dimColor>{`  ${release.versions}`}</Text>}
              {/* Always a line, or the buttons below would move under the mouse. */}
              {isTall && row.key === 'updates' && (
                <Text color={release.isNew ? 'warning' : undefined} dimColor={!release.isNew}>{`  ${release.verdict}`}</Text>
              )}
            </Box>
          </Box>
        ))}
        {gap}
        <Text color={hasDraft ? 'warning' : undefined} dimColor={!hasDraft} wrap="truncate-end">
          {isTall ? state : `${state} · × or Esc close · ${CONTROLS}`}
        </Text>
        <Box flexDirection={isTall ? 'column' : 'row'} flexWrap="wrap" columnGap={1}>
          <Button key="reset" plain onPress={() => update($, draft, () => DEFAULTS)}>
            {'<Reset to defaults>'}
          </Button>
          {canFollow && !isTall ? (
            // One line of buttons is all there is room for, and nothing to cancel.
            <Button key="follow" plain onPress={() => followAllChats($)}>
              {'<Use shared>'}
            </Button>
          ) : (
            <Button key="cancel" plain onPress={() => cancelEdit($)}>
              {'<Quit (ESC)>'}
            </Button>
          )}
          <Button key="this" plain onPress={() => applyToThisChat($)}>
            {'<Apply to this chat>'}
          </Button>
          <Button key="all" plain onPress={() => applyToAllChats($)}>
            {'<Apply to all chats>'}
          </Button>
          {canFollow && isTall && (
            <Button key="follow" plain onPress={() => followAllChats($)}>
              {'<Switch this chat back to the settings of all>'}
            </Button>
          )}
        </Box>
        {gap}
        {isTall && <Text dimColor>{CONTROLS}</Text>}
      </Box>
    )
  })
}
