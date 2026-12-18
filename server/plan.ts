import path from 'node:path'
import type { Plan } from '../shared.ts'
import { config } from './config.ts'
import { shellPath } from './platform.ts'
import { store } from './db.ts'
import { WALL_STYLE } from './sharedwall.ts'
import { layoutDraft, separateAreas } from './linear.ts'

const CLI = shellPath(path.join(import.meta.dirname, '..', 'bin', 'wall.mjs'))

interface RawPlan {
  milestones: Array<{ name: string; tickets: Array<{ key: string; title: string; summary: string; criteria: string[]; blockedBy: string[] }> }>
}

/** Turns a posted draft plan into its stored form, rejecting anything that cannot be drawn. */
export function parsePlan(body: any): RawPlan {
  if (!Array.isArray(body?.milestones) || !body.milestones.length) throw new Error('The plan needs a "milestones" list')
  const words = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max)
  const milestones = body.milestones.slice(0, 20).map((m: any, index: number) => ({
    name: words(m?.name, 120) || `Milestone ${index + 1}`,
    tickets: (Array.isArray(m?.tickets) ? m.tickets : []).slice(0, 60).map((t: any) => ({
      key: words(t?.key, 12),
      title: words(t?.title, 200),
      summary: words(t?.summary, 2000),
      criteria: (Array.isArray(t?.criteria) ? t.criteria : []).slice(0, 20).map((c: unknown) => words(c, 400)).filter(Boolean),
      blockedBy: (Array.isArray(t?.blockedBy) ? t.blockedBy : []).map((k: unknown) => words(k, 12)),
    })),
  }))
  const tickets = milestones.flatMap((m: RawPlan['milestones'][number]) => m.tickets)
  const keys = new Set(tickets.map((t: { key: string }) => t.key))
  if (!tickets.length) throw new Error('The plan has no tickets')
  if (tickets.some((t: { key: string; title: string }) => !t.key || !t.title)) throw new Error('Every ticket needs a "key" and a "title"')
  if (keys.size !== tickets.length) throw new Error('Ticket keys must be unique')
  for (const ticket of tickets) ticket.blockedBy = ticket.blockedBy.filter((k: string) => keys.has(k) && k !== ticket.key)
  return { milestones }
}

/** Returns every stored draft plan with its cards placed for the canvas. */
export function plans(): Plan[] {
  return store.plans().map((row) => {
    const raw: RawPlan = JSON.parse(row.body)
    const { at, lanes, w, h } = layoutDraft(raw.milestones)
    const tickets = raw.milestones.flatMap((m) => m.tickets.map((t) => ({ ...t, milestone: m.name, ...at.get(t.key)! })))
    return { projectId: row.projectId, status: row.status, lanes, tickets, w, h, updatedAt: row.updatedAt }
  })
}

/** Returns the extra standing instructions for a boss session that scopes a project from its spec. */
export function scopingPrompt(): string {
  return `

You are also scoping this project. It has a spec in Linear and its tickets are not written yet. Work in this order and do not skip ahead.

1. Read the project in Linear: description, documents and anything it links. Then read the code the spec touches until you know how the work would really be done in this repository.
2. Ask the user about everything the spec leaves open: behaviour, edge cases, what is out of scope, and how to build it where the code allows more than one way. Ask a lot, in small batches, the most consequential first. Do not guess where a wrong guess would change a ticket.${config.scopingSkill ? ` Use the /${config.scopingSkill} skill as your guide for this conversation, but write nothing to Linear yet.` : ' Write nothing to Linear yet.'}
3. Each time the user settles something, put it on the wall straight away, so ticket sessions follow it later:
   node ${CLI} decide "<the question>" --answer "<what was decided>" --why "<the reason>"
   node ${CLI} remind "<something every ticket session must keep in mind>" --why "<the reason>"
   ${WALL_STYLE}
4. When the open questions are settled, write the plan as a JSON file and post it. It appears on the canvas as draft tickets the user can look through:
   {"milestones": [{"name": "…", "tickets": [{"key": "T1", "title": "…", "summary": "the problem and the outcome, two to four sentences", "criteria": ["…"], "blockedBy": ["T0"]}]}]}
   node ${CLI} plan <path to the JSON file>
   Milestones go in the order they should be built. Size every ticket for one session and one pull request (well under 30 files and 1000 changed lines) that leaves the product working. Write criteria a tester can check by using the feature, because a separate session will test each ticket that way. Use blockedBy only for real dependencies, since anything unblocked may be built in parallel.
   Then tell the user briefly how you split the work and why. When they ask for changes, change the file and post it again; the new plan replaces the old one.
5. Create nothing in Linear until you receive the message that the plan is approved. Then create the milestones on the project and every ticket${config.ticketSkill ? ` with the /${config.ticketSkill} skill` : ', each with a description that states the problem and the outcome'}: in this project, in its milestone, with its criteria in the description, unassigned, not started, and with the blocked-by relations exactly as in the plan. When all of it exists, run: node ${CLI} plan-created`
}

/** Makes room on the canvas for every project that is showing a draft plan. */
export function makeRoomForPlans(): void {
  const sizes = new Map<number, { w: number; h: number }>()
  for (const plan of plans()) {
    const project = store.project(plan.projectId)
    const top = store.projectTickets(plan.projectId).length ? project.h : 0
    sizes.set(plan.projectId, { w: Math.max(project.w, plan.w), h: top + plan.h })
  }
  separateAreas(sizes)
}
