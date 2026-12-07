import type { Project, SharedWallEntry, TeamWall, WallEntry } from '../shared.ts'
import { WALL_SHARE_LIMIT } from '../shared.ts'
import { store } from './db.ts'
import { projectDocuments, saveDocument, viewer } from './linear.ts'

const TITLE = 'Wall · '
const DATA = /```json\s*\n([\s\S]*?)\n\s*```/
const walls = new Map<number, TeamWall[]>()
// When this canvas first saw each teammate document's current version: sessions get changes by when they arrived here, not when Linear stamped them.
const arrived = new Map<string, { stamp: string; at: number }>()

/** Returns every teammate's wall known for a project, or for all projects. */
export const teamWalls = (projectId?: number) => (projectId === undefined ? [...walls.values()].flat() : (walls.get(projectId) ?? []))

// The same entries the user's own sessions get: live entries up to the limit, and open questions.
const shareable = (entries: WallEntry[]): SharedWallEntry[] =>
  [...entries.filter((entry) => entry.status === 'active').slice(0, WALL_SHARE_LIMIT), ...entries.filter((entry) => entry.status === 'open')].map(
    ({ kind, question, answer, why, status }) => ({ kind, question, answer, why, status }),
  )

/** Writes a wall as a Linear document people can read, with the entries also kept as data so other canvases can read them back exactly. */
export function renderWall(author: string, entries: SharedWallEntry[]): string {
  const why = (entry: SharedWallEntry) => (entry.why ? `\n  Why: ${entry.why}` : '')
  const list = (title: string, items: SharedWallEntry[], line: (entry: SharedWallEntry) => string) =>
    items.length ? `## ${title}\n\n${items.map((entry) => `- ${line(entry)}${why(entry)}`).join('\n')}\n\n` : ''
  const active = entries.filter((e) => e.status === 'active')
  return (
    `The decisions, reminders and open questions on ${author}'s Session Canvas wall for this project. Their canvas keeps this document up to date and shares it with their sessions, so change entries on the canvas, not here.\n\n` +
    list('Decisions', active.filter((e) => e.kind === 'decision'), (e) => `**${e.question}** ${e.answer ?? ''}`.trim()) +
    list('Reminders', active.filter((e) => e.kind === 'reminder'), (e) => e.answer ?? '') +
    list('Open questions', entries.filter((e) => e.status === 'open'), (e) => e.question ?? '') +
    `+++ Data for Session Canvas\n\n\`\`\`json\n${JSON.stringify({ version: 1, entries })}\n\`\`\`\n\n+++\n`
  )
}

/** Reads the entries back out of a wall document, or null when it holds none. */
export function parseWall(content: string): SharedWallEntry[] | null {
  try {
    const data = JSON.parse(content.match(DATA)?.[1] ?? '')
    if (!Array.isArray(data?.entries)) return null
    return data.entries
      .filter((e: any) => (e?.kind === 'decision' || e?.kind === 'reminder') && (e?.status === 'active' || e?.status === 'open'))
      .slice(0, WALL_SHARE_LIMIT * 2)
      .map((e: any) => ({ kind: e.kind, question: e.question ?? null, answer: e.answer ?? null, why: e.why ?? null, status: e.status }))
  } catch {
    return null
  }
}

/** Publishes the user's wall for a project to its Linear document and reads every teammate's, returning true when what teammates share changed. */
export async function syncTeamWall(project: Project): Promise<boolean> {
  const me = viewer.me
  if (!project.linearProjectId || !me) return false
  const docs = await projectDocuments(project.linearProjectId, TITLE)
  const mine = docs.find((doc) => doc.creator?.id === me.id)
  const entries = shareable(store.wall().filter((entry) => entry.projectId === project.id))
  const published = mine ? parseWall(mine.content) : null
  if ((mine || entries.length) && JSON.stringify(published) !== JSON.stringify(entries)) {
    await saveDocument({ id: mine?.id ?? null, projectId: project.linearProjectId, title: `${TITLE}${me.name}`, content: renderWall(me.name, entries) })
  }
  const theirs = docs
    .filter((doc) => doc.creator && doc.creator.id !== me.id)
    .map((doc) => {
      if (arrived.get(doc.id)?.stamp !== doc.updatedAt) arrived.set(doc.id, { stamp: doc.updatedAt, at: Date.now() })
      return { projectId: project.id, author: doc.creator!, url: doc.url, updatedAt: arrived.get(doc.id)!.at, entries: parseWall(doc.content) ?? [] }
    })
    .filter((wall) => wall.entries.length)
  const changed = JSON.stringify(theirs) !== JSON.stringify(walls.get(project.id) ?? [])
  walls.set(project.id, theirs)
  return changed
}
