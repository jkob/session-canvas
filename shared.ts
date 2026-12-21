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
  /** The Claude Code version and process the session runs. */
  claudeVersion: string | null
  claudePid: number | null
  updatedAt: number | null
  bossProjectId: number | null
  verifierTicketId: number | null
}

export interface Project {
  id: number
  name: string
  linearProjectId: string | null
  linearUrl: string | null
  repoPath: string | null
  x: number
  y: number
  w: number
  h: number
  syncedAt: number | null
  /** Hides tickets other people have, in a project shared with them. */
  onlyMine: boolean
}

/** An open pull request waiting for the user's review on GitHub. */
export interface ReviewRequest {
  url: string
  title: string
  author: string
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
  headBranch?: string
  rabbit?: RabbitReview
  /** What a watch acts on: failing checks, conflicts with the base branch, and when someone other than the author last commented or asked for changes. */
  failing?: number
  conflicts?: boolean
  feedbackAt?: number
}

/** Where CodeRabbit's review of the latest commit stands. */
export interface RabbitReview {
  verdict: 'approved' | 'changes' | 'skipped' | 'waiting' | 'stalled' | 'shortcut' | 'limit'
  rounds: number
}

/** A watch on a pull request: the canvas's own, which sends the session back to it when it needs work, or a /steward the user typed, in that Claude process and conversation. */
export interface Watch {
  url: string
  terminalId: string
  claudePid: number | null
  sessionId: string | null
  startedAt: number
  kind: 'canvas' | 'steward'
  /** How many times the canvas has sent the session back to the pull request. */
  rounds: number
  /** Why a canvas watch came back to the user, or null while it has nothing for them. */
  stuck: string | null
}

export const WATCH_MAX_ROUNDS = 8

export const STEWARD_MIN_VERSION = '2.1.330'
export const STEWARD_WATCH_MS = 7 * 24 * 60 * 60 * 1000

/** True when a session sits at Claude's prompt, so a typed command lands there. */
export const atPrompt = (session: Session) => session.status === 'idle' || session.status === 'done'

/** The session that works on a pull request: the one on its branch, or the ticket's only session. */
export const prSession = (own: Session[], headBranch: string | undefined) =>
  own.find((s) => s.gitBranch && s.gitBranch === headBranch) ?? (own.length === 1 ? own[0] : undefined)

/** True while a watch still runs: the canvas's own as long as its session is open, a /steward in the same Claude process and conversation for seven days. */
export const watchRuns = (watch: Watch, session: Session, now = Date.now()) =>
  watch.terminalId === session.terminalId &&
  (watch.kind === 'canvas' ||
    (watch.claudePid !== null && watch.claudePid === session.claudePid && watch.sessionId === session.sessionId && now - watch.startedAt < STEWARD_WATCH_MS))

/** True when a Claude Code version has /steward. */
export function hasSteward(version: string | null): boolean {
  if (!version) return false
  const [a, b] = [version, STEWARD_MIN_VERSION].map((v) => v.split('.').map((part) => parseInt(part, 10)))
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  return true
}

export const RABBIT_MAX_ROUNDS = 8

/** Why a pull request waits on a person, which a watch cannot clear. */
export const HUMAN_WAIT = {
  draft: 'Draft',
  changes: 'Changes requested',
  review: 'Waiting for review',
  rules: 'Blocked by branch rules',
}
export const HUMAN_WAITS: string[] = Object.values(HUMAN_WAIT)

export const RABBIT_TEXT: Record<RabbitReview['verdict'], string> = {
  approved: 'CodeRabbit approved',
  changes: 'CodeRabbit asked for changes',
  skipped: 'CodeRabbit skipped its review',
  waiting: 'Waiting for CodeRabbit',
  stalled: 'CodeRabbit has not reviewed the latest commit in 30 minutes',
  shortcut: 'CodeRabbit approved on a command, not a review',
  limit: `CodeRabbit has not approved after ${RABBIT_MAX_ROUNDS} rounds`,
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
  linearId: string
  identifier: string
  title: string
  url: string
  branchName: string | null
  stateName: string
  stateType: string
  assignee: string | null
  assigneeId: string | null
  assigneeAvatar: string | null
  milestoneId: string | null
  prs: PullRequest[]
  x: number
  y: number
}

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
  /** 'removed' keeps a deleted shared entry, so the removal reaches the other canvases. */
  status: 'active' | 'open' | 'proposed' | 'superseded' | 'removed'
  source: string
  replacedBy: number | null
  createdAt: number
  /** When this version was written, on whichever canvas wrote it; the newer version wins when canvases merge. */
  updatedAt: number
  /** When this canvas got this version, which decides what sessions have not seen yet. */
  arrivedAt: number
  /** The entry's ID in the project's shared wall document, once it is shared. */
  sharedId: string | null
  /** Who last decided or wrote the entry. */
  authorId: string | null
  authorName: string | null
  /** On an entry that came from tidying the wall: the IDs of the reminders it replaces, or replaced once confirmed, as a JSON list. */
  replaces: string | null
}

