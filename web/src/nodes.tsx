import { Handle, NodeResizer, Position, type NodeProps, type Node } from '@xyflow/react'
import { createContext, useContext } from 'react'
import type { Cruise, DraftTicket, Lane, MergeReadiness, Plan, Project, PullRequest, ReviewRequest } from '../../shared'
import { openHeads, testIsStale } from '../../shared'
import { Avatar, MergeBadge, VerifyBadge } from './icons'
import type { TicketView } from './status'
import { Wall } from './Wall'
import { ProgressBar, progressCounts } from './Progress'

export type ProjectNode = Node<
  { project: Project; views: TicketView[]; needsYou: number; working: number; questions: number; onBoss: () => void; bossStatus: string | null; cruise: Cruise | null; onCruise: (on: boolean) => void; onSync: () => void; onTidy: () => void; onEdit: () => void; plan: Plan | null; canScope: boolean; onScope: () => void; onApprove: () => void; onDiscard: () => void; onResized: (w: number, h: number) => void; theirs: number; onOnlyMine: () => void; reviews: Array<ReviewRequest & { identifier: string }> },
  'project'
>
export type TicketNode = Node<{ view: TicketView; selected: boolean; onOpen: () => void }, 'ticket'>

/** Ticket IDs in the traced blocking chain, or null when nothing is traced. */
export const FocusContext = createContext<Set<number> | null>(null)

/** Returns the colour group for a Linear workflow state. */
export function stateKind(stateType: string, stateName: string): string {
  if (stateType === 'started' && /review|merge|qa|test/i.test(stateName)) return 'review'
  return ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled'].includes(stateType) ? stateType : 'backlog'
}

function CruiseButton({ cruise, onCruise, what }: { cruise: Cruise | null; onCruise: (on: boolean) => void; what: string }) {
  if (cruise?.status === 'paused') {
    return (
      <button className="cruise-button is-paused nodrag" onClick={() => onCruise(true)} title={`Paused: ${cruise.reason} Click to resume.`}>
        Cruise paused
      </button>
    )
  }
  return cruise ? (
    <button className="cruise-button is-on nodrag" onClick={() => onCruise(false)} title="Cruise is on. Click to stop starting new sessions.">
      <span className="dot tone-working" /> Cruising
    </button>
  ) : (
    <button className="cruise-button nodrag" onClick={() => onCruise(true)} title={`Start sessions for ${what}, three at a time, and test each ticket before it counts as ready`}>
      Cruise
    </button>
  )
}

