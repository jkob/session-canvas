import fs from 'node:fs'
import path from 'node:path'
import type { SlashCommand } from '../shared.ts'
import { config } from './config.ts'
import { transcriptPath } from './sessions.ts'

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

const cache = new Map<string, { size: number; commands: SlashCommand[] }>()

/** Skills from the transcript's latest full skill listing plus any added since, as Claude Code recorded them for this session. */
function listedSkills(file: string): SlashCommand[] | null {
  const size = fs.statSync(file).size
  const cached = cache.get(file)
  if (cached?.size === size) return cached.commands
  let skills: Map<string, string> | null = null
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"skill_listing"')) continue
    let listing
    try {
      listing = JSON.parse(line).attachment
    } catch {
      continue
    }
    if (listing?.type !== 'skill_listing' || !Array.isArray(listing.names)) continue
    if (listing.isInitial || !skills) skills = new Map()
    const content: string = listing.content ?? ''
    const starts = listing.names.map((name: string) => ({ name, at: content.indexOf(`- ${name}: `) }))
    for (const { name, at } of starts) {
      const next = starts.map((s: { at: number }) => s.at).filter((other: number) => other > at).sort((a: number, b: number) => a - b)[0]
      skills.set(name, at < 0 ? '' : content.slice(at + name.length + 4, next ?? content.length).trim())
    }
  }
  const commands = skills ? [...skills].map(([name, description]) => ({ name, description, builtIn: false })) : null
  if (commands) cache.set(file, { size, commands })
  return commands
}

/** The newest transcript in a project folder that has a skill listing, for a session that has not written one yet. */
function siblingSkills(dir: string): SlashCommand[] | null {
  if (!fs.existsSync(dir)) return null
  const others = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => ({ file: path.join(dir, name), at: fs.statSync(path.join(dir, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at)
    .slice(0, 5)
  for (const other of others) {
    const skills = listedSkills(other.file)
    if (skills) return skills
  }
  return null
}

/** The slash commands a session can run: Claude Code's own and the skills it was told about. */
export function slashCommands(sessionId: string | null, cwd: string): SlashCommand[] {
  const file = sessionId ? transcriptPath(sessionId, cwd) : null
  const folder = file ? path.dirname(file) : path.join(config.claudeDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  const skills = (file ? listedSkills(file) : null) ?? siblingSkills(folder) ?? []
  const skillNames = new Set(skills.map((skill) => skill.name))
  return [...BUILT_IN.filter((command) => !skillNames.has(command.name)), ...skills]
}
