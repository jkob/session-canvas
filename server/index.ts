import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { WebSocket, WebSocketServer } from 'ws'
import type { BoardState, ClientMessage, Project, ServerMessage, Session, SourceKind, Ticket } from '../shared.ts'
import { PROJECT_SCOPE, sessionMatchesTicket } from '../shared.ts'
import { config, expand, projectRepo } from './config.ts'
import { failureMessage, heads, implementers, limits, parseVerdict, plan, shotsDir, writeVerifierPrompt, type Action } from './cruise.ts'
import { store } from './db.ts'
import { mergeReadiness, refreshReadiness } from './github.ts'
import { herdr, HerdrError } from './herdr.ts'
import { claudeCommandLine, focusTerminalApp } from './platform.ts'
import { layoutProject } from './layout.ts'
import { meIn, sessionPrompt, sourceOf, syncProject } from './sources/index.ts'
import { myActiveProjects } from './sources/linear.ts'
import { defaultTicketKey, normalizeRepo, parseRepo, validTicketKey } from './sources/repo.ts'
import { listSessions, transcriptPath } from './sessions.ts'
import { readFrom } from './transcript.ts'
import { makeRoomForPlans, parsePlan, plans, scopingPrompt } from './plan.ts'
import { currentUsage, isUsageProbe, refreshUsage } from './usage.ts'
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
  ) {
    super(message)
  }
}

const send = (client: Client, message: ServerMessage) => {
  if (client.socket.readyState === WebSocket.OPEN) client.socket.send(JSON.stringify(message))
}
const broadcast = (message: ServerMessage) => clients.forEach((client) => send(client, message))

