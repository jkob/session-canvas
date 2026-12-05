import type { IssueDetail, Project, PullRequest, Ticket } from '../../shared.ts'

/** One issue as a ticket source reports it, before it is placed on the canvas. */
export interface SourceIssue {
  /** The issue's id in its source; stored in the tickets table's linearId column. */
  id: string
  identifier: string
  title: string
  url: string
  branchName: string | null
  stateName: string
  /** One of Linear's state types: triage, backlog, unstarted, started, completed or canceled. */
  stateType: string
  assignee: string | null
  milestoneId: string | null
  prs: PullRequest[]
}

export interface SourceMilestone {
  id: string
  name: string
  sortOrder: number
  targetDate: string | null
}

export interface SourceSnapshot {
  issues: SourceIssue[]
  milestones: SourceMilestone[]
  /** Blocked-by relations between issues of this project, by identifier. */
  blocks: Array<{ blocker: string; blocked: string }>
}

/** How prompts talk about a source, so sessions know where tickets live and how to read them. */
export interface SourceWords {
  /** "Linear", "GitHub" or "GitLab". */
  name: string
  /** A sentence telling a session how to read one issue, for example "Read the issue in Linear." */
  readIssue: (ticket: Pick<Ticket, 'url' | 'identifier'>) => string
  /** How the project boss reads tickets, completing "Read ticket details and the project description …". */
  tools: string
  /** How a verifier comments on the pull request, completing "After reporting, also post the same result as a comment on the pull request …". */
  prComment: string
}

export interface TicketSource {
  words: SourceWords
  /** Fetches the project's issues, milestones and blocked-by relations. */
  fetch(project: Project): Promise<SourceSnapshot>
  /** Fetches one issue's description, comments and changes for the ticket tab. */
  detail(project: Project, ticket: Ticket): Promise<IssueDetail>
  /** Returns the name the source uses for the person running the canvas, compared with ticket assignees. */
  me(project: Project): Promise<string | null>
}