/** The IDs of the reminders a tidying suggestion would replace. */
export function wallReplaces(entry: Pick<WallEntry, 'replaces'>): number[] {
  try {
    const ids = JSON.parse(entry.replaces ?? '[]')
    return Array.isArray(ids) ? ids.filter((id) => Number.isInteger(id)) : []
  } catch {
    return []
  }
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
  /** The pull request the test is for, or '' for the ticket's own test, which covers whichever pull request its session's folder is on. */
  url: string
  stage: 'implementing' | 'queued' | 'verifying' | 'verified' | 'needs-you' | 'stopped'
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

/** Returns true once a ticket is done or canceled in Linear. */
export const ticketClosed = (ticket: { stateType: string }) => ticket.stateType === 'completed' || ticket.stateType === 'canceled'

/** Returns true while a pull request is neither merged nor closed, going by GitHub when it has answered and by Linear otherwise. */
export const prIsOpen = (pr: { status: string; merge?: MergeReadiness }) => !['merged', 'closed'].includes(pr.merge?.state ?? pr.status)

/** Returns the latest commit of each open pull request GitHub has reported on. */
export const openHeads = (prs: Array<{ status: string; merge?: MergeReadiness }>) =>
  prs.filter(prIsOpen).flatMap((pr) => (pr.merge?.headSha ? [pr.merge.headSha] : []))

/** The pull requests a test covers: the one it is for, or all of the ticket's for the ticket's own test. */
export const testedPrs = <T extends { url: string }>(prs: T[], url: string) => (url ? prs.filter((pr) => pr.url === url) : prs)

/** Names a test's prompt file and screenshot folder: the ticket, plus the repository and number of the pull request it is for. */
export function testKey(ticketId: number, url: string): string {
  const pr = /([^/]+)\/pull\/(\d+)/.exec(url)
  return pr ? `${ticketId}-${pr[1].replace(/[^\w.-]/g, '-')}-${pr[2]}` : String(ticketId)
}

/** Returns true when a passed test no longer covers the pull request's latest commit. */
export const testIsStale = (run: Pick<Run, 'stage' | 'testedSha'> | null | undefined, heads: string[]) =>
  run?.stage === 'verified' && heads.length > 0 && !(run.testedSha && heads.includes(run.testedSha))

export interface SlashCommand {
  name: string
  description: string
  builtIn: boolean
}

export const ATTACHMENT_MAX_MB = 25
export const ATTACHMENTS_TOTAL_MAX_MB = 75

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
  me: Person | null
  /** The project's shared wall document in Linear, by project ID. */
  wallDocs: Record<number, string>
  reviewRequests: ReviewRequest[]
  watches: Watch[]
}

/** What the user chose in the Settings dialog; every setting has a default. */
export interface Settings {
  /** The model alias the canvas starts sessions on, or '' for Claude Code's own default. */
  sessionModel: string
  /** The review bot a watch also reads, by its GitHub name without "[bot]", or '' for none. */
  stewardBot: string
  /** What a watch tells the session to do when its pull request needs work. */
  watchPrompt: string
}

export const DEFAULT_WATCH_PROMPT =
  'Look at each point and decide what it needs. Fix what is worth fixing. Where you disagree with a review comment, reply to it on the pull request and say why. When a decision is really mine, ask me with the AskUserQuestion tool and wait for my answer. Commit what you change and push it to the pull request\'s branch, running the review first if the push gate asks for one. Never merge. End your turn with one line on what you did.'

export const DEFAULT_SETTINGS: Settings = { sessionModel: '', stewardBot: 'coderabbitai', watchPrompt: DEFAULT_WATCH_PROMPT }

const STEWARD_PLAIN_ARG = /^(low|medium|high|xhigh|max|#?\d+|https?:\/\/\S+)$/i

/** The pull request a /steward line starts a watch on, '' for the branch's own, or null when the line starts none. */
export function stewardTarget(line: string): string | null {
  const args = line.trim().split(/\s+/)
  if (args.shift() !== '/steward' || !args.every((word) => STEWARD_PLAIN_ARG.test(word) || /^\+[\w-]+$/.test(word))) return null
  return args.find((word) => /^(#?\d+$|https?:)/i.test(word)) ?? ''
}

/** Names the review bot on a plain /steward line, since /steward reads a bot's comments only when its line names it. */
export function withStewardBot(line: string, bot: string): string {
  const words = line.trim().split(/\s+/)
  if (!bot || words[0] !== '/steward' || !words.slice(1).every((word) => STEWARD_PLAIN_ARG.test(word))) return line
  return `${words.join(' ')} +${bot}`
}

/** A wall entry as the project's shared wall document keeps it. */
export interface SharedWallEntry {
  id: string
  kind: WallEntry['kind']
  question: string | null
  answer: string | null
  why: string | null
  status: 'active' | 'open' | 'removed'
  by: { id: string; name: string }
  at: number
}

/** A Linear user: the key's owner, or a ticket's assignee. */
export interface Person {
  id: string
  name: string
  avatar: string | null
}

/** Says whose a ticket is: the user's, nobody's or someone else's, by Linear user ID and by name for tickets synced before IDs were kept. */
export function ticketOwner(ticket: Pick<Ticket, 'assignee' | 'assigneeId'>, me: Person | null): 'me' | 'nobody' | 'other' {
  if (!ticket.assignee && !ticket.assigneeId) return 'nobody'
  if (!me) return 'other'
  return (ticket.assigneeId ? ticket.assigneeId === me.id : ticket.assignee === me.name) ? 'me' : 'other'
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

/** The models a session can switch to, by the alias `/model` takes. */
export const MODELS = [
  { alias: 'fable', label: 'Fable', note: 'Most capable' },
  { alias: 'opus', label: 'Opus', note: 'Strong on complex work' },
  { alias: 'sonnet', label: 'Sonnet', note: 'Fast, for everyday work' },
  { alias: 'haiku', label: 'Haiku', note: 'Fastest, for simple work' },
] as const

export const MODEL_DEFAULT_NOTE = "Also becomes Claude Code's default for new sessions."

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
