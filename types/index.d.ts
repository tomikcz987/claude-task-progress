export type StepStatus = 'pending' | 'in_progress' | 'completed'
export type Step = { title: string; status: StepStatus }

/**
 * The plan and the clock of its current step. Time between turns does not
 * count: `spentMs` holds the finished stretches, `since` the start of the
 * running one (null while Claude is not working). `isCarried` marks a plan left
 * from an earlier turn that Claude has not reported on in this one.
 */
export type Progress = { steps: Step[]; spentMs: number; since: number | null; isCarried?: boolean }

/** How far the plan got, kept for the line that closes its turn, found by the turn's length. */
export type Finished = { durationMs: number; text: string }

/** What the person picks in the /progress pane. */
export type Settings = {
  style: 'blocks' | 'line' | 'steps' | 'dots' | 'ascii' | 'pacman' | 'spinner' | 'none'
  counter: 'steps' | 'percent' | 'both' | 'none'
  quick: 'show' | 'hide'
  chat: 'show' | 'hide'
  closing: 'always' | 'unfinished' | 'never'
  updates: 'on' | 'off'
}

/** The installed version and what the last look at GitHub found. */
export type Release = {
  installed: string
  latest: string | null
  checkedAt: number | null
  hasFailed: boolean
  isChecking: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'task-progress': {
      progress: Progress | null
      finished: Finished[]
      /** For all chats, a copy of what is stored on disk. */
      settings: Settings
      /** For this chat alone, kept with it; null while it follows the others. */
      own: Settings | null
      /** What the open pane shows and nothing uses yet; null without a change. */
      draft: Settings | null
      release: Release | null
    }
  }
}
