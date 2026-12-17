import { useState } from 'react'
import type { PullRequest } from '../../shared'
import { prIsOpen, prSession, WATCH_MAX_ROUNDS } from '../../shared'
import { api } from './api'
import { GitHubIcon, MergeBadge } from './icons'
import type { TicketView } from './status'

const ORDER = ['blocked', 'pending', 'ready', 'merged', 'closed']
const rank = (pr: PullRequest) => ORDER.indexOf(pr.merge?.state ?? (prIsOpen(pr) ? 'pending' : pr.status))

function Row({ pr, identifier }: { pr: PullRequest; identifier: string }) {
  const title = pr.title.replace(new RegExp(`^${identifier}[:\\s-]+`, 'i'), '')
  const hint = [pr.merge?.reason, pr.title].filter(Boolean).join(' · ')
  return (
    <a className={`pr${prIsOpen(pr) ? '' : ' is-settled'}`} href={pr.url} target="_blank" rel="noreferrer" title={hint}>
      {pr.merge ? <MergeBadge state={pr.merge.state} title={pr.merge.reason} /> : <GitHubIcon />}
      <span className="pr-title">{title.charAt(0).toUpperCase() + title.slice(1)}</span>
      <span className="pr-ref">
        {pr.repo ? `${pr.repo} ` : ''}#{pr.number ?? '?'}
      </span>
    </a>
  )
}

/** Starts or stops the canvas's watch on an open pull request, in the ticket's session. */
function WatchToggle({ view, pr, onError }: { view: TicketView; pr: PullRequest; onError: (message: string | null) => void }) {
  const [busy, setBusy] = useState(false)
  const session = prSession(view.sessions.filter((s) => s.verifierTicketId === null), pr.merge?.headBranch)
  if (!prIsOpen(pr) || !session) return null
  const watch = view.watches.find((item) => item.url === pr.url)
  const on = watch?.kind === 'canvas'
  const toggle = () => {
    setBusy(true)
    api('POST', `/tickets/${view.ticket.id}/watch`, { url: pr.url, on: !on })
      .then(() => onError(null), (err) => onError(err.message))
      .finally(() => setBusy(false))
  }
  return (
    <button
      className={on ? 'ghost watch-toggle' : 'watch-toggle'}
      disabled={busy}
      onClick={toggle}
      title={
        on
          ? `The canvas is watching this pull request and has sent the session back to it ${watch.rounds} of at most ${WATCH_MAX_ROUNDS} times. Stop and start the watch to begin counting again.`
          : `The canvas watches the pull request. When a check fails, a review asks for changes, a comment arrives, the branch conflicts or a commit is left unpushed, it sends the session back to fix, reply and push, and it asks you only for decisions.${watch ? ' It takes over from the /steward that watches now.' : ''}`
      }
    >
      {on ? 'Watching · stop' : 'Watch'}
    </button>
  )
}

/** Lists a ticket's pull requests, open ones first, with merged and closed ones folded away when there are many. */
export function PullRequests({ view }: { view: TicketView }) {
  const { ticket } = view
  const [showAll, setShowAll] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const prs = [...ticket.prs].sort((a, b) => rank(a) - rank(b))
  if (!prs.length) return null
  const settled = prs.filter((pr) => !prIsOpen(pr))
  const fold = prs.length > 3 && settled.length > 1 && !showAll
  const visible = fold ? prs.filter(prIsOpen) : prs
  return (
    <div className="prs">
      {visible.map((pr) => (
        <div key={pr.url} className="pr-line">
          <Row pr={pr} identifier={ticket.identifier} />
          <WatchToggle view={view} pr={pr} onError={setError} />
        </div>
      ))}
      {error && <p className="error pr-error">{error}</p>}
      {prs.length > 3 && settled.length > 1 && (
        <button className="prs-more ghost" onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Hide merged and closed' : `${settled.length} merged or closed`}
        </button>
      )}
    </div>
  )
}
