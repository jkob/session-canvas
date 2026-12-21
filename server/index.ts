import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { WebSocket, WebSocketServer } from 'ws'
import type { BoardState, ClientMessage, Project, ServerMessage, Session, Ticket } from '../shared.ts'
import { ATTACHMENT_MAX_MB, ATTACHMENTS_TOTAL_MAX_MB, DEFAULT_WATCH_PROMPT, MODELS, atPrompt, hasSteward, prIsOpen, prSession, PROJECT_SCOPE, sessionMatchesTicket, stewardTarget, testKey, wallReplaces, watchRuns, withStewardBot } from '../shared.ts'
import { watchMessage, watchStep, type Local } from './watch.ts'
import { tidyListedAt, tidyMessage } from './tidy.ts'
import { config, expand, otherSessionFolder, projectRepo } from './config.ts'
import { failureMessage, heads, implementers, limits, openPr, parseVerdict, plan, shotsDir, writeVerifierPrompt, type Action } from './cruise.ts'
import { store } from './db.ts'
import { comment, mergeReadiness, refreshReadiness, refreshReviewRequests, reviewRequests } from './github.ts'
import { herdr, HerdrError } from './herdr.ts'
import { slashCommands } from './commands.ts'
import { claudeCommandLine, focusTerminalApp } from './platform.ts'
import { claimIssue, fetchIssueDetail, layoutProject, myActiveProjects, syncProject, viewer } from './linear.ts'
import { listSessions, transcriptPath } from './sessions.ts'
import { shareSoon, syncSharedWall, WALL_LIMITS, wallDocs, wallText } from './sharedwall.ts'
import { readFrom } from './transcript.ts'
import { makeRoomForPlans, parsePlan, plans, scopingPrompt } from './plan.ts'
import { closeLeftoverChecks, currentUsage, isUsageProbe, refreshUsage } from './usage.ts'
import { bossPrompt, projectOverview, ticketForFolder, wallContext } from './wall.ts'

const HISTORY_LIMIT = 400
const SYNC_EVERY_MS = 2 * 60 * 1000
const ALLOWED_KEYS = /^(enter|esc|escape|up|down|left|right|tab|space|backspace|shift\+tab|[a-z0-9])$/i

interface Client {
  socket: WebSocket
  watching: { sessionId: string; file: string | null; offset: number } | null
}

const clients = new Set<Client>()
let sessions: Session[] = []
let herdrError: string | null = null
let lastSessionsJson = ''

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message)
  }
}

const send = (client: Client, message: ServerMessage) => {
  if (client.socket.readyState === WebSocket.OPEN) client.socket.send(JSON.stringify(message))
}
const broadcast = (message: ServerMessage) => clients.forEach((client) => send(client, message))

const board = (): BoardState => ({
  projects: store.projects(),
  tickets: store.tickets().map((ticket) => ({
    ...ticket,
    prs: ticket.prs.map((pr) => ({ ...pr, merge: mergeReadiness(pr.url) })),
  })),
  edges: store.edges(),
  lanes: store.lanes(),
  wall: store.wall(),
  bossHistory: store.bosses().filter((boss) => boss.sessionId).map((boss) => boss.projectId),
  cruises: store.cruises(),
  runs: store.runs(),
  usage: currentUsage(),
  plans: plans(),
  defaultRepo: config.defaultRepo,
  linearConfigured: Boolean(config.linearApiKey),
  me: viewer.me,
  wallDocs: wallDocs(),
  reviewRequests: reviewRequests(),
  watches: store.watches(),
})
const broadcastBoard = () => broadcast({ type: 'board', board: board() })

async function pollSessions() {
  try {
    const seen = store.seen()
    sessions = (await listSessions()).filter((session) => !isUsageProbe(session.workspaceId)).map((session) =>
      session.status === 'done' && seen.get(session.terminalId) === session.stateSeq ? { ...session, status: 'idle' } : session,
    )
    for (const boss of store.bosses()) {
      const session = sessions.find((item) => item.terminalId === boss.terminalId)
      if (!session) continue
      session.bossProjectId = boss.projectId
      if (session.sessionId && session.sessionId !== boss.sessionId) store.setBoss(boss.projectId, boss.terminalId, session.sessionId)
    }
    for (const run of store.runs()) {
      const session = run.verifierTerminalId && sessions.find((item) => item.terminalId === run.verifierTerminalId)
      if (session) session.verifierTicketId = run.ticketId
    }
    herdrError = null
  } catch (err) {
    sessions = []
    herdrError = (err as Error).message
  }
  const json = JSON.stringify([sessions, herdrError])
  if (json !== lastSessionsJson) {
    lastSessionsJson = json
    broadcast({ type: 'sessions', sessions, herdrError })
  }
}

function pushTranscript(client: Client) {
  const watch = client.watching
  if (!watch) return
  const first = watch.file === null
  watch.file ??= transcriptPath(watch.sessionId)
  if (!watch.file || !fs.existsSync(watch.file)) {
    watch.file = null
    return
  }
  const { items, offset } = readFrom(watch.file, watch.offset)
  watch.offset = offset
  if (first) send(client, { type: 'transcript', sessionId: watch.sessionId, reset: true, items: items.slice(-HISTORY_LIMIT) })
  else if (items.length) send(client, { type: 'transcript', sessionId: watch.sessionId, reset: false, items })
}

let syncing: Promise<void> | null = null

async function syncOnce() {
  if (!config.linearApiKey) throw new HttpError(400, 'LINEAR_API_KEY is not set in .env')
  const wanted = await myActiveProjects()
  const wantedIds = new Set(wanted.map((p) => p.id))
  for (const area of store.projects()) {
    if (!area.linearProjectId || !wantedIds.has(area.linearProjectId)) store.deleteProject(area.id)
  }
  for (const linear of wanted) {
    const areas = store.projects()
    const area =
      areas.find((p) => p.linearProjectId === linear.id) ??
      store.createProject({
        name: linear.name,
        linearProjectId: linear.id,
        linearUrl: linear.url,
        repoPath: null,
        x: 40,
        y: Math.max(40, ...areas.map((p) => p.y + p.h + 80)),
        w: 560,
        h: 320,
      })
    store.updateProject(area.id, { name: linear.name })
    try {
      await syncProject(area.id)
    } catch (err) {
      console.error(`Linear sync failed for "${linear.name}":`, (err as Error).message)
    }
    await syncSharedWall(store.project(area.id)).catch((err) => console.error(`Sharing the wall failed for "${linear.name}":`, (err as Error).message))
  }
  broadcastBoard()
  refreshPullRequests()
}

function refreshPullRequests() {
  const urls = store.tickets().flatMap((ticket) => ticket.prs.map((pr) => pr.url))
  refreshReadiness(urls).then((changed) => changed && broadcastBoard())
  refreshReviewRequests().then((changed) => changed && broadcastBoard())
}

function syncAll(): Promise<void> {
  syncing ??= syncOnce().finally(() => (syncing = null))
  return syncing
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 10000 }).trim()

