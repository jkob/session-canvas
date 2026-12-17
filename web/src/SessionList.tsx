import { useState } from 'react'
import type { Project, Session } from '../../shared'
import { api } from './api'
import { SESSION_KEY } from './keys'
import { sessionTone, type ChildStatus, type TicketView } from './status'

const RANK: Record<Session['status'], number> = { blocked: 0, done: 1, idle: 2, unknown: 3, working: 4 }
const needsAttention = (session: Session) => session.status === 'blocked' || session.status === 'done'
const byUrgency = (a: Session, b: Session) => RANK[a.status] - RANK[b.status] || (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
const urgency = ({ session, child }: { session: Session; child: ChildStatus | null }) =>
  child?.tone === 'needs-you' ? 0 : child && session.status !== 'blocked' ? RANK.working : RANK[session.status]

function ago(timestamp: number | null): string {
  if (!timestamp) return ''
  const minutes = Math.max(0, Math.round((Date.now() - timestamp) / 60000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`
  return `${Math.round(minutes / 60 / 24)}d ago`
}

const STATUS_TEXT: Record<Session['status'], string> = {
  blocked: 'Asking you',
  done: 'Finished, unread',
  idle: 'Idle',
  unknown: 'Starting',
  working: 'Working',
}

interface Props {
  views: TicketView[]
  projects: Project[]
  bossSessions: Session[]
  selectedBossId: number | null
  onOpenBoss: (projectId: number) => void
  otherSessions: Session[]
  selectedPaneId: string | null
  onOpen: (ticketId: number | null, paneId: string) => void
  onLocate: (ticketId: number) => void
  onError: (err: Error) => void
}

function Row({
  session,
  title,
  subtitle,
  child,
  hotkey,
  selected,
  onOpen,
  onLocate,
  onError,
}: {
  session: Session
  title: string
  subtitle: string
  child?: ChildStatus | null
  hotkey?: string
  selected: boolean
  onOpen: () => void
  onLocate?: () => void
  onError: (err: Error) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [closing, setClosing] = useState(false)
  const tone = sessionTone(session)
  // The session's own question comes first, and its own work outranks a test that is only running.
  const shown = session.status === 'blocked' || (session.status === 'working' && child?.tone === 'working') ? null : child
  const attention = shown ? shown.tone === 'needs-you' : needsAttention(session)

  const close = () => {
    setClosing(true)
    api('DELETE', `/sessions/${encodeURIComponent(session.paneId)}`)
      .catch(onError)
      .finally(() => {
        setClosing(false)
        setConfirming(false)
      })
  }

  if (confirming) {
    return (
      <div className="session-row is-confirming">
        <p>
          Close the session for <strong>{title}</strong>? This stops Claude and closes its herdr pane. The worktree and branch stay.
        </p>
        <div className="confirm-actions">
          <button className="danger" disabled={closing} onClick={close}>
            {closing ? 'Closing…' : 'Close session'}
          </button>
          <button disabled={closing} onClick={() => setConfirming(false)}>
            Keep
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className={`session-row is-${session.status}${attention ? ' needs-attention' : ''}${selected ? ' is-selected' : ''}`}>
      <button className="session-open" onClick={onOpen} onDoubleClick={onLocate} title={onLocate ? 'Double-click to show the ticket on the canvas' : undefined}>
        <span className={`dot tone-${shown?.tone ?? tone.tone}`} />
        <span className="session-text">
          <span>{title}</span>
          <small>
            <b>{shown?.text ?? STATUS_TEXT[session.status]}</b>
            {[ago(session.updatedAt), subtitle].filter(Boolean).map((part) => ` · ${part}`)}
          </small>
        </span>
        {hotkey && (
          <kbd className="row-hotkey" title={`${hotkey} opens this session`}>
            {hotkey}
          </kbd>
        )}
      </button>
      <button className="session-close ghost" onClick={() => setConfirming(true)} aria-label={`Close session ${title}`} title="Close this session">
        ✕
      </button>
    </div>
  )
}

export function SessionList({ views, projects, bossSessions, selectedBossId, onOpenBoss, otherSessions, selectedPaneId, onOpen, onLocate, onError }: Props) {
  // A test session is part of its ticket's session: only that session is listed, and it shows what the test needs from you.
  const ticketSessions = views
    .flatMap((view) => {
      const own = view.sessions.filter((s) => s.verifierTicketId === null)
      const tester = view.sessions.find((s) => s.verifierTicketId !== null)
      const child = own.length ? view.child : null
      return (own.length ? own : view.sessions).map((session) => ({ view, session, child, tester }))
    })
    .sort((a, b) => urgency(a) - urgency(b) || byUrgency(a.session, b.session))
  const others = [...otherSessions].sort(byUrgency)
  const othersWaiting = others.filter(needsAttention).length
  const [othersOpen, setOthersOpen] = useState(false)
  const [starting, setStarting] = useState(false)
  const startOther = () => {
    setStarting(true)
    api<{ paneId: string }>('POST', '/sessions')
      .then(({ paneId }) => {
        setOthersOpen(true)
        onOpen(null, paneId)
      })
      .catch(onError)
      .finally(() => setStarting(false))
  }
  return (
    <section className="other session-panel">
      <h3>Project bosses</h3>
      <p className="hint">One per project, for questions and direction.</p>
      {projects.map((project) => {
        const session = bossSessions.find((s) => s.bossProjectId === project.id)
        return session ? (
          <Row
            key={project.id}
            session={session}
            title={project.name}
            subtitle=""
            selected={selectedBossId === project.id}
            onOpen={() => onOpenBoss(project.id)}
            onError={onError}
          />
        ) : (
          <div key={project.id} className={`session-row is-off${selectedBossId === project.id ? ' is-selected' : ''}`}>
            <button className="session-open" onClick={() => onOpenBoss(project.id)}>
              <span className="dot" />
              <span className="session-text">
                <span>{project.name}</span>
                <small>Not running</small>
              </span>
            </button>
          </div>
        )
      })}

      <h3 className="list-gap">Ticket sessions</h3>
      <p className="hint">Sessions on a ticket's branch, the ones needing you first.</p>
      <div className="ticket-sessions">
      {ticketSessions.map(({ view, session, child, tester }, index) => (
        <Row
          key={`${view.ticket.id}:${session.paneId}`}
          session={session}
          title={`${session.verifierTicketId !== null ? 'Testing ' : ''}${view.ticket.identifier} ${view.ticket.title}`}
          subtitle=""
          child={child}
          hotkey={index < 9 ? `${SESSION_KEY}${index + 1}` : undefined}
          selected={selectedPaneId === session.paneId || (tester !== undefined && selectedPaneId === tester.paneId)}
          onOpen={() => onOpen(view.ticket.id, session.status !== 'blocked' && child?.paneId ? child.paneId : session.paneId)}
          onLocate={() => onLocate(view.ticket.id)}
          onError={onError}
        />
      ))}
      </div>
      {!ticketSessions.length && <p className="hint">None yet. Start one from a ticket.</p>}

      {otherSessions.length > 0 && (
        <details className="other-sessions" open={othersOpen} onToggle={(e) => setOthersOpen(e.currentTarget.open)}>
          <summary>
            Other sessions ({others.length}){othersWaiting > 0 && <b> · {othersWaiting} need you</b>}
          </summary>
          {others.map((session) => (
            <Row
              key={session.paneId}
              session={session}
              title={session.title || 'Untitled session'}
              subtitle={session.cwd.split(/[\\/]/).slice(-2).join('/')}
              selected={selectedPaneId === session.paneId}
              onOpen={() => onOpen(null, session.paneId)}
              onError={onError}
            />
          ))}
        </details>
      )}
      <button className="ghost new-session" disabled={starting} onClick={startOther} title="Start Claude in a new herdr pane, not tied to any ticket or project">
        {starting ? 'Starting…' : '+ New session'}
      </button>
    </section>
  )
}
