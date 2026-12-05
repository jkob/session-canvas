import { useState } from 'react'
import type { Project, SourceKind } from '../../shared'
import { SOURCE_NAMES } from '../../shared'
import { api } from './api'

type RepoSource = Exclude<SourceKind, 'linear'>

/** Edits a project's settings, or adds a GitHub or GitLab project when no project is given. */
export function ProjectDialog({ project, defaultRepo, gitlabConfigured, onClose }: { project: Project | null; defaultRepo: string; gitlabConfigured: boolean; onClose: () => void }) {
  const adding = !project
  const fromRepo = adding || project.source !== 'linear'
  const [source, setSource] = useState<RepoSource>(project?.source === 'gitlab' ? 'gitlab' : 'github')
  const [repo, setRepo] = useState('')
  const [name, setName] = useState(project?.name ?? '')
  const [label, setLabel] = useState(project?.sourceLabel ?? '')
  const [ticketKey, setTicketKey] = useState(project?.ticketKey ?? '')
  const [repoPath, setRepoPath] = useState(project?.repoPath ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)

  const run = async (request: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await request()
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  const save = () =>
    run(() =>
      adding
        ? api('POST', '/projects', { source, repo, name, label, ticketKey, repoPath })
        : api('PATCH', `/projects/${project.id}`, fromRepo ? { repoPath, name, label, ticketKey } : { repoPath }),
    )

  const placeholder = source === 'github' ? 'owner/repo or https://github.com/owner/repo' : 'group/project or https://gitlab.com/group/project'

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="dialog"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <h2>{adding ? 'Add a project from GitHub or GitLab' : project.name}</h2>
        {adding && (
          <>
            <div className="segmented">
              {(['github', 'gitlab'] as const).map((kind) => (
                <button type="button" key={kind} className={source === kind ? 'is-active' : ''} onClick={() => setSource(kind)}>
                  {SOURCE_NAMES[kind]}
                </button>
              ))}
            </div>
            <label>
              Repository
              <input value={repo} placeholder={placeholder} onChange={(e) => setRepo(e.target.value)} required autoFocus />
              <span className="hint">
                {source === 'github'
                  ? 'Its issues become the tickets and its milestones the lanes. The canvas reads them with the gh CLI, so run gh auth login first.'
                  : `Its issues become the tickets and its milestones the lanes. ${gitlabConfigured ? 'Read with GITLAB_TOKEN from .env.' : 'Public projects work as they are; for private ones set GITLAB_TOKEN in .env and restart the server.'}`}
              </span>
            </label>
          </>
        )}
        {!adding && fromRepo && project.sourceRef && (
          <p className="hint">
            Issues from{' '}
            <a href={project.sourceRef} target="_blank" rel="noreferrer">
              {project.sourceRef.replace(/^https?:\/\//, '')}
            </a>{' '}
            on {SOURCE_NAMES[project.source]}.
          </p>
        )}
        {fromRepo && (
          <>
            <label>
              Name <span className="hint">optional</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="The repository's name" />
            </label>
            <label>
              Label <span className="hint">optional</span>
              <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="All open issues" />
              <span className="hint">Only issues with this label belong to the project. Use it when one repository holds several projects.</span>
            </label>
            <label>
              Ticket prefix <span className="hint">optional</span>
              <input value={ticketKey} onChange={(e) => setTicketKey(e.target.value)} placeholder="Made from the repository name" maxLength={10} />
              <span className="hint">Issue #12 shows as PREFIX-12, and its sessions work on the branch prefix-12.</span>
            </label>
          </>
        )}
        <label>
          Repo folder
          <input value={repoPath} placeholder={defaultRepo} onChange={(e) => setRepoPath(e.target.value)} autoFocus={!fromRepo} />
          <span className="hint">
            Where new sessions for this project's tickets get their worktrees. {defaultRepo ? `Leave empty to use the default, ${defaultRepo}.` : 'Required: DEFAULT_REPO is not set in .env.'}
          </span>
        </label>
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          {!adding &&
            fromRepo &&
            (confirmRemove ? (
              <button type="button" className="danger" disabled={busy} onClick={() => run(() => api('DELETE', `/projects/${project.id}`))}>
                Remove from the canvas
              </button>
            ) : (
              <button type="button" className="ghost" onClick={() => setConfirmRemove(true)} title="Removes the project, its layout and its wall from the canvas. Nothing changes on GitHub or GitLab.">
                Remove…
              </button>
            ))}
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? (adding ? 'Adding…' : 'Saving…') : adding ? 'Add project' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  )
}
