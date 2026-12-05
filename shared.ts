export type AgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown'

export interface Session {
  paneId: string
  workspaceId: string
  terminalId: string
  stateSeq: number
  status: AgentStatus
  cwd: string
  title: string
  sessionId: string | null
  gitBranch: string | null
  model: string | null
  effort: string | null
  updatedAt: number | null
  bossProjectId: number | null
  verifierTicketId: number | null
}

/** Where a project's tickets come from. */
export type SourceKind = 'linear' | 'github' | 'gitlab'

export const SOURCE_NAMES: Record<SourceKind, string> = { linear: 'Linear', github: 'GitHub', gitlab: 'GitLab' }

export interface Project {
  id: number
  name: string
  source: SourceKind
  linearProjectId: string | null
  linearUrl: string | null
  /** For GitHub and GitLab: the repository's web address, for example https://github.com/owner/repo. */
  sourceRef: string | null
  /** For GitHub and GitLab: only issues with this label belong to the project. */
  sourceLabel: string | null
  /** For GitHub and GitLab: the prefix of ticket identifiers, for example SC in SC-12. */
  ticketKey: string | null
  repoPath: string | null
  x: number
  y: number
  w: number
  h: number
  syncedAt: number | null
}

export interface PullRequest {
  url: string
  title: string
  number: number | null
  repo: string | null
  status: string
  draft: boolean
  merge?: MergeReadiness
}

export interface MergeReadiness {
  state: 'ready' | 'blocked' | 'pending' | 'merged' | 'closed'
  reason: string
  headSha?: string
}

export interface Lane {
  projectId: number
  milestoneId: string
  name: string
  targetDate: string | null
  sortOrder: number
  y: number
  h: number
}

export interface Ticket {
  id: number
  projectId: number
  /** The issue's id in its source (Linear, GitHub or GitLab); the column kept its first name. */
  linearId: string
  identifier: string
  title: string
  url: string
  branchName: string | null
  stateName: string
  stateType: string
  assignee: string | null
  milestoneId: string | null
  prs: PullRequest[]
  x: number
  y: number
  /** Filled in on the board sent to the browser. */
  source?: SourceKind
}

/** Returns the web address of a project in its ticket source. */
export const projectUrl = (project: Pick<Project, 'linearUrl' | 'sourceRef'>) => project.linearUrl ?? project.sourceRef

export interface Edge {
  projectId: number
  blocker: string
  blocked: string
}

export interface WallEntry {
  id: number
  projectId: number
  kind: 'decision' | 'reminder'
  question: string | null
  answer: string | null
  why: string | null
  status: 'active' | 'open' | 'proposed' | 'superseded'
  source: string
  replacedBy: number | null
  createdAt: number
  updatedAt: number
}

export interface Cruise {
  projectId: number
  scope: string
  status: 'on' | 'paused'
  reason: string | null
  startedAt: number
}

export const PROJECT_SCOPE = 'project'

export interface VerifyReport {
  summary: string
  criteria: Array<{ text: string; result: 'pass' | 'fail' | 'skipped'; note?: string; screenshot?: string }>
}

export interface Run {
  ticketId: number
  stage: 'implementing' | 'queued' | 'verifying' | 'verified' | 'needs-you'
  attempts: number
  rounds: number
  byCruise: boolean
  testedSha: string | null
  verifierTerminalId: string | null
  verdict: 'pass' | 'fail' | 'unsure' | null
  report: VerifyReport | null
  note: string | null
  updatedAt: number
}

/** Returns the latest commit of each open pull request GitHub has reported on. */
export const openHeads = (prs: Array<{ status: string; merge?: MergeReadiness }>) =>
  prs.filter((pr) => !['merged', 'closed'].includes(pr.merge?.state ?? pr.status)).flatMap((pr) => (pr.merge?.headSha ? [pr.merge.headSha] : []))

