import fs from 'node:fs'
import path from 'node:path'
import type { Project } from '../shared.ts'
import { config } from './config.ts'
import { shellPath } from './platform.ts'
import { WALL_STYLE } from './sharedwall.ts'
import { line, sharedEntries } from './wall.ts'

const CLI = shellPath(path.join(import.meta.dirname, '..', 'bin', 'wall.mjs'))

const listFile = (projectId: number) => path.join(config.dataDir, `tidy-wall-${projectId}.md`)

/** When a project's wall was last written out for its boss to tidy, or 0. */
export function tidyListedAt(projectId: number): number {
  try {
    return fs.statSync(listFile(projectId)).mtimeMs
  } catch {
    return 0
  }
}

/** Writes a project's live wall entries, numbered, to a file and returns the message that asks its boss to tidy them, or null when the wall has no reminder on it. */
export function tidyMessage(project: Project): string | null {
  const live = sharedEntries(project.id).settled
  if (!live.some((entry) => entry.kind === 'reminder')) return null
  // The list runs to tens of thousands of characters, too much to type into the session.
  const file = listFile(project.id)
  fs.writeFileSync(file, live.map((entry) => `[${entry.id}] ${entry.kind}: ${line(entry).slice(2).replace(/\s*\n\s*/g, ' / ')}`).join('\n') + '\n')
  return `Tidy the wall of "${project.name}". Every session on the project reads all of it, so it should hold only what they need, said once. Every live entry is in ${shellPath(file)}, one per line, with its number in brackets. Read that file first.
Change nothing yourself: everything you post is a suggestion the user confirms on the canvas.
1. Merge and shorten reminders. Where reminders overlap, or one is longer than a session needs on every task, suggest one replacement: node ${CLI} merge "<the new text>" --replaces <numbers, comma separated, no spaces> --why "<reason>". One number is fine when you only shorten an entry. ${WALL_STYLE} Keep every rule and value that changes what a session would do. You write no files or ticket comments here, so a detail may go only when the entry can say where else it already is; if it is nowhere else, keep it. Leave decisions as they are.
2. Conflicts. Where two entries say different things on the same point, do not pick one and do not merge them. Post the conflict as a question: node ${CLI} ask "<what each entry says, who wrote it and when, and what must be decided>".
3. Out of date. Where an entry no longer applies, for example because its ticket is done, do not replace it: list it in your reply with the reason, and the user removes it.
Entries that are fine stay untouched. End with a short list of what you suggested and what you left alone.`
}
