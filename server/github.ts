import { execFile } from 'node:child_process'
import type { MergeReadiness, RabbitReview } from '../shared.ts'
import { RABBIT_MAX_ROUNDS, RABBIT_TEXT } from '../shared.ts'
import { store } from './db.ts'

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR'])
const readiness = new Map<string, MergeReadiness>()
const RABBIT = /^coderabbit/i
const SHORTCUT = /@coderabbitai\s+(approve|resolve)\b/i
const RABBIT_STALL_MS = 30 * 60 * 1000
const headSeen = new Map<string, { sha: string; at: number }>()

/** Returns where CodeRabbit's review of the latest commit stands, or null when CodeRabbit has not looked at the pull request. */
export function readRabbit(url: string, pr: any, now = Date.now()): Omit<RabbitReview, 'sent'> | null {
  const byRabbit = (item: any) => RABBIT.test(item.author?.login ?? '')
  const reviews = (pr.reviews ?? []).filter(byRabbit).sort((a: any, b: any) => String(a.submittedAt).localeCompare(String(b.submittedAt)))
  const comments: any[] = pr.comments ?? []
  const checks: any[] = pr.statusCheckRollup ?? []
  if (!reviews.length && !comments.some(byRabbit) && !checks.some((c) => /coderabbit/i.test(c.name ?? c.context ?? ''))) return null
  if (headSeen.get(url)?.sha !== pr.headRefOid) headSeen.set(url, { sha: pr.headRefOid, at: now })
  const rounds = reviews.filter((r: any) => r.state === 'CHANGES_REQUESTED').length
  const latest = reviews.filter((r: any) => r.commit?.oid === pr.headRefOid && ['APPROVED', 'CHANGES_REQUESTED'].includes(r.state)).at(-1)
  // A command makes CodeRabbit approve without reviewing, so an approval after one does not count.
  const shortcut = comments.some((c) => !byRabbit(c) && SHORTCUT.test(c.body ?? ''))
  const verdict: RabbitReview['verdict'] =
    latest?.state === 'APPROVED' ? (shortcut ? 'shortcut' : 'approved')
    : latest ? (rounds > RABBIT_MAX_ROUNDS ? 'limit' : 'changes')
    : now - headSeen.get(url)!.at > RABBIT_STALL_MS ? 'stalled' : 'waiting'
  return { verdict, reviewId: latest?.id ?? null, rounds }
}

function judge(pr: any, rabbit: Omit<RabbitReview, 'sent'> | null): MergeReadiness {
  if (pr.state === 'MERGED') return { state: 'merged', reason: 'Merged' }
  if (pr.state === 'CLOSED') return { state: 'closed', reason: 'Closed without merging' }
  if (pr.isDraft) return { state: 'blocked', reason: 'Draft' }
  const checks: any[] = pr.statusCheckRollup ?? []
  const failing = checks.filter((c) => FAILED.has(c.conclusion ?? c.state))
  if (failing.length) return { state: 'blocked', reason: `${failing.length} failing ${failing.length === 1 ? 'check' : 'checks'}` }
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return { state: 'blocked', reason: 'Changes requested' }
  if (pr.mergeStateStatus === 'DIRTY') return { state: 'blocked', reason: 'Merge conflicts' }
  if (checks.some((c) => (c.status && c.status !== 'COMPLETED') || c.state === 'PENDING' || c.state === 'EXPECTED')) {
    return { state: 'pending', reason: 'Checks still running' }
  }
  if (rabbit && rabbit.verdict !== 'approved') return { state: rabbit.verdict === 'waiting' ? 'pending' : 'blocked', reason: RABBIT_TEXT[rabbit.verdict] }
  if (pr.reviewDecision === 'REVIEW_REQUIRED') return { state: 'blocked', reason: 'Waiting for review' }
  if (pr.mergeStateStatus === 'CLEAN' || pr.mergeStateStatus === 'HAS_HOOKS') return { state: 'ready', reason: 'Ready to merge' }
  if (pr.mergeStateStatus === 'BEHIND') return { state: 'blocked', reason: 'Behind the base branch' }
  if (pr.mergeStateStatus === 'BLOCKED') return { state: 'blocked', reason: 'Blocked by branch rules' }
  return { state: 'pending', reason: 'GitHub is still working it out' }
}

const archived = new Map<string, Promise<boolean>>()

/** Returns whether a repository is archived, asking GitHub once per repository. */
function isArchived(repo: string): Promise<boolean> {
  if (!archived.has(repo)) {
    archived.set(
      repo,
      new Promise((resolve) => {
        execFile('gh', ['repo', 'view', repo, '--json', 'isArchived', '-q', '.isArchived'], { timeout: 20000 }, (err, stdout) => {
          if (err) archived.delete(repo)
          resolve(!err && stdout.trim() === 'true')
        })
      }),
    )
  }
  return archived.get(repo)!
}

function view(url: string): Promise<MergeReadiness | null> {
  return new Promise((resolve) => {
    execFile(
      'gh',
      ['pr', 'view', url, '--json', 'state,isDraft,reviewDecision,mergeStateStatus,statusCheckRollup,headRefOid,reviews,comments'],
      { timeout: 20000, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve(null)
        try {
          const pr = JSON.parse(stdout)
          const rabbit = readRabbit(url, pr)
          const verdict = { ...judge(pr, rabbit), headSha: pr.headRefOid, ...(rabbit && { rabbit: { ...rabbit, sent: false } }) }
          const open = verdict.state !== 'merged' && verdict.state !== 'closed'
          const repo = url.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull/)?.[1]
          if (!open || !repo) return resolve(verdict)
          // A pull request in an archived repository can never merge, so it must not count as open work.
          isArchived(repo).then((gone) => resolve(gone ? { ...verdict, state: 'closed', reason: 'Left behind in an archived repository' } : verdict))
        } catch {
          resolve(null)
        }
      },
    )
  })
}

/** Returns what GitHub last said about a pull request, with whether CodeRabbit's latest review has been passed to the session. */
export function mergeReadiness(url: string): MergeReadiness | undefined {
  const known = readiness.get(url)
  const rabbit = known?.rabbit
  return known && rabbit?.reviewId ? { ...known, rabbit: { ...rabbit, sent: store.reviewSent(rabbit.reviewId) } } : known
}

/** Asks GitHub whether each pull request can be merged, and returns true when anything changed. */
export async function refreshReadiness(urls: string[]): Promise<boolean> {
  const settled = (url: string) => ['merged', 'closed'].includes(readiness.get(url)?.state ?? '')
  const queue = [...new Set(urls)].filter((url) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(url) && !settled(url))
  let changed = false
  const worker = async () => {
    for (let url = queue.pop(); url; url = queue.pop()) {
      const result = await view(url)
      if (result && JSON.stringify(result) !== JSON.stringify(readiness.get(url))) {
        readiness.set(url, result)
        changed = true
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  return changed
}
