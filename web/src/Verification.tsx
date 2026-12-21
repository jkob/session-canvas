import { useState } from 'react'
import type { PullRequest, Run } from '../../shared'
import { openHeads, prIsOpen, testIsStale, testKey } from '../../shared'
import { api } from './api'
import type { TicketView } from './status'

const STAGE_TEXT: Record<string, string> = {
  queued: 'Waiting to be tested',
  verifying: 'Being tested now',
  verified: 'Tested by using it: passed',
  'needs-you': 'Testing needs you',
  stale: 'New commits since it was tested: needs testing again',
  implementing: 'Sent back to the session to fix',
  stopped: 'Test stopped',
}
const TAB_TEXT: Record<string, string> = {
  queued: 'Test queued',
  verifying: 'Testing now',
  verified: 'Passed',
  'needs-you': 'Test needs you',
  stale: 'Test is stale',
  implementing: 'Test failed',
  stopped: 'Test stopped',
}
const MARK = { pass: '✓', fail: '✕', skipped: '–' }
// The test that says most about the ticket comes first.
const URGENCY = ['needs-you', 'verifying', 'queued', 'implementing', 'stale', 'stopped', 'verified']

interface Test {
  /** The pull request the test is for, or null for the ticket's own test. */
  pr: PullRequest | null
  run: Run | null
  stage: string | null
  stale: boolean
}

/** A ticket's tests: its own, and one for each open pull request once there are several or one was tested on its own. */
export function ticketTests(view: Pick<TicketView, 'ticket' | 'runs'>): Test[] {
  const { ticket, runs } = view
  const open = ticket.prs.filter(prIsOpen)
  const of = (url: string) => runs.find((run) => run.url === url) ?? null
  const shown = (run: Run | null) => Boolean(run && (run.stage !== 'implementing' || run.verdict))
  const targets: Array<PullRequest | null> = [...(open.length < 2 || shown(of('')) ? [null] : []), ...open.filter((pr) => open.length > 1 || of(pr.url))]
  return targets.map((pr) => {
    const run = of(pr?.url ?? '')
    const stale = testIsStale(run, openHeads(pr ? [pr] : ticket.prs))
    return { pr, run, stale, stage: stale ? 'stale' : shown(run) ? run!.stage : null }
  })
}

/** The test that stands for the ticket where there is room for one: the one that most needs the user, or null when nothing was tested. */
export function leadingTest(view: Pick<TicketView, 'ticket' | 'runs'>): Test | null {
  const tested = ticketTests(view).filter((test) => test.stage)
  return tested.sort((a, b) => URGENCY.indexOf(a.stage!) - URGENCY.indexOf(b.stage!))[0] ?? null
}

/** Where testing a ticket stands, or null when there is nothing to test or show. */
export function testStage(view: Pick<TicketView, 'ticket' | 'runs'>): { stage: string | null; label: string } | null {
  if (!view.ticket.prs.some(prIsOpen) && !view.runs.some((run) => !run.url && run.report)) return null
  const stage = leadingTest(view)?.stage ?? null
  return { stage, label: stage ? TAB_TEXT[stage] : 'Not tested' }
}

function TestCard({ view, test, titled, onOpenSession }: { view: TicketView; test: Test; titled: boolean; onOpenSession: (paneId: string) => void }) {
  const { ticket } = view
  const { pr, run, stage, stale } = test
  const [error, setError] = useState<string | null>(null)
  const url = pr?.url ?? ''
  const act = (path: string) => api('POST', `/tickets/${ticket.id}/${path}`, { url }).then(() => setError(null), (err) => setError(err.message))
  const busy = stage === 'queued' || stage === 'verifying'
  const hasPr = pr ? true : ticket.prs.some(prIsOpen)
  // The test session stays open for a few minutes after it reports, so it can still be asked about its result.
  const tester = run?.verifierTerminalId ? view.sessions.find((s) => s.terminalId === run.verifierTerminalId) : undefined
  const shots = `/api/shots/${testKey(ticket.id, url)}`

  return (
    <section className={`verification${stage ? ` is-${stage}` : ''}`}>
      {titled && (
        <h4 title={pr?.title}>
          {pr ? `#${pr.number ?? '?'} ${pr.title}` : "The ticket, in its session's folder"}
        </h4>
      )}
      <header>
        <strong>{stage ? STAGE_TEXT[stage] : 'Not tested yet'}</strong>
        <span className="spacer" />
        {tester && (
          <button className="ghost" onClick={() => onOpenSession(tester.paneId)} title="Opens the session that runs the test, where you can read along, ask it something or interrupt it.">
            Open the test session
          </button>
        )}
        {busy && (
          <button onClick={() => act('stop-test')} title="Ends the test without a result and closes its session.">
            Stop
          </button>
        )}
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
                    <a href={`${shots}/${criterion.screenshot}`} target="_blank" rel="noreferrer">
                      <img src={`${shots}/${criterion.screenshot}`} alt={`Screenshot for: ${criterion.text}`} loading="lazy" />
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

/** Shows the results of testing a ticket by using it, one for each pull request when it has several, and lets the user start, stop or settle a test. */
export function Verification({ view, onOpenSession }: { view: TicketView; onOpenSession: (paneId: string) => void }) {
  if (!testStage(view)) return null
  const tests = ticketTests(view)
  return (
    <>
      {tests.length > 1 && <p className="hint verification-note">Each pull request is tested on its own, one test at a time.</p>}
      {tests.map((test) => (
        <TestCard key={test.pr?.url ?? ''} view={view} test={test} titled={tests.length > 1 || Boolean(test.pr)} onOpenSession={onOpenSession} />
      ))}
    </>
  )
}
