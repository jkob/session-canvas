import { type Node, type NodeProps } from '@xyflow/react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { Person, Project, WallEntry } from '../../shared'
import { wallReplaces } from '../../shared'
import { api } from './api'

const COLUMN = 312
const GAP = 16
const PADDING = 14
/** Returns the width of a wall with this many columns. */
export const wallWidth = (columns: number) => columns * COLUMN + (columns - 1) * GAP + 2 * PADDING

export type WallNode = Node<
  {
    project: Project
    entries: WallEntry[]
    me: Person | null
    docUrl: string | null
    height: number
    onColumns: (columns: number) => void
    onEdit: (entry: WallEntry | { kind: WallEntry['kind'] }) => void
    onError: (err: Error) => void
  },
  'wall'
>

function Entry({ entry, me, onEdit }: { entry: WallEntry; me: Person | null; onEdit: () => void }) {
  return (
    <button className={`wall-entry is-${entry.status}`} data-wall-entry={entry.id} onClick={onEdit} title="Edit">
      {entry.kind === 'decision' ? (
        <>
          <strong>{entry.question}</strong>
          {entry.answer && <span className="wall-answer">{entry.answer}</span>}
        </>
      ) : (
        <strong>{entry.answer}</strong>
      )}
      {entry.why && <span className="wall-why">Why: {entry.why}</span>}
      {entry.authorId && me && entry.authorId !== me.id && <span className="wall-source">by {entry.authorName}</span>}
    </button>
  )
}

export function Wall({ data }: NodeProps<WallNode>) {
  const { entries, me, onEdit, onError } = data
  const [showOld, setShowOld] = useState(false)
  const [tidying, setTidying] = useState(false)
  const [columns, setColumns] = useState(1)
  const flow = useRef<HTMLDivElement>(null)

  // The wall keeps its project's height and grows sideways: count the columns its entries reach, and widen it to fit them.
  useLayoutEffect(() => {
    const box = flow.current
    if (!box) return
    const right = Math.max(0, ...[...box.querySelectorAll<HTMLElement>('*')].map((el) => el.offsetLeft + el.offsetWidth))
    const needed = Math.max(1, Math.round((right + GAP) / (COLUMN + GAP)))
    if (needed !== columns) setColumns(needed)
    data.onColumns(needed)
  })
  const open = entries.filter((e) => e.status === 'open')
  const proposed = entries.filter((e) => e.status === 'proposed')
  const active = entries.filter((e) => e.status === 'active')
  const decisions = active.filter((e) => e.kind === 'decision')
  const reminders = active.filter((e) => e.kind === 'reminder')
  const replaced = entries.filter((e) => e.status === 'superseded')
  const fromSession = (entry: WallEntry) => (entry.source === 'you' ? null : <span className="wall-source">from {entry.source}</span>)

  return (
    <div className="wall nodrag nopan" style={{ width: wallWidth(columns), height: data.height }}>
      <header>
        <strong>The wall</strong>
        {data.docUrl && (
          <a className="wall-doc" href={data.docUrl} target="_blank" rel="noreferrer" title="Everyone on this project shares this wall through this Linear document">
            Shared
          </a>
        )}
        <span className="spacer" />
        {reminders.length > 0 && (
          <button
            className="ghost"
            disabled={tidying}
            title="Asks the project boss to read the whole wall and suggest merged, shorter reminders and point out conflicts. Nothing on the wall changes until you confirm a suggestion; suggestions from an earlier tidy that you have not confirmed are dropped."
            onClick={() => {
              setTidying(true)
              api('POST', `/projects/${data.project.id}/tidy`).catch(onError).finally(() => setTidying(false))
            }}
          >
            Tidy
          </button>
        )}
        <button className="ghost" onClick={() => onEdit({ kind: 'decision' })}>
          + Decision
        </button>
        <button className="ghost" onClick={() => onEdit({ kind: 'reminder' })}>
          + Reminder
        </button>
      </header>
      <div className="wall-flow" ref={flow} style={{ width: wallWidth(columns) - 2 * PADDING, columnWidth: COLUMN, columnGap: GAP }}>

      {!entries.some((e) => e.status !== 'removed') && (
        <p className="hint">
          Decisions and reminders for this project. Every session on its tickets gets them, and sessions can post questions here.
        </p>
      )}

      {open.length > 0 && (
        <section className="wall-open">
          <h4>Open questions</h4>
          {open.map((entry) => (
            <div key={entry.id} className="wall-card" data-wall-entry={entry.id}>
              <strong>{entry.question}</strong>
              {fromSession(entry)}
              <div className="wall-actions">
                <button className="primary" onClick={() => onEdit(entry)}>
                  Answer
                </button>
                <button onClick={() => api('DELETE', `/wall/${entry.id}`).catch(onError)}>Dismiss</button>
              </div>
            </div>
          ))}
        </section>
      )}

      {proposed.length > 0 && (
        <section className="wall-open">
          <h4>Suggested by sessions</h4>
          {proposed.map((entry) => {
            const wanted = wallReplaces(entry)
            const replaces = wanted.flatMap((id) => active.find((other) => other.id === id) ?? [])
            const gone = wanted.length - replaces.length
            return (
            <div key={entry.id} className="wall-card" data-wall-entry={entry.id}>
              <strong>{entry.answer}</strong>
              {entry.why && <span className="wall-why">Why: {entry.why}</span>}
              {fromSession(entry)}
              {replaces.length > 0 && (
                <div className="wall-replaces">
                  <span>Replaces {replaces.length === 1 ? 'this reminder' : `these ${replaces.length} reminders`}:</span>
                  <ul>
                    {replaces.map((other) => (
                      <li key={other.id}>
                        {other.answer}
                        {other.authorId && me && other.authorId !== me.id && <em> (by {other.authorName})</em>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {gone > 0 && <span className="wall-replaces">{gone === 1 ? 'A reminder' : `${gone} reminders`} it would replace {gone === 1 ? 'is' : 'are'} no longer on the wall, so it cannot be confirmed. Dismiss it and tidy again.</span>}
              <div className="wall-actions">
                <button className="primary" onClick={() => api('PATCH', `/wall/${entry.id}`, {}).catch(onError)}>
                  {wanted.length ? 'Replace' : 'Add to wall'}
                </button>
                <button onClick={() => onEdit(entry)}>Edit</button>
                <button onClick={() => api('DELETE', `/wall/${entry.id}`).catch(onError)}>Dismiss</button>
              </div>
            </div>
            )
          })}
        </section>
      )}

      {decisions.length > 0 && (
        <section>
          <h4>Decisions</h4>
          {decisions.map((entry) => (
            <Entry key={entry.id} entry={entry} me={me} onEdit={() => onEdit(entry)} />
          ))}
        </section>
      )}
      {reminders.length > 0 && (
        <section>
          <h4>Reminders</h4>
          {reminders.map((entry) => (
            <Entry key={entry.id} entry={entry} me={me} onEdit={() => onEdit(entry)} />
          ))}
        </section>
      )}
      {replaced.length > 0 && (
        <section>
          <button className="ghost wall-old-toggle" onClick={() => setShowOld(!showOld)}>
            {showOld ? 'Hide replaced answers' : `${replaced.length} replaced ${replaced.length === 1 ? 'answer' : 'answers'}`}
          </button>
          {showOld &&
            replaced.map((entry) => (
              <div key={entry.id} className="wall-entry is-superseded">
                <strong>{entry.question}</strong>
                <span className="wall-answer">{entry.answer}</span>
              </div>
            ))}
        </section>
      )}
      </div>
    </div>
  )
}
