import { useState } from 'react'
import { openHeads, prIsOpen, testIsStale } from '../../shared'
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
const TAB_TEXT: Record<string, string> = {
  queued: 'Test queued',
  verifying: 'Testing now',
  verified: 'Passed',
  'needs-you': 'Test needs you',
  stale: 'Test is stale',
  implementing: 'Test failed',
}
const MARK = { pass: '✓', fail: '✕', skipped: '–' }

/** Where testing a ticket stands, or null when there is nothing to test or show. */
export function testStage(view: TicketView): { stage: string | null; label: string; hasPr: boolean; stale: boolean } | null {
  const { ticket, run } = view
  const hasPr = ticket.prs.some(prIsOpen)
  if (!hasPr && !run?.report) return null
  const stale = testIsStale(run, openHeads(ticket.prs))
  const stage = stale ? 'stale' : run && (run.stage !== 'implementing' || run.verdict) ? run.stage : null
  return { stage, label: stage ? TAB_TEXT[stage] : 'Not tested', hasPr, stale }
}

/** Shows the result of testing a ticket by using it, and lets the user start or settle a test. */
export function Verification({ view }: { view: TicketView }) {
  const { ticket, run } = view
  const [error, setError] = useState<string | null>(null)
  const state = testStage(view)
  if (!state) return null
  const { stage, hasPr, stale } = state
  const act = (path: string) => api('POST', `/tickets/${ticket.id}/${path}`).then(() => setError(null), (err) => setError(err.message))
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
