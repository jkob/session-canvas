import { config } from './config.ts'
import type { IssueDetail, IssueEvent, Lane, Person, PullRequest, Ticket } from '../shared.ts'
import { store } from './db.ts'

const COLUMN = 400
const ROW = 132
const CARD = { w: 240, h: 96 }
const PAD = { left: 32, top: 72, right: 32, bottom: 32 }
const LOOSE_GAP = 40
const LANE = { head: 52, bottom: 28, gap: 24, inset: 12 }
const NO_MILESTONE = ''
const AREA_GAP = 80

interface LinearIssue {
  id: string
  identifier: string
  title: string
  url: string
  branchName: string | null
  state: { name: string; type: string }
  assignee: LinearUser | null
  relations: { nodes: Array<{ type: string; relatedIssue: { identifier: string } }> }
  projectMilestone: { id: string } | null
  attachments: { nodes: Array<{ url: string; title: string; sourceType: string | null; metadata: any }> }
}

interface LinearUser {
  id: string
  displayName: string
  avatarUrl: string | null
}

const person = (user: LinearUser | null): Person | null => (user ? { id: user.id, name: user.displayName, avatar: user.avatarUrl } : null)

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
  const data = await gql<{ viewer: LinearUser; projects: { nodes: LinearProject[] } }>(
    `query {
      viewer { id displayName avatarUrl }
      projects(first: 100, filter: {
        status: { type: { in: ["started", "planned"] } }
        or: [{ lead: { isMe: { eq: true } } }, { members: { some: { isMe: { eq: true } } } }]
      }) { nodes { id name url } }
    }`,
  )
  viewer.me = person(data.viewer)
  return data.projects.nodes
}

/** The API key's owner in Linear, known after the first sync. */
export const viewer: { me: Person | null } = { me: null }

export interface LinearDocument {
  id: string
  title: string
  content: string
  url: string
  updatedAt: string
  creator: Person | null
}

/** Returns the documents in a Linear project whose title starts with the given text. */
export async function projectDocuments(projectId: string, titleStart: string): Promise<LinearDocument[]> {
  const data = await gql<{ project: { documents: { nodes: Array<Omit<LinearDocument, 'creator'> & { creator: LinearUser | null }> } } }>(
    `query ($id: String!, $title: String!) { project(id: $id) { documents(first: 100, filter: { title: { startsWith: $title } }) {
      nodes { id title content url updatedAt creator { id displayName avatarUrl } }
    } } }`,
    { id: projectId, title: titleStart },
  )
  return data.project.documents.nodes.map((doc) => ({ ...doc, creator: person(doc.creator) }))
}

/** Creates a document in a Linear project, or replaces the title and content of an existing one, and returns its URL. */
export async function saveDocument(doc: { id: string | null; projectId: string; title: string; content: string }): Promise<string> {
  if (doc.id) {
    const data = await gql<{ documentUpdate: { document: { url: string } } }>(
      `mutation ($id: String!, $input: DocumentUpdateInput!) { documentUpdate(id: $id, input: $input) { document { url } } }`,
      { id: doc.id, input: { title: doc.title, content: doc.content } },
    )
    return data.documentUpdate.document.url
  }
  const data = await gql<{ documentCreate: { document: { url: string } } }>(
    `mutation ($input: DocumentCreateInput!) { documentCreate(input: $input) { document { url } } }`,
    { input: { title: doc.title, content: doc.content, projectId: doc.projectId } },
  )
  return data.documentCreate.document.url
}

interface ClaimedIssue {
  assignee: LinearUser | null
  state: { name: string; type: string }
  team: { states: { nodes: Array<{ id: string; name: string; type: string; position: number }> } }
}

/** Assigns an issue to the key's owner and moves it to the team's first started state before work starts on it, unless someone else has it; reads the issue fresh so two people cannot both take it. */
export async function claimIssue(issueId: string, takeOver: boolean): Promise<{ assignee: Person | null; state: { name: string; type: string }; taken: boolean }> {
  if (!viewer.me) await myActiveProjects()
  const me = viewer.me!
  const { issue } = await gql<{ issue: ClaimedIssue }>(
    `query ($id: String!) { issue(id: $id) {
      assignee { id displayName avatarUrl }
      state { name type }
      team { states(filter: { type: { eq: "started" } }) { nodes { id name type position } } }
    } }`,
    { id: issueId },
  )
  const current = person(issue.assignee)
  if (current && current.id !== me.id && !takeOver) return { assignee: current, state: issue.state, taken: true }
  const started = ['triage', 'backlog', 'unstarted'].includes(issue.state.type) ? issue.team.states.nodes.sort((a, b) => a.position - b.position)[0] : undefined
  const input = { ...(current?.id !== me.id && { assigneeId: me.id }), ...(started && { stateId: started.id }) }
  if (Object.keys(input).length) {
    await gql(`mutation ($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`, { id: issueId, input })
  }
  return { assignee: me, state: started ?? issue.state, taken: false }
}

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
              assignee { id displayName avatarUrl }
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

