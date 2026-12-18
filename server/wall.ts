import path from 'node:path'
import type { Project, Session, Ticket, WallEntry } from '../shared.ts'
import { mentionsIdentifier, sessionMatchesTicket } from '../shared.ts'
import { store } from './db.ts'
import { day, WALL_STYLE } from './sharedwall.ts'
import { shellPath } from './platform.ts'
import { mergeReadiness } from './github.ts'

const CLI = shellPath(path.join(import.meta.dirname, '..', 'bin', 'wall.mjs'))

/** Finds the ticket a working folder belongs to, from its folder name or its session's git branch. */
export function ticketForFolder(cwd: string, sessions: Session[]): Ticket | null {
  const texts = [path.basename(cwd), ...sessions.filter((s) => s.cwd === cwd).map((s) => s.gitBranch ?? '')]
  return (
    store.tickets().find((ticket) => texts.some((text) => text === ticket.branchName || mentionsIdentifier(text, ticket.identifier))) ?? null
  )
}

/** Returns the wall entries that are shared with sessions: every live decision and reminder, plus open questions. */
export function sharedEntries(projectId: number) {
  const mine = store.wall().filter((entry) => entry.projectId === projectId)
  return {
    settled: mine.filter((entry) => entry.status === 'active'),
    open: mine.filter((entry) => entry.status === 'open'),
  }
}

/** Writes a wall entry as the line a session reads. */
export function line(entry: WallEntry): string {
  const who = entry.authorName ? `, ${entry.authorName} on ${day(entry.updatedAt)}` : ''
  const why = entry.why || who ? ` (${[entry.why && `Why: ${entry.why}`, who.slice(2)].filter(Boolean).join('; ')})` : ''
  if (entry.status === 'open' || (entry.kind === 'decision' && !entry.answer)) return `- ${entry.question}`
  return entry.kind === 'decision' ? `- ${entry.question} → ${entry.answer}${why}` : `- ${entry.answer}${why}`
}

function section(title: string, entries: WallEntry[]): string {
  return entries.length ? `${title}\n${entries.map(line).join('\n')}\n` : ''
}

function body(settled: WallEntry[], open: WallEntry[]): string {
  return [
    section('Decisions (settled, do not re-open them):', settled.filter((e) => e.kind === 'decision')),
    section('Reminders:', settled.filter((e) => e.kind === 'reminder')),
    section('Open questions (not decided yet; do not assume an answer, and say so if your work depends on one):', open),
  ].join('')
}

// The wall is shared by everyone on the project, so two people can decide the same point differently.
const CONFLICTS = `Everyone on the project shares this wall, and each entry says who wrote it and when. If two entries conflict, or one conflicts with what you are asked to do, do not pick one: stop and ask the user, laying out each side with who decided it, when and why, and what each would mean for the work in front of you.
`

const HOW_TO = `If you hit a project-level question the wall does not answer, post it instead of guessing silently: node ${CLI} ask "<question>". Then continue on your best assumption and say which one you made.
To suggest a decision or reminder for the other sessions: node ${CLI} propose "<text>" --why "<reason>". The user confirms suggestions before they are shared.
${WALL_STYLE}`

/** Builds the text a hook hands to a session: the whole wall at session start, only what changed after that. */
export function wallContext(project: Project, sessionId: string | null, event: string): string {
  const { settled, open } = sharedEntries(project.id)
  const now = Date.now()
  const deliveredAt = sessionId ? store.wallDeliveredAt(sessionId) : null
  if (event === 'UserPromptSubmit' && deliveredAt !== null) {
    const changed = (entries: WallEntry[]) => entries.filter((entry) => entry.arrivedAt > deliveredAt)
    const withdrawn = store.wall().filter((e) => e.projectId === project.id && e.status === 'removed' && e.arrivedAt > deliveredAt)
    const text = body(changed(settled), changed(open)) + section('Withdrawn (no longer applies; stop following it):', withdrawn)
    if (!text) return ''
    store.setWallDelivered(sessionId!, now)
    return `[The wall] Updated since you last saw it, for project "${project.name}". These replace anything earlier on the same point.\n${text}`
  }
  if (sessionId) store.setWallDelivered(sessionId, now)
  if (!settled.length && !open.length) {
    return `[The wall] Project "${project.name}" has a shared wall of decisions and reminders for every session on it. It is empty so far.\n${HOW_TO}`
  }
  return `[The wall] Decisions and reminders shared by every session on project "${project.name}". Follow them.\n${body(settled, open)}${CONFLICTS}${HOW_TO}`
}

/** Describes a project's live state in plain text for its project boss session. */
export function projectOverview(project: Project, sessions: Session[]): string {
  const tickets = store.projectTickets(project.id)
  const edges = store.edges().filter((e) => e.projectId === project.id)
  const lanes = store.projectLanes(project.id)
  const closed = (t: Ticket) => t.stateType === 'completed' || t.stateType === 'canceled'
  const byId = new Map(tickets.map((t) => [t.identifier, t]))
  const describe = (ticket: Ticket) => {
    const blockers = edges
      .filter((e) => e.blocked === ticket.identifier && byId.has(e.blocker) && !closed(byId.get(e.blocker)!))
      .map((e) => e.blocker)
    const prs = ticket.prs.map((pr) => `${pr.repo ?? 'PR'} #${pr.number} ${mergeReadiness(pr.url)?.reason ?? pr.status}`)
    const running = sessions.filter((s) => s.bossProjectId === null && sessionMatchesTicket(s, ticket)).map((s) => `session ${s.status}`)
    const facts = [ticket.stateName, ticket.assignee && `assignee ${ticket.assignee}`, blockers.length && `blocked by ${blockers.join(', ')}`, ...prs, ...running]
    return `- ${ticket.identifier} ${ticket.title} [${facts.filter(Boolean).join('; ')}]`
  }
  const groups = lanes.length
    ? lanes.map((lane) => ({
        title: `${lane.name}${lane.targetDate ? ` (target ${lane.targetDate})` : ''}`,
        tickets: tickets.filter((t) => (t.milestoneId ?? '') === lane.milestoneId),
      }))
    : [{ title: 'Tickets', tickets }]
  const { settled, open } = sharedEntries(project.id)
  const done = tickets.filter(closed).length
  return [
    `Project "${project.name}" (${project.linearUrl ?? 'no Linear link'}): ${done} of ${tickets.length} tickets done.`,
    ...groups.filter((g) => g.tickets.length).map((g) => `\n${g.title}\n${g.tickets.map(describe).join('\n')}`),
    `\nThe wall\n${body(settled, open) || 'Empty.\n'}${CONFLICTS}`,
  ].join('\n')
}

/** Returns the standing instructions for a project's boss session. */
export function bossPrompt(project: Project): string {
  return `You are the project boss for the Linear project "${project.name}" (${project.linearUrl ?? 'no link'}). You are this project's knowledge base and the place where its direction is discussed with the user. You do not implement tickets; separate ticket sessions do that.

For the live state of the project (tickets by milestone, blockers, pull requests, running sessions and the wall) run: node ${CLI} overview. Run it before answering anything about status or progress.
Read ticket details and the project description with the Linear tools. Read the code in this repository to answer how something works or what a change would affect.

The wall holds this project's decisions and reminders and is shared with every ticket session. When the user settles a direction with you, suggest it for the wall so the ticket sessions follow it: node ${CLI} propose "<text>" --why "<reason>". The user confirms suggestions on the canvas. ${WALL_STYLE}
When a change of direction affects existing tickets, name the tickets and what would change in each. Edit Linear tickets only after the user agrees.

Do not edit code, commit or push from this session.`
}
