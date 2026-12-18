import { randomUUID } from 'node:crypto'
import type { Project, SharedWallEntry, WallEntry } from '../shared.ts'
import { store } from './db.ts'
import { projectDocuments, saveDocument, viewer } from './linear.ts'

const TITLE = 'Session Canvas wall'
// Each person's own wall document from before the wall was shared; the user's becomes the shared one.
const OLD_TITLE = 'Wall · '
const MARKER = '+++ Data for Session Canvas'
// The data block is the json fence after the document's last marker, so text in an entry cannot be mistaken for it.
const DATA = /```json\s*\n([\s\S]*?)\n\s*```/
/** The longest text a wall entry may hold, applied where entries are written, published and read back. */
export const WALL_LIMITS = { question: 2000, answer: 2000, why: 1000, name: 80 }
const LIMITS = WALL_LIMITS
/** Returns a wall text trimmed and cut to its limit, or null when there is none. */
export const wallText = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null)
/** How a session should write what it posts to the wall, since every session on the project reads every entry. */
export const WALL_STYLE = `Write it like a note to a colleague, as short as it can be. Keep what a session needs on every task: the rule, and the few values it will use. Leave out how you found it, what it replaces and anything needed only once: put that in a comment on the Linear ticket or a file in the repo, and say where it is. Write out a full command only when the command is the point of the entry. Several related points may share one entry.`
const docs = new Map<number, string>()
const pending = new Map<number, ReturnType<typeof setTimeout>>()

/** Returns the URL of each project's shared wall document, by project ID. */
export const wallDocs = () => Object.fromEntries(docs)

export const day = (at: number) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

/** Writes the shared wall as a Linear document people can read, with the entries also kept as data so every canvas can read them back exactly. */
export function renderWall(entries: SharedWallEntry[]): string {
  const live = entries.filter((e) => e.status !== 'removed')
  const by = (e: SharedWallEntry) => ` (${e.by.name}, ${day(e.at)})${e.why ? `\n  Why: ${e.why}` : ''}`
  const list = (title: string, items: SharedWallEntry[], line: (e: SharedWallEntry) => string) =>
    items.length ? `## ${title}\n\n${items.map((e) => `- ${line(e)}${by(e)}`).join('\n')}\n\n` : ''
  return (
    `The decisions, reminders and open questions everyone on this project shares through Session Canvas. Each canvas keeps this document in sync and gives it to its sessions, so change entries on the canvas, not here.\n\n` +
    list('Decisions', live.filter((e) => e.kind === 'decision' && e.status === 'active'), (e) => `**${e.question}** ${e.answer ?? ''}`.trim()) +
    list('Reminders', live.filter((e) => e.kind === 'reminder' && e.status === 'active'), (e) => e.answer ?? '') +
    list('Open questions', live.filter((e) => e.status === 'open'), (e) => e.question ?? '') +
    `${MARKER}\n\n\`\`\`json\n${JSON.stringify({ version: 2, entries })}\n\`\`\`\n\n+++\n`
  )
}

/** Reads the entries back out of a shared wall document, or null when it holds none. */
export function parseWall(content: string): SharedWallEntry[] | null {
  try {
    // As its own line: inside the JSON an entry's line breaks are escaped, so a copy of the marker there never matches.
    const at = content.lastIndexOf(`\n${MARKER}\n`)
    const data = JSON.parse(at < 0 ? '' : (content.slice(at).match(DATA)?.[1] ?? ''))
    if (data?.version !== 2 || !Array.isArray(data.entries)) return null
    const text = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : null)
    return data.entries
      .filter((e: any) => typeof e?.id === 'string' && ['decision', 'reminder'].includes(e.kind) && ['active', 'open', 'removed'].includes(e.status))
      .filter((e: any) => typeof e.by?.id === 'string' && typeof e.by?.name === 'string' && Number.isFinite(e.at))
      .map((e: any) => ({
        id: e.id,
        kind: e.kind,
        question: text(e.question, LIMITS.question),
        answer: text(e.answer, LIMITS.answer),
        why: text(e.why, LIMITS.why),
        status: e.status,
        by: { id: e.by.id, name: e.by.name.slice(0, LIMITS.name) },
        at: e.at,
      }))
  } catch {
    return null
  }
}

