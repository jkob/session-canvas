import type { SourceKind } from '../../shared'
export const GitHubIcon = () => (
  <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
    <path
      fill="currentColor"
      d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"
    />
  </svg>
)

export const GitLabIcon = () => (
  <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
    <path fill="currentColor" d="M8 14.6 10.9 5.6H5.1L8 14.6ZM8 14.6 5.1 5.6H1.1L8 14.6ZM1.1 5.6.2 8.4c-.1.3 0 .5.2.7L8 14.6 1.1 5.6ZM1.1 5.6h4L3.4.3c-.1-.3-.5-.3-.6 0L1.1 5.6ZM8 14.6l2.9-9h4L8 14.6ZM14.9 5.6l.9 2.8c.1.3 0 .5-.2.7L8 14.6l6.9-9ZM14.9 5.6h-4L12.6.3c.1-.3.5-.3.6 0l1.7 5.3Z" />
  </svg>
)

/** The mark of a ticket source. */
export const SourceIcon = ({ source }: { source?: SourceKind }) =>
  source === 'github' ? <GitHubIcon /> : source === 'gitlab' ? <GitLabIcon /> : <LinearIcon />

export const LinearIcon = () => (
  <svg className="icon" viewBox="0 0 100 100" aria-hidden="true">
    <path
      fill="currentColor"
      d="M1.22541 61.5228c-.2225-.9485.90748-1.5459 1.59638-.857L39.3342 97.1782c.6889.6889.0915 1.8189-.857 1.5964C20.0515 94.4522 5.54779 79.9485 1.22541 61.5228ZM.00189135 46.8891c-.01764375.2833.08887215.5599.28957165.7606L52.3503 99.7085c.2007.2007.4773.3075.7606.2896 2.3692-.1476 4.6938-.46 6.9624-.9259.7645-.157 1.0301-1.0963.4782-1.6481L2.57595 39.4485c-.55186-.5519-1.49117-.2863-1.648174.4782-.465915 2.2686-.77832 4.5932-.92588465 6.9624ZM4.21093 29.7054c-.16649.3738-.08169.8106.20765 1.1l64.77602 64.776c.2894.2894.7262.3742 1.1.2077 1.7861-.7956 3.5171-1.6927 5.1855-2.684.5521-.328.6373-1.0867.1832-1.5407L8.43566 24.3367c-.45409-.4541-1.21271-.3689-1.54074.1832-.99132 1.6684-1.88843 3.3994-2.68399 5.1855ZM12.6587 18.074c-.3701-.3701-.393-.9637-.0443-1.3541C21.7795 6.45931 35.1114 0 49.9519 0 77.5927 0 100 22.4073 100 50.0481c0 14.8405-6.4593 28.1724-16.7199 37.3375-.3903.3487-.984.3258-1.3542-.0443L12.6587 18.074Z"
    />
  </svg>
)

type MergeState = 'ready' | 'blocked' | 'pending' | 'merged' | 'closed'

const MARK: Record<MergeState, JSX.Element> = {
  ready: <path d="M3.4 6.2l1.8 1.8 3.5-3.9" />,
  merged: <path d="M3.4 6.2l1.8 1.8 3.5-3.9" />,
  blocked: <path d="M4 4l4 4M8 4l-4 4" />,
  closed: <path d="M4 4l4 4M8 4l-4 4" />,
  pending: <path d="M6 3.4v2.9l1.8 1.1" />,
}

/** Returns true for a GitLab merge request address, which shows the GitLab mark instead of GitHub's. */
export const isMergeRequest = (url?: string) => Boolean(url && /\/-\/merge_requests\/\d+/.test(url))

/** GitHub (or GitLab) mark with a corner badge showing whether a pull request can be merged. */
export function MergeBadge({ state, title, url }: { state: MergeState; title: string; url?: string }) {
  return (
    <span className={`merge-badge merge-${state}`} title={title} role="img" aria-label={title}>
      {isMergeRequest(url) ? <GitLabIcon /> : <GitHubIcon />}
      <svg className="merge-mark" viewBox="0 0 12 12" aria-hidden="true">
        <circle cx="6" cy="6" r="6" />
        {MARK[state]}
      </svg>
    </span>
  )
}

const VERIFY: Record<string, { state: MergeState; label: string }> = {
  verified: { state: 'ready', label: 'Tested by using it: passed' },
  queued: { state: 'pending', label: 'Waiting to be tested' },
  verifying: { state: 'pending', label: 'Being tested now' },
  'needs-you': { state: 'blocked', label: 'Testing needs you' },
  stale: { state: 'pending', label: 'New commits since it was tested' },
}

/** Pointer mark with a corner badge showing whether the ticket was tested by using it. */
export function VerifyBadge({ stage, note }: { stage: string; note?: string | null }) {
  const info = VERIFY[stage]
  if (!info) return null
  const title = note ? `${info.label}. ${note}` : info.label
  return (
    <span className={`merge-badge verify-badge merge-${info.state}`} title={title} role="img" aria-label={title}>
      <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
        <path fill="currentColor" d="M3 1.5l9.2 5.6-4 .9 2.5 4.6-1.7.9-2.5-4.6-2.9 2.9z" />
      </svg>
      <svg className="merge-mark" viewBox="0 0 12 12" aria-hidden="true">
        <circle cx="6" cy="6" r="6" />
        {MARK[info.state]}
      </svg>
    </span>
  )
}
