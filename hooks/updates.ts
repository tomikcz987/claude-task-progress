import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Release } from '../types'

// Looks for a newer version on GitHub: by itself at most every 12 hours, counted
// across all sessions, or when the person asks for it in the pane. The request
// reads one public file and sends nothing.
const VERSION_URL = 'https://raw.githubusercontent.com/tomikcz987/claude-task-progress/main/.claude-plugin/plugin.json'
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const CHECK_EVERY = 12 * HOUR
const RETRY_AFTER = HOUR

const release = atom({ plugin: 'task-progress', key: 'release' } as const, null)

const isVersion = (v: unknown): v is string => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v)

function isNewer(latest: string, current: string): boolean {
  const [a, b] = [latest, current].map(v => v.split('.').map(Number)) as [number[], number[]]
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] ?? 0) > (b[i] ?? 0)
  return false
}

async function installedVersion($: EngineInterface): Promise<string> {
  const text = await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`).catch(() => '{}')
  return String(JSON.parse(text).version ?? '?')
}

// What the pane shows: the installed version and how the last check ended.
export async function loadRelease($: EngineInterface) {
  const stored = (await $.store.get('lastUpdateCheck').catch(() => undefined)) as Partial<Release> | undefined
  const value: Release = {
    installed: await installedVersion($),
    latest: isVersion(stored?.latest) ? stored.latest : null,
    checkedAt: typeof stored?.checkedAt === 'number' ? stored.checkedAt : null,
    hasFailed: stored?.hasFailed === true,
    isChecking: false,
  }
  await update($, release, () => value)
}

// Asks GitHub and remembers the answer; true when there is a newer version.
async function ask($: EngineInterface): Promise<boolean> {
  const checkedAt = await $.clock.now()
  let latest: string | null = null
  try {
    const { ok, text } = await $.http.fetch(VERSION_URL, { timeoutMs: 10_000 })
    const found: unknown = ok ? JSON.parse(text).version : undefined
    if (isVersion(found)) latest = found
  } catch {
    // Offline or GitHub is down.
  }
  const hasFailed = latest === null
  await $.store.set('nextUpdateCheck', checkedAt + (hasFailed ? RETRY_AFTER : CHECK_EVERY))
  const known = ((await $.store.get('lastUpdateCheck')) as Partial<Release> | undefined)?.latest
  await $.store.set('lastUpdateCheck', { latest: latest ?? (isVersion(known) ? known : null), checkedAt, hasFailed })
  await loadRelease($)
  return latest !== null && isNewer(latest, await installedVersion($))
}

// The check that runs by itself: quiet, unless there is something new.
export async function checkInBackground($: EngineInterface) {
  // Nobody would see the notice in a `claude -p` run.
  if ((await $.session.surfaces()).length === 0) return
  if (await $.env.get('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC')) return
  const now = await $.clock.now()
  const { value, version } = await $.store.get('nextUpdateCheck', { isVersioned: true })
  // A time further away than one period means the computer's clock was changed.
  if (typeof value === 'number' && now < value && value - now <= CHECK_EVERY) return
  // Claimed before asking, so of several open sessions only one asks.
  const { isSet } = await $.store.set('nextUpdateCheck', now + CHECK_EVERY, { ifVersion: version })
  if (!isSet || !(await ask($))) return
  const found = await read($, release)
  if (found) $.ui.toast(`Version ${found.latest} is available (you have ${found.installed}). Update it in /plugin.`, { timeoutMs: 10_000 })
}

// The button in the pane; its answer shows there.
export async function checkNow($: EngineInterface) {
  await update($, release, (r: Release | null) => r && { ...r, isChecking: true })
  await ask($)
}

function ago(ms: number): string {
  if (ms < MINUTE) return 'just now'
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} min ago`
  if (ms < 48 * HOUR) return `${Math.floor(ms / HOUR)} h ago`
  return `${Math.floor(ms / (24 * HOUR))} days ago`
}

export type ReleaseLines = { versions: string; short: string; verdict: string; isNew: boolean }

// "Installed 1.2.0 · GitHub 1.3.0 · checked 5 min ago", and what it means.
export async function describeRelease($: EngineInterface): Promise<ReleaseLines> {
  const r = await read($, release)
  if (!r) return { versions: '', short: '', verdict: '', isNew: false }
  const time = r.isChecking ? 'checking…' : r.checkedAt === null ? 'not checked yet' : ago((await $.clock.now()) - r.checkedAt)
  const checked = r.isChecking || r.checkedAt === null ? time : `checked ${time}`
  // For the pane above the prompt, where it shares a line.
  const short = `${r.installed} · GitHub ${r.latest ?? '?'} · ${time}`
  const versions = `Installed ${r.installed} · GitHub ${r.latest ?? '?'} · ${checked}`
  const isNew = r.latest !== null && isNewer(r.latest, r.installed)
  const verdict = r.isChecking
    ? ''
    : isNew
      ? `Version ${r.latest} is available, update it in /plugin`
      : r.hasFailed
        ? 'The last check failed: offline, or no version on GitHub'
        : r.latest === null
          ? ''
          : r.latest === r.installed
            ? 'Up to date'
            : 'Newer than the version on GitHub'
  return { versions, short, verdict, isNew }
}
