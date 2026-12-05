import type { IssueDetail, IssueEvent, MergeReadiness, Project, PullRequest, Ticket } from '../../shared.ts'
import { config } from '../config.ts'
import { recordReadiness } from '../github.ts'
import { issueState } from './github.ts'
import { closedSince, defaultTicketKey, mapLimit, parseRepo, type RepoRef } from './repo.ts'
import type { SourceIssue, SourceMilestone, TicketSource } from './types.ts'

const PAGE = 100
const MAX_PAGES = 20

class GitLabError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

/** Calls the GitLab REST API of the repository's own host, with GITLAB_TOKEN when it is set. */
async function gitlab(repo: RepoRef, endpoint: string): Promise<any> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (config.gitlabToken) headers['private-token'] = config.gitlabToken
  const response = await fetch(`${new URL(repo.url).origin}/api/v4/${endpoint}`, { headers, signal: AbortSignal.timeout(30000) })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: unknown; error?: unknown } | null
    const why = body?.message ?? body?.error ?? response.statusText
    const hint = response.status === 401 || response.status === 404 ? (config.gitlabToken ? ' (check that GITLAB_TOKEN can read this project)' : ' (set GITLAB_TOKEN in .env for private projects)') : ''
    throw new GitLabError(response.status, `GitLab: ${typeof why === 'string' ? why : JSON.stringify(why)}${hint}`)
  }
  return response.json()
}

async function pages(repo: RepoRef, endpoint: string, maxPages = MAX_PAGES): Promise<any[]> {
  const all: any[] = []
  for (let page = 1; page <= maxPages; page++) {
    const batch: any[] = await gitlab(repo, `${endpoint}${endpoint.includes('?') ? '&' : '?'}per_page=${PAGE}&page=${page}`)
    all.push(...batch)
    if (batch.length < PAGE) break
  }
  return all
}

const repoOf = (project: Project) => {
  if (!project.sourceRef) throw new Error(`Project "${project.name}" has no GitLab project`)
  return parseRepo(project.sourceRef)
}
const projectPath = (repo: RepoRef) => `projects/${encodeURIComponent(repo.path)}`

export const gitlabKey = (project: Project) => project.ticketKey ?? defaultTicketKey(repoOf(project).name, 'GL')

const BUSY = new Set(['checking', 'unchecked', 'preparing', 'ci_still_running', 'approvals_syncing'])
const BLOCKED: Record<string, string> = {
  not_approved: 'Waiting for approval',
  discussions_not_resolved: 'Unresolved threads',
  conflict: 'Merge conflicts',
  broken_status: 'Merge conflicts',
  need_rebase: 'Behind the target branch',
  ci_must_pass: 'Pipeline has not passed',
  requested_changes: 'Changes requested',
  blocked_status: 'Blocked by another merge request',
  not_open: 'Not open',
  commits_status: 'Source branch is missing or empty',
}

/** Turns a merge request's state into the same readiness a GitHub pull request gets. */
export function mergeRequestReadiness(mr: any): MergeReadiness {
  const headSha = mr.sha ?? undefined
  if (mr.state === 'merged') return { state: 'merged', reason: 'Merged', headSha }
  if (mr.state === 'closed' || mr.state === 'locked') return { state: 'closed', reason: 'Closed without merging', headSha }
  const status: string = mr.detailed_merge_status ?? ''
  if (mr.draft || mr.work_in_progress || status === 'draft_status') return { state: 'blocked', reason: 'Draft', headSha }
  if (status === 'mergeable') return { state: 'ready', reason: 'Ready to merge', headSha }
  if (BUSY.has(status) || !status) return { state: 'pending', reason: status === 'ci_still_running' ? 'Pipeline still running' : 'GitLab is still working it out', headSha }
  return { state: 'blocked', reason: BLOCKED[status] ?? status.replaceAll('_', ' '), headSha }
}

const mrStatus = (mr: any) => (mr.state === 'merged' ? 'merged' : mr.state === 'opened' ? 'open' : 'closed')