export function ProjectArea({ data, selected }: NodeProps<ProjectNode>) {
  const { project, needsYou, working } = data
  const { done, total } = progressCounts(data.views)
  return (
    <div className="area">
      <NodeResizer
        isVisible={selected}
        minWidth={300}
        minHeight={180}
        lineClassName="area-resize-line"
        handleClassName="area-resize-handle"
        onResizeEnd={(_, size) => data.onResized(size.width, size.height)}
      />
      <header className="area-head">
        <strong>{project.name}</strong>
        {total > 0 && (
          <span className="area-progress" title={`${done} of the project's ${total} tickets done, counting everyone's`}>
            <ProgressBar views={data.views} />
            <span className="progress-count">
              {done}/{total}
            </span>
          </span>
        )}
        {needsYou > 0 && <span className="count needs-you">{needsYou} need you</span>}
        {working > 0 && <span className="count working">{working} working</span>}
        {data.questions > 0 && (
          <span className="count questions">
            {data.questions} open {data.questions === 1 ? 'question' : 'questions'}
          </span>
        )}
        {data.plan && (
          <span className="plan-bar nodrag">
            <span className="count draft">Draft plan · {data.plan.tickets.length} tickets</span>
            {data.plan.status === 'creating' ? (
              <span className="hint">Being created in Linear…</span>
            ) : (
              <>
                <button className="primary" onClick={data.onApprove} title="Tell the scoping session to create these milestones and tickets in Linear">
                  Approve and create in Linear
                </button>
                <button className="ghost" onClick={data.onDiscard}>
                  Discard
                </button>
              </>
            )}
          </span>
        )}
        {data.canScope && (
          <button className="primary nodrag" onClick={data.onScope} title="Start a session that reads the spec and the code, asks you questions, and drafts the tickets">
            Scope this project
          </button>
        )}
        {data.reviews.length > 0 && (
          <details className="review-requests nodrag nopan">
            <summary className="count questions">{data.reviews.length} to review</summary>
            <ul>
              {data.reviews.map((review) => (
                <li key={review.url}>
                  <a href={review.url} target="_blank" rel="noreferrer">
                    {review.identifier} · {review.title}
                  </a>
                  <span className="hint"> by {review.author}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
        <span className="spacer" />
        {(data.theirs > 0 || project.onlyMine) && (
          <button className={`ghost nodrag${project.onlyMine ? ' is-on' : ''}`} onClick={data.onOnlyMine} title={project.onlyMine ? "Show other people's tickets again" : `Hide the ${data.theirs} tickets other people have`}>
            {project.onlyMine ? 'Only mine' : 'Everyone'}
          </button>
        )}
        <CruiseButton cruise={data.cruise} onCruise={data.onCruise} what="the whole project, milestone by milestone" />
        <button className="boss-button nodrag" onClick={data.onBoss} title="Open this project's boss session">
          <span className={`dot${data.bossStatus ? (data.bossStatus === 'working' ? ' tone-working' : ' tone-needs-you') : ''}`} />
          Project boss
        </button>
        {project.linearProjectId && (
          <button className="ghost nodrag" onClick={data.onSync} title="Fetch the latest issues from Linear">
            Sync
          </button>
        )}
        <button className="ghost nodrag" onClick={data.onTidy} title="Arrange the tickets by what blocks what">
          Tidy
        </button>
        <button className="ghost nodrag" onClick={data.onEdit} title="Set the repo folder for new sessions">
          Repo
        </button>
      </header>
    </div>
  )
}

export function TicketCard({ data }: NodeProps<TicketNode>) {
  const { view, selected } = data
  const { ticket } = view
  const related = useContext(FocusContext)
  const dimmed = related !== null && !related.has(ticket.id)
  const merge = ticketMerge(ticket.prs)
  return (
    <div className={`ticket tone-${view.tone}${selected ? ' is-selected' : ''}${dimmed ? ' is-dimmed' : ''}${view.theirs ? ' is-theirs' : ''}`} onClick={data.onOpen}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="ticket-top">
        <span className="dot" />
        <span className="identifier">{ticket.identifier}</span>
        <span className={`chip st-${stateKind(ticket.stateType, ticket.stateName)}`}>{ticket.stateName}</span>
      </div>
      <div className="ticket-title">{ticket.title}</div>
      <div className="ticket-status">
        {view.theirs && <Avatar name={ticket.assignee ?? ''} url={ticket.assigneeAvatar} />}
        {view.label}
        {view.sessions.length > 1 && ` · ${view.sessions.length} sessions`}
      </div>
      <span className="ticket-badges">
        {view.run && <VerifyBadge stage={testIsStale(view.run, openHeads(view.ticket.prs)) ? 'stale' : view.run.stage} note={view.run.note} />}
        {merge && <MergeBadge state={merge.state} title={merge.reason} />}
      </span>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  )
}

/** Sums up a ticket's pull requests: open ones decide, worst first; otherwise merged. */
function ticketMerge(prs: PullRequest[]): MergeReadiness | null {
  const known = prs.flatMap((pr) => (pr.merge ? [pr.merge] : []))
  const open = known.filter((m) => m.state !== 'merged' && m.state !== 'closed')
  const count = (n: number) => `${n} pull ${n === 1 ? 'request' : 'requests'}`
  for (const state of ['blocked', 'pending', 'ready'] as const) {
    const hits = open.filter((m) => m.state === state)
    if (hits.length) return { state, reason: open.length === 1 ? `Pull request: ${hits[0].reason}` : `${count(open.length)}: ${hits[0].reason}` }
  }
  const merged = known.filter((m) => m.state === 'merged')
  return merged.length ? { state: 'merged', reason: `${count(merged.length)} merged` } : null
}

export type LaneNode = Node<{ lane: Lane; count: number; cruise: Cruise | null; onCruise: (on: boolean) => void }, 'lane'>

export function LaneBand({ data }: NodeProps<LaneNode>) {
  const { lane, count } = data
  const due = lane.targetDate
    ? new Date(lane.targetDate).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    : null
  return (
    <div className="lane">
      <div className="lane-head">
        <strong>{lane.name}</strong>
        <span>
          {count} {count === 1 ? 'ticket' : 'tickets'}
        </span>
        {count > 0 && <CruiseButton cruise={data.cruise} onCruise={data.onCruise} what="this milestone's tickets" />}
        {due && <span>Target {due}</span>}
      </div>
    </div>
  )
}

export type DraftNode = Node<{ ticket: DraftTicket; onOpen: () => void }, 'draft'>

/** A ticket that exists only in the draft plan, not yet in Linear. */
export function DraftCard({ data }: NodeProps<DraftNode>) {
  const { ticket } = data
  return (
    <div className="ticket draft-ticket" onClick={data.onOpen}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="ticket-top">
        <span className="identifier">{ticket.key}</span>
        <span className="chip st-backlog">Draft</span>
      </div>
      <div className="ticket-title">{ticket.title}</div>
      <div className="ticket-status">
        {ticket.criteria.length} {ticket.criteria.length === 1 ? 'criterion' : 'criteria'}
        {ticket.blockedBy.length > 0 && ` · blocked by ${ticket.blockedBy.length > 2 ? `${ticket.blockedBy.length} tickets` : ticket.blockedBy.join(', ')}`}
      </div>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  )
}

export type DraftLaneNode = Node<{ name: string; count: number }, 'draftLane'>

export function DraftLane({ data }: NodeProps<DraftLaneNode>) {
  return (
    <div className="lane draft-lane">
      <div className="lane-head">
        <strong>{data.name}</strong>
        <span>
          {data.count} draft {data.count === 1 ? 'ticket' : 'tickets'}
        </span>
      </div>
    </div>
  )
}

export const nodeTypes = { project: ProjectArea, ticket: TicketCard, lane: LaneBand, wall: Wall, draft: DraftCard, draftLane: DraftLane }
