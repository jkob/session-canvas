import { config } from '../config.ts'
import type { IssueDetail, IssueEvent, PullRequest } from '../../shared.ts'
import type { SourceIssue, TicketSource } from './types.ts'

interface LinearIssue {
  id: string
  identifier: string
  title: string
  url: string
  branchName: string | null
  state: { name: string; type: string }
  assignee: { displayName: string } | null
  relations: { nodes: Array<{ type: string; relatedIssue: { identifier: string } }> }
  projectMilestone: { id: string } | null
  attachments: { nodes: Array<{ url: string; title: string; sourceType: string | null; metadata: any }> }
}

async function gql<T>(query: string, variables: object = {}): Promise<T> {
  if (!config.linearApiKey) throw new Error('LINEAR_API_KEY is not set in .env')
  const response = await fetch('https://api.linear.app/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: config.linearApiKey },
    body: JSON.stringify({ query, variables }),
  })
  const body = (await response.json()) as { data?: T; errors?: Array<{ message: string }> }
  if (!response.ok || body.errors?.length) {
    throw new Error(`Linear: ${body.errors?.map((e) => e.message).join('; ') ?? response.statusText}`)
  }
  return body.data as T
}

export interface LinearProject {
  id: string
  name: string
  url: string
}

/** Returns the started or planned Linear projects the key's owner leads or is a member of. */
export async function myActiveProjects(): Promise<LinearProject[]> {
  const data = await gql<{ viewer: { displayName: string }; projects: { nodes: LinearProject[] } }>(
    `query {
      viewer { displayName }
      projects(first: 100, filter: {
        status: { type: { in: ["started", "planned"] } }
        or: [{ lead: { isMe: { eq: true } } }, { members: { some: { isMe: { eq: true } } } }]
      }) { nodes { id name url } }
    }`,
  )
  viewer.name = data.viewer.displayName
  return data.projects.nodes
}

/** The Linear display name of the API key's owner, known after the first sync. */
export const viewer: { name: string | null } = { name: null }

interface LinearMilestone {
  id: string
  name: string
  sortOrder: number
  targetDate: string | null
}

async function fetchProject(projectId: string): Promise<{ issues: LinearIssue[]; milestones: LinearMilestone[] }> {
  const issues: LinearIssue[] = []
  let milestones: LinearMilestone[] = []
  let after: string | null = null
  do {
    const data: any = await gql(
      `query ($id: String!, $after: String) {
        project(id: $id) {
          projectMilestones(first: 50) { nodes { id name sortOrder targetDate } }
          issues(first: 50, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id identifier title url branchName
              state { name type }
              assignee { displayName }
              projectMilestone { id }
              relations(first: 25) { nodes { type relatedIssue { identifier } } }
              attachments(first: 8) { nodes { url title sourceType metadata } }
            }
          }
        }
      }`,
      { id: projectId, after },
    )
    milestones = data.project.projectMilestones.nodes
    issues.push(...data.project.issues.nodes)
    after = data.project.issues.pageInfo.hasNextPage ? data.project.issues.pageInfo.endCursor : null
  } while (after)
  return { issues, milestones }
}

function pullRequests(issue: LinearIssue): PullRequest[] {
  return issue.attachments.nodes
    .filter((a) => a.sourceType === 'github' && /\/pull\/\d+/.test(a.url))
    .map((a) => ({
      url: a.url,
      title: a.metadata?.title ?? a.title,
      number: a.metadata?.number ?? null,
      repo: a.metadata?.repoName ?? null,
      status: a.metadata?.status ?? 'open',
      draft: Boolean(a.metadata?.draft),
    }))
}

function blockEdges(issues: LinearIssue[]) {
  const inProject = new Set(issues.map((i) => i.identifier))
  const edges = new Map<string, { blocker: string; blocked: string }>()
  const add = (blocker: string, blocked: string) => {
    if (inProject.has(blocker) && inProject.has(blocked)) edges.set(`${blocker}>${blocked}`, { blocker, blocked })
  }
  for (const issue of issues) {
    for (const r of issue.relations.nodes) if (r.type === 'blocks') add(issue.identifier, r.relatedIssue.identifier)
  }
  return [...edges.values()]
}


