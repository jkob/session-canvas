import { execFile } from 'node:child_process'
import type { MergeReadiness, RabbitReview, ReviewRequest } from '../shared.ts'
import { HUMAN_WAIT, RABBIT_MAX_ROUNDS, RABBIT_TEXT } from '../shared.ts'
import { store } from './db.ts'

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR'])
const readiness = new Map<string, MergeReadiness>()
const RABBIT = /^coderabbit/i
// Only a command on its own line counts, so a comment that quotes one does not.
const COMMAND = /^\s*@coderabbitai\s+(approve|resolve)\b/im
const ASKED = /^\s*@coderabbitai\s+(full\s+)?review\b/im
const SKIPPED = /review skipped/i
const RABBIT_STALL_MS = 30 * 60 * 1000
const RABBIT_SETTLE_MS = 2 * 60 * 1000
const rabbitRepos = new Set<string>()

/** Returns the repository and number of a GitHub pull request URL. */
export function prParts(url: string): { repo: string; number: string } {
  const [, repo = '', number = ''] = url.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/) ?? []
  return { repo, number }
}
const repoOf = (url: string) => prParts(url).repo

/** Returns where CodeRabbit's review of the latest commit stands, or null when CodeRabbit does not review this repository. */
export function readRabbit(url: string, pr: any, now = Date.now()): RabbitReview | null {
  const byRabbit = (item: any) => RABBIT.test(item.author?.login ?? '')
  const at = (time: unknown) => Date.parse(String(time ?? '')) || 0
  const all = (pr.reviews ?? [])
    .filter((r: any) => byRabbit(r) && ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'].includes(r.state))
    .sort((a: any, b: any) => at(a.submittedAt) - at(b.submittedAt))
  const comments: any[] = pr.comments ?? []
  const present = all.length || comments.some(byRabbit) || (pr.statusCheckRollup ?? []).some((c: any) => /coderabbit/i.test(c.name ?? c.context ?? ''))
  if (present) rabbitRepos.add(repoOf(url))
  else if (!rabbitRepos.has(repoOf(url))) return null
  // A reply in one of its threads reaches GitHub as a review with no body; it is not a new review round.
  const reviews = all.filter((r: any) => r.state !== 'COMMENTED' || String(r.body ?? '').trim())
  const rounds = reviews.filter((r: any) => r.state !== 'APPROVED').length
  const last = reviews.at(-1)
  if (last?.state === 'APPROVED' && last.commit?.oid === pr.headRefOid) {
    // A command posted since CodeRabbit's previous review is what made it approve, so the approval does not count.
    const since = at(reviews.at(-2)?.submittedAt)
    const forced = comments.some((c) => !byRabbit(c) && COMMAND.test(c.body ?? '') && at(c.createdAt) > since && at(c.createdAt) <= at(last.submittedAt))
    return { verdict: forced ? 'shortcut' : 'approved', rounds }
  }
  const asked = Math.max(0, ...comments.filter((c) => !byRabbit(c) && ASKED.test(c.body ?? '')).map((c) => at(c.createdAt)))
  // A review asked for since the latest one is still to come; a review of an older commit gives way to the one of the new commit.
  const latest = last && last.state !== 'APPROVED' && at(last.submittedAt) > asked ? last : undefined
  if (latest && latest.commit?.oid === pr.headRefOid) {
    // CodeRabbit often approves seconds after commenting, so a fresh review is left to settle first.
    if (now - at(latest.submittedAt) < RABBIT_SETTLE_MS) return { verdict: 'waiting', rounds }
    return { verdict: rounds > RABBIT_MAX_ROUNDS ? 'limit' : 'changes', rounds }
  }
  if (!reviews.length && !asked && comments.some((c) => byRabbit(c) && SKIPPED.test(c.body ?? ''))) return { verdict: 'skipped', rounds }
  // CodeRabbit gets 30 minutes from the later of the new commit and the latest request for a review.
  const waited = now - Math.max(store.headSeenAt(url, pr.headRefOid, now), asked)
  return { verdict: waited > RABBIT_STALL_MS ? 'stalled' : 'waiting', rounds }
}

const failingChecks = (pr: any): any[] => (pr.statusCheckRollup ?? []).filter((c: any) => FAILED.has(c.conclusion ?? c.state))

let me: Promise<string> | null = null
/** The GitHub login the sessions post as, asked once. */
function myLogin(): Promise<string> {
  me ??= new Promise((resolve) => {
    execFile('gh', ['api', 'user', '-q', '.login'], { timeout: 20000 }, (err, stdout) => {
      if (err) me = null
      resolve(err ? '' : stdout.trim())
    })
  })
  return me
}

/** Returns when a person last commented on a pull request or reviewed it without approving, or 0. The author and the user do not count, nor does CodeRabbit, whose reviews show in its verdict, nor a comment a tool generated, which starts with an HTML comment. */
function feedbackAt(pr: any, mine: string): number {
  const others = [
    ...(pr.reviews ?? []).filter((r: any) => !['APPROVED', 'DISMISSED'].includes(r.state)).map((r: any) => [r.author?.login, r.submittedAt]),
    ...(pr.comments ?? []).filter((c: any) => !String(c.body ?? '').trimStart().startsWith('<!--')).map((c: any) => [c.author?.login, c.createdAt]),
  ].filter(([login]) => login !== pr.author?.login && login !== mine && !RABBIT.test(login ?? ''))
  return Math.max(0, ...others.map(([, time]) => Date.parse(String(time ?? '')) || 0))
}

function judge(pr: any, rabbit: RabbitReview | null): MergeReadiness {
  if (pr.state === 'MERGED') return { state: 'merged', reason: 'Merged' }
  if (pr.state === 'CLOSED') return { state: 'closed', reason: 'Closed without merging' }
  if (pr.isDraft) return { state: 'blocked', reason: HUMAN_WAIT.draft }
  const checks: any[] = pr.statusCheckRollup ?? []
  const failing = failingChecks(pr)
  if (failing.length) return { state: 'blocked', reason: `${failing.length} failing ${failing.length === 1 ? 'check' : 'checks'}` }
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return { state: 'blocked', reason: HUMAN_WAIT.changes }
  if (pr.mergeStateStatus === 'DIRTY') return { state: 'blocked', reason: 'Merge conflicts' }
  if (checks.some((c) => (c.status && c.status !== 'COMPLETED') || c.state === 'PENDING' || c.state === 'EXPECTED')) {
    return { state: 'pending', reason: 'Checks still running' }
  }
  if (rabbit && rabbit.verdict !== 'approved') return { state: ['waiting', 'skipped'].includes(rabbit.verdict) ? 'pending' : 'blocked', reason: RABBIT_TEXT[rabbit.verdict] }
  if (pr.reviewDecision === 'REVIEW_REQUIRED') return { state: 'blocked', reason: HUMAN_WAIT.review }
  if (pr.mergeStateStatus === 'CLEAN' || pr.mergeStateStatus === 'HAS_HOOKS') return { state: 'ready', reason: 'Ready to merge' }
  if (pr.mergeStateStatus === 'BEHIND') return { state: 'blocked', reason: 'Behind the base branch' }
  if (pr.mergeStateStatus === 'BLOCKED') return { state: 'blocked', reason: HUMAN_WAIT.rules }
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

async function view(url: string): Promise<MergeReadiness | null> {
  const mine = await myLogin()
  // Without it the sessions' own replies would read as someone else's feedback.
  if (!mine) return null
  return new Promise((resolve) => {
    execFile(
      'gh',
      ['pr', 'view', url, '--json', 'state,isDraft,reviewDecision,mergeStateStatus,statusCheckRollup,headRefOid,headRefName,reviews,comments,author'],
      { timeout: 20000, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve(null)
        try {
          const pr = JSON.parse(stdout)
          const rabbit = readRabbit(url, pr)
          const verdict = {
            ...judge(pr, rabbit),
            headSha: pr.headRefOid,
            headBranch: pr.headRefName,
            ...(rabbit && { rabbit }),
            // A check that waits for a person's approval is not one a session can fix.
            failing: failingChecks(pr).filter((c) => (c.conclusion ?? c.state) !== 'ACTION_REQUIRED').length,
            conflicts: pr.mergeStateStatus === 'DIRTY',
            feedbackAt: feedbackAt(pr, mine),
          }
          const open = verdict.state !== 'merged' && verdict.state !== 'closed'
          const repo = repoOf(url)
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

export const mergeReadiness = (url: string) => readiness.get(url)

/** Posts a comment on a pull request as the user. */
export function comment(url: string, body: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('gh', ['pr', 'comment', url, '--body', body], { timeout: 20000 }, (err) => (err ? reject(err) : resolve()))
  })
}

let requests: ReviewRequest[] = []
export const reviewRequests = () => requests

/** Asks GitHub which open pull requests wait for the user's review, and returns true when that changed. */
export function refreshReviewRequests(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('gh', ['search', 'prs', '--review-requested=@me', '--state=open', '--json', 'url,title,author', '--limit', '100'], { timeout: 20000 }, (err, stdout) => {
      if (err) return resolve(false)
      try {
        const next: ReviewRequest[] = JSON.parse(stdout).map((pr: any) => ({ url: pr.url, title: pr.title, author: pr.author?.login ?? 'someone' }))
        const changed = JSON.stringify(next) !== JSON.stringify(requests)
        requests = next
        resolve(changed)
      } catch {
        resolve(false)
      }
    })
  })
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
  // A pull request checked before another one showed that its repository uses CodeRabbit is checked again.
  queue.push(...[...new Set(urls)].filter((url) => readiness.get(url) && !readiness.get(url)!.rabbit && !settled(url) && rabbitRepos.has(repoOf(url))))
  await Promise.all([worker(), worker(), worker(), worker()])
  return changed
}
