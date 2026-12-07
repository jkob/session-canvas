import type { Session, Ticket } from '../shared.ts'
import { prIsOpen, ticketClosed } from '../shared.ts'
import { implementers } from './cruise.ts'
import { markReviewSent, mergeReadiness, prParts } from './github.ts'
import { herdr } from './herdr.ts'

/** Tells the session that wrote a pull request what to do with a CodeRabbit review that did not approve it. */
export function rabbitMessage(url: string, round: number): string {
  const { repo, number } = prParts(url)
  return `CodeRabbit reviewed ${url} and did not approve it (round ${round}). Read its latest review and every comment and reply it left: gh pr view ${url} --comments, and gh api repos/${repo}/pulls/${number}/comments for the comments on lines. If you pushed after this review, check whether that already covers it.
Fix what it is right about. Where you disagree, reply on that comment and say why.
CodeRabbit approves only once all its threads are resolved; when its review says threads are still open, read its replies in them. Resolve a thread (gh api graphql, resolveReviewThread) only when you have pushed the fix it asked for, or when CodeRabbit has replied in that thread that it accepts your answer. Leave every other thread open.
Some requests are not yours to decide: a product or scope question, a trade-off with no clear winner, or a change much bigger than the ticket. Do not guess on those. Fix the rest without pushing, and end your turn with a short question to the user that lays out the choice; push and ask CodeRabbit for a new review once the user has answered.
When everything is handled, push to the same branch and ask for a new review with a pull request comment that says exactly "@coderabbitai review", then end your turn: you will get its next review here, and the user is told once CodeRabbit approves.
Never comment "@coderabbitai approve" or "@coderabbitai resolve", and never resolve a thread just to get past it: the approval has to come from a real review of your code.`
}

/** Tells the session that CodeRabbit skipped its automatic review, as it does for pull requests into a branch other than the default one. */
export const skippedMessage = (url: string) =>
  `CodeRabbit skipped its automatic review of ${url}, for example because the pull request does not target the default branch. Ask for one with a pull request comment that says exactly "@coderabbitai review", then end your turn: you will get its review here.`

const busy = (session: Session) => session.status === 'working' || session.status === 'blocked'

/** Passes each new CodeRabbit review that did not approve to the session on that pull request's branch once it is free, and returns whether it passed any. */
export async function sendReviews(tickets: Ticket[], sessions: Session[]): Promise<boolean> {
  const prompted = new Set<string>()
  for (const ticket of tickets) {
    if (ticketClosed(ticket)) continue
    const own = implementers(ticket, sessions)
    if (own.some(busy)) continue
    for (const pr of ticket.prs) {
      const merge = mergeReadiness(pr.url)
      const rabbit = merge?.rabbit
      if (!merge || !prIsOpen({ ...pr, merge }) || !rabbit?.reviewId || rabbit.sent || !['changes', 'skipped'].includes(rabbit.verdict)) continue
      const author = own.find((s) => s.gitBranch && s.gitBranch === merge.headBranch) ?? (own.length === 1 ? own[0] : undefined)
      // One message per session per tick: a second one would land while the first is being worked on.
      if (!author || prompted.has(author.paneId) || (author.status !== 'idle' && author.status !== 'done')) continue
      try {
        await herdr('agent.prompt', { target: author.paneId, text: rabbit.verdict === 'skipped' ? skippedMessage(pr.url) : rabbitMessage(pr.url, rabbit.rounds) })
        markReviewSent(pr.url)
        prompted.add(author.paneId)
      } catch (err) {
        console.error(`Could not pass CodeRabbit's review of ${pr.url} to ${ticket.identifier}:`, (err as Error).message)
      }
    }
  }
  return prompted.size > 0
}