function describeChange(h: any): string[] {
  const changes: string[] = []
  if (h.toState && h.fromState) changes.push(`moved from ${h.fromState.name} to ${h.toState.name}`)
  if (h.toAssignee) changes.push(`assigned to ${h.toAssignee.displayName}`)
  else if (h.fromAssignee) changes.push(`unassigned ${h.fromAssignee.displayName}`)
  if (h.addedLabels?.length) changes.push(`added label ${h.addedLabels.map((l: any) => l.name).join(', ')}`)
  if (h.removedLabels?.length) changes.push(`removed label ${h.removedLabels.map((l: any) => l.name).join(', ')}`)
  if (h.toTitle && h.fromTitle) changes.push(`renamed from "${h.fromTitle}"`)
  if (h.updatedDescription) changes.push('edited the description')
  if (h.toProjectMilestone) changes.push(`moved to milestone ${h.toProjectMilestone.name}`)
  else if (h.fromProjectMilestone) changes.push(`removed from milestone ${h.fromProjectMilestone.name}`)
  if (h.toPriority != null && h.fromPriority != null) changes.push('changed the priority')
  return changes
}

/** Returns one issue's full description with its comments and changes in time order. */
async function fetchIssueDetail(linearId: string): Promise<IssueDetail> {
  const { issue } = await gql<{ issue: any }>(
    `query ($id: String!) {
      issue(id: $id) {
        description createdAt priorityLabel
        creator { displayName }
        assignee { displayName }
        labels { nodes { name color } }
        parent { identifier title }
        children(first: 30) { nodes { identifier title state { name } } }
        comments(first: 100) { nodes { id body createdAt user { displayName } botActor { name } parent { id } } }
        history(first: 100) { nodes {
          id createdAt actor { displayName } botActor { name }
          fromState { name } toState { name } fromAssignee { displayName } toAssignee { displayName }
          addedLabels { name } removedLabels { name } fromTitle toTitle updatedDescription
          fromPriority toPriority toProjectMilestone { name } fromProjectMilestone { name }
        } }
      }
    }`,
    { id: linearId },
  )
  const actor = (node: any) => node.user?.displayName ?? node.actor?.displayName ?? node.botActor?.name ?? 'Someone'
  const events: IssueEvent[] = [
    { id: 'created', at: issue.createdAt, actor: issue.creator?.displayName ?? 'Someone', kind: 'change', text: 'created the issue' },
    ...issue.comments.nodes.map((c: any) => ({
      id: c.id, at: c.createdAt, actor: actor(c), kind: 'comment' as const, text: c.body, isReply: Boolean(c.parent),
    })),
    ...issue.history.nodes.flatMap((h: any) => {
      const changes = describeChange(h)
      return changes.length ? [{ id: h.id, at: h.createdAt, actor: actor(h), kind: 'change' as const, text: changes.join(', ') }] : []
    }),
  ].sort((a, b) => a.at.localeCompare(b.at))
  return {
    description: issue.description ?? '',
    createdAt: issue.createdAt,
    creator: issue.creator?.displayName ?? null,
    assignee: issue.assignee?.displayName ?? null,
    priority: issue.priorityLabel && issue.priorityLabel !== 'No priority' ? issue.priorityLabel : null,
    labels: issue.labels.nodes,
    parent: issue.parent,
    children: issue.children.nodes.map((c: any) => ({ identifier: c.identifier, title: c.title, stateName: c.state.name })),
    events,
  }
}

const toIssue = (issue: LinearIssue): SourceIssue => ({
  id: issue.id,
  identifier: issue.identifier,
  title: issue.title,
  url: issue.url,
  branchName: issue.branchName,
  stateName: issue.state.name,
  stateType: issue.state.type,
  assignee: issue.assignee?.displayName ?? null,
  milestoneId: issue.projectMilestone?.id ?? null,
  prs: pullRequests(issue),
})

export const linearSource: TicketSource = {
  words: {
    name: 'Linear',
    readIssue: () => 'Read the issue in Linear.',
    tools: 'with the Linear tools',
    prComment: 'with gh pr comment',
  },
  async fetch(project) {
    if (!project.linearProjectId) return { issues: [], milestones: [], blocks: [] }
    const { issues, milestones } = await fetchProject(project.linearProjectId)
    return { issues: issues.map(toIssue), milestones, blocks: blockEdges(issues) }
  },
  detail: (_project, ticket) => fetchIssueDetail(ticket.linearId),
  async me() {
    return viewer.name
  },
}
