import type { Edge, Person, Run, Session, Ticket, Watch } from '../../shared'
import { HUMAN_WAITS, prIsOpen, prSession, RABBIT_TEXT, sessionMatchesTicket, ticketClosed, ticketOwner, watchRuns } from '../../shared'

export type Tone = 'needs-you' | 'working' | 'blocked-dep' | 'ready' | 'done'

export interface TicketView {
  ticket: Ticket
  sessions: Session[]
  tone: Tone
  label: string
  openBlockers: string[]
  /** The ticket's tests that still count: its own, and those of its open pull requests. */
  runs: Run[]
  child: ChildStatus | null
  /** True when someone else has the ticket and none of the user's sessions work on it. */
  theirs: boolean
  /** Open pull requests a watch runs on, in a session that is still open. */
  watchedPrs: string[]
  /** Terminals of the ticket's sessions that run a /steward, which covers every pull request of its session. */
  watchingTerminals: string[]
  /** The watches that run on the ticket's open pull requests. */
  watches: Watch[]
}

export interface ChildStatus {
  text: string
  tone: 'needs-you' | 'working'
  paneId: string | null
}

/** Returns what a ticket's test session or its pull requests' watch is doing or needs from the user, so it can show on the ticket's own session; the pane is where to answer it. */
export function childStatus(view: Pick<TicketView, 'ticket' | 'sessions' | 'runs' | 'watchedPrs' | 'watchingTerminals' | 'watches'>): ChildStatus | null {
  if (closed(view.ticket)) return null
  // An earlier test's session stays open for a while next to the one that runs now.
  const testers = view.sessions.filter((s) => s.verifierTicketId !== null)
  const asking = testers.find((s) => s.status === 'blocked')
  if (asking) return { text: 'Test is asking you', tone: 'needs-you', paneId: asking.paneId }
  if (view.runs.some((run) => run.stage === 'needs-you')) return { text: 'Testing needs you', tone: 'needs-you', paneId: null }
  if (testers.some((s) => s.status === 'working')) return { text: 'Testing', tone: 'working', paneId: null }
  const own = view.sessions.filter((s) => s.verifierTicketId === null)
  const open = view.ticket.prs.filter(prIsOpen)
  const rabbit = open.map((pr) => pr.merge?.rabbit).find((r) => r && r.verdict !== 'approved')
  if (!open.length || own.some((s) => s.status === 'working' || s.status === 'blocked')) return null
  if (!own.length) return rabbit?.verdict === 'changes' ? { text: 'CodeRabbit asked for changes, and no session is open', tone: 'needs-you', paneId: null } : null
  if (open.every((pr) => pr.merge?.state === 'ready')) return null
  // The session went back to the pull request and left work on it, or went back too often: that is the user's now.
  const stuck = view.watches.find((watch) => watch.stuck)
  if (stuck) return { text: stuck.stuck!, tone: 'needs-you', paneId: null }
  // A watch starts only when the user asks for one, so a pull request whose session watches nothing waits for them.
  for (const pr of open) {
    const session = prSession(own, pr.merge?.headBranch)
    if (pr.merge?.state === 'ready' || view.watchedPrs.includes(pr.url) || (session && view.watchingTerminals.includes(session.terminalId))) continue
    return { text: session ? 'Start a watch on the pull request' : "No session is open on the pull request's branch", tone: 'needs-you', paneId: null }
  }
  // The canvas's watch asks CodeRabbit once for a review it skipped or never gave; /steward never does, and a second miss is the user's.
  if (rabbit && ['skipped', 'stalled', 'shortcut', 'limit'].includes(rabbit.verdict)) return { text: RABBIT_TEXT[rabbit.verdict], tone: 'needs-you', paneId: null }
  // A draft, a human review or branch rules are the user's: a watch cannot clear them, so the session's own state shows.
  if (!rabbit && open.some((pr) => pr.merge && HUMAN_WAITS.includes(pr.merge.reason))) return null
  // A finished turn under a watch is not one for the user: the watch sends the session back when there is work, and questions come as prompts.
  const reason = rabbit ? RABBIT_TEXT[rabbit.verdict] : open.map((pr) => pr.merge?.reason).find(Boolean)
  const by = view.watches.some((watch) => watch.kind === 'canvas') ? 'Watching' : '/steward is watching'
  return { text: reason ? `${by} · ${reason}` : `${by} the pull request`, tone: 'working', paneId: null }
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
    // A test session belongs to the ticket it tests, whichever folder it runs in.
    const mine = sessions.filter((session) => (session.verifierTicketId !== null ? session.verifierTicketId === ticket.id : sessionMatchesTicket(session, ticket)))
    const openBlockers = edges
      .filter((edge) => edge.projectId === ticket.projectId && edge.blocked === ticket.identifier)
      .map((edge) => byIdentifier.get(edge.blocker))
      .filter((blocker): blocker is Ticket => Boolean(blocker) && !closed(blocker!))
    // Naming who has a blocker tells the user whom to ask about it.
    const named = openBlockers.map((b) => (me && ticketOwner(b, me) === 'other' ? `${b.identifier} (${b.assignee})` : b.identifier))

    const open = ticket.prs.filter(prIsOpen).map((pr) => pr.url)
    const tests = runs.filter((r) => r.ticketId === ticket.id && (!r.url || open.includes(r.url)))
    // A test session is part of the ticket's own session: it shows only while it tests or needs the user, never as finished.
    const own = mine.filter((s) => s.verifierTicketId === null)
    // A watch on a pull request that has merged or closed has ended, so it no longer covers the session.
    const running = watches.filter((w) => open.includes(w.url) && own.some((s) => watchRuns(w, s)))
    const watched = running.map((w) => w.url)
    const watching = own.filter((s) => running.some((w) => w.kind === 'steward' && watchRuns(w, s))).map((s) => s.terminalId)
    const child = childStatus({ ticket, sessions: mine, runs: tests, watchedPrs: watched, watchingTerminals: watching, watches: running })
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
    return { ticket, sessions: mine, tone, label, openBlockers: openBlockers.map((b) => b.identifier), runs: tests, child, theirs, watchedPrs: watched, watchingTerminals: watching, watches: running }
  })
}
