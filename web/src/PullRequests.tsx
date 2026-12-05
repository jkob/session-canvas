import { useState } from 'react'
import type { PullRequest, Ticket } from '../../shared'
import { GitHubIcon, GitLabIcon, isMergeRequest, MergeBadge } from './icons'

const ORDER = ['blocked', 'pending', 'ready', 'merged', 'closed']
const isOpen = (pr: PullRequest) => !['merged', 'closed'].includes(pr.merge?.state ?? pr.status)
const rank = (pr: PullRequest) => ORDER.indexOf(pr.merge?.state ?? (isOpen(pr) ? 'pending' : pr.status))

function Row({ pr, identifier }: { pr: PullRequest; identifier: string }) {
  const title = pr.title.replace(new RegExp(`^${identifier}[:\\s-]+`, 'i'), '')
  const hint = [pr.merge?.reason, pr.title].filter(Boolean).join(' · ')
  return (
    <a className={`pr${isOpen(pr) ? '' : ' is-settled'}`} href={pr.url} target="_blank" rel="noreferrer" title={hint}>
      {pr.merge ? <MergeBadge state={pr.merge.state} title={pr.merge.reason} url={pr.url} /> : isMergeRequest(pr.url) ? <GitLabIcon /> : <GitHubIcon />}
      
      <span className="pr-title">{title.charAt(0).toUpperCase() + title.slice(1)}</span>
      <span className="pr-ref">
        {pr.repo ? `${pr.repo} ` : ''}{isMergeRequest(pr.url) ? '!' : '#'}{pr.number ?? '?'}
      </span>
    </a>
  )
}

/** Lists a ticket's pull requests, open ones first, with merged and closed ones folded away when there are many. */
export function PullRequests({ ticket }: { ticket: Ticket }) {
  const [showAll, setShowAll] = useState(false)
  const prs = [...ticket.prs].sort((a, b) => rank(a) - rank(b))
  if (!prs.length) return null
  const settled = prs.filter((pr) => !isOpen(pr))
  const fold = prs.length > 3 && settled.length > 1 && !showAll
  const visible = fold ? prs.filter(isOpen) : prs
  return (
    <div className="prs">
      {visible.map((pr) => (
        <Row key={pr.url} pr={pr} identifier={ticket.identifier} />
      ))}
      {prs.length > 3 && settled.length > 1 && (
        <button className="prs-more ghost" onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Hide merged and closed' : `${settled.length} merged or closed`}
        </button>
      )}
    </div>
  )
}
