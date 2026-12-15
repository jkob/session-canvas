import { useEffect, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { IssueDetail, Ticket } from '../../shared'
import { api } from './api'
import { LinearIcon } from './icons'

export const OpenInLinear = ({ href }: { href: string }) => (
  <a className="button open-linear" href={href} target="_blank" rel="noreferrer">
    <LinearIcon />
    Open in Linear
  </a>
)

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

const Text = ({ children }: { children: string }) => (
  <Markdown remarkPlugins={[remarkGfm]} components={{ a: (props) => <a {...props} target="_blank" rel="noreferrer" /> }}>
    {children}
  </Markdown>
)

export function LinearTab({ ticket }: { ticket: Ticket }) {
  const [detail, setDetail] = useState<IssueDetail | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setDetail(null)
    setError(null)
    api<IssueDetail>('GET', `/tickets/${ticket.id}/linear`)
      .then((d) => live && setDetail(d))
      .catch((err) => live && setError(err.message))
    return () => {
      live = false
    }
  }, [ticket.id])

  if (error) return <div className="linear-tab"><p className="error">{error}</p></div>
  if (!detail) return <div className="linear-tab"><p className="hint">Loading from Linear…</p></div>

  const facts = [
    ['Status', ticket.stateName],
    ['Assignee', detail.assignee ?? 'Nobody'],
    ['Priority', detail.priority],
    ['Created', `${when(detail.createdAt)}${detail.creator ? ` by ${detail.creator}` : ''}`],
    ['Parent', detail.parent && `${detail.parent.identifier} ${detail.parent.title}`],
  ].filter((fact): fact is [string, string] => Boolean(fact[1]))

  return (
    <div className="linear-tab">
      <div className="linear-head">
        <dl className="facts">
          {facts.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
          {detail.labels.length > 0 && (
            <div>
              <dt>Labels</dt>
              <dd className="labels">
                {detail.labels.map((label) => (
                  <span key={label.name} className="chip" style={{ '--chip': label.color } as React.CSSProperties}>
                    {label.name}
                  </span>
                ))}
              </dd>
            </div>
          )}
        </dl>
        <OpenInLinear href={ticket.url} />
      </div>

      <section className="prose">
        {detail.description ? <Text>{detail.description}</Text> : <p className="hint">No description.</p>}
      </section>

      {detail.children.length > 0 && (
        <section>
          <h3>Sub-issues</h3>
          <ul className="children">
            {detail.children.map((child) => (
              <li key={child.identifier}>
                <span className="identifier">{child.identifier}</span> {child.title} <span className="hint">{child.stateName}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3>Activity</h3>
        <ol className="timeline">
          {detail.events.map((event) =>
            event.kind === 'comment' ? (
              <li key={event.id} className={`comment${event.isReply ? ' is-reply' : ''}`}>
                <header>
                  <strong>{event.actor}</strong> <span className="hint">{when(event.at)}</span>
                </header>
                <div className="prose">
                  <Text>{event.text}</Text>
                </div>
              </li>
            ) : (
              <li key={event.id} className="change">
                <strong>{event.actor}</strong> {event.text} <span className="hint">{when(event.at)}</span>
              </li>
            ),
          )}
        </ol>
      </section>
    </div>
  )
}
