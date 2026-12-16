import fs from 'node:fs'
import path from 'node:path'
import type { SlashCommand } from '../shared.ts'
import { projectDir, transcriptPath } from './sessions.ts'

// Claude Code's own commands are not in the skill listing.
const BUILT_IN: SlashCommand[] = [
  { name: 'clear', description: 'Start a new conversation and clear the context.', builtIn: true },
  { name: 'compact', description: 'Summarise the conversation to free up context. Add instructions to steer the summary.', builtIn: true },
  { name: 'context', description: 'Show how the context window is used.', builtIn: true },
  { name: 'model', description: 'Switch the model for this session.', builtIn: true },
  { name: 'usage', description: 'Show plan usage and when the limits reset.', builtIn: true },
  { name: 'status', description: 'Show version, model, account and connection status.', builtIn: true },
  { name: 'mcp', description: 'Manage MCP server connections.', builtIn: true },
  { name: 'memory', description: 'Edit the memory files Claude reads.', builtIn: true },
]

// Transcripts grow to tens of MB, so each is parsed once and then only from where the last read stopped.
const parsed = new Map<string, { offset: number; skills: Map<string, string> | null }>()

/** Where "- name: " starts a line in a skill listing, or -1. */
const entryAt = (content: string, name: string) => {
  const entry = `- ${name}: `
  if (content.startsWith(entry)) return 0
  const at = content.indexOf(`\n${entry}`)
  return at < 0 ? -1 : at + 1
}

function applyListing(skills: Map<string, string> | null, listing: { names: string[]; content?: string; isInitial?: boolean }) {
  const next = listing.isInitial || !skills ? new Map<string, string>() : skills
  const content = listing.content ?? ''
  const starts = listing.names.map((name) => ({ name, at: entryAt(content, name) }))
  const ends = starts.map((s) => s.at).filter((at) => at >= 0).sort((a, b) => a - b)
  for (const { name, at } of starts) {
    const end = ends.find((other) => other > at) ?? content.length
    next.set(name, at < 0 ? '' : content.slice(at + name.length + 4, end).trim())
  }
  return next
}

/** Skills from the transcript's latest full skill listing plus any added since, as Claude Code recorded them for this session. */
function listedSkills(file: string): SlashCommand[] | null {
  let state = parsed.get(file) ?? { offset: 0, skills: null }
  try {
    const size = fs.statSync(file).size
    if (size < state.offset) state = { offset: 0, skills: null }
    if (size > state.offset) {
      const fd = fs.openSync(file, 'r')
      const buffer = Buffer.alloc(size - state.offset)
      fs.readSync(fd, buffer, 0, buffer.length, state.offset)
      fs.closeSync(fd)
      const lastNewline = buffer.lastIndexOf(0x0a)
      if (lastNewline >= 0) {
        for (const line of buffer.subarray(0, lastNewline).toString('utf8').split('\n')) {
          if (!line.includes('"skill_listing"')) continue
          try {
            const listing = JSON.parse(line).attachment
            if (listing?.type === 'skill_listing' && Array.isArray(listing.names)) state.skills = applyListing(state.skills, listing)
          } catch {}
        }
        state = { offset: state.offset + lastNewline + 1, skills: state.skills }
      }
    }
  } catch {
    return null
  }
  parsed.set(file, state)
  return state.skills ? [...state.skills].map(([name, description]) => ({ name, description, builtIn: false })) : null
}

/** The newest transcript in a project folder that has a skill listing, for a session that has not written one yet. */
function siblingSkills(dir: string): SlashCommand[] | null {
  let files: { file: string; at: number }[]
  try {
    files = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => ({ file: path.join(dir, name), at: fs.statSync(path.join(dir, name)).mtimeMs }))
  } catch {
    return null
  }
  for (const { file } of files.sort((a, b) => b.at - a.at).slice(0, 5)) {
    const skills = listedSkills(file)
    if (skills) return skills
  }
  return null
}

/** The slash commands a session can run: Claude Code's own and the skills it was told about. */
export function slashCommands(sessionId: string | null, cwd: string): SlashCommand[] {
  const file = sessionId ? transcriptPath(sessionId, cwd) : null
  const skills = (file ? listedSkills(file) : null) ?? siblingSkills(file ? path.dirname(file) : projectDir(cwd)) ?? []
  const skillNames = new Set(skills.map((skill) => skill.name))
  return [...BUILT_IN.filter((command) => !skillNames.has(command.name)), ...skills]
}