function depths(identifiers: string[], edges: Array<{ blocker: string; blocked: string }>) {
  const depth = new Map(identifiers.map((id) => [id, 0]))
  for (let pass = 0; pass < identifiers.length; pass++) {
    let changed = false
    for (const { blocker, blocked } of edges) {
      const next = depth.get(blocker)! + 1
      if (next > depth.get(blocked)! && next <= identifiers.length) {
        depth.set(blocked, next)
        changed = true
      }
    }
    if (!changed) break
  }
  return depth
}

const isClosed = (t: Pick<Ticket, 'stateType'>) => t.stateType === 'completed' || t.stateType === 'canceled'

/** Lays one group of tickets out in dependency columns with unlinked tickets in a grid below, and returns its size. */
function layoutGroup(
  tickets: Array<Pick<Ticket, 'identifier' | 'stateType'>>,
  allEdges: Array<{ blocker: string; blocked: string }>,
  depth: Map<string, number>,
  top: number,
  place_: (identifier: string, x: number, y: number) => void,
) {
  const inGroup = new Set(tickets.map((t) => t.identifier))
  const everLinked = new Set(allEdges.flatMap((e) => [e.blocker, e.blocked]))
  const edges = allEdges.filter((e) => inGroup.has(e.blocker) && inGroup.has(e.blocked))
  const graph = tickets.filter((t) => everLinked.has(t.identifier))
  const loose = tickets.filter((t) => !everLinked.has(t.identifier)).sort((a, b) => Number(isClosed(a)) - Number(isClosed(b)))

  const columns: string[][] = []
  for (const ticket of graph) (columns[depth.get(ticket.identifier)!] ??= []).push(ticket.identifier)
  for (let i = 0; i < columns.length; i++) columns[i] ??= []
  const row = new Map<string, number>()
  const tallest = Math.max(0, ...columns.map((c) => c.length))
  const place = () =>
    columns.forEach((column) => column.forEach((id, i) => row.set(id, i + (tallest - column.length) / 2)))
  const average = (ids: string[], fallback: number) =>
    ids.length ? ids.reduce((sum, id) => sum + row.get(id)!, 0) / ids.length : fallback
  place()
  for (let sweep = 0; sweep < 4; sweep++) {
    const forward = sweep % 2 === 0
    const neighbours = (id: string) =>
      edges.filter((e) => (forward ? e.blocked : e.blocker) === id).map((e) => (forward ? e.blocker : e.blocked))
    for (const column of forward ? columns : [...columns].reverse()) {
      const score = new Map(column.map((id) => [id, average(neighbours(id), row.get(id)!)]))
      column.sort((a, b) => score.get(a)! - score.get(b)!)
    }
    place()
  }

  let right = 0
  let bottom = top
  const move = (ticket: { identifier: string }, x: number, y: number) => {
    place_(ticket.identifier, x, y)
    right = Math.max(right, x + CARD.w)
    bottom = Math.max(bottom, y + CARD.h)
  }
  for (const ticket of graph) {
    move(ticket, PAD.left + depth.get(ticket.identifier)! * COLUMN, top + row.get(ticket.identifier)! * ROW)
  }
  const perRow = 4
  const looseTop = tallest ? top + (tallest - 1) * ROW + CARD.h + LOOSE_GAP : top
  loose.forEach((ticket, i) => move(ticket, PAD.left + (i % perRow) * (CARD.w + 40), looseTop + Math.floor(i / perRow) * ROW))
  return { right, bottom }
}

/** Lays a project out as one swim lane per milestone, each arranged by what blocks what. */
export function layoutProject(projectId: number): void {
  const tickets = store.projectTickets(projectId)
  if (!tickets.length) return
  const edges = store.edges().filter((e) => e.projectId === projectId)
  const milestones = store.projectLanes(projectId).filter((lane) => lane.milestoneId !== NO_MILESTONE)
  const known = new Set(milestones.map((m) => m.milestoneId))
  const laneOf = (t: Ticket) => (t.milestoneId && known.has(t.milestoneId) ? t.milestoneId : NO_MILESTONE)

  const linked = [...new Set(edges.flatMap((e) => [e.blocker, e.blocked]))]
  const depth = depths(linked, edges)
  let right = 0
  let bottom = 0
  const idOf = new Map(tickets.map((t) => [t.identifier, t.id]))
  const moveTicket = (identifier: string, x: number, y: number) => store.moveTicket(idOf.get(identifier)!, x, y)
  if (!milestones.length) {
    ;({ right, bottom } = layoutGroup(tickets, edges, depth, PAD.top, moveTicket))
    store.replaceLanes(projectId, [])
  } else {
    const lanes: Array<Omit<Lane, 'projectId'>> = [...milestones]
    if (tickets.some((t) => laneOf(t) === NO_MILESTONE)) {
      lanes.push({ milestoneId: NO_MILESTONE, name: 'No milestone', targetDate: null, sortOrder: Number.MAX_SAFE_INTEGER, y: 0, h: 0 })
    }
    let y = 56
    for (const lane of lanes) {
      const group = layoutGroup(tickets.filter((t) => laneOf(t) === lane.milestoneId), edges, depth, y + LANE.head, moveTicket)
      lane.y = y
      lane.h = Math.max(group.bottom, y + LANE.head + 24) + LANE.bottom - y
      right = Math.max(right, group.right)
      y += lane.h + LANE.gap
    }
    bottom = y - LANE.gap - PAD.bottom + LANE.inset
    store.replaceLanes(projectId, lanes)
  }
  store.updateProject(projectId, { w: right + PAD.right, h: bottom + PAD.bottom })
  separateAreas()
}

