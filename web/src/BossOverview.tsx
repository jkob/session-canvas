import type { Lane, WallEntry } from '../../shared'
import type { TicketView } from './status'
import { OpenInLinear } from './LinearTab'
import { isDone, ProgressBar, progressCounts } from './Progress'

interface Props {
  linearUrl: string | null
  views: TicketView[]
  wall: WallEntry[]
  lanes: Lane[]
  onOpenTicket: (ticketId: number) => void
}

const readyToMerge = (view: TicketView) => view.ticket.prs.some((pr) => pr.merge?.state === 'ready')

function Progress({ label, note, views }: { label: string; note?: string; views: TicketView[] }) {
  const { done } = progressCounts(views)
  return (
    <div className="progress">
      <div className="progress-head">
        <strong>{label}</strong>
        {note && <span className="hint">{note}</span>}
        <span className="progress-count">
          {done}/{views.length}
        </span>
      </div>
      <ProgressBar views={views} />
    </div>
  )
}

function TicketList({ title, views, note, onOpenTicket }: { title: string; views: TicketView[]; note: (v: TicketView) => string; onOpenTicket: (id: number) => void }) {
  if (!views.length) return null
  return (
    <section>
      <h3>
        {title} <span>{views.length}</span>
      </h3>
      {views.map((view) => (
        <button key={view.ticket.id} className="overview-row" onClick={() => onOpenTicket(view.ticket.id)}>
          <span className="identifier">{view.ticket.identifier}</span>
          <span className="overview-title">{view.ticket.title}</span>
          <span className="hint">{note(view)}</span>
        </button>
      ))}
    </section>
  )
}

/** The project at a glance: progress per milestone and everything currently waiting on the user. */
export function BossOverview({ views, wall, lanes, linearUrl, onOpenTicket }: Props) {
  const questions = wall.filter((e) => e.status === 'open' || e.status === 'proposed')
  const needsYou = views.filter((v) => v.tone === 'needs-you' && v.sessions.some((s) => s.status === 'blocked' || s.status === 'done'))
  const ready = views.filter((v) => !isDone(v) && readyToMerge(v))
  const startable = views.filter((v) => v.tone === 'ready' && !v.ticket.prs.length)
  const due = (lane: Lane) =>
    lane.targetDate ? `Target ${new Date(lane.targetDate).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : undefined

  return (
    <div className="linear-tab overview">
      {linearUrl && <OpenInLinear href={linearUrl} />}
      <section>
        <Progress label="Whole project" views={views} />
        {lanes.map((lane) => (
          <Progress key={lane.milestoneId} label={lane.name} note={due(lane)} views={views.filter((v) => (v.ticket.milestoneId ?? '') === lane.milestoneId)} />
        ))}
      </section>

      {questions.length > 0 && (
        <section>
          <h3>
            Waiting on the wall <span>{questions.length}</span>
          </h3>
          {questions.map((entry) => (
            <div key={entry.id} className="overview-row is-static">
              <span className="overview-title">{entry.question ?? entry.answer}</span>
              <span className="hint">{entry.status === 'open' ? 'open question' : 'suggestion'}</span>
            </div>
          ))}
        </section>
      )}
      <TicketList title="Sessions waiting for you" views={needsYou} note={(v) => v.label} onOpenTicket={onOpenTicket} />
      <TicketList title="Ready to merge" views={ready} note={(v) => v.ticket.stateName} onOpenTicket={onOpenTicket} />
      <TicketList title="Unblocked, not started" views={startable} note={(v) => v.ticket.stateName} onOpenTicket={onOpenTicket} />
      {!questions.length && !needsYou.length && !ready.length && !startable.length && <p className="hint">Nothing is waiting on you in this project.</p>}
    </div>
  )
}
