import { useState } from 'react'
import type { PullRequest } from '../../shared'
import { hasSteward, prIsOpen, prSession, STEWARD_MIN_VERSION } from '../../shared'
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

/** Starts or restarts a /steward watch on an open pull request in the ticket's session; /steward only starts from a line the user types, so this runs on their tap. */
function Steward({ view, pr, onError }: { view: TicketView; pr: PullRequest; onError: (message: string | null) => void }) {
  const [busy, setBusy] = useState(false)
  const session = prSession(view.sessions.filter((s) => s.verifierTicketId === null), pr.merge?.headBranch)
  if (!prIsOpen(pr) || !session) return null
  const watched = view.watchedPrs.includes(pr.url)
  const able = hasSteward(session.claudeVersion)
  const start = () => {
    setBusy(true)
    api('POST', `/tickets/${view.ticket.id}/steward`, { url: pr.url })
      .then(() => onError(null), (err) => onError(err.message))
      .finally(() => setBusy(false))
  }
  return (
    <button
      className={watched ? 'ghost steward' : 'steward'}
      disabled={busy || !able || session.status === 'working' || session.status === 'blocked'}
      onClick={start}
      title={
        !able
          ? `This session runs an older Claude Code. /steward needs ${STEWARD_MIN_VERSION} or later: restart the session to use it.`
          : watched
            ? '/steward is watching this pull request. Start it again if you stopped it by hand.'
            : 'Types /steward into the ticket\'s session: it watches the pull request and handles checks, conflicts and review comments, CodeRabbit\'s included, until it is merged.'
      }
    >
      {busy ? 'Starting…' : watched ? 'Watching · restart' : 'Watch with /steward'}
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
          <Steward view={view} pr={pr} onError={setError} />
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