/** Lays a draft plan out the way a real project is, and returns card positions, lanes and the overall size. */
export function layoutDraft(milestones: Array<{ name: string; tickets: Array<{ key: string; blockedBy: string[] }> }>) {
  const edges = milestones.flatMap((m) => m.tickets.flatMap((t) => t.blockedBy.map((blocker) => ({ blocker, blocked: t.key }))))
  const depth = depths([...new Set(edges.flatMap((e) => [e.blocker, e.blocked]))], edges)
  const at = new Map<string, { x: number; y: number }>()
  const lanes: Array<{ name: string; y: number; h: number; count: number }> = []
  let right = 0
  let y = 56
  for (const milestone of milestones) {
    const cards = milestone.tickets.map((t) => ({ identifier: t.key, stateType: 'backlog' }))
    const group = layoutGroup(cards, edges, depth, y + LANE.head, (key, x, top) => at.set(key, { x, y: top }))
    const h = Math.max(group.bottom, y + LANE.head + 24) + LANE.bottom - y
    lanes.push({ name: milestone.name, y, h, count: milestone.tickets.length })
    right = Math.max(right, group.right)
    y += h + LANE.gap
  }
  return { at, lanes, w: Math.max(right + PAD.right, 640), h: y - LANE.gap + LANE.inset }
}

/** Moves project areas down until none of them overlap; sizes overrides an area's stored size. */
export function separateAreas(sizes = new Map<number, { w: number; h: number }>()): void {
  const placed: Array<{ x: number; y: number; w: number; h: number }> = []
  for (const stored of store.projects().sort((a, b) => a.y - b.y)) {
    const area = { ...stored, ...sizes.get(stored.id) }
    let y = area.y
    for (const other of placed) {
      const overlapsX = area.x < other.x + other.w && other.x < area.x + area.w
      if (overlapsX && y < other.y + other.h + AREA_GAP && other.y < y + area.h) y = other.y + other.h + AREA_GAP
    }
    if (y !== area.y) store.updateProject(area.id, { y })
    placed.push({ ...area, y })
  }
}

/** Pulls a project's issues, milestones, pull requests and blocked-by relations from Linear into the board. */
export async function syncProject(projectId: number): Promise<void> {
  const project = store.project(projectId)
  if (!project?.linearProjectId) return
  const { issues, milestones } = await fetchProject(project.linearProjectId)
  const existing = new Map(store.projectTickets(projectId).map((t) => [t.linearId, t]))
  const oldLanes = new Map(store.projectLanes(projectId).map((lane) => [lane.milestoneId, lane]))
  let bottom = Math.max(PAD.top, ...[...existing.values()].map((t) => t.y + ROW))
  let needsLayout = existing.size === 0

  for (const issue of issues) {
    const known = existing.get(issue.id)
    const milestoneId = issue.projectMilestone?.id ?? null
    if (!known || known.milestoneId !== milestoneId) needsLayout = true
    const position = known ? { x: known.x, y: known.y } : { x: PAD.left, y: bottom }
    if (!known) bottom += ROW
    store.upsertTicket({
      projectId,
      linearId: issue.id,
      identifier: issue.identifier,
      title: issue.title,
      url: issue.url,
      branchName: issue.branchName,
      stateName: issue.state.name,
      stateType: issue.state.type,
      assignee: issue.assignee?.displayName ?? null,
      assigneeId: issue.assignee?.id ?? null,
      assigneeAvatar: issue.assignee?.avatarUrl ?? null,
      milestoneId,
      prs: pullRequests(issue),
      ...position,
    })
  }
  store.removeTicketsNotIn(projectId, issues.map((i) => i.id))
  store.replaceEdges(projectId, blockEdges(issues))

  const lanes = milestones.map((m) => ({
    milestoneId: m.id,
    name: m.name,
    targetDate: m.targetDate,
    sortOrder: m.sortOrder,
    y: oldLanes.get(m.id)?.y ?? 0,
    h: oldLanes.get(m.id)?.h ?? 0,
  }))
  const loose = oldLanes.get(NO_MILESTONE)
  if (milestones.some((m) => !oldLanes.has(m.id)) || [...oldLanes.keys()].some((id) => id && !milestones.some((m) => m.id === id))) {
    needsLayout = true
  }
  store.replaceLanes(projectId, loose ? [...lanes, loose] : lanes)
  if (needsLayout) layoutProject(projectId)
  store.updateProject(projectId, { syncedAt: Date.now() })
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
export async function fetchIssueDetail(linearId: string): Promise<IssueDetail> {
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
