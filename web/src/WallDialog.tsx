import { useState } from 'react'
import type { Project, WallEntry } from '../../shared'
import { wallReplaces } from '../../shared'
import { api } from './api'
import { useEscape } from './useEscape'

interface Props {
  project: Project
  entry: WallEntry | { kind: WallEntry['kind'] }
  onClose: () => void
}

export function WallDialog({ project, entry, onClose }: Props) {
  useEscape(onClose)
  const existing = 'id' in entry ? entry : null
  const [kind, setKind] = useState(entry.kind)
  const [question, setQuestion] = useState(existing?.question ?? '')
  const [answer, setAnswer] = useState(existing?.answer ?? '')
  const [why, setWhy] = useState(existing?.why ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const isDecision = kind === 'decision'
  const suggestion = existing?.status === 'proposed'
  const merges = suggestion && existing ? wallReplaces(existing).length : 0
  const replacing = existing?.status === 'active' && Boolean(existing.answer) && answer.trim() !== existing.answer

  const run = async (request: Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await request
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }
  const save = () => {
    const fields = { question: isDecision ? question : '', answer, why }
    run(existing ? api('PATCH', `/wall/${existing.id}`, fields) : api('POST', '/wall', { projectId: project.id, kind, ...fields }))
  }

  const title = !existing
    ? isDecision ? 'New decision' : 'New reminder'
    : existing.status === 'open' ? 'Answer the question' : suggestion ? 'Suggested by a session' : isDecision ? 'Decision' : 'Reminder'

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="dialog"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <h2>{title}</h2>
        <p className="hint">On the wall of {project.name}. Shared with every session on this project.</p>

        {suggestion && !merges && (
          <label className="inline">
            <input type="checkbox" checked={isDecision} onChange={(e) => setKind(e.target.checked ? 'decision' : 'reminder')} />
            Record it as a decision with a question
          </label>
        )}

        {isDecision && (
          <label>
            Question
            <input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Should users be able to rewind all the way back?" required autoFocus={!existing} />
          </label>
        )}
        <label>
          {isDecision ? 'Answer' : 'Reminder'}
          <textarea
            value={answer}
            rows={isDecision ? 2 : 3}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder={isDecision ? 'No' : 'Dashboard admins are the target segment for this feature'}
            required={!isDecision}
            autoFocus={Boolean(existing) || !isDecision}
          />
          {isDecision && !existing && <span className="hint">Leave empty to post it as an open question.</span>}
          {replacing && <span className="hint">Saving replaces the current answer. The old one is kept under "replaced answers".</span>}
          {merges > 0 && <span className="hint">Adding this removes the {merges === 1 ? 'reminder' : `${merges} reminders`} it replaces, listed on its card on the wall.</span>}
        </label>
        <label>
          Why <span className="hint">optional, one line</span>
          <input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="History is deleted after 30 days" />
          <span className="hint">A reason stops sessions from arguing the point again.</span>
        </label>

        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          {existing &&
            (confirmDelete ? (
              <button type="button" className="danger" disabled={busy} onClick={() => run(api('DELETE', `/wall/${existing.id}`))}>
                Remove from the wall
              </button>
            ) : (
              <button type="button" className="ghost" onClick={() => setConfirmDelete(true)}>
                Remove…
              </button>
            ))}
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? 'Saving…' : suggestion ? 'Add to wall' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  )
}
