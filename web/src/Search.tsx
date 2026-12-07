import { useEffect, useMemo, useRef, useState } from 'react'
import type { Project, PullRequest, ReviewRequest, WallEntry } from '../../shared'
import { prIsOpen } from '../../shared'
import { GitHubIcon, MergeBadge } from './icons'
import { stateKind } from './nodes'
import type { TicketView } from './status'

const LIMIT = 12

type Hit =
  | { kind: 'ticket'; key: string; view: TicketView }
  | { kind: 'pr'; key: string; pr: PullRequest; view: TicketView | null }
  | { kind: 'wall'; key: string; entry: WallEntry }

/** Scores how well one search word matches some text; 0 means no match. Loose matching also accepts the word's letters spread out in order. */
function wordScore(word: string, text: string, loose = true): number {
  const at = text.indexOf(word)
  if (at === 0) return 90
  if (at > 0) return /[^a-z0-9]/.test(text[at - 1]) ? 80 : 55
  if (!loose) return 0
  let from = 0
  let gaps = 0
  for (const char of word) {
    const found = text.indexOf(char, from)
    if (found < 0) return 0
    gaps += found - from
    from = found + 1
  }
  return word.length < 3 ? 0 : Math.max(8, 40 - gaps * 2)
}

/** Ranks a ticket for a query: ticket number first, then title words, then loose letter matches. */
function score(view: TicketView, query: string): number {
  const { ticket } = view
  const identifier = ticket.identifier.toLowerCase()
  const number = identifier.replace(/^[a-z]+-/, '')
  const title = ticket.title.toLowerCase()
  const compact = query.replace(/\s+/g, '')
  let total = 0
  if (compact === identifier || compact === number) total += 1000
  else if (number.startsWith(compact) || identifier.startsWith(compact)) total += 700 - (number.length - compact.length)
  else if (/^\d+$/.test(compact) && number.includes(compact)) total += 400

  let words = 0
  for (const word of query.split(/\s+/).filter(Boolean)) {
    const best = Math.max(wordScore(word, title), wordScore(word, identifier))
    if (!best && !total) return 0
    words += best
  }
  total += words
  if (!total) return 0
  if (view.sessions.length) total += 6
  if (view.tone !== 'done') total += 3
  return total
}

/** Scores texts against every word of a query; each word must match one of them. */
function wordsScore(query: string, texts: string[], loose: boolean): number {
  let total = 0
  for (const word of query.split(/\s+/).filter(Boolean)) {
    const best = Math.max(0, ...texts.map((text) => wordScore(word, text, loose)))
    if (!best) return 0
    total += best
  }
  return total
}

