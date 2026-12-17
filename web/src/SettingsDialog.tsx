import { useState } from 'react'
import type { Settings } from '../../shared'
import { api } from './api'
import { useEscape } from './useEscape'

/** The canvas's settings: choices that differ between the people and teams who run it. */
export function SettingsDialog({ settings, onClose }: { settings: Settings; onClose: () => void }) {
  useEscape(onClose)
  const [stewardBot, setStewardBot] = useState(settings.stewardBot)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = () => {
    setBusy(true)
    setError(null)
    api('PATCH', '/settings', { stewardBot })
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
          <strong>Review bot for /steward</strong>
          <input value={stewardBot} onChange={(e) => setStewardBot(e.target.value)} placeholder="None" spellCheck={false} autoFocus />
          <span className="hint">
            /steward reads a bot's review comments only when its line names the bot. The canvas adds this one to every /steward it starts, from the "Watch with /steward" button or typed
            here, for example <code>+coderabbitai</code>. Leave it empty if no bot reviews your pull requests.
          </span>
        </label>
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </div>
  )
}
