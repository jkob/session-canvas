import fs from 'node:fs'
import path from 'node:path'
import type { Cruise, Person, Run, Session, Ticket, VerifyReport } from '../shared.ts'
import { openHeads, prIsOpen, PROJECT_SCOPE, sessionMatchesTicket, testedPrs, testIsStale, testKey, ticketClosed, ticketOwner } from '../shared.ts'
import { config } from './config.ts'
import { shellPath } from './platform.ts'
import { store } from './db.ts'
import { mergeReadiness } from './github.ts'

const CLI = shellPath(path.join(import.meta.dirname, '..', 'bin', 'wall.mjs'))
const SETTLE_MS = 90 * 1000
const VERIFY_TIMEOUT_MS = 45 * 60 * 1000
const MAX_ATTEMPTS = 2
const MAX_ROUNDS = 2

export type Action =
  | { type: 'start'; ticket: Ticket }
  | { type: 'queue'; ticket: Ticket }
  | { type: 'verify'; ticket: Ticket; url: string }
  | { type: 'pause'; cruise: Cruise; reason: string }
  | { type: 'finish'; cruise: Cruise }
  | { type: 'give-up'; ticket: Ticket; url: string; note: string; stage?: 'stopped' }

interface State {
  now: number
  sessions: Session[]
  tickets: Ticket[]
  edges: Array<{ projectId: number; blocker: string; blocked: string }>
  lanes: Array<{ projectId: number; milestoneId: string; sortOrder: number }>
  cruises: Cruise[]
  runs: Run[]
  me: Person | null
}

const closed = ticketClosed
const prState = (ticket: Ticket) => ticket.prs.map((pr) => mergeReadiness(pr.url)?.state ?? (['merged', 'closed'].includes(pr.status) ? pr.status : 'pending'))
export const hasOpenPr = (ticket: Ticket) => prState(ticket).some((state) => state !== 'merged' && state !== 'closed')
// A ticket is tested only once CodeRabbit has approved each open pull request; one GitHub has not reported on yet does not count.
const rabbitDone = (ticket: Ticket) =>
  ticket.prs.every((pr) => {
    const merge = mergeReadiness(pr.url)
    return !prIsOpen({ ...pr, merge }) || (merge !== undefined && (!merge.rabbit || merge.rabbit.verdict === 'approved'))
  })
/** A ticket's pull request at an address, when it is still open. */
export function openPr(ticket: Ticket, url: unknown) {
  const pr = ticket.prs.find((item) => item.url === url)
  return pr && prIsOpen({ ...pr, merge: mergeReadiness(pr.url) }) ? pr : undefined
}

/** The latest commits a test may be of: the open pull requests' own, or only the one pull request's when the test is for it. */
export const heads = (ticket: Ticket, url = '') => openHeads(testedPrs(ticket.prs, url).map((pr) => ({ ...pr, merge: mergeReadiness(pr.url) })))
export const implementers = (ticket: Ticket, sessions: Session[]) =>
  sessions.filter((s) => s.bossProjectId === null && s.verifierTicketId === null && sessionMatchesTicket(s, ticket))

