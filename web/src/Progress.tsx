import type { TicketView } from './status'

export const isDone = (view: TicketView) => view.ticket.stateType === 'completed' || view.ticket.stateType === 'canceled'

/** Counts the tickets that are done and the ones in progress. */
export function progressCounts(views: TicketView[]) {
  const done = views.filter(isDone).length
  const started = views.filter((v) => !isDone(v) && v.ticket.stateType === 'started').length
  return { done, started, total: views.length }
}

/** A bar of done tickets, then the ones in progress, out of all of them. */
export function ProgressBar({ views, className = '' }: { views: TicketView[]; className?: string }) {
  const { done, started, total } = progressCounts(views)
  const width = (n: number) => `${(n / (total || 1)) * 100}%`
  return (
    <div className={`progress-bar ${className}`.trim()} role="img" aria-label={`${done} of ${total} done, ${started} in progress`}>
      <i className="is-done" style={{ width: width(done) }} />
      <i className="is-started" style={{ width: width(started) }} />
    </div>
  )
}
