import { useEffect, useState } from 'react'
import { MODELS, type Settings } from '../../shared'
import { api } from './api'
import { useEscape } from './useEscape'

/** The canvas's settings: choices that differ between the people and teams who run it. */
export function SettingsDialog({ onClose }: { onClose: () => void }) {
  useEscape(onClose)
  // Loaded on open, and nothing can be saved before that, so a save never writes defaults over a choice.
  const [loaded, setLoaded] = useState(false)
  const [stewardBot, setStewardBot] = useState('')
  const [sessionModel, setSessionModel] = useState('')
  const [watchPrompt, setWatchPrompt] = useState('')
  useEffect(() => {
    api<Settings>('GET', '/settings')
      .then((settings) => {
        setStewardBot(settings.stewardBot)
        setSessionModel(settings.sessionModel)
        setWatchPrompt(settings.watchPrompt)
        setLoaded(true)
      })
      .catch((err: Error) => setError(err.message))
  }, [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = () => {
    setBusy(true)
    setError(null)
    api('PATCH', '/settings', { stewardBot, sessionModel, watchPrompt })
      .then(onClose)
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false))
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="dialog settings"
        role="dialog"
        aria-label="Settings"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <h2>Settings</h2>
        <label>
          <strong>Model for new sessions</strong>
          <select disabled={!loaded} value={sessionModel} onChange={(e) => setSessionModel(e.target.value)}>
            <option value="">Claude Code's default</option>
            {MODELS.map((model) => (
              <option key={model.alias} value={model.alias}>
                {model.label}
              </option>
            ))}
          </select>
          <span className="hint">
            The model every session the canvas starts runs on: ticket sessions, cruise and its test sessions, new project bosses and "+ New session". A boss that continues its earlier
            conversation keeps its own model. Switching the model inside a session
            changes Claude Code's default, so pick one here to keep new sessions, cruise's included, off whatever you last switched to.
          </span>
        </label>
        <label>
          <strong>What a watch tells the session</strong>
          <textarea rows={6} value={watchPrompt} onChange={(e) => setWatchPrompt(e.target.value)} disabled={!loaded} />
          <span className="hint">
            When a watched pull request needs work, the canvas types what it found into the session, followed by these instructions. This is where you say how far a session may go on
            its own: whether it replies on the pull request, and how it pushes. Clear the field to get the standard text back.
          </span>
        </label>
        <label>
          <strong>Review bot</strong>
          <input value={stewardBot} onChange={(e) => setStewardBot(e.target.value)} placeholder="None" spellCheck={false} disabled={!loaded} />
          <span className="hint">
            A watch tells the session to read this bot's review comments too, and the canvas adds it, as in <code>+coderabbitai</code>, to a /steward you type in a session's input.
            When it is CodeRabbit, a watch also asks it once for a review of a commit it skipped or has not reviewed in 30 minutes. Leave it empty if no bot reviews your pull requests.
            The review status the canvas shows on tickets, and cruise's wait for an approval, still follow CodeRabbit.
          </span>
        </label>
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !loaded}>
            Save
          </button>
        </div>
      </form>
    </div>
  )
}
