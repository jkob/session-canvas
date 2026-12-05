import { execFile } from 'node:child_process'
import type { MergeReadiness } from '../shared.ts'

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR'])
const readiness = new Map<string, MergeReadiness>()

function judge(pr: any): MergeReadiness {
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
      ['pr', 'view', url, '--json', 'state,isDraft,reviewDecision,mergeStateStatus,statusCheckRollup,headRefOid'],
      { timeout: 20000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve(null)
        try {
          const pr = JSON.parse(stdout)
          const verdict = { ...judge(pr), headSha: pr.headRefOid }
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

export const mergeReadiness = (url: string) => readiness.get(url)

/** Stores what another forge (GitLab) reported about a merge request, so it counts like a GitHub pull request. */
export function recordReadiness(url: string, verdict: MergeReadiness): void {
  readiness.set(url, verdict)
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
