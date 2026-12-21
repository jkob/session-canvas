import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DEFAULT_SETTINGS, type Cruise, type Edge, type Lane, type Person, type Project, type Run, type Session, type Settings, type SharedWallEntry, type Ticket, type WallEntry, type Watch } from '../shared.ts'
import { config } from './config.ts'

fs.mkdirSync(config.dataDir, { recursive: true })
const RUN_COLUMNS = `ticketId integer not null, url text not null default '', stage text not null, attempts integer not null default 0, rounds integer not null default 0,
  byCruise integer not null default 0, testedSha text, verifierTerminalId text, verdict text, report text, note text, updatedAt integer not null, primary key (ticketId, url)`

const db = new DatabaseSync(path.join(config.dataDir, 'canvas.db'))

db.exec(`
  create table if not exists projects (
    id integer primary key,
    name text not null,
    linearProjectId text,
    linearUrl text,
    repoPath text,
    x real not null, y real not null, w real not null, h real not null,
    syncedAt integer
  );
  create table if not exists tickets (
    id integer primary key,
    projectId integer not null references projects(id) on delete cascade,
    linearId text not null,
    identifier text not null,
    title text not null,
    url text not null,
    branchName text,
    stateName text not null,
    stateType text not null,
    assignee text,
    x real not null, y real not null,
    unique (projectId, linearId)
  );
  create table if not exists edges (
    projectId integer not null references projects(id) on delete cascade,
    blocker text not null,
    blocked text not null,
    primary key (projectId, blocker, blocked)
  );
  create table if not exists seen (
    terminalId text primary key,
    stateSeq integer not null,
    at integer not null
  );
  create table if not exists wall (
    id integer primary key,
    projectId integer not null references projects(id) on delete cascade,
    kind text not null,
    question text,
    answer text,
    why text,
    status text not null,
    source text not null,
    replacedBy integer,
    createdAt integer not null,
    updatedAt integer not null
  );
  create table if not exists wall_delivery (
    sessionId text primary key,
    at integer not null
  );
  create table if not exists bosses (
    projectId integer primary key references projects(id) on delete cascade,
    terminalId text,
    sessionId text
  );
  create table if not exists plans (
    projectId integer primary key references projects(id) on delete cascade,
    status text not null,
    body text not null,
    updatedAt integer not null
  );
  create table if not exists cruise (
    projectId integer not null references projects(id) on delete cascade,
    scope text not null,
    status text not null,
    reason text,
    startedAt integer not null,
    primary key (projectId, scope)
  );
  create table if not exists runs (${RUN_COLUMNS});
  create table if not exists lanes (
    projectId integer not null references projects(id) on delete cascade,
    milestoneId text not null,
    name text not null,
    targetDate text,
    sortOrder real not null,
    y real not null default 0,
    h real not null default 0,
    primary key (projectId, milestoneId)
  );
`)
db.exec('create table if not exists watches (url text primary key, terminalId text not null, claudePid integer, sessionId text, startedAt integer not null)')
db.exec('create table if not exists settings (key text primary key, value text not null)')
db.exec('create table if not exists head_seen (url text primary key, sha text not null, at integer not null)')
db.exec('pragma foreign_keys = on')

