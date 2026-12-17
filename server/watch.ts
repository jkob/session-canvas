import type { MergeReadiness } from '../shared.ts'
import { WATCH_MAX_ROUNDS } from '../shared.ts'
import type { WatchRow } from './db.ts'

// A review often arrives in pieces, and a session that just ended its turn may be about to be answered by the user.
const SETTLE_MS = 2 * 60 * 1000
const IDLE_MS = 45 * 1000
// GitHub is read once a minute, so what it says can be about the commit before a push.
const CATCH_UP_MS = 150 * 1000

/** The session's side of a watched pull request: the commit its folder is on and how many commits there are not pushed, or null when that cannot be told. */
export interface Local {
  head: string
  ahead: number
}

export type Step = { type: 'wait' } | { type: 'nudge'; key: string; points: string[] } | { type: 'settle'; stuck: string | null }

const count = (n: number, one: string, many: string) => (n === 1 ? one : many.replace('{n}', String(n)))

/** Works out what a canvas watch should do now for a session at Claude's prompt: send it back to the pull request, hand the pull request to the user, or wait. */
export function watchStep(watch: WatchRow, merge: MergeReadiness, readLocal: () => Local | null, idleSince: number, now: number): Step {
  if (now - idleSince < IDLE_MS) return { type: 'wait' }
  const local = readLocal()
  const pushed = local ? !local.ahead && local.head === merge.headSha : false
  if (!pushed && !local?.ahead && now - idleSince < CATCH_UP_MS) return { type: 'wait' }
  let last: { feedbackAt?: number } = {}
  try {
    last = JSON.parse(watch.nudgedKey ?? '{}')
  } catch {}
  // What was said before the watch began was the user's to weigh when they started it.
  const feedbackAt = (merge.feedbackAt ?? 0) > watch.startedAt ? merge.feedbackAt! : 0
  const facts = {
    head: merge.headSha,
    failing: merge.failing ?? 0,
    conflicts: Boolean(merge.conflicts),
    changes: merge.rabbit?.verdict === 'changes' ? merge.rabbit.rounds : 0,
    feedbackAt,
    unpushed: local?.ahead ? local.head : '',
  }
  const standing = [
    facts.failing && count(facts.failing, 'A check is failing', '{n} checks are failing'),
    facts.conflicts && 'The branch has merge conflicts with its base branch',
    facts.changes && 'CodeRabbit asked for changes',
    facts.unpushed && count(local!.ahead, 'A local commit is not pushed', '{n} local commits are not pushed'),
  ].filter((point): point is string => Boolean(point))
  const fresh = feedbackAt !== (last.feedbackAt ?? 0)
  if (!standing.length && !fresh) return { type: 'settle', stuck: null }
  const key = JSON.stringify(facts)
  if (key === watch.nudgedKey) return { type: 'settle', stuck: `${standing.join(', ')} · the session left it` }
  if (fresh && now - feedbackAt < SETTLE_MS) return { type: 'wait' }
  if (watch.rounds >= WATCH_MAX_ROUNDS) return { type: 'settle', stuck: `The watch sent the session back ${WATCH_MAX_ROUNDS} times, and the pull request still needs work` }
  return { type: 'nudge', key, points: [...standing, ...(fresh ? ['New comments or reviews arrived'] : [])] }
}

/** The message a canvas watch types into the session. */
export function watchMessage(url: string, points: string[], bot: string, instructions: string): string {
  const read = bot ? `Read the pull request's review comments first, ${bot}'s included.` : "Read the pull request's review comments first."
  return `The canvas is watching ${url} for you, and it needs work:\n${points.map((point) => `- ${point}.`).join('\n')}\n\n${read} ${instructions}`
}