/** Returns the commit a folder is on, or why it cannot be tested as the pull request's latest commit. */
function testableCommit(ticket: Ticket, cwd: string, url: string): { sha: string } | { problem: string } {
  const sha = git(cwd, 'rev-parse', 'HEAD')
  const latest = heads(ticket, url)
  if (!latest.length) return { problem: 'GitHub did not report the pull request\'s latest commit. Test again in a minute.' }
  if (git(cwd, 'status', '--porcelain', '--untracked-files=no')) {
    return { problem: 'The folder has uncommitted changes, so there is no single commit to test. Commit and push them, then test again.' }
  }
  if (!latest.includes(sha)) {
    return { problem: `The folder is on commit ${sha.slice(0, 7)}, which is not the pull request's latest (${latest[0].slice(0, 7)}). Push or pull, then test again.` }
  }
  return { sha }
}

function implementPrompt(ticketId: number, template = config.startPrompt) {
  const ticket = store.ticket(ticketId)
  if (!ticket) throw new HttpError(404, 'Ticket not found')
  return template
    .replaceAll('{identifier}', ticket.identifier)
    .replaceAll('{title}', ticket.title)
    .replaceAll('{url}', ticket.url)
}

/** Assigns a ticket to the user and marks it started in Linear before work starts on it, and refuses when someone else has it unless the user takes it over. */
async function claimTicket(ticket: Ticket, takeOver = false) {
  const { assignee, state, taken } = await claimIssue(ticket.linearId, takeOver)
  store.setAssignee(ticket.id, assignee)
  store.setState(ticket.id, state)
  broadcastBoard()
  if (taken) throw new HttpError(409, `${ticket.identifier} is assigned to ${assignee!.name}`, 'assigned')
}

/** The model for a session the canvas starts, so a /model in one session, which changes Claude Code's default, does not decide it. */
function modelArgs(): string[] {
  const model = store.settings().sessionModel
  return model ? ['--model', model] : []
}

async function startTicketSession(ticketId: number, implement: boolean, promptTemplate = config.startPrompt, takeOver = false) {
  const ticket = store.ticket(ticketId)
  if (!ticket) throw new HttpError(404, 'Ticket not found')
  const project = store.project(ticket.projectId)
  const repo = projectRepo(project.repoPath)
  if (!repo || !fs.existsSync(repo)) throw new HttpError(400, repo ? `Repo folder does not exist: ${repo}` : 'No repo folder: set DEFAULT_REPO in .env, or a folder on the project')
  if (implementers(ticket, sessions).length) {
    throw new HttpError(409, `${ticket.identifier} already has a session`)
  }
  await claimTicket(ticket, takeOver)
  const branch = ticket.branchName ?? ticket.identifier.toLowerCase()
  const params = { cwd: repo, branch, label: ticket.identifier, focus: false, trust_repository: true }
  let created
  try {
    created = await herdr('worktree.create', params, 60000)
  } catch (err) {
    if (!(err instanceof HerdrError)) throw err
    created = await herdr('worktree.open', params, 60000).catch(() => {
      throw err
    })
  }
  if ((await listSessions()).some((session) => session.workspaceId === created.root_pane.workspace_id)) {
    throw new HttpError(409, `${ticket.identifier} already has a session open in herdr`)
  }
  await herdr('pane.send_input', {
    pane_id: created.root_pane.pane_id,
    text: claudeCommandLine(
      { env: [config.sessionEnv], command: config.claudeCmd, args: [...modelArgs(), ...(implement ? [{ quote: implementPrompt(ticketId, promptTemplate) }] : [])] },
      config.dataDir,
    ),
    keys: ['enter'],
  })
  return { paneId: created.root_pane.pane_id, path: created.worktree?.path ?? created.root_pane.cwd }
}

/** True when a folder is a checkout of the repository a pull request is in. */
function holdsPullRequest(cwd: string, url: string): boolean {
  const slug = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url)?.[1].toLowerCase()
  try {
    const origin = git(cwd, 'remote', 'get-url', 'origin').toLowerCase().replace(/\/$/, '').replace(/\.git$/, '')
    return Boolean(slug) && (origin.endsWith(`/${slug}`) || origin.endsWith(`:${slug}`))
  } catch {
    return false
  }
}

const gitSlow = (cwd: string, ...args: string[]) =>
  new Promise<void>((resolve, reject) => execFile('git', ['-C', cwd, ...args], { timeout: 60000 }, (err) => (err ? reject(err) : resolve())))

/** Opens a folder of its own for a pull request's test, on a branch only the test uses, so the pull request's branch stays free for its session. */
async function openTestFolder(repo: string | null, ticket: Ticket, url: string, number: number | null, label: string) {
  const sha = mergeReadiness(url)?.headSha
  if (!sha || !number) return { problem: "GitHub did not report the pull request's latest commit. Test again in a minute." }
  if (!repo || !holdsPullRequest(repo, url)) {
    return { problem: "This pull request is in another repository than the project's folder. Open a session on its branch, then test again." }
  }
  await gitSlow(repo, 'fetch', 'origin', `pull/${number}/head`).catch(() => {})
  const params = { cwd: repo, branch: `canvas-test/${testKey(ticket.id, url)}`, label, focus: false, trust_repository: true }
  const opened = await herdr('worktree.open', params, 60000).catch(() => herdr('worktree.create', { ...params, base: sha }, 60000))
  return { opened, sha }
}

/** Starts the verifier for a ticket's own test, or with a pull request's address for the test of that pull request. */
async function startVerifier(ticketId: number, url: string) {
  const ticket = store.ticket(ticketId)
  if (!ticket) return
  const project = store.project(ticket.projectId)
  const repo = projectRepo(project.repoPath)
  await refreshReadiness(ticket.prs.map((pr) => pr.url))
  const pr = openPr(ticket, url)
  if (url && !pr) return store.saveRun(ticketId, { stage: 'stopped', note: 'The pull request was merged or closed before it was tested.' }, url)
  // The last test's session may still be open, in the folder this one needs.
  const last = sessions.find((item) => item.terminalId === store.run(ticketId, url)?.verifierTerminalId)
  if (last) await herdr('workspace.close', { workspace_id: last.workspaceId }).catch(() => {})
  const own = implementers(ticket, sessions)
  const prBranch = mergeReadiness(url)?.headBranch
  // A pull request is tested in the session's folder when that is on its branch, and otherwise in a folder of its own.
  const author = url ? own.find((item) => item.gitBranch !== null && item.gitBranch === prBranch) : own[0]
  const label = `Verify ${ticket.identifier}${pr ? ` #${pr.number ?? ''}` : ''}`
  let pane
  let commit: { sha: string } | { problem: string } | null = author ? testableCommit(ticket, author.cwd, url) : null
  if (author && commit && 'sha' in commit) {
    pane = (await herdr('workspace.create', { cwd: author.cwd, label, focus: false })).root_pane
  } else if (!author) {
    const params = { cwd: repo, branch: ticket.branchName ?? ticket.identifier.toLowerCase(), label, focus: false, trust_repository: true }
    const folder = pr
      ? await openTestFolder(repo, ticket, url, pr.number, label)
      : { opened: await herdr('worktree.open', params, 60000).catch(() => herdr('worktree.create', params, 60000)), sha: null }
    if ('problem' in folder) commit = folder
    else {
      const { opened } = folder
      pane = opened.root_pane
      const dir = opened.worktree?.path ?? opened.root_pane.cwd
      // Opening a folder that is already open hands back its workspace, which is another session's to keep.
      if ((await listSessions()).some((session) => session.workspaceId === opened.root_pane.workspace_id)) {
        commit = { problem: 'Another session is open in the folder this test runs in. Close it, then test again.' }
      } else {
        // A folder from an earlier test is still on the commit that test was of, with whatever that test left changed.
        if (folder.sha) await gitSlow(dir, 'reset', '--hard', folder.sha).catch(() => {})
        commit = testableCommit(ticket, dir, url)
        if ('problem' in commit) await herdr('workspace.close', { workspace_id: pane.workspace_id }).catch(() => {})
      }
    }
  }
  // The user may have stopped the test while its folder was being opened.
  const stopped = store.run(ticketId, url)?.stage !== 'queued'
  if (!commit || 'problem' in commit) return stopped ? undefined : store.saveRun(ticketId, { stage: 'needs-you', note: commit?.problem ?? null }, url)
  if (stopped) return void herdr('workspace.close', { workspace_id: pane.workspace_id }).catch(() => {})
  const promptFile = writeVerifierPrompt(ticket, url)
  const created = { root_pane: pane }
  store.saveRun(ticketId, { stage: 'verifying', testedSha: commit.sha, verifierTerminalId: created.root_pane.terminal_id, verdict: null, report: null, note: null }, url)
  await herdr('pane.send_input', {
    pane_id: created.root_pane.pane_id,
    text: claudeCommandLine(
      {
        env: [`SESSION_CANVAS_VERIFY=${ticketId}`, `SESSION_CANVAS_VERIFY_KEY=${testKey(ticketId, url)}`],
        command: config.claudeCmd,
        args: [
          ...modelArgs(),
          '--name',
          { quote: label },
          '--append-system-prompt',
          { fileContents: promptFile },
          { quote: `${label} now, following your instructions.` },
        ],
      },
      config.dataDir,
    ),
    keys: ['enter'],
  })
}