const ticketColumns = (db.prepare('pragma table_info(tickets)').all() as Array<{ name: string }>).map((c) => c.name)
if (!ticketColumns.includes('milestoneId')) db.exec('alter table tickets add column milestoneId text')
const runColumns = (db.prepare('pragma table_info(runs)').all() as Array<{ name: string }>).map((c) => c.name)
if (!runColumns.includes('byCruise')) db.exec('alter table runs add column byCruise integer not null default 0')
if (!runColumns.includes('testedSha')) db.exec('alter table runs add column testedSha text')
// A test is kept for each pull request, and SQLite cannot change a table's key in place, so the table is built again.
if (!runColumns.includes('url')) {
  const kept = 'ticketId, stage, attempts, rounds, byCruise, testedSha, verifierTerminalId, verdict, report, note, updatedAt'
  db.exec(`begin; create table runs_keyed (${RUN_COLUMNS}); insert into runs_keyed (${kept}) select ${kept} from runs; drop table runs; alter table runs_keyed rename to runs; commit;`)
}
const watchColumns = (db.prepare('pragma table_info(watches)').all() as Array<{ name: string }>).map((c) => c.name)
if (!watchColumns.includes('claudePid')) db.exec('alter table watches add column claudePid integer')
if (!watchColumns.includes('sessionId')) db.exec('alter table watches add column sessionId text')
const watchAdded = { kind: "text not null default 'steward'", rounds: 'integer not null default 0', stuck: 'text', nudgedKey: 'text', nudgedAt: 'integer not null default 0', askedSha: 'text' }
for (const [name, type] of Object.entries(watchAdded)) if (!watchColumns.includes(name)) db.exec(`alter table watches add column ${name} ${type}`)
if (!ticketColumns.includes('prs')) db.exec("alter table tickets add column prs text not null default '[]'")
if (!(db.prepare('pragma table_info(projects)').all() as Array<{ name: string }>).some((c) => c.name === 'onlyMine')) db.exec('alter table projects add column onlyMine integer not null default 0')
const wallColumns = (db.prepare('pragma table_info(wall)').all() as Array<{ name: string }>).map((c) => c.name)
if (!wallColumns.includes('replaces')) db.exec('alter table wall add column replaces text')
if (!wallColumns.includes('sharedId')) {
  db.exec('alter table wall add column sharedId text; alter table wall add column authorId text; alter table wall add column authorName text')
  db.exec('alter table wall add column arrivedAt integer not null default 0; update wall set arrivedAt = updatedAt')
}
if (!ticketColumns.includes('assigneeId')) db.exec('alter table tickets add column assigneeId text')
if (!ticketColumns.includes('assigneeAvatar')) db.exec('alter table tickets add column assigneeAvatar text')

// GitHub and GitLab ticket sources were tried and removed again. A database that ran their migration
// drops those projects (with their tickets and wall) and the columns they added, so it matches this schema.
const projectColumns = (db.prepare('pragma table_info(projects)').all() as Array<{ name: string }>).map((c) => c.name)
if (projectColumns.includes('source')) db.exec("delete from projects where source <> 'linear'")
for (const column of ['source', 'sourceRef', 'sourceLabel', 'ticketKey']) {
  if (projectColumns.includes(column)) db.exec(`alter table projects drop column ${column}`)
}

const all = <T>(sql: string, ...args: any[]) => db.prepare(sql).all(...args) as T[]
const run = (sql: string, ...args: any[]) => db.prepare(sql).run(...args)

const toProject = (row: Project): Project => ({ ...row, onlyMine: Boolean(row.onlyMine) })

type TicketRow = Omit<Ticket, 'prs'> & { prs: string }
const toTicket = (row: TicketRow): Ticket => ({ ...row, prs: JSON.parse(row.prs) })

/** A watch with what the canvas remembers about its own: the state it last sent the session back for, and the commit it last asked the review bot about. */
export type WatchRow = Watch & { nudgedKey: string | null; nudgedAt: number; askedSha: string | null }
type RunRow = Omit<Run, 'report' | 'byCruise'> & { report: string | null; byCruise: number }

