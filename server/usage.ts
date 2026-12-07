import type { Usage } from '../shared.ts'
import { config } from './config.ts'
import { herdr } from './herdr.ts'
import { claudeCommandLine, promptReady, worktreesDir } from './platform.ts'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
let usage: Usage | null = null
let probeWorkspace: string | null = null

const LABEL = 'Usage check'

export const currentUsage = () => usage
export const isUsageProbe = (workspaceId: string) => workspaceId === probeWorkspace

/** Closes usage-check workspaces left open, as happens when the server restarts in the middle of a check. */
export async function closeLeftoverChecks(): Promise<void> {
  const listed = await herdr('workspace.list', {})
  const workspaces: Array<{ workspace_id: string; label: string }> = listed.workspaces ?? listed
  const leftovers = workspaces.filter((w) => w.label === LABEL && w.workspace_id !== probeWorkspace)
  await Promise.all(leftovers.map((w) => herdr('workspace.close', { workspace_id: w.workspace_id }).catch(() => {})))
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** Returns when a reset written like "11:10pm", "Dec 5 at 7pm" or "Dec 12, 12pm" happens next after now, in local time. */
export function resetTime(resets: string, now: number): number | null {
  const match = resets.toLowerCase().match(/^(?:([a-z]{3})[a-z]*\s+(\d{1,2})(?:,?\s*\d{4})?(?:\s+at\s+|,\s*))?(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/)
  if (!match) return null
  const [, month, day, hour, minute, half] = match
  const at = new Date(now)
  if (month) {
    if (!MONTHS.includes(month)) return null
    at.setMonth(MONTHS.indexOf(month), Number(day))
  }
  at.setHours((Number(hour) % 12) + (half === 'pm' ? 12 : 0), Number(minute ?? 0), 0, 0)
  if (at.getTime() <= now) month ? at.setFullYear(at.getFullYear() + 1) : at.setDate(at.getDate() + 1)
  return at.getTime()
}

/** Reads the usage meters out of the text Claude's /usage screen shows. */
export function parseUsage(text: string, now = Date.now()): Usage['meters'] {
  const lines = text.split('\n').map((line) => line.trim())
  return lines.flatMap((line, index) => {
    const percent = line.match(/(\d+)% used/)
    const label = lines.slice(Math.max(0, index - 2), index).findLast((earlier) => earlier.startsWith('Current'))
    if (!percent || !label) return []
    const resets = lines.slice(index + 1, index + 3).find((later) => later.startsWith('Resets'))
    const when = resets?.replace(/^Resets\s*/, '').replace(/\s*\(.*\)$/, '') ?? null
    return [{ label, percent: Number(percent[1]), resets: when, resetsAt: when ? resetTime(when, now) : null }]
  })
}

async function screen(pane: string, until: RegExp, timeoutMs: number): Promise<string> {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await wait(1000)) {
    const text = await herdr('agent.read', { target: pane, source: 'visible', lines: 60 }).then(({ read }) => read.text as string, () => '')
    if (until.test(text)) return text
  }
  throw new Error('Claude did not show the usage screen in time')
}

/** Opens a short-lived Claude session, runs /usage in it and keeps what it shows. */
export async function refreshUsage(): Promise<boolean> {
  if (probeWorkspace) return false
  // Claims the check before the cleanup's round trip, so a second check cannot start meanwhile; the finally always releases it.
  probeWorkspace = 'starting'
  try {
    await closeLeftoverChecks().catch(() => {})
    const cwd = worktreesDir()
    const created = await herdr('workspace.create', { cwd, label: LABEL, focus: false })
    probeWorkspace = created.root_pane.workspace_id
    const pane = created.root_pane.pane_id
    await herdr('pane.send_input', { pane_id: pane, text: claudeCommandLine({ env: [], command: config.claudeCmd, args: [] }, config.dataDir), keys: ['enter'] })
    const started = await screen(pane, new RegExp(`${promptReady.source}|trust this folder`, 'm'), 40000)
    if (!promptReady.test(started))
      throw new Error(`Claude asks whether to trust ${cwd}: run claude there once and choose "Yes, I trust this folder"`)
    await herdr('pane.send_input', { pane_id: pane, text: '/usage', keys: ['enter'] })
    await screen(pane, /% used/, 20000)
    await wait(2500)
    const visible = parseUsage(await screen(pane, /% used/, 5000))
    // In a short pane the top of the usage screen scrolls out of view, taking the first meter's label with it; the
    // pane's recent output still has it.
    const recent = await herdr('agent.read', { target: pane, source: 'recent', lines: 120 }).then(({ read }) => parseUsage(read.text as string), () => [])
    const meters = recent.length > visible.length ? recent : visible
    if (!meters.length) return false
    usage = { meters, at: Date.now() }
    return true
  } finally {
    if (probeWorkspace !== 'starting') await herdr('workspace.close', { workspace_id: probeWorkspace }).catch(() => {})
    probeWorkspace = null
  }
}
