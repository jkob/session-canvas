import { type Node, type NodeProps } from '@xyflow/react'
import { useState } from 'react'
import type { Project, WallEntry } from '../../shared'
import { WALL_SHARE_LIMIT } from '../../shared'
import { api } from './api'

export const WALL_WIDTH = 340

export type WallNode = Node<
  { project: Project; entries: WallEntry[]; onEdit: (entry: WallEntry | { kind: WallEntry['kind'] }) => void; onError: (err: Error) => void },
  'wall'
>

function Entry({ entry, onEdit }: { entry: WallEntry; onEdit: () => void }) {
  return (
    <button className={`wall-entry is-${entry.status}`} onClick={onEdit} title="Edit">
      {entry.kind === 'decision' ? (
        <>
          <strong>{entry.question}</strong>
          {entry.answer && <span className="wall-answer">{entry.answer}</span>}
        </>
      ) : (
        <strong>{entry.answer}</strong>
      )}
      {entry.why && <span className="wall-why">Why: {entry.why}</span>}
    </button>
  )
}

export function Wall({ data }: NodeProps<WallNode>) {
  const { entries, onEdit, onError } = data
  const [showOld, setShowOld] = useState(false)
  const open = entries.filter((e) => e.status === 'open')
  const proposed = entries.filter((e) => e.status === 'proposed')
  const active = entries.filter((e) => e.status === 'active')
  const decisions = active.filter((e) => e.kind === 'decision')
  const reminders = active.filter((e) => e.kind === 'reminder')
  const replaced = entries.filter((e) => e.status === 'superseded')
  const fromSession = (entry: WallEntry) => (entry.source === 'you' ? null : <span className="wall-source">from {entry.source}</span>)

  return (
    <div className="wall nodrag nopan" style={{ width: WALL_WIDTH }}>
      <header>
        <strong>The wall</strong>
        <span className="spacer" />
        <button className="ghost" onClick={() => onEdit({ kind: 'decision' })}>
          + Decision
        </button>
        <button className="ghost" onClick={() => onEdit({ kind: 'reminder' })}>
          + Reminder
        </button>
      </header>

      {!entries.length && (
        <p className="hint">
          Decisions and reminders for this project. Every session on its tickets gets them, and sessions can post questions here.
        </p>
      )}

      {open.length > 0 && (
        <section className="wall-open">
          <h4>Open questions</h4>
          {open.map((entry) => (
            <div key={entry.id} className="wall-card">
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
          {proposed.map((entry) => (
            <div key={entry.id} className="wall-card">
              <strong>{entry.answer}</strong>
              {entry.why && <span className="wall-why">Why: {entry.why}</span>}
              {fromSession(entry)}
              <div className="wall-actions">
                <button className="primary" onClick={() => api('PATCH', `/wall/${entry.id}`, {}).catch(onError)}>
                  Add to wall
                </button>
                <button onClick={() => onEdit(entry)}>Edit</button>
                <button onClick={() => api('DELETE', `/wall/${entry.id}`).catch(onError)}>Dismiss</button>
              </div>
            </div>
          ))}
        </section>
      )}

      {decisions.length > 0 && (
        <section>
          <h4>Decisions</h4>
          {decisions.map((entry) => (
            <Entry key={entry.id} entry={entry} onEdit={() => onEdit(entry)} />
          ))}
        </section>
      )}
      {reminders.length > 0 && (
        <section>
          <h4>Reminders</h4>
          {reminders.map((entry) => (
            <Entry key={entry.id} entry={entry} onEdit={() => onEdit(entry)} />
          ))}
        </section>
      )}

      {active.length > WALL_SHARE_LIMIT && (
        <p className="warn wall-note">
          Sessions only get the {WALL_SHARE_LIMIT} most recently changed entries. {active.length - WALL_SHARE_LIMIT} older ones are not shared.
        </p>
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
  )
}