/** Ranks a pull request: its number first, then its title, repository and ticket. */
function prScore(pr: PullRequest, view: TicketView | null, query: string): number {
  const compact = query.replace(/[#\s]/g, '')
  const number = String(pr.number ?? '')
  let total = 0
  if (number && compact === number) total += 900
  else if (number && /^\d+$/.test(compact) && number.startsWith(compact)) total += 500
  const words = wordsScore(query.replace(/(^|\s)#(?=\d)/g, '$1'), [pr.title, pr.repo ?? '', view?.ticket.identifier ?? ''].map((t) => t.toLowerCase()), true)
  if (!words && !total) return 0
  return total + words + (prIsOpen(pr) ? 3 : 0)
}

/** Ranks a wall entry by its text, its reason and who wrote it; letters spread through long text are not a match. */
function wallScore(entry: WallEntry, query: string): number {
  const texts = [entry.question, entry.answer, entry.why, entry.authorName].flatMap((t) => (t ? [t.toLowerCase()] : []))
  return wordsScore(query, texts, false)
}

/** Reads the repository and number out of a GitHub pull request link. */
function fromRequest(request: ReviewRequest): PullRequest {
  const parts = request.url.match(/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/)
  return { url: request.url, title: request.title, number: parts ? Number(parts[2]) : null, repo: parts?.[1] ?? null, status: 'open', draft: false }
}

const prLabel = (pr: PullRequest) => {
  const state = pr.merge?.state ?? pr.status
  if (state === 'merged') return ['Merged', 'st-completed']
  if (state === 'closed') return ['Closed', 'st-canceled']
  return pr.draft ? ['Draft', 'st-backlog'] : ['Open', 'st-started']
}

const wallLabel = (entry: WallEntry) => {
  if (entry.status === 'open') return ['Question', 'st-triage']
  if (entry.status === 'proposed') return ['Suggested', 'st-backlog']
  return entry.kind === 'decision' ? ['Decision', 'st-review'] : ['Reminder', 'st-unstarted']
}

interface Props {
  views: TicketView[]
  projects: Project[]
  wall: WallEntry[]
  reviewRequests: ReviewRequest[]
  onPick: (ticketId: number) => void
  onPickWall: (entry: WallEntry) => void
}

export function Search({ views, projects, wall, reviewRequests, onPick, onPickWall }: Props) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)

  const results = useMemo((): Hit[] => {
    const q = query.trim().toLowerCase()
    if (!q) {
      return [...views]
        .sort((a, b) => b.sessions.length - a.sessions.length || Number(a.tone === 'done') - Number(b.tone === 'done'))
        .slice(0, LIMIT)
        .map((view) => ({ kind: 'ticket', key: `t${view.ticket.id}`, view }))
    }
    const seen = new Set<string>()
    const prs = [
      ...views.flatMap((view) => view.ticket.prs.map((pr) => ({ pr, view }))),
      ...reviewRequests.map((request) => ({ pr: fromRequest(request), view: null })),
    ].filter(({ pr }) => !seen.has(pr.url) && Boolean(seen.add(pr.url)))
    const hits: Array<{ hit: Hit; rank: number; order: string }> = [
      ...views.map((view) => ({ hit: { kind: 'ticket', key: `t${view.ticket.id}`, view } as Hit, rank: score(view, q), order: `0${view.ticket.identifier}` })),
      ...prs.map(({ pr, view }) => ({ hit: { kind: 'pr', key: `p${pr.url}`, pr, view } as Hit, rank: prScore(pr, view, q), order: `1${pr.repo}#${pr.number}` })),
      ...wall
        .filter((entry) => ['active', 'open', 'proposed'].includes(entry.status))
        .map((entry) => ({ hit: { kind: 'wall', key: `w${entry.id}`, entry } as Hit, rank: wallScore(entry, q), order: `2${entry.id}` })),
    ]
    return hits
      .filter((hit) => hit.rank > 0)
      .sort((a, b) => b.rank - a.rank || a.order.localeCompare(b.order, undefined, { numeric: true }))
      .slice(0, LIMIT)
      .map((hit) => hit.hit)
  }, [query, views, wall, reviewRequests])

  useEffect(() => setActive(0), [query])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const close = () => {
    setOpen(false)
    input.current?.blur()
  }
  /** Opens a hit: a ticket, the ticket a pull request belongs to, or a wall entry where it sits. A pull request with no ticket, or one asked for on GitHub, opens there. */
  const pick = (hit: Hit | undefined, onGitHub = false) => {
    if (!hit) return
    if (hit.kind === 'ticket') onPick(hit.view.ticket.id)
    else if (hit.kind === 'wall') onPickWall(hit.entry)
    else if (hit.view && !onGitHub) onPick(hit.view.ticket.id)
    else window.open(hit.pr.url, '_blank', 'noreferrer')
    setQuery('')
    close()
  }
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((i) => (results.length ? (i + step + results.length) % results.length : 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      pick(results[active], event.metaKey || event.ctrlKey)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      close()
    }
  }
  const projectName = (id: number) => projects.find((p) => p.id === id)?.name ?? ''

  return (
    <div className={`search${open ? ' is-open' : ''}`}>
      {open && <div className="search-scrim" onMouseDown={close} />}
      <div className="search-box">
        <input
          ref={input}
          id="ticket-search"
          value={query}
          placeholder="Search tickets, pull requests and walls"
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-expanded={open}
          aria-controls="ticket-search-results"
          aria-activedescendant={open && results[active] ? `search-hit-${active}` : undefined}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
        <kbd>⌘K</kbd>
        {open && (
          <ul className="search-results" id="ticket-search-results" role="listbox" ref={list}>
            {results.map((hit, index) => (
              <li
                key={hit.key}
                id={`search-hit-${index}`}
                role="option"
                aria-selected={index === active}
                className={index === active ? 'is-active' : ''}
                onMouseEnter={() => setActive(index)}
                onMouseDown={(e) => {
                  e.preventDefault()
                  pick(hit, e.metaKey || e.ctrlKey)
                }}
              >
                <Row hit={hit} projectName={projectName} />
              </li>
            ))}
            {!results.length && <li className="search-empty">Nothing matches “{query.trim()}”.</li>}
            <li className="search-hint" aria-hidden="true">
              ↑↓ to move · Enter to open{results[active]?.kind === 'pr' ? ' · ⌘Enter opens on GitHub' : ''} · Esc to close
            </li>
          </ul>
        )}
      </div>
    </div>
  )
}

function Row({ hit, projectName }: { hit: Hit; projectName: (id: number) => string }) {
  if (hit.kind === 'ticket') {
    const { view } = hit
    return (
      <>
        <span className={`dot tone-${view.tone}`} />
        <span className="identifier">{view.ticket.identifier}</span>
        <span className="search-title">
          <span>{view.ticket.title}</span>
          <small>{projectName(view.ticket.projectId)}</small>
        </span>
        <span className={`chip st-${stateKind(view.ticket.stateType, view.ticket.stateName)}`}>{view.ticket.stateName}</span>
      </>
    )
  }
  if (hit.kind === 'pr') {
    const { pr, view } = hit
    const [label, tone] = view ? prLabel(pr) : ['Review', 'st-review']
    return (
      <>
        <span className="search-icon">{pr.merge ? <MergeBadge state={pr.merge.state} title={pr.merge.reason} /> : <GitHubIcon />}</span>
        <span className="identifier">#{pr.number ?? '?'}</span>
        <span className="search-title">
          <span>{pr.title}</span>
          <small>{[pr.repo, view ? `${view.ticket.identifier} · ${projectName(view.ticket.projectId)}` : 'Your review is requested'].filter(Boolean).join(' · ')}</small>
        </span>
        <span className={`chip ${tone}`}>{label}</span>
      </>
    )
  }
  const { entry } = hit
  const [label, tone] = wallLabel(entry)
  const main = entry.status === 'open' ? entry.question : entry.status === 'proposed' || entry.kind === 'reminder' ? entry.answer : (entry.question ?? entry.answer)
  const detail = entry.kind === 'decision' && entry.status === 'active' ? entry.answer : null
  return (
    <>
      <span className="dot is-wall" />
      <span className="identifier">Wall</span>
      <span className="search-title">
        <span>{main}</span>
        <small>{[detail, projectName(entry.projectId), entry.authorName && `by ${entry.authorName}`].filter(Boolean).join(' · ')}</small>
      </span>
      <span className={`chip ${tone}`}>{label}</span>
    </>
  )
}
