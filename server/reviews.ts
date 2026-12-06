import type { Session, Ticket } from '../shared.ts'
import { implementers } from './cruise.ts'
import { store } from './db.ts'
import { mergeReadiness } from './github.ts'
import { herdr } from './herdr.ts'

/** Tells the session that wrote a pull request what to do with CodeRabbit's change request. */
export function rabbitMessage(url: string, round: number): string {
  const [, repo, number] = url.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/) ?? []
  return `CodeRabbit asked for changes on ${url} (round ${round}). Read its review and every comment it left: gh pr view ${url} --comments, and gh api repos/${repo}/pulls/${number}/comments for the comments on lines. Fix what it is right about. Where you disagree, reply on that comment and say why.
Some requests are not yours to decide: a product or scope question, a trade-off with no clear winner, or a change much bigger than the ticket. Do not guess on those. Fix the rest without pushing, and end your turn with a short question to the user that lays out the choice; push and ask CodeRabbit for a new review once the user has answered.
When everything is handled, push to the same branch and ask for a new review with a pull request comment that says exactly "@coderabbitai review", then end your turn: you will get its next review here, and the user is told once CodeRabbit approves.
Never comment "@coderabbitai approve" or "@coderabbitai resolve", never resolve its threads yourself, and never get an approval any other way than from a real review of your code.`
}

/** Passes each new CodeRabbit change request to the ticket's own session once that session is free, and returns whether it passed any. */
export async function sendReviews(tickets: Ticket[], sessions: Session[]): Promise<boolean> {
  let sent = false
  for (const ticket of tickets) {
    const own = implementers(ticket, sessions)
    const author = own.find((s) => s.status === 'idle' || s.status === 'done')
    if (!author || own.some((s) => s.status === 'working' || s.status === 'blocked')) continue
    for (const pr of ticket.prs) {
      const rabbit = mergeReadiness(pr.url)?.rabbit
      if (rabbit?.verdict !== 'changes' || !rabbit.reviewId || rabbit.sent) continue
      try {
        await herdr('agent.prompt', { target: author.paneId, text: rabbitMessage(pr.url, rabbit.rounds) })
        store.markReviewSent(rabbit.reviewId)
        sent = true
      } catch (err) {
        console.error(`Could not pass CodeRabbit's review of ${pr.url} to ${ticket.identifier}:`, (err as Error).message)
      }
    }
  }
  return sent
}