/** Returns true when a passed test no longer covers the pull request's latest commit. */
export const testIsStale = (run: Pick<Run, 'stage' | 'testedSha'> | null | undefined, heads: string[]) =>
  run?.stage === 'verified' && heads.length > 0 && !(run.testedSha && heads.includes(run.testedSha))

export const WALL_SHARE_LIMIT = 15

export interface DraftTicket {
  key: string
  title: string
  summary: string
  criteria: string[]
  blockedBy: string[]
  milestone: string
  x: number
  y: number
}

export interface Plan {
  projectId: number
  status: 'draft' | 'creating'
  lanes: Array<{ name: string; y: number; h: number; count: number }>
  tickets: DraftTicket[]
  w: number
  h: number
  updatedAt: number
}

export interface Usage {
  meters: Array<{ label: string; percent: number; resets: string | null; resetsAt: number | null }>
  at: number
}

export interface BoardState {
  projects: Project[]
  tickets: Ticket[]
  edges: Edge[]
  lanes: Lane[]
  wall: WallEntry[]
  bossHistory: number[]
  cruises: Cruise[]
  runs: Run[]
  usage: Usage | null
  plans: Plan[]
  defaultRepo: string
  linearConfigured: boolean
  gitlabConfigured: boolean
}

export interface TranscriptItem {
  id: string
  role: 'user' | 'assistant'
  kind: 'text' | 'tool' | 'result'
  text: string
  toolName?: string
  toolUseId?: string
  toolInput?: unknown
  isError?: boolean
  ts: string | null
}

export interface IssueEvent {
  id: string
  at: string
  actor: string
  kind: 'comment' | 'change'
  text: string
  isReply?: boolean
}

export interface IssueDetail {
  description: string
  createdAt: string
  creator: string | null
  assignee: string | null
  priority: string | null
  labels: Array<{ name: string; color: string }>
  parent: { identifier: string; title: string } | null
  children: Array<{ identifier: string; title: string; stateName: string }>
  events: IssueEvent[]
}

export type ServerMessage =
  | { type: 'sessions'; sessions: Session[]; herdrError: string | null }
  | { type: 'board'; board: BoardState }
  | { type: 'transcript'; sessionId: string; reset: boolean; items: TranscriptItem[] }

export type ClientMessage = { type: 'watch'; sessionId: string | null }

/** Returns true when the text mentions the issue identifier as a whole token. */
export function mentionsIdentifier(text: string, identifier: string): boolean {
  const escaped = identifier.toLowerCase().replace(/[^a-z0-9]+/g, '[-_ ]?')
  return new RegExp(`(?<![a-z0-9])${escaped}(?![0-9])`).test(text.toLowerCase())
}

export function sessionMatchesTicket(session: Session, ticket: Pick<Ticket, 'identifier' | 'branchName'>): boolean {
  const branch = session.gitBranch
  if (ticket.branchName && branch === ticket.branchName) return true
  // A branch that names a ticket decides alone, so a reused folder named after another ticket cannot also match.
  if (branch && /(?<![a-z0-9])[a-z]{2,}-\d+/i.test(branch)) return mentionsIdentifier(branch, ticket.identifier)
  return mentionsIdentifier(session.cwd.split(/[\\/]/).pop() ?? '', ticket.identifier)
}

const EFFORT_LABELS: Record<string, string> = { low: 'Low', medium: 'Med', high: 'High', xhigh: 'XHigh', max: 'Max' }

/** Returns a short label such as "Opus 5.5 (Med)" for a session's model and effort, or null when unknown. */
export function modelLabel(session: Pick<Session, 'model' | 'effort'>): string | null {
  if (!session.model) return null
  const modern = session.model.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|$)/)
  const name = modern
    ? `${modern[1][0].toUpperCase()}${modern[1].slice(1)} ${modern[2]}${modern[3] ? `.${modern[3]}` : ''}`
    : session.model.replace(/^claude-/, '')
  const effort = session.effort ? (EFFORT_LABELS[session.effort] ?? session.effort) : null
  return effort ? `${name} (${effort})` : name
}
