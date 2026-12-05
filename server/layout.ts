import type { Lane, Ticket } from '../shared.ts'
import { store } from './db.ts'

const COLUMN = 400
export const ROW = 132
const CARD = { w: 240, h: 96 }
export const PAD = { left: 32, top: 72, right: 32, bottom: 32 }
const LOOSE_GAP = 40
const LANE = { head: 52, bottom: 28, gap: 24, inset: 12 }
export const NO_MILESTONE = ''
const AREA_GAP = 80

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