const shared = (entry: WallEntry, me: { id: string; name: string }): SharedWallEntry => ({
  id: entry.sharedId!,
  kind: entry.kind,
  question: entry.question?.slice(0, LIMITS.question) ?? null,
  answer: entry.answer?.slice(0, LIMITS.answer) ?? null,
  why: entry.why?.slice(0, LIMITS.why) ?? null,
  status: entry.status as SharedWallEntry['status'],
  by: { id: entry.authorId ?? me.id, name: (entry.authorName ?? me.name).slice(0, LIMITS.name) },
  at: entry.updatedAt,
})

const sorted = (entries: SharedWallEntry[]) => [...entries].sort((a, b) => a.id.localeCompare(b.id))

const running = new Map<number, Promise<boolean>>()

/** Merges a project's wall with its shared document in Linear, the newer version of each entry winning, and returns true when the local wall changed. */
export function syncSharedWall(project: Project): Promise<boolean> {
  // Two syncs of one project at once could both create the document, so a second waits for the first.
  const run = (running.get(project.id) ?? Promise.resolve(false)).catch(() => false).then(() => syncOnce(project))
  running.set(project.id, run)
  return run.finally(() => running.get(project.id) === run && running.delete(project.id))
}

async function syncOnce(project: Project): Promise<boolean> {
  const me = viewer.me
  if (!project.linearProjectId || !me) return false
  let doc = (await projectDocuments(project.linearProjectId, TITLE)).find((d) => d.title === TITLE)
  doc ??= (await projectDocuments(project.linearProjectId, OLD_TITLE)).find((d) => d.creator?.id === me.id)
  const parsed = doc ? parseWall(doc.content) : null
  // A shared document whose data cannot be read is left alone: writing over it would lose everyone else's entries.
  if (doc?.title === TITLE && !parsed) {
    console.error(`The shared wall document for "${project.name}" could not be read, so it was not updated: ${doc.url}`)
    return false
  }
  const remote = parsed ?? []
  const mine = () => store.wall().filter((entry) => entry.projectId === project.id)

  for (const entry of mine()) {
    if (!entry.sharedId && (entry.status === 'active' || entry.status === 'open')) store.shareWallEntry(entry.id, randomUUID())
  }
  const local = new Map(mine().flatMap((entry) => (entry.sharedId ? [[entry.sharedId, entry] as const] : [])))
  let changed = false
  for (const entry of remote) {
    const here = local.get(entry.id)
    if (here && entry.at <= here.updatedAt) continue
    store.applySharedWallEntry(project.id, entry, entry.by.id === me.id)
    changed = true
  }

  // Removed entries stay in the document for good: dropping them would let a canvas that missed the removal bring the entry back.
  const merged = mine()
    .filter((e) => e.sharedId && (e.status === 'active' || e.status === 'open' || e.status === 'removed'))
    .map((e) => shared(e, me))
  if (!doc || doc.title !== TITLE || JSON.stringify(sorted(remote)) !== JSON.stringify(sorted(merged))) {
    const url = await saveDocument({ id: doc?.id ?? null, projectId: project.linearProjectId, title: TITLE, content: renderWall(sorted(merged)) })
    docs.set(project.id, url)
  } else {
    docs.set(project.id, doc.url)
  }
  return changed
}

/** Shares a change to a project's wall a few seconds after it is made, instead of at the next Linear sync. */
export function shareSoon(projectId: number, onChanged: () => void) {
  clearTimeout(pending.get(projectId))
  pending.set(
    projectId,
    setTimeout(() => {
      pending.delete(projectId)
      const project = store.project(projectId)
      if (project) syncSharedWall(project).then((changed) => changed && onChanged(), (err) => console.error('Sharing the wall failed:', err.message))
    }, 5000),
  )
}