function closeVerifier(terminalId: string | null, again = true) {
  const session = sessions.find((item) => item.terminalId === terminalId)
  if (session) herdr('workspace.close', { workspace_id: session.workspaceId }).catch(() => {})
  // A verifier that has just started is not in the session list yet.
  else if (terminalId && again) setTimeout(() => closeVerifier(terminalId, false), 10 * 1000)
}

const VERIFIER_LINGERS_MS = 3 * 60 * 1000
/** Closes a verifier that has reported, once it has been quiet for a while, so the user can still ask it about its result. */
function closeVerifierLater(terminalId: string | null) {
  setTimeout(() => {
    const session = sessions.find((item) => item.terminalId === terminalId)
    const busy = session && (session.status === 'working' || session.status === 'blocked' || Date.now() - (session.updatedAt ?? 0) < VERIFIER_LINGERS_MS)
    if (busy) closeVerifierLater(terminalId)
    else closeVerifier(terminalId)
  }, VERIFIER_LINGERS_MS)
}

async function perform(action: Action) {
  switch (action.type) {
    case 'start': {
      const attempts = (store.run(action.ticket.id)?.attempts ?? 0) + 1
      store.saveRun(action.ticket.id, { stage: 'implementing', attempts, byCruise: true })
      await startTicketSession(action.ticket.id, true, config.cruisePrompt)
      return
    }
    case 'queue':
      return store.saveRun(action.ticket.id, { stage: 'queued' })
    case 'verify':
      return startVerifier(action.ticket.id, action.url)
    case 'give-up': {
      closeVerifier(store.run(action.ticket.id, action.url)?.verifierTerminalId ?? null)
      return store.saveRun(action.ticket.id, { stage: action.stage ?? 'needs-you', note: action.note }, action.url)
    }
    case 'pause':
      return store.setCruise(action.cruise.projectId, action.cruise.scope, 'paused', action.reason)
    case 'finish':
      return store.setCruise(action.cruise.projectId, action.cruise.scope, null)
  }
}

let cruising = false
async function cruiseTick() {
  if (cruising || herdrError) return
  cruising = true
  try {
    const actions = plan({
      now: Date.now(),
      sessions,
      tickets: store.tickets(),
      edges: store.edges(),
      lanes: store.lanes(),
      cruises: store.cruises(),
      runs: store.runs(),
      me: viewer.me,
    })
    for (const action of actions) {
      await perform(action).catch((err) => {
        console.error(`Cruise could not ${action.type}:`, (err as Error).message)
        // Someone else took the ticket since the last sync: undo the attempt, and the next plan leaves the ticket alone.
        if ((err as HttpError).code === 'assigned' && action.type === 'start') {
          const run = store.run(action.ticket.id)
          if (run) store.saveRun(action.ticket.id, { attempts: Math.max(0, run.attempts - 1) })
          return
        }
        if (action.type === 'start' || action.type === 'verify') {
          const note = `Could not ${action.type === 'start' ? 'start a session' : 'start the verifier'}: ${(err as Error).message}`
          store.saveRun(action.ticket.id, { stage: 'needs-you', note }, action.type === 'verify' ? action.url : '')
        }
      })
    }
    if (actions.length) {
      broadcastBoard()
      pollSessions()
    }
  } finally {
    cruising = false
  }
}

/** Where a session's folder stands against the pull request's branch as last pushed or fetched, or null when it is on another branch or that branch was never pushed from here. */
function localCommits(session: Session, branch: string | undefined): Local | null {
  if (!branch || session.gitBranch !== branch) return null
  const read = (...args: string[]) => execFileSync('git', ['-C', session.cwd, ...args], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    return { head: read('rev-parse', 'HEAD'), ahead: Number(read('rev-list', '--count', `refs/remotes/origin/${branch}..HEAD`)) }
  } catch {
    return null
  }
}

const RABBIT_UNASKED = ['skipped', 'stalled']
const NUDGE_LANDS_MS = 20 * 1000
const GONE_MS = 2 * 60 * 1000
const ASK_AGAIN_MS = 5 * 60 * 1000
// Kept in memory: how long a watch's session has been missing, and when asking for a review or typing into the session last failed.
const goneSince = new Map<string, number>()
const askFailedAt = new Map<string, number>()
const nudgeFailedAt = new Map<string, number>()
const NUDGE_AGAIN_MS = 60 * 1000