export const store = {
  cruises: () => all<Cruise>('select * from cruise'),
  setCruise(projectId: number, scope: string, status: Cruise['status'] | null, reason: string | null = null) {
    if (!status) return void run('delete from cruise where projectId = ? and scope = ?', projectId, scope)
    run(
      'insert into cruise (projectId, scope, status, reason, startedAt) values (?,?,?,?,?) on conflict (projectId, scope) do update set status = excluded.status, reason = excluded.reason',
      projectId, scope, status, reason, Date.now(),
    )
  },
  runs: () => all<RunRow>('select * from runs').map((row): Run => ({ ...row, byCruise: Boolean(row.byCruise), report: row.report ? JSON.parse(row.report) : null })),
  /** A ticket's own test, or with a pull request's address the test of that pull request. */
  run: (ticketId: number, url = '') => store.runs().find((item) => item.ticketId === ticketId && item.url === url),
  saveRun(ticketId: number, patch: Partial<Omit<Run, 'ticketId' | 'url' | 'updatedAt'>>, url = '') {
    const current = store.run(ticketId, url)
    const next = { stage: 'implementing', attempts: 0, rounds: 0, byCruise: false, testedSha: null, verifierTerminalId: null, verdict: null, report: null, note: null, ...current, ...patch }
    run(
      `insert into runs (ticketId, url, stage, attempts, rounds, byCruise, testedSha, verifierTerminalId, verdict, report, note, updatedAt) values (?,?,?,?,?,?,?,?,?,?,?,?)
       on conflict (ticketId, url) do update set stage = excluded.stage, attempts = excluded.attempts, rounds = excluded.rounds, byCruise = excluded.byCruise, testedSha = excluded.testedSha,
         verifierTerminalId = excluded.verifierTerminalId, verdict = excluded.verdict, report = excluded.report, note = excluded.note, updatedAt = excluded.updatedAt`,
      ticketId, url, next.stage, next.attempts, next.rounds, next.byCruise ? 1 : 0, next.testedSha, next.verifierTerminalId, next.verdict, next.report ? JSON.stringify(next.report) : null, next.note, Date.now(),
    )
  },

  plans: () => all<{ projectId: number; status: 'draft' | 'creating'; body: string; updatedAt: number }>('select * from plans'),
  savePlan(projectId: number, status: 'draft' | 'creating', body?: string) {
    if (body === undefined) return void run('update plans set status = ? where projectId = ?', status, projectId)
    run(
      'insert into plans (projectId, status, body, updatedAt) values (?,?,?,?) on conflict (projectId) do update set status = excluded.status, body = excluded.body, updatedAt = excluded.updatedAt',
      projectId, status, body, Date.now(),
    )
  },
  deletePlan: (projectId: number) => run('delete from plans where projectId = ?', projectId),

  bosses: () => all<{ projectId: number; terminalId: string | null; sessionId: string | null }>('select * from bosses'),
  setBoss(projectId: number, terminalId: string | null, sessionId: string | null) {
    run(
      'insert into bosses (projectId, terminalId, sessionId) values (?,?,?) on conflict (projectId) do update set terminalId = excluded.terminalId, sessionId = excluded.sessionId',
      projectId, terminalId, sessionId,
    )
  },

  wall: () => all<WallEntry>('select * from wall order by updatedAt desc'),
  wallEntry: (id: number): WallEntry | undefined => all<WallEntry>('select * from wall where id = ?', id)[0],
  addWallEntry(
    entry: Omit<WallEntry, 'id' | 'createdAt' | 'updatedAt' | 'arrivedAt' | 'sharedId' | 'authorId' | 'authorName' | 'replaces'> & Partial<Pick<WallEntry, 'sharedId' | 'authorId' | 'authorName' | 'replaces'>>,
    at = Date.now(),
  ): WallEntry {
    const { lastInsertRowid } = run(
      `insert into wall (projectId, kind, question, answer, why, status, source, replacedBy, createdAt, updatedAt, arrivedAt, sharedId, authorId, authorName, replaces)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      entry.projectId, entry.kind, entry.question, entry.answer, entry.why, entry.status, entry.source, entry.replacedBy, at, at, Date.now(),
      entry.sharedId ?? null, entry.authorId ?? null, entry.authorName ?? null, entry.replaces ?? null,
    )
    return store.wallEntry(Number(lastInsertRowid))!
  },
  updateWallEntry(id: number, patch: Pick<WallEntry, 'question' | 'answer' | 'why' | 'status' | 'kind'> & Partial<Pick<WallEntry, 'authorId' | 'authorName'>>) {
    const now = Date.now()
    run(
      'update wall set question = ?, answer = ?, why = ?, status = ?, kind = ?, updatedAt = ?, arrivedAt = ?, authorId = coalesce(?, authorId), authorName = coalesce(?, authorName) where id = ?',
      patch.question, patch.answer, patch.why, patch.status, patch.kind, now, now, patch.authorId ?? null, patch.authorName ?? null, id,
    )
  },
  /** Deletes an entry; a shared one is kept as removed, so the removal reaches the other canvases. */
  deleteWallEntry(id: number, by: Pick<WallEntry, 'authorId' | 'authorName'>) {
    const entry = store.wallEntry(id)
    run('delete from wall where replacedBy = ?', id)
    if (!entry?.sharedId) return void run('delete from wall where id = ?', id)
    const now = Date.now()
    run(
      "update wall set status = 'removed', updatedAt = ?, arrivedAt = ?, authorId = coalesce(?, authorId), authorName = coalesce(?, authorName) where id = ?",
      now, now, by.authorId, by.authorName, id,
    )
  },
  /** Gives a local entry its ID in the shared wall document. */
  shareWallEntry: (id: number, sharedId: string) => run('update wall set sharedId = ? where id = ?', sharedId, id),
  /** Takes another canvas's newer version of a shared entry, keeping the time it was written and noting when it arrived here. */
  applySharedWallEntry(projectId: number, shared: SharedWallEntry, byMe: boolean) {
    const fields = [shared.kind, shared.question, shared.answer, shared.why, shared.status, shared.by.id, shared.by.name, shared.at, Date.now()] as const
    const local = all<{ id: number }>('select id from wall where sharedId = ? and projectId = ?', shared.id, projectId)[0]
    if (local) {
      run('update wall set kind = ?, question = ?, answer = ?, why = ?, status = ?, authorId = ?, authorName = ?, updatedAt = ?, arrivedAt = ? where id = ?', ...fields, local.id)
      if (shared.status === 'removed') run('delete from wall where replacedBy = ?', local.id)
    } else {
      run(
        `insert into wall (projectId, kind, question, answer, why, status, authorId, authorName, updatedAt, arrivedAt, source, replacedBy, createdAt, sharedId)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        projectId, ...fields.slice(0, -1), shared.status === 'removed' ? 0 : Date.now(), byMe ? 'you' : shared.by.name, null, shared.at, shared.id,
      )
    }
  },
  wallDeliveredAt: (sessionId: string) => all<{ at: number }>('select at from wall_delivery where sessionId = ?', sessionId)[0]?.at ?? null,
  setWallDelivered(sessionId: string, at: number) {
    run('insert into wall_delivery (sessionId, at) values (?,?) on conflict (sessionId) do update set at = excluded.at', sessionId, at)
    run('delete from wall_delivery where at < ?', at - 30 * 24 * 60 * 60 * 1000)
  },

  seen: () => new Map(all<{ terminalId: string; stateSeq: number }>('select terminalId, stateSeq from seen').map((r) => [r.terminalId, r.stateSeq])),
  markSeen(terminalId: string, stateSeq: number) {
    run('insert into seen (terminalId, stateSeq, at) values (?,?,?) on conflict (terminalId) do update set stateSeq = excluded.stateSeq, at = excluded.at', terminalId, stateSeq, Date.now())
    run('delete from seen where at < ?', Date.now() - 30 * 24 * 60 * 60 * 1000)
  },

  projects: () => all<Project>('select * from projects order by id').map(toProject),
  project: (id: number) => all<Project>('select * from projects where id = ?', id).map(toProject)[0],
  tickets: () => all<TicketRow>('select * from tickets order by id').map(toTicket),
  ticket: (id: number): Ticket | undefined => all<TicketRow>('select * from tickets where id = ?', id).map(toTicket)[0],
  projectTickets: (projectId: number) => all<TicketRow>('select * from tickets where projectId = ?', projectId).map(toTicket),
  lanes: () => all<Lane>('select * from lanes order by projectId, sortOrder'),
  projectLanes: (projectId: number) => all<Lane>('select * from lanes where projectId = ? order by sortOrder', projectId),

  replaceLanes(projectId: number, lanes: Array<Omit<Lane, 'projectId'>>) {
    run('delete from lanes where projectId = ?', projectId)
    for (const lane of lanes) {
      run(
        'insert into lanes (projectId, milestoneId, name, targetDate, sortOrder, y, h) values (?,?,?,?,?,?,?)',
        projectId, lane.milestoneId, lane.name, lane.targetDate, lane.sortOrder, lane.y, lane.h,
      )
    }
  },
  edges: () => all<Edge>('select * from edges'),

  createProject(p: Omit<Project, 'id' | 'syncedAt' | 'onlyMine'>): Project {
    const { lastInsertRowid } = run(
      'insert into projects (name, linearProjectId, linearUrl, repoPath, x, y, w, h) values (?,?,?,?,?,?,?,?)',
      p.name, p.linearProjectId, p.linearUrl, p.repoPath, p.x, p.y, p.w, p.h,
    )
    return store.project(Number(lastInsertRowid))
  },

  updateProject(id: number, patch: Partial<Project>) {
    const allowed = ['name', 'repoPath', 'x', 'y', 'w', 'h', 'syncedAt', 'onlyMine'] as const
    for (const key of allowed) {
      const value = patch[key]
      if (value !== undefined) run(`update projects set ${key} = ? where id = ?`, typeof value === 'boolean' ? Number(value) : value, id)
    }
  },

  deleteProject: (id: number) => run('delete from projects where id = ?', id),

  moveTicket: (id: number, x: number, y: number) => run('update tickets set x = ?, y = ? where id = ?', x, y, id),

  upsertTicket(t: Omit<Ticket, 'id'>) {
    run(
      `insert into tickets (projectId, linearId, identifier, title, url, branchName, stateName, stateType, assignee, assigneeId, assigneeAvatar, milestoneId, prs, x, y)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       on conflict (projectId, linearId) do update set
         identifier = excluded.identifier, title = excluded.title, url = excluded.url,
         branchName = excluded.branchName, stateName = excluded.stateName,
         stateType = excluded.stateType, assignee = excluded.assignee,
         assigneeId = excluded.assigneeId, assigneeAvatar = excluded.assigneeAvatar,
         milestoneId = excluded.milestoneId, prs = excluded.prs`,
      t.projectId, t.linearId, t.identifier, t.title, t.url, t.branchName, t.stateName, t.stateType, t.assignee, t.assigneeId, t.assigneeAvatar, t.milestoneId, JSON.stringify(t.prs), t.x, t.y,
    )
  },

  setState: (id: number, state: { name: string; type: string }) => run('update tickets set stateName = ?, stateType = ? where id = ?', state.name, state.type, id),

  setAssignee: (id: number, person: Person | null) =>
    run('update tickets set assignee = ?, assigneeId = ?, assigneeAvatar = ? where id = ?', person?.name ?? null, person?.id ?? null, person?.avatar ?? null, id),

  removeTicketsNotIn(projectId: number, linearIds: string[]) {
    for (const ticket of store.projectTickets(projectId)) {
      if (!linearIds.includes(ticket.linearId)) run('delete from tickets where id = ?', ticket.id)
    }
  },

  settings(): Settings {
    const saved: Record<string, unknown> = {}
    for (const row of all<{ key: string; value: string }>('select key, value from settings')) {
      try {
        saved[row.key] = JSON.parse(row.value)
      } catch {}
    }
    return { ...DEFAULT_SETTINGS, ...saved }
  },
  setSetting: <K extends keyof Settings>(key: K, value: Settings[K]) =>
    run('insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value', key, JSON.stringify(value)),

  watches: () => all<Watch>('select url, terminalId, claudePid, sessionId, startedAt, kind, rounds, stuck from watches'),
  watchRows: () => all<WatchRow>('select * from watches'),
  /** Records a watch; a /steward takes the whole session, so it replaces every watch there. */
  setWatch(url: string, session: Pick<Session, 'terminalId' | 'claudePid' | 'sessionId'>, kind: Watch['kind'] = 'steward') {
    if (kind === 'steward') run('delete from watches where terminalId = ?', session.terminalId)
    run('delete from watches where url = ?', url)
    run('insert into watches (url, terminalId, claudePid, sessionId, startedAt, kind) values (?,?,?,?,?,?)', url, session.terminalId, session.claudePid, session.sessionId, Date.now(), kind)
  },
  /** Ends the /steward watch a terminal runs; the canvas's own watch is not the session's to stop. */
  endWatches: (terminalId: string) => run("delete from watches where terminalId = ? and kind = 'steward'", terminalId),
  endWatch: (url: string) => run('delete from watches where url = ?', url),
  watchNudged: (url: string, key: string) => run('update watches set nudgedKey = ?, nudgedAt = ?, rounds = rounds + 1, stuck = null where url = ?', key, Date.now(), url),
  setWatchStuck: (url: string, stuck: string | null) => run('update watches set stuck = ? where url = ?', stuck, url),
  setWatchAsked: (url: string, sha: string) => run('update watches set askedSha = ? where url = ?', sha, url),
  /** Returns when the canvas first saw this commit at the head of the pull request, recording now if it is new. */
  headSeenAt(url: string, sha: string, now: number): number {
    const seen = all<{ sha: string; at: number }>('select sha, at from head_seen where url = ?', url)[0]
    if (seen?.sha === sha) return seen.at
    run('insert into head_seen (url, sha, at) values (?,?,?) on conflict (url) do update set sha = excluded.sha, at = excluded.at', url, sha, now)
    return now
  },

  replaceEdges(projectId: number, edges: Array<Omit<Edge, 'projectId'>>) {
    run('delete from edges where projectId = ?', projectId)
    for (const edge of edges) {
      run('insert or ignore into edges (projectId, blocker, blocked) values (?,?,?)', projectId, edge.blocker, edge.blocked)
    }
  },
}
