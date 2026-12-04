import { useState } from 'react'
import { openHeads, testIsStale } from '../../shared'
import { api } from './api'
import type { TicketView } from './status'

const STAGE_TEXT: Record<string, string> = {
  queued: 'Waiting to be tested',
  verifying: 'Being tested now',
  verified: 'Tested by using it: passed',
  'needs-you': 'Testing needs you',
  stale: 'New commits since it was tested: needs testing again',
  implementing: 'Sent back to the session to fix',
}
const MARK = { pass: '✓', fail: '✕', skipped: '–' }

/** Shows the result of testing a ticket by using it, and lets the user start or settle a test. */
export function Verification({ view }: { view: TicketView }) {
  const { ticket, run } = view
  const [error, setError] = useState<string | null>(null)
  const hasPr = ticket.prs.some((pr) => !['merged', 'closed'].includes(pr.merge?.state ?? pr.status))
  if (!hasPr && !run?.report) return null
  const act = (path: string) => api('POST', `/tickets/${ticket.id}/${path}`).then(() => setError(null), (err) => setError(err.message))
  const stale = testIsStale(run, openHeads(ticket.prs))
  const stage = stale ? 'stale' : run && (run.stage !== 'implementing' || run.verdict) ? run.stage : null
  const busy = stage === 'queued' || stage === 'verifying'

  return (
    <section className={`verification${stage ? ` is-${stage}` : ''}`}>
      <header>
        <strong>{stage ? STAGE_TEXT[stage] : 'Not tested yet'}</strong>
        <span className="spacer" />
        {!busy && hasPr && <button onClick={() => act('verify')}>{run?.report ? 'Test again' : 'Test it now'}</button>}
        {stage !== 'verified' && !busy && hasPr && <button onClick={() => act('verified')}>Mark as verified</button>}
      </header>
      {run?.note && !stale && <p className="hint">{run.note}</p>}
      {stale && <p className="hint">The result below is from commit {run?.testedSha?.slice(0, 7) ?? 'an earlier state'}. A test only counts for the pull request's latest commit.</p>}
      {run?.report && (
        <>
          {run.report.summary && run.report.summary !== run.note && <p>{run.report.summary}</p>}
          <ul>
            {run.report.criteria.map((criterion, index) => (
              <li key={index} className={`is-${criterion.result}`}>
                <b>{MARK[criterion.result]}</b>
                <span>
                  {criterion.text}
                  {criterion.note && <small>{criterion.note}</small>}
                  {criterion.screenshot && (
                    <a href={`/api/shots/${ticket.id}/${criterion.screenshot}`} target="_blank" rel="noreferrer">
                      <img src={`/api/shots/${ticket.id}/${criterion.screenshot}`} alt={`Screenshot for: ${criterion.text}`} loading="lazy" />
                    </a>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  )
}