let watchTicking = false
/** Runs the canvas's own watches: sends a session at its prompt back to a pull request that needs work, and hands the pull request to the user when the session leaves it. */
async function watchTick() {
  if (watchTicking || herdrError) return
  watchTicking = true
  try {
    const settings = store.settings()
    const now = Date.now()
    let changed = false
    const rows = store.watchRows().filter((watch) => watch.kind === 'canvas')
    // A session with several watches is sent back to one pull request at a time.
    const nudgedAt = new Map<string, number>()
    for (const watch of rows) nudgedAt.set(watch.terminalId, Math.max(watch.nudgedAt, nudgedAt.get(watch.terminalId) ?? 0))
    for (const watch of rows) {
      const merge = mergeReadiness(watch.url)
      const session = sessions.find((item) => item.terminalId === watch.terminalId)
      if (session) goneSince.delete(watch.url)
      else if (!goneSince.has(watch.url)) goneSince.set(watch.url, now)
      // A closed session ends its watch, once it has stayed away long enough not to be a hiccup in herdr's list.
      const gone = !session && now - goneSince.get(watch.url)! > GONE_MS
      if (gone || merge?.state === 'merged' || merge?.state === 'closed') {
        store.endWatch(watch.url)
        goneSince.delete(watch.url)
        changed = true
        continue
      }
      if (!merge || !session) continue
      // CodeRabbit reviews a commit it skipped or missed only when asked, once for each commit.
      const unasked = /^coderabbitai$/i.test(settings.stewardBot) && merge.headSha && watch.askedSha !== merge.headSha && RABBIT_UNASKED.includes(merge.rabbit?.verdict ?? '')
      if (unasked && now - (askFailedAt.get(watch.url) ?? 0) > ASK_AGAIN_MS) {
        try {
          await comment(watch.url, '@coderabbitai review')
          store.setWatchAsked(watch.url, merge.headSha!)
          refreshPullRequests()
        } catch (err) {
          askFailedAt.set(watch.url, now)
          console.error('Could not ask CodeRabbit for a review:', (err as Error).message)
        }
      }
      if (!atPrompt(session)) {
        // The session is at work again, so whatever it left is no longer waiting for the user.
        if (session.status === 'working' && watch.stuck) {
          store.setWatchStuck(watch.url, null)
          changed = true
        }
        continue
      }
      if (now - nudgedAt.get(watch.terminalId)! < NUDGE_LANDS_MS || now - (nudgeFailedAt.get(watch.url) ?? 0) < NUDGE_AGAIN_MS) continue
      const step = watchStep(watch, merge, () => localCommits(session, merge.headBranch), session.updatedAt ?? 0, now)
      if (step.type === 'nudge') {
        try {
          await herdr('agent.prompt', { target: session.paneId, text: watchMessage(watch.url, step.points, settings.stewardBot, settings.watchPrompt) })
        } catch (err) {
          // After a timeout the message may still arrive, and sending it twice would start two turns.
          if (!(err instanceof HerdrError && (err.code === 'timeout' || err.code === 'bad_reply'))) {
            nudgeFailedAt.set(watch.url, now)
            console.error(`The watch on ${watch.url} could not reach its session:`, (err as Error).message)
            continue
          }
        }
        store.watchNudged(watch.url, step.key)
        nudgedAt.set(watch.terminalId, now)
        changed = true
      } else if (step.type === 'settle' && step.stuck !== watch.stuck) {
        store.setWatchStuck(watch.url, step.stuck)
        changed = true
      }
    }
    if (changed) broadcastBoard()
  } finally {
    watchTicking = false
  }
}

async function recordVerdict(ticketId: number, key: string | null, body: unknown) {
  const ticket = store.ticket(ticketId)
  // An earlier test's session stays open for a while, so a result only counts for the test its session was started for.
  const run = store.runs().find((item) => item.ticketId === ticketId && item.stage === 'verifying' && (key === null || testKey(ticketId, item.url) === key))
  if (!ticket || !run) throw new HttpError(409, 'This test is no longer running, so its result was not recorded')
  const { url } = run
  const { verdict, report } = parseVerdict(body)
  const terminalId = run.verifierTerminalId
  closeVerifierLater(terminalId)
  if (verdict === 'pass') {
    const folder = sessions.find((item) => item.terminalId === terminalId)?.cwd
    if (folder && git(folder, 'rev-parse', 'HEAD') !== run.testedSha) {
      return store.saveRun(ticketId, { stage: 'queued', verdict, report, note: 'The code changed while it was being tested, so it is being tested again.' }, url)
    }
    return store.saveRun(ticketId, { stage: 'verified', verdict, report, note: null }, url)
  }
  if (verdict === 'unsure') return store.saveRun(ticketId, { stage: 'needs-you', verdict, report, note: report.summary }, url)
  const rounds = run.rounds + 1
  const own = implementers(ticket, sessions)
  const author = url ? prSession(own, mergeReadiness(url)?.headBranch) : own[0]
  if (rounds >= limits.MAX_ROUNDS || !author) {
    const note = author ? `Failed testing ${rounds} times.` : 'Failed testing, and the session that wrote the code is no longer running.'
    return store.saveRun(ticketId, { stage: 'needs-you', verdict, report, rounds, note }, url)
  }
  store.saveRun(ticketId, { stage: 'implementing', verdict, report, rounds, note: 'Failed testing; sent back to the session to fix.' }, url)
  await herdr('agent.prompt', { target: author.paneId, text: failureMessage(ticket, report, url) })
}

/** The ticket and, when the request names one, the open pull request a test request is about. */
function testTarget(id: string | undefined, body: any): { ticket: Ticket; url: string } {
  const ticket = store.ticket(Number(id))
  if (!ticket) throw new HttpError(404, 'Ticket not found')
  const url = typeof body.url === 'string' ? body.url : ''
  if (url && !openPr(ticket, url)) throw new HttpError(404, 'This ticket has no open pull request at that address')
  return { ticket, url }
}

/** The user as the author of a wall entry they write or confirm. */
const author = () => ({ authorId: viewer.me?.id ?? null, authorName: viewer.me?.name ?? null })

/** Resolves which project a wall request is about: a project boss names it, a ticket session is matched by folder. */
function wallProject(projectId: unknown, cwd: unknown): { project: Project; source: string } | null {
  const named = projectId ? store.project(Number(projectId)) : undefined
  if (named) return { project: named, source: 'Project boss' }
  const ticket = ticketForFolder(String(cwd ?? ''), sessions.filter((s) => s.bossProjectId === null))
  return ticket ? { project: store.project(ticket.projectId), source: ticket.identifier } : null
}

async function startBoss(projectId: number, scoping = false) {
  const project = store.project(projectId)
  if (!project) throw new HttpError(404, 'Project not found')
  if (sessions.some((session) => session.bossProjectId === projectId)) throw new HttpError(409, 'The project boss is already running')
  const repo = projectRepo(project.repoPath)
  if (!repo || !fs.existsSync(repo)) throw new HttpError(400, repo ? `Repo folder does not exist: ${repo}` : 'No repo folder: set DEFAULT_REPO in .env, or a folder on the project')
  const previous = store.bosses().find((boss) => boss.projectId === projectId)?.sessionId
  const resume = previous && transcriptPath(previous) ? ['--resume', previous] : []
  const promptFile = path.join(config.dataDir, `boss-prompt-${projectId}.md`)
  fs.writeFileSync(promptFile, bossPrompt(project) + (scoping ? scopingPrompt() : ''))
  const created = await herdr('workspace.create', { cwd: repo, label: `Boss: ${project.name}`.slice(0, 40), focus: false })
  store.setBoss(projectId, created.root_pane.terminal_id, previous ?? null)
  await herdr('pane.send_input', {
    pane_id: created.root_pane.pane_id,
    text: claudeCommandLine(
      {
        env: [`SESSION_CANVAS_PROJECT=${projectId}`],
        command: config.claudeCmd,
        args: [
          ...resume,
          '--name',
          { quote: `Boss: ${project.name}` },
          '--append-system-prompt',
          { fileContents: promptFile },
          ...(scoping ? ['--model', config.scopeModel, '--effort', config.scopeEffort, { quote: 'Scope this project now, following your instructions.' }] : resume.length ? [] : modelArgs()),
        ],
      },
      config.dataDir,
    ),
    keys: ['enter'],
  })
  return { paneId: created.root_pane.pane_id, resumed: resume.length > 0 }
}

