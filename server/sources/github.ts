import { execFile } from 'node:child_process'
import type { IssueDetail, IssueEvent, Project, PullRequest, Ticket } from '../../shared.ts'
import { closedIssues, closedSince, defaultTicketKey, mapLimit, parseRepo, type RepoRef } from './repo.ts'
import type { SourceIssue, SourceMilestone, TicketSource } from './types.ts'

const PAGE = 100
const MAX_PAGES = 20

/** Calls the GitHub REST API through the gh CLI, so the canvas uses the account gh is signed in to. */
function gh(repo: Pick<RepoRef, 'host'>, endpoint: string): Promise<any> {
  const args = ['api', endpoint, '-H', 'Accept: application/vnd.github+json']
  if (repo.host !== 'github.com') args.push('--hostname', repo.host)
  return new Promise((resolve, reject) => {
    execFile('gh', args, { timeout: 30000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = (stderr || err.message).trim().split('\n')[0]
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT'
        return reject(new Error(missing ? 'GitHub: the gh CLI is not installed or not on PATH' : `GitHub: ${detail}`))
      }
      try {
        resolve(stdout.trim() ? JSON.parse(stdout) : null)
      } catch {
        reject(new Error(`GitHub: unreadable answer from ${endpoint}`))
      }
    })
  })
}

async function pages(repo: RepoRef, endpoint: string, maxPages = MAX_PAGES): Promise<any[]> {
  const all: any[] = []
  for (let page = 1; page <= maxPages; page++) {
    const batch: any[] = await gh(repo, `${endpoint}${endpoint.includes('?') ? '&' : '?'}per_page=${PAGE}&page=${page}`)
    all.push(...batch)
    if (batch.length < PAGE) break
  }
  return all
}

const repoOf = (project: Project) => {
  if (!project.sourceRef) throw new Error(`Project "${project.name}" has no GitHub repository`)
  return parseRepo(project.sourceRef)
}

export const githubKey = (project: Project) => project.ticketKey ?? defaultTicketKey(repoOf(project).name, 'GH')

const prStatus = (pr: any) => (pr.merged_at ? 'merged' : pr.state === 'closed' ? 'closed' : 'open')

/** Links pull requests to issues: by a closing keyword (Closes #12), or by a branch named after the ticket (sc-12, 12-title). */
function linkPullRequests(repo: RepoRef, key: string, pulls: any[]): Map<number, PullRequest[]> {
  const byIssue = new Map<number, PullRequest[]>()
  for (const pr of pulls) {
    const numbers = new Set(closedIssues(`${pr.title ?? ''}\n${pr.body ?? ''}`, repo))
    const branch: string = pr.head?.ref ?? ''
    const leading = branch.match(/^(\d+)-/)
    if (leading) numbers.add(Number(leading[1]))
    const named = branch.match(new RegExp(`(?<![a-z0-9])${key}[-_]?(\\d+)(?![0-9])`, 'i'))
    if (named) numbers.add(Number(named[1]))
    for (const number of numbers) {
      const list = byIssue.get(number) ?? []
      list.push({ url: pr.html_url, title: pr.title, number: pr.number, repo: repo.name, status: prStatus(pr), draft: Boolean(pr.draft) })
      byIssue.set(number, list)
    }
  }
  return byIssue
}

/** Maps an issue's open or closed state, and its pull requests, onto the state types the canvas uses. */
export function issueState(open: boolean, closedReason: string | null, prs: PullRequest[]): { stateName: string; stateType: string } {
  if (!open) {
    return closedReason === 'not_planned' || closedReason === 'duplicate'
      ? { stateName: closedReason === 'duplicate' ? 'Duplicate' : 'Not planned', stateType: 'canceled' }
      : { stateName: 'Done', stateType: 'completed' }
  }
  if (prs.some((pr) => pr.status === 'open')) return { stateName: 'In review', stateType: 'started' }
  if (prs.some((pr) => pr.status === 'merged')) return { stateName: 'Merged, still open', stateType: 'started' }
  return { stateName: 'Open', stateType: 'unstarted' }
}

/** Some GitHub servers have no issue dependencies; after the first refusal, stop asking them. */
const noDependencies = new Set<string>()

async function blockedBy(repo: RepoRef, number: number): Promise<number[]> {
  if (noDependencies.has(repo.host)) return []
  try {
    const blockers: any[] = await gh(repo, `repos/${repo.path}/issues/${number}/dependencies/blocked_by?per_page=100`)
    return blockers.filter((b) => !b.repository_url || b.repository_url.toLowerCase().endsWith(`/repos/${repo.path.toLowerCase()}`)).map((b) => b.number)
  } catch (err) {
    if (/404|Not Found/i.test((err as Error).message)) noDependencies.add(repo.host)
    return []
  }
}