const board = (): BoardState => {
  const projects = store.projects()
  const sourceOfProject = new Map(projects.map((p) => [p.id, p.source]))
  return {
  projects,
  tickets: store.tickets().map((ticket) => ({
    ...ticket,
    source: sourceOfProject.get(ticket.projectId),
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
  gitlabConfigured: Boolean(config.gitlabToken),
  }
}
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

const newAreaY = () => Math.max(40, ...store.projects().map((p) => p.y + p.h + 80))

/** Adds the Linear projects you lead or are a member of and removes the ones you left; GitHub and GitLab projects are added by hand. */
async function syncLinearProjects() {
  const wanted = await myActiveProjects()
  const wantedIds = new Set(wanted.map((p) => p.id))
  for (const area of store.projects()) {
    if (area.source === 'linear' && (!area.linearProjectId || !wantedIds.has(area.linearProjectId))) store.deleteProject(area.id)
  }
  for (const linear of wanted) {
    const area =
      store.projects().find((p) => p.linearProjectId === linear.id) ??
      store.createProject({
        name: linear.name,
        source: 'linear',
        linearProjectId: linear.id,
        linearUrl: linear.url,
        sourceRef: null,
        sourceLabel: null,
        ticketKey: null,
        repoPath: null,
        x: 40,
        y: newAreaY(),
        w: 560,
        h: 320,
      })
    store.updateProject(area.id, { name: linear.name })
  }
}

async function syncOnce() {
  const others = store.projects().filter((p) => p.source !== 'linear')
  if (!config.linearApiKey && !others.length) throw new HttpError(400, 'LINEAR_API_KEY is not set in .env, and no GitHub or GitLab project has been added')
  // A Linear outage must not stop GitHub and GitLab projects from syncing, so its error is reported at the end.
  const linearError = config.linearApiKey ? await syncLinearProjects().then(() => null, (err: Error) => err) : null
  for (const area of store.projects()) {
    if (area.source === 'linear' && linearError) continue
    try {
      await syncProject(area.id)
    } catch (err) {
      console.error(`${sourceOf(area).words.name} sync failed for "${area.name}":`, (err as Error).message)
    }
  }
  broadcastBoard()
  refreshPullRequests()
  if (linearError) throw linearError
}

/** Checks what the add-project form sent and returns the new project's source fields. */
function newRepoProject(body: any): Pick<Project, 'name' | 'source' | 'sourceRef' | 'sourceLabel' | 'ticketKey' | 'repoPath'> {
  const source = body.source as SourceKind
  if (source !== 'github' && source !== 'gitlab') throw new HttpError(400, 'Choose GitHub or GitLab')
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null)
  let sourceRef
  try {
    sourceRef = normalizeRepo(source, String(body.repo ?? ''), source === 'github' ? config.githubHost : config.gitlabHost)
  } catch (err) {
    throw new HttpError(400, (err as Error).message)
  }
  const ticketKey = text(body.ticketKey)?.toUpperCase() ?? null
  if (ticketKey && !validTicketKey(ticketKey)) throw new HttpError(400, 'The ticket prefix must be 2 to 10 letters, for example APP')
  if (store.projects().some((p) => p.sourceRef === sourceRef && (p.sourceLabel ?? null) === text(body.label))) {
    throw new HttpError(409, 'This repository is already on the canvas with the same label')
  }
  const label = text(body.label)
  const repo = parseRepo(sourceRef)
  return {
    name: text(body.name) ?? (label ? `${repo.name} · ${label}` : repo.name),
    source,
    sourceRef,
    sourceLabel: label,
    ticketKey: ticketKey ?? defaultTicketKey(repo.name, source === 'github' ? 'GH' : 'GL'),
    repoPath: text(body.repoPath),
  }
}

function refreshPullRequests() {
  const urls = store.tickets().flatMap((ticket) => ticket.prs.map((pr) => pr.url))
  refreshReadiness(urls).then((changed) => changed && broadcastBoard())
}

function syncAll(): Promise<void> {
  syncing ??= syncOnce().finally(() => (syncing = null))
  return syncing
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 10000 }).trim()

/** Returns the commit a folder is on, or why it cannot be tested as the pull request's latest commit. */
function testableCommit(ticket: Ticket, cwd: string): { sha: string } | { problem: string } {
  const sha = git(cwd, 'rev-parse', 'HEAD')
  const latest = heads(ticket)
  if (!latest.length) return { problem: 'GitHub did not report the pull request\'s latest commit. Test again in a minute.' }
  if (git(cwd, 'status', '--porcelain', '--untracked-files=no')) {
    return { problem: 'The folder has uncommitted changes, so there is no single commit to test. Commit and push them, then test again.' }
  }
  if (!latest.includes(sha)) {
    return { problem: `The folder is on commit ${sha.slice(0, 7)}, which is not the pull request's latest (${latest[0].slice(0, 7)}). Push or pull, then test again.` }
  }
  return { sha }
}

function implementPrompt(ticketId: number, byCruise = false) {
  const ticket = store.ticket(ticketId)
  if (!ticket) throw new HttpError(404, 'Ticket not found')
  return sessionPrompt(store.project(ticket.projectId), ticket, byCruise ? config.cruisePrompt : config.startPrompt, byCruise)
}

async function startTicketSession(ticketId: number, implement: boolean, byCruise = false) {
  const ticket = store.ticket(ticketId)
  if (!ticket) throw new HttpError(404, 'Ticket not found')
  const project = store.project(ticket.projectId)
  const repo = projectRepo(project.repoPath)
  if (!repo || !fs.existsSync(repo)) throw new HttpError(400, repo ? `Repo folder does not exist: ${repo}` : 'No repo folder: set DEFAULT_REPO in .env, or a folder on the project')
  if (implementers(ticket, sessions).length) {
    throw new HttpError(409, `${ticket.identifier} already has a session`)
  }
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
      { env: [config.sessionEnv], command: config.claudeCmd, args: implement ? [{ quote: implementPrompt(ticketId, byCruise) }] : [] },
      config.dataDir,
    ),
    keys: ['enter'],
  })
  return { paneId: created.root_pane.pane_id, path: created.worktree?.path ?? created.root_pane.cwd }
}