/** Works out what cruise should do next from the current state, without doing it. */
export function plan(state: State): Action[] {
  const actions: Action[] = []
  // Cruise goes by a ticket's own test; a test of one pull request is the user's.
  const runOf = new Map(state.runs.filter((run) => !run.url).map((run) => [run.ticketId, run]))
  const byIdentifier = new Map(state.tickets.map((t) => [`${t.projectId}:${t.identifier}`, t]))
  const openBlockers = (ticket: Ticket) =>
    state.edges
      .filter((e) => e.projectId === ticket.projectId && e.blocked === ticket.identifier)
      .map((e) => byIdentifier.get(`${e.projectId}:${e.blocker}`))
      .filter((blocker) => blocker && !closed(blocker))
  const complete = (ticket: Ticket) => closed(ticket) || (prState(ticket).includes('ready') && runOf.get(ticket.id)?.stage === 'verified' && !testIsStale(runOf.get(ticket.id), heads(ticket)))
  const quiet = (ticket: Ticket) => {
    const mine = implementers(ticket, state.sessions)
    return mine.every((s) => s.status !== 'working' && s.status !== 'blocked' && state.now - (s.updatedAt ?? 0) > 45 * 1000)
  }

  const verifying = state.runs.find((run) => run.stage === 'verifying')
  if (verifying) {
    const ticket = state.tickets.find((t) => t.id === verifying.ticketId)
    const alive = state.sessions.some((s) => s.terminalId === verifying.verifierTerminalId)
    const age = state.now - verifying.updatedAt
    if (ticket && verifying.url && !openPr(ticket, verifying.url)) actions.push({ type: 'give-up', ticket, url: verifying.url, note: 'The pull request was merged or closed while it was being tested.', stage: 'stopped' })
    else if (ticket && !alive && age > SETTLE_MS) actions.push({ type: 'give-up', ticket, url: verifying.url, note: 'The verifier session ended without reporting a result.' })
    else if (ticket && age > VERIFY_TIMEOUT_MS) actions.push({ type: 'give-up', ticket, url: verifying.url, note: 'Verification took longer than 45 minutes.' })
  } else {
    const next = state.runs.filter((run) => run.stage === 'queued').sort((a, b) => a.updatedAt - b.updatedAt)[0]
    const ticket = next && state.tickets.find((t) => t.id === next.ticketId)
    if (ticket) actions.push({ type: 'verify', ticket, url: next.url })
  }

  // Tickets someone else has are theirs: cruise neither starts them nor waits for them to move on or finish.
  // Until Linear has said who the user is, every assigned ticket would look like someone else's, so cruise waits.
  if (!state.me) return actions
  const workable = (ticket: Ticket) => ticketOwner(ticket, state.me) !== 'other'
  for (const cruise of state.cruises.filter((c) => c.status === 'on')) {
    const all = state.tickets.filter((t) => t.projectId === cruise.projectId && workable(t))
    let scope = all.filter((t) => (t.milestoneId ?? '') === cruise.scope)
    if (cruise.scope === PROJECT_SCOPE) {
      const order = state.lanes.filter((l) => l.projectId === cruise.projectId).sort((a, b) => a.sortOrder - b.sortOrder)
      const current = order.find((lane) => all.some((t) => (t.milestoneId ?? '') === lane.milestoneId && !complete(t)))
      scope = order.length ? all.filter((t) => current && (t.milestoneId ?? '') === current.milestoneId) : all
    }
    const synced = state.tickets.some((t) => t.projectId === cruise.projectId)
    if (synced && (cruise.scope === PROJECT_SCOPE ? all : scope).every(closed)) {
      actions.push({ type: 'finish', cruise })
      continue
    }
    let active = all.filter((t) => implementers(t, state.sessions).length > 0).length
    for (const ticket of scope) {
      if (closed(ticket)) continue
      const run = runOf.get(ticket.id)
      const settled = !run || state.now - run.updatedAt > SETTLE_MS
      if (hasOpenPr(ticket)) {
        const ours = run && (run.byCruise || run.rounds > 0)
        const due = run?.stage === 'implementing' || testIsStale(run, heads(ticket))
        if (ours && due && settled && quiet(ticket) && rabbitDone(ticket)) actions.push({ type: 'queue', ticket })
        continue
      }
      if (implementers(ticket, state.sessions).length || openBlockers(ticket).length || !settled) continue
      if (run?.stage === 'needs-you' || run?.stage === 'stopped') continue
      const untouched = ticket.stateType === 'backlog' || ticket.stateType === 'unstarted'
      if (!untouched && !run?.attempts && !run?.byCruise) continue
      if (run && run.attempts >= MAX_ATTEMPTS) {
        actions.push({ type: 'pause', cruise, reason: `${ticket.identifier}: ${MAX_ATTEMPTS} sessions ended without a pull request.` })
        break
      }
      if (active >= config.cruiseMaxSessions) continue
      actions.push({ type: 'start', ticket })
      active++
    }
  }
  return actions
}

/** The folder a test's screenshots are kept in, by its test key. */
export const shotsDir = (key: string) => path.join(config.dataDir, 'verify', key)

