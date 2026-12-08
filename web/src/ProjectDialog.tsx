import { useState } from 'react'
import type { Project } from '../../shared'
import { api } from './api'
import { useEscape } from './useEscape'

export function ProjectDialog({ project, defaultRepo, onClose }: { project: Project; defaultRepo: string; onClose: () => void }) {
  useEscape(onClose)
  const [repoPath, setRepoPath] = useState(project.repoPath ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await api('PATCH', `/projects/${project.id}`, { repoPath })
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="dialog"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <h2>{project.name}</h2>
        <label>
          Repo folder
          <input value={repoPath} placeholder={defaultRepo} onChange={(e) => setRepoPath(e.target.value)} autoFocus />
          <span className="hint">
            Where new sessions for this project's tickets get their worktrees. {defaultRepo ? `Leave empty to use the default, ${defaultRepo}.` : 'Required: DEFAULT_REPO is not set in .env.'}
          </span>
        </label>
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  )
}