async function startVerifier(ticketId: number) {
  const ticket = store.ticket(ticketId)
  if (!ticket) return
  const project = store.project(ticket.projectId)
  const repo = projectRepo(project.repoPath)
  const author = implementers(ticket, sessions)[0]
  if (project.source === 'gitlab') await syncProject(project.id).catch(() => {})
  await refreshReadiness(ticket.prs.map((pr) => pr.url))
  let pane
  let commit = author ? testableCommit(ticket, author.cwd) : null
  if (author && commit && 'sha' in commit) {
    pane = (await herdr('workspace.create', { cwd: author.cwd, label: `Verify ${ticket.identifier}`, focus: false })).root_pane
  } else if (!author) {
    const params = { cwd: repo, branch: ticket.branchName ?? ticket.identifier.toLowerCase(), label: `Verify ${ticket.identifier}`, focus: false, trust_repository: true }
    const opened = await herdr('worktree.open', params, 60000).catch(() => herdr('worktree.create', params, 60000))
    pane = opened.root_pane
    commit = testableCommit(ticket, opened.worktree?.path ?? pane.cwd)
    if ('problem' in commit) await herdr('workspace.close', { workspace_id: pane.workspace_id }).catch(() => {})
  }
  if (!commit || 'problem' in commit) return store.saveRun(ticketId, { stage: 'needs-you', note: commit?.problem ?? null })
  const promptFile = writeVerifierPrompt(ticket)
  const created = { root_pane: pane }
  store.saveRun(ticketId, { stage: 'verifying', testedSha: commit.sha, verifierTerminalId: created.root_pane.terminal_id, verdict: null, report: null, note: null })
  await herdr('pane.send_input', {
    pane_id: created.root_pane.pane_id,
    text: claudeCommandLine(
      {
        env: [`SESSION_CANVAS_VERIFY=${ticketId}`],
        command: config.claudeCmd,
        args: [
          '--name',
          { quote: `Verify ${ticket.identifier}` },
          '--append-system-prompt',
          { fileContents: promptFile },
          { quote: `Verify ${ticket.identifier} now, following your instructions.` },
        ],
      },
      config.dataDir,
    ),
    keys: ['enter'],
  })
}

function closeVerifier(terminalId: string | null) {
  const session = sessions.find((item) => item.terminalId === terminalId)
  if (session) herdr('workspace.close', { workspace_id: session.workspaceId }).catch(() => {})
}