/** Starts a plain Claude session that belongs to no ticket or project. */
async function startOtherSession() {
  const folder = otherSessionFolder()
  if (!fs.existsSync(folder)) throw new HttpError(400, `Folder does not exist: ${folder}. Set OTHER_SESSION_DIR in .env.`)
  const created = await herdr('workspace.create', { cwd: folder, label: 'Other session', focus: false })
  await herdr('pane.send_input', {
    pane_id: created.root_pane.pane_id,
    text: claudeCommandLine({ env: [], command: config.claudeCmd, args: modelArgs() }, config.dataDir),
    keys: ['enter'],
  })
  return { paneId: created.root_pane.pane_id, path: folder }
}

const ATTACHMENT_KEEP_MS = 30 * 24 * 60 * 60 * 1000
const attachmentsDir = path.join(config.dataDir, 'attachments')

function pruneAttachments() {
  if (!fs.existsSync(attachmentsDir)) return
  for (const name of fs.readdirSync(attachmentsDir)) {
    const file = path.join(attachmentsDir, name)
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > ATTACHMENT_KEEP_MS) fs.rmSync(file, { force: true })
    } catch {}
  }
}

/** Writes files attached to a message into data/attachments and returns their paths, for the session to open. */
function saveAttachments(list: unknown): string[] {
  if (list == null || (Array.isArray(list) && !list.length)) return []
  if (!Array.isArray(list) || list.some((item) => typeof item?.name !== 'string' || typeof item?.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(item.data))) {
    throw new HttpError(400, 'Attachments must be a list of { name, data } with base64 data')
  }
  const tooBig = list.find((item) => Buffer.byteLength(item.data, 'base64') > ATTACHMENT_MAX_MB * 1024 * 1024)
  if (tooBig) throw new HttpError(413, `${tooBig.name} is larger than ${ATTACHMENT_MAX_MB} MB`)
  fs.mkdirSync(attachmentsDir, { recursive: true })
  pruneAttachments()
  return list.map((item: { name: string; data: string }) => {
    const { name } = item
    const bytes = Buffer.from(item.data, 'base64')
    const safeName = name.replace(/[^\w.-]+/g, '-').slice(-80) || 'file'
    const file = path.join(attachmentsDir, `${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${safeName}`)
    fs.writeFileSync(file, bytes)
    return file
  })
}

