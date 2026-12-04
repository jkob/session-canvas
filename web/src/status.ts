import type { Edge, Run, Session, Ticket } from '../../shared'
import { sessionMatchesTicket } from '../../shared'

export type Tone = 'needs-you' | 'working' | 'blocked-dep' | 'ready' | 'done'

export interface TicketView {
  ticket: Ticket
  sessions: Session[]
  tone: Tone
  label: string
  openBlockers: string[]
  run: Run | null
}

const closed = (ticket: Ticket) => ticket.stateType === 'completed' || ticket.stateType === 'canceled'

export function sessionTone(session: Session): { tone: Tone; label: string } {
  if (session.status === 'working') return { tone: 'working', label: 'Working' }
  if (session.status === 'blocked') return { tone: 'needs-you', label: 'Asking you' }
  if (session.status === 'done') return { tone: 'needs-you', label: 'Finished, waiting for you' }
  return { tone: 'needs-you', label: 'Waiting for you' }
}

/** Works out what each ticket should show from its sessions, Linear state and blockers. */
export function viewTickets(tickets: Ticket[], edges: Edge[], sessions: Session[], runs: Run[] = []): TicketView[] {
  const byIdentifier = new Map(tickets.map((t) => [t.identifier, t]))
  return tickets.map((ticket) => {
    const mine = sessions.filter((session) => sessionMatchesTicket(session, ticket))
    const openBlockers = edges
      .filter((edge) => edge.projectId === ticket.projectId && edge.blocked === ticket.identifier)
      .map((edge) => byIdentifier.get(edge.blocker))
      .filter((blocker): blocker is Ticket => Boolean(blocker) && !closed(blocker!))
      .map((blocker) => blocker.identifier)

    const asking = mine.find((s) => s.status === 'blocked')
    const working = mine.find((s) => s.status === 'working')
    let tone: Tone
    let label: string
    if (asking) ({ tone, label } = sessionTone(asking))
    else if (working) ({ tone, label } = sessionTone(working))
    else if (mine.length) ({ tone, label } = sessionTone(mine[0]))
    else if (closed(ticket)) [tone, label] = ['done', ticket.stateName]
    else if (openBlockers.length) {
      tone = 'blocked-dep'
      label = openBlockers.length >= 3 ? `Blocked by ${openBlockers.length} tickets` : `Blocked by ${openBlockers.join(', ')}`
    }
    else [tone, label] = ['ready', 'No session']
    return { ticket, sessions: mine, tone, label, openBlockers, run: runs.find((run) => run.ticketId === ticket.id) ?? null }
  })
}
