import { useEffect, useMemo, useRef, useState } from 'react'
import type { Project } from '../../shared'
import { stateKind } from './nodes'
import type { TicketView } from './status'

const LIMIT = 10

/** Scores how well one search word matches some text; 0 means no match. */
function wordScore(word: string, text: string): number {
  const at = text.indexOf(word)
  if (at === 0) return 90
  if (at > 0) return /[^a-z0-9]/.test(text[at - 1]) ? 80 : 55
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

interface Props {
  views: TicketView[]
  projects: Project[]
  onPick: (ticketId: number) => void
}

export function Search({ views, projects, onPick }: Props) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) {
      return [...views]
        .sort((a, b) => b.sessions.length - a.sessions.length || Number(a.tone === 'done') - Number(b.tone === 'done'))
        .slice(0, LIMIT)
    }
    return views
      .map((view) => ({ view, rank: score(view, q) }))
      .filter((hit) => hit.rank > 0)
      .sort((a, b) => b.rank - a.rank || a.view.ticket.identifier.localeCompare(b.view.ticket.identifier, undefined, { numeric: true }))
      .slice(0, LIMIT)
      .map((hit) => hit.view)
  }, [query, views])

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
  const pick = (view: TicketView | undefined) => {
    if (!view) return
    onPick(view.ticket.id)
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
      pick(results[active])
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
          placeholder="Search tickets"
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-expanded={open}
          aria-controls="ticket-search-results"
          aria-activedescendant={open && results[active] ? `search-hit-${results[active].ticket.id}` : undefined}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
        <kbd>⌘K</kbd>
        {open && (
          <ul className="search-results" id="ticket-search-results" role="listbox" ref={list}>
            {results.map((view, index) => (
              <li
                key={view.ticket.id}
                id={`search-hit-${view.ticket.id}`}
                role="option"
                aria-selected={index === active}
                className={index === active ? 'is-active' : ''}
                onMouseEnter={() => setActive(index)}
                onMouseDown={(e) => {
                  e.preventDefault()
                  pick(view)
                }}
              >
                <span className={`dot tone-${view.tone}`} />
                <span className="identifier">{view.ticket.identifier}</span>
                <span className="search-title">
                  <span>{view.ticket.title}</span>
                  <small>{projectName(view.ticket.projectId)}</small>
                </span>
                <span className={`chip st-${stateKind(view.ticket.stateType, view.ticket.stateName)}`}>{view.ticket.stateName}</span>
              </li>
            ))}
            {!results.length && <li className="search-empty">No tickets match “{query.trim()}”.</li>}
            <li className="search-hint" aria-hidden="true">
              ↑↓ to move · Enter to open · Esc to close
            </li>
          </ul>
        )}
      </div>
    </div>
  )
}