async function fetchRepo(project: Project) {
  const repo = repoOf(project)
  const key = githubKey(project)
  const label = project.sourceLabel ? `&labels=${encodeURIComponent(project.sourceLabel)}` : ''
  const [open, closed, openPulls, closedPulls] = await Promise.all([
    pages(repo, `repos/${repo.path}/issues?state=open${label}`),
    pages(repo, `repos/${repo.path}/issues?state=closed&since=${encodeURIComponent(closedSince())}${label}`, 5),
    pages(repo, `repos/${repo.path}/pulls?state=open`, 5),
    pages(repo, `repos/${repo.path}/pulls?state=closed&sort=updated&direction=desc`, 1),
  ])
  const issues = [...open, ...closed].filter((issue) => !issue.pull_request)
  const prs = linkPullRequests(repo, key, [...openPulls, ...closedPulls])

  const milestones = new Map<string, SourceMilestone & { due: string; number: number }>()
  for (const { milestone } of issues) {
    if (!milestone) continue
    milestones.set(String(milestone.number), {
      id: String(milestone.number), name: milestone.title, sortOrder: 0, targetDate: milestone.due_on?.slice(0, 10) ?? null,
      due: milestone.due_on ?? '9999', number: milestone.number,
    })
  }
  const ordered = [...milestones.values()].sort((a, b) => a.due.localeCompare(b.due) || a.number - b.number)

  const identifier = (number: number) => `${key}-${number}`
  const openIssues = issues.filter((issue) => issue.state === 'open')
  const blockers = await mapLimit(openIssues, 4, (issue) => {
    const summary = issue.issue_dependencies_summary
    return summary && !summary.blocked_by ? Promise.resolve([]) : blockedBy(repo, issue.number)
  })
  const numbers = new Set(issues.map((issue) => issue.number))
  const blocks = openIssues.flatMap((issue, i) =>
    blockers[i].filter((n) => numbers.has(n)).map((n) => ({ blocker: identifier(n), blocked: identifier(issue.number) })),
  )

  return {
    issues: issues.map((issue): SourceIssue => {
      const linked = prs.get(issue.number) ?? []
      return {
        id: String(issue.id),
        identifier: identifier(issue.number),
        title: issue.title,
        url: issue.html_url,
        branchName: null,
        ...issueState(issue.state === 'open', issue.state_reason ?? null, linked),
        assignee: issue.assignees?.[0]?.login ?? issue.assignee?.login ?? null,
        milestoneId: issue.milestone ? String(issue.milestone.number) : null,
        prs: linked,
      }
    }),
    milestones: ordered.map(({ due: _due, number: _number, ...m }, i) => ({ ...m, sortOrder: i })),
    blocks,
  }
}

function timelineEvent(event: any): IssueEvent | null {
  const actor = event.actor?.login ?? event.user?.login ?? 'Someone'
  const at = event.created_at
  const id = String(event.id ?? event.node_id ?? `${event.event}-${at}`)
  if (!at) return null
  switch (event.event) {
    case 'commented':
      return { id, at, actor, kind: 'comment', text: event.body ?? '' }
    case 'labeled':
      return { id, at, actor, kind: 'change', text: `added label ${event.label?.name}` }
    case 'unlabeled':
      return { id, at, actor, kind: 'change', text: `removed label ${event.label?.name}` }
    case 'assigned':
      return { id, at, actor, kind: 'change', text: `assigned to ${event.assignee?.login}` }
    case 'unassigned':
      return { id, at, actor, kind: 'change', text: `unassigned ${event.assignee?.login}` }
    case 'milestoned':
      return { id, at, actor, kind: 'change', text: `moved to milestone ${event.milestone?.title}` }
    case 'demilestoned':
      return { id, at, actor, kind: 'change', text: `removed from milestone ${event.milestone?.title}` }
    case 'renamed':
      return { id, at, actor, kind: 'change', text: `renamed from "${event.rename?.from}"` }
    case 'closed':
      return { id, at, actor, kind: 'change', text: event.state_reason === 'not_planned' ? 'closed the issue as not planned' : 'closed the issue' }
    case 'reopened':
      return { id, at, actor, kind: 'change', text: 'reopened the issue' }
    case 'cross-referenced': {
      const source = event.source?.issue
      if (!source) return null
      const what = source.pull_request ? 'pull request' : 'issue'
      return { id, at, actor, kind: 'change', text: `mentioned this in ${what} #${source.number} ${source.title ?? ''}`.trim() }
    }
    default:
      return null
  }
}

async function fetchDetail(project: Project, ticket: Ticket): Promise<IssueDetail> {
  const repo = repoOf(project)
  const number = Number(ticket.identifier.split('-').pop())
  const [issue, timeline] = await Promise.all([
    gh(repo, `repos/${repo.path}/issues/${number}`),
    pages(repo, `repos/${repo.path}/issues/${number}/timeline`, 5),
  ])
  const children = issue.sub_issues_summary?.total
    ? ((await gh(repo, `repos/${repo.path}/issues/${number}/sub_issues?per_page=50`).catch(() => [])) as any[])
    : []
  const key = githubKey(project)
  const events: IssueEvent[] = [
    { id: 'created', at: issue.created_at, actor: issue.user?.login ?? 'Someone', kind: 'change' as const, text: 'created the issue' },
    ...timeline.map(timelineEvent).filter((e): e is IssueEvent => Boolean(e)),
  ].sort((a, b) => a.at.localeCompare(b.at))
  return {
    description: issue.body ?? '',
    createdAt: issue.created_at,
    creator: issue.user?.login ?? null,
    assignee: issue.assignees?.map((a: any) => a.login).join(', ') || null,
    priority: null,
    labels: (issue.labels ?? []).map((l: any) => ({ name: l.name, color: l.color ? `#${l.color}` : '#888888' })),
    parent: null,
    children: children.map((c) => ({ identifier: `${key}-${c.number}`, title: c.title, stateName: c.state === 'open' ? 'Open' : 'Done' })),
    events,
  }
}

const logins = new Map<string, Promise<string | null>>()

export const githubSource: TicketSource = {
  words: {
    name: 'GitHub',
    readIssue: (ticket) => `Read the issue with gh issue view ${ticket.url} --comments.`,
    tools: 'with the gh CLI (gh issue view <url> --comments, gh issue list)',
    prComment: 'with gh pr comment',
  },
  fetch: fetchRepo,
  detail: fetchDetail,
  me(project) {
    const repo = repoOf(project)
    if (!logins.has(repo.host)) {
      const login = gh(repo, 'user').then((user) => user?.login ?? null, () => null)
      login.then((value) => value ?? logins.delete(repo.host))
      logins.set(repo.host, login)
    }
    return logins.get(repo.host)!
  },
}