/** Records the watch a /steward typed in the sidebar starts. */
function recordTypedWatch(session: Session | undefined, line: string) {
  const target = stewardTarget(line)
  if (target === null || !session || !hasSteward(session.claudeVersion)) return
  // A pull request address may carry more than the pull request itself, such as /files or a comment anchor.
  const wanted = /^https?:\/\/[^?#]*?\/pull\/\d+/.exec(target)?.[0] ?? `/pull/${target.replace('#', '')}`
  for (const ticket of store.tickets()) {
    // The session list is rebuilt every second, so sessions are compared by pane, not by object.
    const own = implementers(ticket, sessions)
    if (!own.some((item) => item.paneId === session.paneId)) continue
    const pr = ticket.prs.find((item) => {
      const merge = mergeReadiness(item.url)
      if (!prIsOpen({ ...item, merge })) return false
      return target ? item.url.endsWith(wanted) : prSession(own, merge?.headBranch)?.paneId === session.paneId
    })
    if (!pr) continue
    store.setWatch(pr.url, session)
    broadcastBoard()
    return
  }
}

const tidyStartedAt = new Map<number, number>()

function requirePane(paneId: string) {
  if (!sessions.some((session) => session.paneId === paneId)) throw new HttpError(404, 'Session not found')
  return paneId
}

async function route(method: string, path: string, query: URLSearchParams, body: any): Promise<unknown> {
  const parts = path.split('/').filter(Boolean).slice(1).map(decodeURIComponent)
  const [resource, id, action] = parts
  const key = `${method} ${resource}${id ? '/:id' : ''}${action ? `/${action}` : ''}`

  switch (key) {
    case 'GET board':
      return board()
    case 'GET sessions':
      return { sessions, herdrError }
    case 'GET wall/:id': {
      if (id !== 'context' && id !== 'overview') break
      const target = wallProject(query.get('project'), query.get('cwd'))
      if (id === 'overview') {
        if (!target) throw new HttpError(404, 'This session does not belong to a project on the canvas')
        return { text: projectOverview(target.project, sessions) }
      }
      if (!target) return { text: '' }
      return { text: wallContext(target.project, query.get('session'), query.get('event') ?? 'SessionStart') }
    }
    case 'POST wall': {
      const text = wallText
      const kind = body.kind === 'reminder' ? 'reminder' : 'decision'
      const answer = text(body.answer, WALL_LIMITS.answer)
      const question = kind === 'decision' ? text(body.question, WALL_LIMITS.question) : null
      if (kind === 'decision' ? !question : !answer) throw new HttpError(400, 'Write the text first')
      if (!store.project(Number(body.projectId))) throw new HttpError(404, 'Project not found')
      store.addWallEntry({
        projectId: Number(body.projectId), kind, question, answer, why: text(body.why, WALL_LIMITS.why),
        status: answer ? 'active' : 'open', source: 'you', replacedBy: null, ...author(),
      })
      broadcastBoard()
      shareSoon(Number(body.projectId), broadcastBoard)
      return { ok: true }
    }
    case 'POST wall/:id': {
      if (id === 'merge') {
        const project = store.project(Number(body.project))
        if (!project || !sessions.some((s) => s.bossProjectId === project.id)) throw new HttpError(403, 'Only a running project boss can suggest a merge')
        const answer = wallText(body.text, WALL_LIMITS.answer)
        const ids: number[] = Array.isArray(body.replaces) ? [...new Set<number>(body.replaces.map(Number))] : []
        if (!answer || !ids.length) throw new HttpError(400, 'A merge needs the new text and --replaces with the numbers of the entries it replaces')
        const pending = store.wall().filter((other) => other.projectId === project.id && other.status === 'proposed').flatMap(wallReplaces)
        for (const replaced of ids) {
          const entry = store.wallEntry(replaced)
          if (!entry || entry.projectId !== project.id || entry.status !== 'active') throw new HttpError(400, `There is no live entry ${replaced} on this wall`)
          if (entry.kind !== 'reminder') throw new HttpError(400, `Entry ${replaced} is a decision. Only reminders are merged; post a conflict between decisions as a question.`)
          if (pending.includes(replaced)) throw new HttpError(400, `Entry ${replaced} is already in a suggestion that waits for the user. Put each entry in one suggestion only.`)
          if (entry.arrivedAt > tidyListedAt(project.id)) throw new HttpError(409, `Entry ${replaced} changed after the list you read was written. Leave it out, or ask the user to tidy again.`)
        }
        store.addWallEntry({ projectId: project.id, kind: 'reminder', question: null, answer, why: wallText(body.why, WALL_LIMITS.why), status: 'proposed', source: 'Project boss', replacedBy: null, replaces: JSON.stringify(ids) })
        broadcastBoard()
        return { ok: true, posted: 'suggestion' }
      }
      if (id === 'decide' || id === 'remind') {
        const project = store.project(Number(body.project))
        if (!project || !sessions.some((s) => s.bossProjectId === project.id)) throw new HttpError(403, 'Only a running project boss can write to the wall directly')
        const words = wallText
        const [question, answer] = id === 'decide' ? [words(body.text, WALL_LIMITS.question), words(body.answer, WALL_LIMITS.answer)] : [null, words(body.text, WALL_LIMITS.answer)]
        if (!answer || (id === 'decide' && !question)) throw new HttpError(400, id === 'decide' ? 'A decision needs a question and an --answer' : 'Nothing to post')
        store.addWallEntry({ projectId: project.id, kind: id === 'decide' ? 'decision' : 'reminder', question, answer, why: words(body.why, WALL_LIMITS.why), status: 'active', source: 'Project boss', replacedBy: null, ...author() })
        broadcastBoard()
        shareSoon(project.id, broadcastBoard)
        return { ok: true, posted: id === 'decide' ? 'decision' : 'reminder' }
      }
      if (id !== 'ask' && id !== 'propose') break
      const target = wallProject(body.project, body.cwd)
      if (!target) throw new HttpError(404, 'This folder does not belong to a ticket on the canvas')
      const ticket = { projectId: target.project.id, identifier: target.source }
      const words = wallText(body.text, WALL_LIMITS.question)
      if (!words) throw new HttpError(400, 'Nothing to post')
      const why = wallText(body.why, WALL_LIMITS.why)
      store.addWallEntry(
        id === 'ask'
          ? { projectId: ticket.projectId, kind: 'decision', question: words, answer: null, why: null, status: 'open', source: ticket.identifier, replacedBy: null, ...author() }
          : { projectId: ticket.projectId, kind: 'reminder', question: null, answer: words, why, status: 'proposed', source: ticket.identifier, replacedBy: null },
      )
      broadcastBoard()
      if (id === 'ask') shareSoon(ticket.projectId, broadcastBoard)
      return { ok: true, posted: id === 'ask' ? 'question' : 'suggestion' }
    }
    case 'PATCH wall/:id': {
      const entry = store.wallEntry(Number(id))
      // A removed entry, perhaps removed on another canvas while it was open in a dialog here, is not brought back by saving it.
      if (!entry || entry.status === 'superseded' || entry.status === 'removed') throw new HttpError(404, 'This entry was removed')
      const text = (value: unknown, fallback: string | null, max: number) =>
        value === undefined ? fallback : typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null
      const next = {
        kind: entry.kind,
        question: text(body.question, entry.question, WALL_LIMITS.question),
        answer: text(body.answer, entry.answer, WALL_LIMITS.answer),
        why: text(body.why, entry.why, WALL_LIMITS.why),
      }
      // Only reminders are merged, so a suggestion that replaces some stays a reminder.
      if (entry.status === 'proposed' && wallReplaces(entry).length) next.question = null
      if (next.question && entry.kind === 'reminder' && entry.status === 'proposed') next.kind = 'decision'
      if (next.kind === 'decision' ? !next.question : !next.answer) throw new HttpError(400, 'Write the text first')
      // A tidying suggestion replaces reminders as they were when it was written: one that has changed since may say something it leaves out, and one that is gone was dealt with another way.
      const replaces = entry.status === 'proposed' ? wallReplaces(entry) : []
      const replaced = replaces.flatMap((other) => store.wallEntry(other) ?? []).filter((other) => other.status === 'active')
      if (replaced.length < replaces.length) throw new HttpError(409, 'A reminder this would replace is no longer on the wall. Dismiss the suggestion and tidy the wall again.')
      const changed = replaced.find((other) => other.arrivedAt > entry.createdAt)
      if (changed) throw new HttpError(409, `"${(changed.answer ?? '').slice(0, 80)}" changed after this was suggested. Dismiss the suggestion and tidy the wall again.`)
      if (entry.status === 'active' && entry.answer && next.answer && next.answer !== entry.answer) {
        const old = store.addWallEntry({ ...entry, status: 'superseded', replacedBy: entry.id, sharedId: null }, entry.updatedAt)
        if (!old) throw new HttpError(500, 'Could not keep the earlier answer')
      }
      store.updateWallEntry(entry.id, { ...next, status: next.answer ? 'active' : 'open', ...author() })
      if (next.answer) for (const other of replaced) store.deleteWallEntry(other.id, author())
      broadcastBoard()
      shareSoon(entry.projectId, broadcastBoard)
      return { ok: true }
    }
    case 'DELETE wall/:id': {
      const entry = store.wallEntry(Number(id))
      store.deleteWallEntry(Number(id), author())
      broadcastBoard()
      if (entry) shareSoon(entry.projectId, broadcastBoard)
      return { ok: true }
    }
    case 'POST usage':
      await refreshUsage()
      broadcastBoard()
      return { ok: true }
    case 'POST sync':
      await syncAll()
      return { ok: true }
    case 'PATCH projects/:id':
      store.updateProject(Number(id), {
        repoPath: body.repoPath === undefined ? undefined : body.repoPath?.trim() || null,
        x: body.x,
        y: body.y,
        w: body.w,
        h: body.h,
        onlyMine: typeof body.onlyMine === 'boolean' ? body.onlyMine : undefined,
      })
      broadcastBoard()
      return store.project(Number(id))
    case 'POST projects/:id/cruise': {
      const scope = typeof body.scope === 'string' ? body.scope : PROJECT_SCOPE
      if (!store.project(Number(id))) throw new HttpError(404, 'Project not found')
      if (body.on) {
        for (const ticket of store.projectTickets(Number(id))) {
          const run = store.run(ticket.id)
          if (run && run.stage === 'implementing' && run.attempts) store.saveRun(ticket.id, { attempts: 0 })
        }
      }
      store.setCruise(Number(id), scope, body.on ? 'on' : null)
      broadcastBoard()
      return { ok: true }
    }
    case 'POST tickets/:id/verify': {
      const { ticket, url } = testTarget(id, body)
      if (store.run(ticket.id, url)?.stage === 'verifying') throw new HttpError(409, 'This is being tested right now')
      store.saveRun(ticket.id, { stage: 'queued', rounds: 0, note: null }, url)
      broadcastBoard()
      return { ok: true }
    }
    case 'POST tickets/:id/verified':
    {
      const { ticket, url } = testTarget(id, body)
      if (store.run(ticket.id, url)?.stage === 'verifying') throw new HttpError(409, 'This is being tested right now. Stop the test first.')
      store.saveRun(ticket.id, { stage: 'verified', verdict: 'pass', testedSha: heads(ticket, url)[0] ?? null, note: 'Marked as verified by you.' }, url)
      broadcastBoard()
      return { ok: true }
    }
    case 'POST tickets/:id/stop-test': {
      const { ticket, url } = testTarget(id, body)
      const run = store.run(ticket.id, url)
      if (run?.stage !== 'queued' && run?.stage !== 'verifying') throw new HttpError(409, 'No test is waiting or running')
      if (run.stage === 'verifying') closeVerifier(run.verifierTerminalId)
      store.saveRun(ticket.id, { stage: 'stopped', note: 'You stopped the test.' }, url)
      broadcastBoard()
      return { ok: true }
    }
    case 'POST verify/:id': {
      if (id !== 'verdict') break
      await recordVerdict(Number(body.ticketId), typeof body.key === 'string' ? body.key : null, body.result)
      broadcastBoard()
      return { ok: true }
    }
    case 'POST plan/:id': {
      const project = store.project(Number(body.project))
      if (!project) throw new HttpError(404, 'This session is not a project boss on the canvas')
      if (id === 'draft') {
        let plan
        try {
          plan = parsePlan(body.plan)
        } catch (err) {
          throw new HttpError(400, (err as Error).message)
        }
        store.savePlan(project.id, 'draft', JSON.stringify(plan))
        makeRoomForPlans()
        broadcastBoard()
        return { ok: true, tickets: plan.milestones.reduce((sum, m) => sum + m.tickets.length, 0) }
      }
      if (id !== 'created') break
      store.deletePlan(project.id)
      await syncProject(project.id)
      layoutProject(project.id)
      broadcastBoard()
      return { ok: true }
    }
    case 'POST projects/:id/scope': {
      const started = await startBoss(Number(id), true)
      pollSessions()
      return started
    }
    case 'POST projects/:id/approve': {
      const boss = sessions.find((s) => s.bossProjectId === Number(id))
      if (!store.plans().some((plan) => plan.projectId === Number(id))) throw new HttpError(404, 'This project has no draft plan')
      if (!boss) throw new HttpError(409, 'The session that wrote the plan is not running. Open the project boss first.')
      await herdr('agent.prompt', { target: boss.paneId, text: 'The plan on the canvas is approved as it stands. Create it in Linear now, following step 5 of your instructions, then run the plan-created command.' })
      store.savePlan(Number(id), 'creating')
      broadcastBoard()
      return { ok: true }
    }
    case 'DELETE projects/:id/plan':
      store.deletePlan(Number(id))
      broadcastBoard()
      return { ok: true }
    case 'POST projects/:id/tidy': {
      const project = store.project(Number(id))
      if (!project) throw new HttpError(404, 'Project not found')
      const boss = sessions.find((session) => session.bossProjectId === project.id)
      if (!boss) throw new HttpError(409, 'Start the project boss first: it reads the whole wall and suggests what to merge.')
      if (!atPrompt(boss)) throw new HttpError(409, 'The project boss is busy. Tidy the wall once it has finished its turn.')
      // The session list is a second behind, so a second tap could reach the boss before it shows as busy.
      if (Date.now() - (tidyStartedAt.get(project.id) ?? 0) < 15 * 1000) throw new HttpError(409, 'The project boss was just asked to tidy this wall')
      // A new pass starts from the wall as it is now, so the suggestions of an earlier pass would overlap with its own.
      for (const old of store.wall()) if (old.projectId === project.id && old.status === 'proposed' && wallReplaces(old).length) store.deleteWallEntry(old.id, author())
      const text = tidyMessage(project)
      if (!text) throw new HttpError(409, 'The wall has no reminders to tidy')
      tidyStartedAt.set(project.id, Date.now())
      broadcastBoard()
      await herdr('agent.prompt', { target: boss.paneId, text }).catch((err) => {
        tidyStartedAt.delete(project.id)
        throw err
      })
      return { ok: true }
    }
    case 'POST projects/:id/boss': {
      const started = await startBoss(Number(id))
      pollSessions()
      return started
    }
    case 'POST projects/:id/sync':
      await syncProject(Number(id))
      broadcastBoard()
      return { ok: true }
    case 'POST projects/:id/layout':
      layoutProject(Number(id))
      broadcastBoard()
      return { ok: true }
    case 'PATCH tickets/:id':
      store.moveTicket(Number(id), Number(body.x), Number(body.y))
      broadcastBoard()
      return { ok: true }
    case 'GET tickets/:id/linear': {
      const ticket = store.ticket(Number(id))
      if (!ticket) throw new HttpError(404, 'Ticket not found')
      return fetchIssueDetail(ticket.linearId)
    }
    case 'POST tickets/:id/start': {
      const started = await startTicketSession(Number(id), body.implement !== false, config.startPrompt, body.takeOver === true)
      pollSessions()
      return started
    }
    case 'GET settings':
      return store.settings()
    case 'PATCH settings': {
      if ([body.stewardBot, body.sessionModel, body.watchPrompt].some((value) => typeof value !== 'string')) throw new HttpError(400, 'Send every setting')
      if (body.watchPrompt.length > 4000) throw new HttpError(400, 'The watch instructions are longer than 4000 characters')
      const bot = body.stewardBot.trim().replace(/^[+@]/, '').replace(/\[bot\]$/i, '')
      if (bot && !/^[a-z0-9][a-z0-9-]*$/i.test(bot)) throw new HttpError(400, 'A bot name has only letters, digits and hyphens, like coderabbitai')
      if (body.sessionModel && !MODELS.some((model) => model.alias === body.sessionModel)) throw new HttpError(400, 'Unknown model')
      store.setSetting('stewardBot', bot)
      store.setSetting('sessionModel', body.sessionModel)
      store.setSetting('watchPrompt', body.watchPrompt.trim() || DEFAULT_WATCH_PROMPT)
      return store.settings()
    }
    case 'POST sessions': {
      const started = await startOtherSession()
      pollSessions()
      return started
    }
    case 'POST sessions/:id/prompt': {
      const typed = typeof body.text === 'string' && body.text.trim() ? body.text : ''
      const text = withStewardBot(typed, store.settings().stewardBot)
      // /steward starts only at Claude's prompt, so the session's state from before the send decides whether a watch began.
      const ready = sessions.find((item) => item.paneId === id && atPrompt(item))
      const target = requirePane(id)
      if (!text && !body.attachments?.length) throw new HttpError(400, 'Nothing to send')
      const files = saveAttachments(body.attachments)
      const listed = files.length ? `Attached files:\n${files.join('\n')}` : ''
      try {
        await herdr('agent.prompt', { target, text: [text, listed].filter(Boolean).join('\n\n') })
      } catch (err) {
        // After a timeout the message may still arrive, so keep its files for the session to open.
        const mayHaveArrived = err instanceof HerdrError && (err.code === 'timeout' || err.code === 'bad_reply')
        if (!mayHaveArrived) for (const file of files) fs.rmSync(file, { force: true })
        else if (!files.length) recordTypedWatch(ready, text)
        throw err
      }
      if (!files.length) recordTypedWatch(ready, text)
      const stopped = /^\/steward\s+stop\s*$/.test(text) && sessions.find((item) => item.paneId === id)
      if (stopped) {
        store.endWatches(stopped.terminalId)
        broadcastBoard()
      }
      return { ok: true }
    }
    case 'POST tickets/:id/watch': {
      const ticket = store.ticket(Number(id))
      if (!ticket) throw new HttpError(404, 'Ticket not found')
      const pr = openPr(ticket, body.url)
      if (!pr) throw new HttpError(404, 'This ticket has no open pull request at that address')
      const merge = mergeReadiness(pr.url)
      if (body.on === false) {
        store.endWatch(pr.url)
        broadcastBoard()
        return { ok: true }
      }
      const author = prSession(implementers(ticket, sessions), merge?.headBranch)
      if (!author) throw new HttpError(409, "No session is open on this pull request's branch")
      // A /steward in the same session would answer the same pull request, so it is stopped first.
      if (store.watches().some((watch) => watch.kind === 'steward' && watchRuns(watch, author))) {
        if (!atPrompt(author)) throw new HttpError(409, 'The session is busy under /steward. Start the watch once it has finished its turn.')
        await herdr('agent.prompt', { target: author.paneId, text: '/steward stop' }).catch((err) => {
          // After a timeout the stop may still arrive, so the canvas takes over either way.
          if (!(err instanceof HerdrError && (err.code === 'timeout' || err.code === 'bad_reply'))) throw err
        })
        store.endWatches(author.terminalId)
      }
      store.setWatch(pr.url, author, 'canvas')
      broadcastBoard()
      return { ok: true }
    }
    case 'POST sessions/:id/implement': {
      const ticket = store.ticket(Number(body.ticketId))
      if (!ticket) throw new HttpError(404, 'Ticket not found')
      await claimTicket(ticket, body.takeOver === true)
      await herdr('agent.prompt', { target: requirePane(id), text: implementPrompt(Number(body.ticketId)) })
      return { ok: true }
    }
    case 'POST sessions/:id/keys':
      if (!Array.isArray(body.keys) || !body.keys.length || body.keys.length > 12 || !body.keys.every((k: unknown) => typeof k === 'string' && ALLOWED_KEYS.test(k))) {
        throw new HttpError(400, 'Unsupported keys')
      }
      await herdr('agent.send_keys', { target: requirePane(id), keys: body.keys })
      return { ok: true }
    case 'GET sessions/:id/commands': {
      const session = sessions.find((item) => item.paneId === requirePane(id))!
      return { commands: slashCommands(session.sessionId, session.cwd) }
    }
    case 'GET sessions/:id/screen': {
      const { read } = await herdr('agent.read', { target: requirePane(id), source: 'visible', lines: 60 })
      return { text: read.text }
    }
    case 'DELETE sessions/:id': {
      const session = sessions.find((item) => item.paneId === requirePane(id))!
      const { workspace } = await herdr('workspace.get', { workspace_id: session.workspaceId })
      if (workspace.pane_count <= 1) await herdr('workspace.close', { workspace_id: session.workspaceId })
      else await herdr('pane.close', { pane_id: session.paneId })
      pollSessions()
      return { ok: true }
    }
    case 'POST sessions/:id/seen': {
      const session = sessions.find((item) => item.paneId === requirePane(id))!
      if (session.status === 'done') {
        store.markSeen(session.terminalId, session.stateSeq)
        await pollSessions()
      }
      return { ok: true }
    }
    case 'POST sessions/:id/focus':
      await herdr('agent.focus', { target: requirePane(id) })
      focusTerminalApp(config.terminalApp, (file, args) => execFile(file, args, () => {}))
      return { ok: true }
  }
  throw new HttpError(404, 'Not found')
}

const allowedHosts = new Set([`localhost:${config.port}`, `127.0.0.1:${config.port}`, 'localhost:4300', '127.0.0.1:4300'])
const originAllowed = (origin: string | undefined) => !origin || config.webOrigins.includes(origin)

const server = http.createServer(async (req, res) => {
  const reply = (status: number, data: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(data))
  }
  try {
    if (!allowedHosts.has(req.headers.host ?? '') || !originAllowed(req.headers.origin)) {
      throw new HttpError(403, 'Forbidden')
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    const shot = url.pathname.match(/^\/api\/shots\/(\d+(?:-[\w.-]+)?)\/([\w.-]+\.(png|jpe?g|webp))$/i)
    if (shot && req.method === 'GET') {
      const file = path.join(shotsDir(shot[1]), shot[2])
      if (!fs.existsSync(file)) throw new HttpError(404, 'Not found')
      res.writeHead(200, { 'content-type': `image/${shot[3].toLowerCase().replace('jpg', 'jpeg')}`, 'cache-control': 'no-store' })
      return void fs.createReadStream(file).pipe(res)
    }
    let body: any = {}
    if (req.method !== 'GET') {
      if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'JSON only')
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        // Base64 makes attachments a third larger; leave room for the message text.
        if (size <= (ATTACHMENTS_TOTAL_MAX_MB * 4 / 3 + 1) * 1024 * 1024) chunks.push(chunk)
      }
      // Read to the end before refusing, or the browser sees a cut connection instead of the reason.
      if (size > chunks.reduce((sum, chunk) => sum + chunk.length, 0)) {
        throw new HttpError(413, `Attachments together are larger than ${ATTACHMENTS_TOTAL_MAX_MB} MB`)
      }
      body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    }
    reply(200, await route(req.method ?? 'GET', url.pathname, url.searchParams, body))
  } catch (err) {
    const status = err instanceof HttpError ? err.status : err instanceof HerdrError ? 409 : 500
    const code = err instanceof HerdrError ? err.code : undefined
    if (status === 500) console.error(err)
    reply(status, { error: (err as Error).message, code: code ?? (err as HttpError).code })
  }
})