async function fetchProject(project: Project) {
  const repo = repoOf(project)
  const key = gitlabKey(project)
  const base = projectPath(repo)
  const label = project.sourceLabel ? `&labels=${encodeURIComponent(project.sourceLabel)}` : ''
  const [gitlabProject, open, closed] = await Promise.all([
    gitlab(repo, base),
    pages(repo, `${base}/issues?state=opened${label}`),
    pages(repo, `${base}/issues?state=closed&updated_after=${encodeURIComponent(closedSince())}${label}`, 5),
  ])
  const issues = [...open, ...closed]
  const identifier = (iid: number) => `${key}-${iid}`
  const iids = new Set(issues.map((issue) => issue.iid))

  // Merge requests and links are per issue, so they are only fetched for open issues.
  const related = await mapLimit(open, 4, async (issue) => {
    const [mrs, links] = await Promise.all([
      gitlab(repo, `${base}/issues/${issue.iid}/related_merge_requests?per_page=50`).catch(() => [] as any[]),
      gitlab(repo, `${base}/issues/${issue.iid}/links`).catch(() => [] as any[]),
    ])
    return { mrs: (mrs as any[]).filter((mr) => mr.project_id === gitlabProject.id), links: links as any[] }
  })
  const prsByIid = new Map<number, PullRequest[]>()
  const blocks = new Map<string, { blocker: string; blocked: string }>()
  open.forEach((issue, i) => {
    prsByIid.set(
      issue.iid,
      related[i].mrs.map((mr) => {
        recordReadiness(mr.web_url, mergeRequestReadiness(mr))
        return { url: mr.web_url, title: mr.title, number: mr.iid, repo: repo.name, status: mrStatus(mr), draft: Boolean(mr.draft) }
      }),
    )
    for (const link of related[i].links) {
      if (link.project_id !== gitlabProject.id || !iids.has(link.iid)) continue
      const edge =
        link.link_type === 'is_blocked_by' ? { blocker: identifier(link.iid), blocked: identifier(issue.iid) }
        : link.link_type === 'blocks' ? { blocker: identifier(issue.iid), blocked: identifier(link.iid) }
        : null
      if (edge) blocks.set(`${edge.blocker}>${edge.blocked}`, edge)
    }
  })

  const milestones = new Map<string, SourceMilestone & { due: string; iid: number }>()
  for (const { milestone } of issues) {
    if (!milestone) continue
    milestones.set(String(milestone.id), {
      id: String(milestone.id), name: milestone.title, sortOrder: 0, targetDate: milestone.due_date ?? null,
      due: milestone.due_date ?? '9999', iid: milestone.iid ?? milestone.id,
    })
  }
  const ordered = [...milestones.values()].sort((a, b) => a.due.localeCompare(b.due) || a.iid - b.iid)

  return {
    issues: issues.map((issue): SourceIssue => {
      const prs = prsByIid.get(issue.iid) ?? []
      return {
        id: String(issue.id),
        identifier: identifier(issue.iid),
        title: issue.title,
        url: issue.web_url,
        branchName: null,
        ...issueState(issue.state === 'opened', null, prs),
        assignee: issue.assignees?.[0]?.username ?? issue.assignee?.username ?? null,
        milestoneId: issue.milestone ? String(issue.milestone.id) : null,
        prs,
      }
    }),
    milestones: ordered.map(({ due: _due, iid: _iid, ...m }, i) => ({ ...m, sortOrder: i })),
    blocks: [...blocks.values()],
  }
}

async function fetchDetail(project: Project, ticket: Ticket): Promise<IssueDetail> {
  const repo = repoOf(project)
  const base = projectPath(repo)
  const iid = Number(ticket.identifier.split('-').pop())
  const [issue, notes] = await Promise.all([
    gitlab(repo, `${base}/issues/${iid}?with_labels_details=true`),
    pages(repo, `${base}/issues/${iid}/notes?sort=asc&order_by=created_at`, 5).catch(() => [] as any[]),
  ])
  const name = (user: any) => user?.username ?? user?.name ?? 'Someone'
  const events: IssueEvent[] = [
    { id: 'created', at: issue.created_at, actor: name(issue.author), kind: 'change' as const, text: 'created the issue' },
    ...notes.map((note): IssueEvent => ({
      id: String(note.id), at: note.created_at, actor: name(note.author), kind: note.system ? 'change' : 'comment', text: note.body ?? '',
    })),
  ].sort((a, b) => a.at.localeCompare(b.at))
  return {
    description: issue.description ?? '',
    createdAt: issue.created_at,
    creator: issue.author ? name(issue.author) : null,
    assignee: issue.assignees?.map((a: any) => a.username).join(', ') || null,
    priority: null,
    labels: (issue.labels ?? []).map((l: any) => (typeof l === 'string' ? { name: l, color: '#888888' } : { name: l.name, color: l.color ?? '#888888' })),
    parent: null,
    children: [],
    events,
  }
}

const usernames = new Map<string, Promise<string | null>>()

export const gitlabSource: TicketSource = {
  words: {
    name: 'GitLab',
    readIssue: (ticket) => `Read the issue at ${ticket.url} (with glab issue view ${ticket.identifier.split('-').pop()} --comments if glab is set up).`,
    tools: 'with the glab CLI if it is set up (glab issue view, glab issue list), otherwise at the issue addresses',
    prComment: 'on the merge request (glab mr note, if glab is set up)',
  },
  fetch: fetchProject,
  detail: fetchDetail,
  me(project) {
    const repo = repoOf(project)
    if (!config.gitlabToken) return Promise.resolve(null)
    if (!usernames.has(repo.host)) {
      const name = gitlab(repo, 'user').then((user) => user?.username ?? null, () => null)
      name.then((value) => value ?? usernames.delete(repo.host))
      usernames.set(repo.host, name)
    }
    return usernames.get(repo.host)!
  },
}