/** Writes the standing instructions for a verifier session, for the ticket or for one of its pull requests, and returns the file path. */
export function writeVerifierPrompt(ticket: Ticket, url = ''): string {
  const key = testKey(ticket.id, url)
  const shots = shotsDir(key)
  fs.rmSync(shots, { recursive: true, force: true })
  fs.mkdirSync(shots, { recursive: true })
  const file = path.join(config.dataDir, `verify-prompt-${key}.md`)
  const issue = `Linear issue ${ticket.identifier} "${ticket.title}" (${ticket.url})`
  const pr = ticket.prs.find((item) => item.url === url)
  const role = pr
    ? `You are the verifier for pull request ${pr.url} "${pr.title}", one of the pull requests of ${issue}. Another session wrote the code, and this folder is on that pull request's latest commit. Your only job is to check, by actually using the feature, that this pull request does its part of what the issue asks.`
    : `You are the verifier for ${issue}. Another session wrote the code in this folder and opened a pull request. Your only job is to check, by actually using the feature, that it does what the issue asks.`
  const criteria = pr
    ? "Read the issue in Linear and the pull request's description, and list what this pull request should make true: the issue's acceptance criteria it covers, and what its description says it does. Leave out what belongs to the issue's other pull requests."
    : 'Read the issue in Linear and list its acceptance criteria. If it has none, derive them from what the issue asks for.'
  fs.writeFileSync(
    file,
    `${role} You did not write this code: judge it against the issue, not against how it was built.

Steps:
1. ${criteria} If you cannot tell what to check, stop and report "unsure" with your question.
2. Start what you need from this folder with the repo's own dev command (see CLAUDE.md and README), so that you test the code in this folder. Do not test against a shared server, whatever the wall or other notes say about using one: it runs another branch, not the commit you are testing. Wall entries about shared servers are written for the sessions that build, so for you this step wins over them, and it is not a conflict to stop and ask about. A shared stand-in that holds none of the code under test, such as a database or a search engine, is fine to use. When a port you need is taken, leave what holds it running and start yours on a free port. What you start is temporary: stop all of it when you are done.
3. Use the feature the way a person would. For anything with a screen, drive it in Chrome with the browser tools: click, type, look at the result. For work with no screen (a table, an API route, a worker), check it directly: run the query, call the route, trigger the job.
4. Take a screenshot for each criterion you check in the browser and save it into ${shellPath(shots)} with a short file name.
5. Do not fix anything, and do not edit, commit, push, pull, stash or check out anything: the result only counts for the exact commit that is checked out now. If something fails, describe exactly what you did and what happened.

When you are done, write a JSON file and report it:
  {"verdict": "pass" | "fail" | "unsure", "summary": "one or two sentences", "criteria": [{"text": "the criterion", "result": "pass" | "fail" | "skipped", "note": "what you did and saw", "screenshot": "file name in the screenshot folder, if any"}]}
  node ${CLI} verdict <path to the JSON file>
Use "pass" only when every criterion you could check passed and none that matters was skipped. Use "unsure" when you could not check, and put your question in the summary.
After reporting, also post the same result as a comment on the pull request with gh pr comment${pr ? ` ${pr.url}` : ''}, stop anything you started, and end your turn.`,
  )
  return file
}

/** Turns a verifier's reported JSON into a stored report, rejecting anything malformed. */
export function parseVerdict(body: any): { verdict: NonNullable<Run['verdict']>; report: VerifyReport } {
  if (!['pass', 'fail', 'unsure'].includes(body?.verdict)) throw new Error('verdict must be pass, fail or unsure')
  const criteria = (Array.isArray(body.criteria) ? body.criteria : []).slice(0, 40).map((c: any) => ({
    text: String(c?.text ?? '').slice(0, 400),
    result: ['pass', 'fail', 'skipped'].includes(c?.result) ? c.result : 'skipped',
    note: c?.note ? String(c.note).slice(0, 1000) : undefined,
    screenshot: typeof c?.screenshot === 'string' && /^[\w.-]+$/.test(path.basename(c.screenshot)) ? path.basename(c.screenshot) : undefined,
  }))
  return { verdict: body.verdict, report: { summary: String(body.summary ?? '').slice(0, 1500), criteria } }
}

/** Describes a failed verification for the session that wrote the code; a test of one pull request is not run again on its own. */
export function failureMessage(ticket: Ticket, report: VerifyReport, url = ''): string {
  const failed = report.criteria.filter((c) => c.result === 'fail').map((c) => `- ${c.text}: ${c.note ?? 'failed'}`)
  const next = url ? 'Fix this and push to that pull request.' : 'Fix this and push to the same pull request. It will be tested again once you are done.'
  return `A separate session tested ${url || ticket.identifier} by using it, and it did not pass.\n${report.summary}\n${failed.join('\n')}\n${next}`
}

export const limits = { MAX_ROUNDS }