async function perform(action: Action) {
  switch (action.type) {
    case 'start': {
      const attempts = (store.run(action.ticket.id)?.attempts ?? 0) + 1
      store.saveRun(action.ticket.id, { stage: 'implementing', attempts, byCruise: true })
      await startTicketSession(action.ticket.id, true, true)
      return
    }
    case 'queue':
      return store.saveRun(action.ticket.id, { stage: 'queued' })
    case 'verify':
      return startVerifier(action.ticket.id)
    case 'give-up': {
      closeVerifier(store.run(action.ticket.id)?.verifierTerminalId ?? null)
      return store.saveRun(action.ticket.id, { stage: 'needs-you', note: action.note })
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
      me: null,
      meIn,
    })
    for (const action of actions) {
      await perform(action).catch((err) => {
        console.error(`Cruise could not ${action.type}:`, (err as Error).message)
        if (action.type === 'start' || action.type === 'verify') {
          store.saveRun(action.ticket.id, { stage: 'needs-you', note: `Could not ${action.type === 'start' ? 'start a session' : 'start the verifier'}: ${(err as Error).message}` })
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

async function recordVerdict(ticketId: number, body: unknown) {
  const ticket = store.ticket(ticketId)
  const run = store.run(ticketId)
  if (!ticket || !run || run.stage !== 'verifying') throw new HttpError(409, 'No verification is running for this ticket')
  const { verdict, report } = parseVerdict(body)
  const terminalId = run.verifierTerminalId
  setTimeout(() => closeVerifier(terminalId), 3 * 60 * 1000)
  if (verdict === 'pass') {
    const folder = sessions.find((item) => item.terminalId === terminalId)?.cwd
    if (folder && git(folder, 'rev-parse', 'HEAD') !== run.testedSha) {
      return store.saveRun(ticketId, { stage: 'queued', verdict, report, note: 'The code changed while it was being tested, so it is being tested again.' })
    }
    return store.saveRun(ticketId, { stage: 'verified', verdict, report, note: null })
  }
  if (verdict === 'unsure') return store.saveRun(ticketId, { stage: 'needs-you', verdict, report, note: report.summary })
  const rounds = run.rounds + 1
  const author = implementers(ticket, sessions)[0]
  if (rounds >= limits.MAX_ROUNDS || !author) {
    const note = author ? `Failed testing ${rounds} times.` : 'Failed testing, and the session that wrote the code is no longer running.'
    return store.saveRun(ticketId, { stage: 'needs-you', verdict, report, rounds, note })
  }
  store.saveRun(ticketId, { stage: 'implementing', verdict, report, rounds, note: 'Failed testing; sent back to the session to fix.' })
  await herdr('agent.prompt', { target: author.paneId, text: failureMessage(ticket, report) })
}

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
          ...(scoping ? ['--model', config.scopeModel, '--effort', config.scopeEffort, { quote: 'Scope this project now, following your instructions.' }] : []),
        ],
      },
      config.dataDir,
    ),
    keys: ['enter'],
  })
  return { paneId: created.root_pane.pane_id, resumed: resume.length > 0 }
}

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
      const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null)
      const kind = body.kind === 'reminder' ? 'reminder' : 'decision'
      const answer = text(body.answer)
      const question = kind === 'decision' ? text(body.question) : null
      if (kind === 'decision' ? !question : !answer) throw new HttpError(400, 'Write the text first')
      if (!store.project(Number(body.projectId))) throw new HttpError(404, 'Project not found')
      store.addWallEntry({
        projectId: Number(body.projectId), kind, question, answer, why: text(body.why),
        status: answer ? 'active' : 'open', source: 'you', replacedBy: null,
      })
      broadcastBoard()
      return { ok: true }
    }
    case 'POST wall/:id': {
      if (id === 'decide' || id === 'remind') {
        const project = store.project(Number(body.project))
        if (!project || !sessions.some((s) => s.bossProjectId === project.id)) throw new HttpError(403, 'Only a running project boss can write to the wall directly')
        const words = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null)
        const [question, answer] = id === 'decide' ? [words(body.text, 600), words(body.answer, 600)] : [null, words(body.text, 600)]
        if (!answer || (id === 'decide' && !question)) throw new HttpError(400, id === 'decide' ? 'A decision needs a question and an --answer' : 'Nothing to post')
        store.addWallEntry({ projectId: project.id, kind: id === 'decide' ? 'decision' : 'reminder', question, answer, why: words(body.why, 400), status: 'active', source: 'Project boss', replacedBy: null })
        broadcastBoard()
        return { ok: true, posted: id === 'decide' ? 'decision' : 'reminder' }
      }
      if (id !== 'ask' && id !== 'propose') break
      const target = wallProject(body.project, body.cwd)
      if (!target) throw new HttpError(404, 'This folder does not belong to a ticket on the canvas')
      const ticket = { projectId: target.project.id, identifier: target.source }
      const words = typeof body.text === 'string' ? body.text.trim().slice(0, 600) : ''
      if (!words) throw new HttpError(400, 'Nothing to post')
      const why = typeof body.why === 'string' && body.why.trim() ? body.why.trim().slice(0, 400) : null
      store.addWallEntry(
        id === 'ask'
          ? { projectId: ticket.projectId, kind: 'decision', question: words, answer: null, why: null, status: 'open', source: ticket.identifier, replacedBy: null }
          : { projectId: ticket.projectId, kind: 'reminder', question: null, answer: words, why, status: 'proposed', source: ticket.identifier, replacedBy: null },
      )
      broadcastBoard()
      return { ok: true, posted: id === 'ask' ? 'question' : 'suggestion' }
    }
    case 'PATCH wall/:id': {
      const entry = store.wallEntry(Number(id))
      if (!entry || entry.status === 'superseded') throw new HttpError(404, 'Entry not found')
      const text = (value: unknown, fallback: string | null) =>
        value === undefined ? fallback : typeof value === 'string' && value.trim() ? value.trim() : null
      const next = {
        kind: entry.kind,
        question: text(body.question, entry.question),
        answer: text(body.answer, entry.answer),
        why: text(body.why, entry.why),
      }
      if (next.question && entry.kind === 'reminder' && entry.status === 'proposed') next.kind = 'decision'
      if (next.kind === 'decision' ? !next.question : !next.answer) throw new HttpError(400, 'Write the text first')
      if (entry.status === 'active' && entry.answer && next.answer && next.answer !== entry.answer) {
        const old = store.addWallEntry({ ...entry, status: 'superseded', replacedBy: entry.id }, entry.updatedAt)
        if (!old) throw new HttpError(500, 'Could not keep the earlier answer')
      }
      store.updateWallEntry(entry.id, { ...next, status: next.answer ? 'active' : 'open' })
      broadcastBoard()
      return { ok: true }
    }
    case 'DELETE wall/:id':
      store.deleteWallEntry(Number(id))
      broadcastBoard()
      return { ok: true }
    case 'POST usage':
      await refreshUsage()
      broadcastBoard()
      return { ok: true }
    case 'POST sync':
      await syncAll()
      return { ok: true }
    case 'POST projects': {
      const fields = newRepoProject(body)
      const project = store.createProject({ ...fields, linearProjectId: null, linearUrl: null, x: 40, y: newAreaY(), w: 560, h: 320 })
      try {
        await syncProject(project.id)
      } catch (err) {
        store.deleteProject(project.id)
        throw new HttpError(400, (err as Error).message)
      }
      broadcastBoard()
      refreshPullRequests()
      return store.project(project.id)
    }
    case 'PATCH projects/:id': {
      const project = store.project(Number(id))
      if (!project) throw new HttpError(404, 'Project not found')
      const text = (value: unknown) => (value === undefined ? undefined : typeof value === 'string' && value.trim() ? value.trim() : null)
      const key = text(body.ticketKey)
      const filters = project.source === 'linear' ? {} : { sourceLabel: text(body.label), ticketKey: key ? key.toUpperCase() : key }
      if (filters.ticketKey !== undefined && filters.ticketKey !== null && !validTicketKey(filters.ticketKey)) {
        throw new HttpError(400, 'The ticket prefix must be 2 to 10 letters, for example APP')
      }
      const name = project.source === 'linear' ? undefined : text(body.name) ?? undefined
      store.updateProject(project.id, {
        name,
        repoPath: body.repoPath === undefined ? undefined : body.repoPath?.trim() || null,
        sourceLabel: filters.sourceLabel,
        // An empty prefix goes back to the one made from the repository name.
        ticketKey: filters.ticketKey === null ? defaultTicketKey(parseRepo(project.sourceRef!).name, project.source === 'github' ? 'GH' : 'GL') : filters.ticketKey,
        x: body.x,
        y: body.y,
        w: body.w,
        h: body.h,
      })
      const changed = (filters.sourceLabel !== undefined && filters.sourceLabel !== project.sourceLabel) || (filters.ticketKey !== undefined && filters.ticketKey !== project.ticketKey)
      if (changed) await syncProject(project.id).catch((err) => console.error(`Sync failed for "${project.name}":`, err.message))
      broadcastBoard()
      return store.project(project.id)
    }
    case 'DELETE projects/:id': {
      const project = store.project(Number(id))
      if (!project) throw new HttpError(404, 'Project not found')
      if (project.source === 'linear') throw new HttpError(400, 'Linear projects follow your Linear membership; leave the project in Linear to remove it')
      store.deleteProject(project.id)
      broadcastBoard()
      return { ok: true }
    }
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
      const ticket = store.ticket(Number(id))
      if (!ticket) throw new HttpError(404, 'Ticket not found')
      if (store.run(ticket.id)?.stage === 'verifying') throw new HttpError(409, 'This ticket is being tested right now')
      store.saveRun(ticket.id, { stage: 'queued', rounds: 0, note: null })
      broadcastBoard()
      return { ok: true }
    }
    case 'POST tickets/:id/verified':
    {
      const ticket = store.ticket(Number(id))
      if (!ticket) throw new HttpError(404, 'Ticket not found')
      store.saveRun(ticket.id, { stage: 'verified', verdict: 'pass', testedSha: heads(ticket)[0] ?? null, note: 'Marked as verified by you.' })
      broadcastBoard()
      return { ok: true }
    }
    case 'POST verify/:id': {
      if (id !== 'verdict') break
      await recordVerdict(Number(body.ticketId), body.result)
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
      if (store.project(Number(id))?.source !== 'linear') throw new HttpError(400, 'Scoping from a spec works for Linear projects only so far')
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
    case 'GET tickets/:id/issue':
    case 'GET tickets/:id/linear': {
      const ticket = store.ticket(Number(id))
      if (!ticket) throw new HttpError(404, 'Ticket not found')
      const project = store.project(ticket.projectId)
      return sourceOf(project).detail(project, ticket)
    }
    case 'POST tickets/:id/start': {
      const started = await startTicketSession(Number(id), body.implement !== false)
      pollSessions()
      return started
    }
    case 'POST sessions/:id/prompt':
      if (typeof body.text !== 'string' || !body.text.trim()) throw new HttpError(400, 'Nothing to send')
      await herdr('agent.prompt', { target: requirePane(id), text: body.text })
      return { ok: true }
    case 'POST sessions/:id/implement':
      await herdr('agent.prompt', { target: requirePane(id), text: implementPrompt(Number(body.ticketId)) })
      return { ok: true }
    case 'POST sessions/:id/keys':
      if (!Array.isArray(body.keys) || !body.keys.length || body.keys.length > 12 || !body.keys.every((k: unknown) => typeof k === 'string' && ALLOWED_KEYS.test(k))) {
        throw new HttpError(400, 'Unsupported keys')
      }
      await herdr('agent.send_keys', { target: requirePane(id), keys: body.keys })
      return { ok: true }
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
    const shot = url.pathname.match(/^\/api\/shots\/(\d+)\/([\w.-]+\.(png|jpe?g|webp))$/i)
    if (shot && req.method === 'GET') {
      const file = path.join(shotsDir(Number(shot[1])), shot[2])
      if (!fs.existsSync(file)) throw new HttpError(404, 'Not found')
      res.writeHead(200, { 'content-type': `image/${shot[3].toLowerCase().replace('jpg', 'jpeg')}`, 'cache-control': 'no-store' })
      return void fs.createReadStream(file).pipe(res)
    }
    let body: any = {}
    if (req.method !== 'GET') {
      if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'JSON only')
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk)
      body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
    }
    reply(200, await route(req.method ?? 'GET', url.pathname, url.searchParams, body))
  } catch (err) {
    const status = err instanceof HttpError ? err.status : err instanceof HerdrError ? 409 : 500
    const code = err instanceof HerdrError ? err.code : undefined
    if (status === 500) console.error(err)
    reply(status, { error: (err as Error).message, code })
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
setInterval(pollSessions, 1000)
setInterval(() => clients.forEach(pushTranscript), 600)
const backgroundSync = () => {
  if (!config.linearApiKey && !store.projects().some((p) => p.source !== 'linear')) return
  syncAll().catch((err) => console.error('Sync failed:', err.message))
}
setInterval(backgroundSync, SYNC_EVERY_MS)
backgroundSync()
refreshPullRequests()
setInterval(refreshPullRequests, 60 * 1000)
setInterval(cruiseTick, 5000)
const usageCheck = () => refreshUsage().then((changed) => changed && broadcastBoard(), (err) => console.error('Usage check failed:', err.message))
if (config.usageEveryMs > 0) {
  setInterval(usageCheck, config.usageEveryMs)
  usageCheck()
}

server.listen(config.port, '127.0.0.1', () => {
  console.log(`session-canvas server on http://127.0.0.1:${config.port}`)
  if (!config.linearApiKey) console.log('LINEAR_API_KEY is not set: Linear import is off (GitHub and GitLab projects still sync)')
})
