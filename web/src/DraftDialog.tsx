import type { DraftTicket } from '../../shared'
import { useEscape } from './useEscape'

/** Shows one draft ticket in full: what it is for, how it will be checked and what it waits on. */
export function DraftDialog({ ticket, onClose }: { ticket: DraftTicket; onClose: () => void }) {
  useEscape(onClose)
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog draft-dialog">
        <span className="hint">
          Draft {ticket.key} · {ticket.milestone}
        </span>
        <h2>{ticket.title}</h2>
        {ticket.summary && <p>{ticket.summary}</p>}
        <strong>Acceptance criteria</strong>
        {ticket.criteria.length ? (
          <ul>
            {ticket.criteria.map((criterion, index) => (
              <li key={index}>{criterion}</li>
            ))}
          </ul>
        ) : (
          <p className="hint">None written. The tester will have nothing to check this ticket against.</p>
        )}
        {ticket.blockedBy.length > 0 && <p className="hint">Blocked by {ticket.blockedBy.join(', ')}</p>}
        <div className="dialog-actions">
          <span className="hint">To change it, tell the project boss; it will post the plan again.</span>
          <span className="spacer" />
          <button onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  )
}
