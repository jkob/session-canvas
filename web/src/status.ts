import type { Edge, Person, Run, Session, Ticket, Watch } from '../../shared'
import { hasSteward, HUMAN_WAITS, prIsOpen, prSession, RABBIT_TEXT, sessionMatchesTicket, ticketClosed, ticketOwner, watchRuns } from '../../shared'

export type Tone = 'needs-you' | 'working' | 'blocked-dep' | 'ready' | 'done'

export interface TicketView {
  ticket: Ticket
  sessions: Session[]
  tone: Tone
  label: string
  openBlockers: string[]
  run: Run | null
  child: ChildStatus | null
  /** True when someone else has the ticket and none of the user's sessions work on it. */
  theirs: boolean
  /** Open pull requests a /steward watch runs on, in a session that is still open. */
  watchedPrs: string[]
  /** Terminals of the ticket's sessions that run a /steward watch; a session runs one at a time. */
  watchingTerminals: string[]
}

export interface ChildStatus {
  text: string
  tone: 'needs-you' | 'working'
  paneId: string | null
}

/** Returns what a ticket's test session or its pull requests' /steward watch is doing or needs from the user, so it can show on the ticket's own session; the pane is where to answer it. */
export function childStatus(view: Pick<TicketView, 'ticket' | 'sessions' | 'run' | 'watchedPrs' | 'watchingTerminals'>): ChildStatus | null {
  if (closed(view.ticket)) return null
  const tester = view.sessions.find((s) => s.verifierTicketId !== null)
  if (tester?.status === 'blocked') return { text: 'Test is asking you', tone: 'needs-you', paneId: tester.paneId }
  if (view.run?.stage === 'needs-you') return { text: 'Testing needs you', tone: 'needs-you', paneId: null }
  if (tester?.status === 'working') return { text: 'Testing', tone: 'working', paneId: null }
  const own = view.sessions.filter((s) => s.verifierTicketId === null)
  const open = view.ticket.prs.filter(prIsOpen)
  const rabbit = open.map((pr) => pr.merge?.rabbit).find((r) => r && r.verdict !== 'approved')
  if (!open.length || own.some((s) => s.status === 'working' || s.status === 'blocked')) return null
  if (!own.length) return rabbit?.verdict === 'changes' ? { text: 'CodeRabbit asked for changes, and no session is open', tone: 'needs-you', paneId: null } : null
  if (open.every((pr) => pr.merge?.state === 'ready')) return null
  // /steward starts only when the user types it, so a pull request whose session watches nothing waits for them.
  for (const pr of open) {
    const session = prSession(own, pr.merge?.headBranch)
    if (pr.merge?.state === 'ready' || view.watchedPrs.includes(pr.url) || (session && view.watchingTerminals.includes(session.terminalId))) continue
    const text = !session ? "No session is open on the pull request's branch" : hasSteward(session.claudeVersion) ? 'Start /steward on the pull request' : 'Restart the session to use /steward'
    return { text, tone: 'needs-you', paneId: null }
  }
  // /steward does not ask CodeRabbit for a review it skipped or never gave, so those come back to the user.
  if (rabbit && ['skipped', 'stalled', 'shortcut', 'limit'].includes(rabbit.verdict)) return { text: RABBIT_TEXT[rabbit.verdict], tone: 'needs-you', paneId: null }
  // A draft, a human review or branch rules are the user's: /steward cannot clear them, so the session's own state shows.
  if (!rabbit && open.some((pr) => pr.merge && HUMAN_WAITS.includes(pr.merge.reason))) return null
  // A watch ends a turn on every check it makes, so a finished turn under a watch is not one for the user; questions come as prompts.
  const reason = rabbit ? RABBIT_TEXT[rabbit.verdict] : open.map((pr) => pr.merge?.reason).find(Boolean)
  return { text: reason ? `/steward is watching · ${reason}` : '/steward is watching the pull request', tone: 'working', paneId: null }
}

/** The open pull requests of a ticket that a /steward watch still runs on. */
export function watchedPrs(ticket: Ticket, own: Session[], watches: Watch[]): string[] {
  return ticket.prs.filter((pr) => prIsOpen(pr) && watches.some((w) => w.url === pr.url && own.some((s) => watchRuns(w, s)))).map((pr) => pr.url)
}

const closed = ticketClosed

export function sessionTone(session: Session): { tone: Tone; label: string } {
  if (session.status === 'working') return { tone: 'working', label: 'Working' }
  if (session.status === 'blocked') return { tone: 'needs-you', label: 'Asking you' }
  if (session.status === 'done') return { tone: 'needs-you', label: 'Finished, waiting for you' }
  return { tone: 'needs-you', label: 'Waiting for you' }
}

/** Works out what each ticket should show from its sessions, Linear state and blockers. */
export function viewTickets(tickets: Ticket[], edges: Edge[], sessions: Session[], runs: Run[] = [], me: Person | null = null, watches: Watch[] = []): TicketView[] {
  const byIdentifier = new Map(tickets.map((t) => [t.identifier, t]))
  return tickets.map((ticket) => {
    const mine = sessions.filter((session) => sessionMatchesTicket(session, ticket))
    const openBlockers = edges
      .filter((edge) => edge.projectId === ticket.projectId && edge.blocked === ticket.identifier)
      .map((edge) => byIdentifier.get(edge.blocker))
      .filter((blocker): blocker is Ticket => Boolean(blocker) && !closed(blocker!))
    // Naming who has a blocker tells the user whom to ask about it.
    const named = openBlockers.map((b) => (me && ticketOwner(b, me) === 'other' ? `${b.identifier} (${b.assignee})` : b.identifier))

    const run = runs.find((r) => r.ticketId === ticket.id) ?? null
    // A test session is part of the ticket's own session: it shows only while it tests or needs the user, never as finished.
    const own = mine.filter((s) => s.verifierTicketId === null)
    const watched = watchedPrs(ticket, own, watches)
    // A watch on a pull request that has merged or closed has ended, so it no longer covers the session.
    const watching = own.filter((s) => watches.some((w) => watched.includes(w.url) && watchRuns(w, s))).map((s) => s.terminalId)
    const child = childStatus({ ticket, sessions: mine, run, watchedPrs: watched, watchingTerminals: watching })
    const others = me !== null && ticketOwner(ticket, me) === 'other'
    const asking = own.find((s) => s.status === 'blocked')
    const working = own.find((s) => s.status === 'working')
    let tone: Tone
    let label: string
    if (asking) ({ tone, label } = sessionTone(asking))
    else if (child?.tone === 'needs-you') [tone, label] = [child.tone, child.text]
    else if (working) ({ tone, label } = sessionTone(working))
    else if (child) [tone, label] = [child.tone, child.text]
    else if (own.length) ({ tone, label } = sessionTone(own[0]))
    else if (closed(ticket)) [tone, label] = ['done', ticket.stateName]
    else if (openBlockers.length) {
      tone = 'blocked-dep'
      label = openBlockers.length >= 3 ? `Blocked by ${openBlockers.length} tickets` : `Blocked by ${named.join(', ')}`
    }
    else [tone, label] = ['ready', others ? `Assigned to ${ticket.assignee}` : 'No session']
    const theirs = others && !own.length
    return { ticket, sessions: mine, tone, label, openBlockers: openBlockers.map((b) => b.identifier), run, child, theirs, watchedPrs: watched, watchingTerminals: watching }
  })
}
