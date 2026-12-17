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
  useEffect(() => {
    api<Settings>('GET', '/settings')
      .then((settings) => {
        setStewardBot(settings.stewardBot)
        setSessionModel(settings.sessionModel)
        setLoaded(true)
      })
      .catch((err: Error) => setError(err.message))
  }, [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = () => {
    setBusy(true)
    setError(null)
    api('PATCH', '/settings', { stewardBot, sessionModel })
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
          <strong>Review bot for /steward</strong>
          <input value={stewardBot} onChange={(e) => setStewardBot(e.target.value)} placeholder="None" spellCheck={false} disabled={!loaded} />
          <span className="hint">
            /steward reads a bot's review comments only when its line names the bot. The canvas adds this one, as in <code>+coderabbitai</code>, to every /steward it sends: from the
            "Watch with /steward" button and when you type /steward in a session's input. Leave it empty if no bot reviews your pull requests. The review status the canvas shows on
            tickets, and cruise's wait for an approval, still follow CodeRabbit.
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
