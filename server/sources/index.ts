import type { Project, SourceKind, Ticket } from '../../shared.ts'
import { store } from '../db.ts'
import { layoutProject, NO_MILESTONE, PAD, ROW } from '../layout.ts'
import { githubSource } from './github.ts'
import { gitlabSource } from './gitlab.ts'
import { linearSource } from './linear.ts'
import type { TicketSource } from './types.ts'

export const sources: Record<SourceKind, TicketSource> = { linear: linearSource, github: githubSource, gitlab: gitlabSource }

export const sourceOf = (project: Pick<Project, 'source'>): TicketSource => sources[project.source] ?? linearSource

/** The source's name for the person running the canvas, per project, known after the project's first sync. */
const me = new Map<number, string | null>()
export const meIn = (projectId: number) => me.get(projectId) ?? null

/** Fills a session prompt template; {identifier}, {title} and {url} work for every source. */
export function fillPrompt(template: string, ticket: Pick<Ticket, 'identifier' | 'title' | 'url'>): string {
  return template.replaceAll('{identifier}', ticket.identifier).replaceAll('{title}', ticket.title).replaceAll('{url}', ticket.url)
}

/** Returns the prompt a ticket session starts with: START_PROMPT or CRUISE_PROMPT for Linear, a built-in one for GitHub and GitLab. */
export function sessionPrompt(project: Project, ticket: Pick<Ticket, 'identifier' | 'title' | 'url'>, linearTemplate: string, cruise: boolean): string {
  if (project.source === 'linear') return fillPrompt(linearTemplate, ticket)
  const { name, readIssue } = sourceOf(project).words
  const number = ticket.identifier.split('-').pop()
  const request = project.source === 'gitlab' ? 'merge request' : 'pull request'
  const link = `When you open the ${request}, write "Closes #${number}" in its description so it is linked to the issue.`
  const start = `Work on ${name} issue #${number} (${ticket.identifier} on the canvas): ${ticket.title}. ${readIssue(ticket)}`
  return cruise
    ? `${start} Implement it, and open a ${request} against the default branch when it is done. ${link} You were started by cruise mode and nobody is watching: carry routine steps through without asking, and stop to ask only when a decision is really the user's to make.`
    : `${start} ${link}`
}

/** Pulls a project's issues, milestones, pull requests and blocked-by relations from its source into the board. */
export async function syncProject(projectId: number): Promise<void> {
  const project = store.project(projectId)
  if (!project) return
  if (project.source === 'linear' && !project.linearProjectId) return
  const source = sourceOf(project)
  const { issues, milestones, blocks } = await source.fetch(project)
  me.set(projectId, await source.me(project).catch(() => null))
  const existing = new Map(store.projectTickets(projectId).map((t) => [t.linearId, t]))
  const oldLanes = new Map(store.projectLanes(projectId).map((lane) => [lane.milestoneId, lane]))
  let bottom = Math.max(PAD.top, ...[...existing.values()].map((t) => t.y + ROW))
  let needsLayout = existing.size === 0

  for (const issue of issues) {
    const known = existing.get(issue.id)
    if (!known || known.milestoneId !== issue.milestoneId) needsLayout = true
    const position = known ? { x: known.x, y: known.y } : { x: PAD.left, y: bottom }
    if (!known) bottom += ROW
    const { id, ...fields } = issue
    store.upsertTicket({ projectId, linearId: id, ...fields, ...position })
  }
  store.removeTicketsNotIn(projectId, issues.map((i) => i.id))
  const inProject = new Set(issues.map((i) => i.identifier))
  store.replaceEdges(projectId, blocks.filter((e) => inProject.has(e.blocker) && inProject.has(e.blocked)))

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