const wss = new WebSocketServer({ noServer: true })
server.on('upgrade', (req, socket, head) => {
  if (req.url !== '/ws' || !allowedHosts.has(req.headers.host ?? '') || !originAllowed(req.headers.origin)) {
    socket.destroy()
    return
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const client: Client = { socket: ws, watching: null }
    clients.add(client)
    send(client, { type: 'board', board: board() })
    send(client, { type: 'sessions', sessions, herdrError })
    ws.on('message', (raw) => {
      let message: ClientMessage
      try {
        message = JSON.parse(String(raw))
      } catch {
        return
      }
      if (message.type !== 'watch') return
      const valid = typeof message.sessionId === 'string' && /^[0-9a-f-]{36}$/.test(message.sessionId)
      client.watching = valid ? { sessionId: message.sessionId!, file: null, offset: 0 } : null
      pushTranscript(client)
    })
    ws.on('close', () => clients.delete(client))
  })
})

await pollSessions()
// A restart in the middle of a usage check leaves its session open; close those even when usage checks are off.
closeLeftoverChecks().catch(() => {})
setInterval(pollSessions, 1000)
setInterval(() => clients.forEach(pushTranscript), 600)
const backgroundSync = () => syncAll().catch((err) => console.error('Linear sync failed:', err.message))
setInterval(backgroundSync, SYNC_EVERY_MS)
if (config.linearApiKey) backgroundSync()
refreshPullRequests()
setInterval(refreshPullRequests, 60 * 1000)
setInterval(cruiseTick, 5000)
setInterval(watchTick, 5000)
const usageCheck = () => refreshUsage().then((changed) => changed && broadcastBoard(), (err) => console.error('Usage check failed:', err.message))
if (config.usageEveryMs > 0) {
  setInterval(usageCheck, config.usageEveryMs)
  usageCheck()
}

pruneAttachments()
server.listen(config.port, '127.0.0.1', () => {
  console.log(`session-canvas server on http://127.0.0.1:${config.port}`)
  if (!config.linearApiKey) console.log('LINEAR_API_KEY is not set: Linear import is off')
})
