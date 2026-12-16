import os from 'node:os'
import path from 'node:path'
import { defaultHerdrSocket } from './platform.ts'

const expand = (p: string) => (p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p)

export const config = {
  port: Number(process.env.PORT ?? 4310),
  webOrigins: ['http://localhost:4300', 'http://127.0.0.1:4300'],
  herdrSocket: expand(process.env.HERDR_SOCKET ?? defaultHerdrSocket()),
  claudeDir: expand(process.env.CLAUDE_CONFIG_DIR ?? '~/.claude'),
  terminalApp: process.env.TERMINAL_APP || null,
  defaultRepo: process.env.DEFAULT_REPO ?? '',
  otherSessionDir: process.env.OTHER_SESSION_DIR ?? '',
  claudeCmd: process.env.CLAUDE_CMD ?? 'claude',
  startPrompt:
    process.env.START_PROMPT ??
    'Work on Linear issue {identifier}: {title}. Start by reading the issue in Linear.',
  cruisePrompt:
    process.env.CRUISE_PROMPT ??
    'Work on Linear issue {identifier}: {title}. Read the issue in Linear, implement it, and open a pull request against main when it is done. You were started by cruise mode and nobody is watching: carry routine steps through without asking, and stop to ask only when a decision is really the user\'s to make.',
  sessionEnv: process.env.SESSION_ENV ?? '',
  usageEveryMs: Number(process.env.USAGE_EVERY_MINUTES ?? 10) * 60 * 1000,
  scopeModel: process.env.SCOPE_MODEL ?? 'fable',
  scopeEffort: process.env.SCOPE_EFFORT ?? 'max',
  scopingSkill: process.env.SCOPING_SKILL || null,
  ticketSkill: process.env.TICKET_SKILL || null,
  cruiseMaxSessions: Number(process.env.CRUISE_MAX_SESSIONS ?? 3),
  linearApiKey: process.env.LINEAR_API_KEY || null,
  dataDir: path.join(import.meta.dirname, '..', 'data'),
}

/** Returns the folder a project's sessions start in, or null when neither the project nor DEFAULT_REPO names one. */
export function projectRepo(repoPath: string | null): string | null {
  const folder = repoPath ?? config.defaultRepo
  return folder ? expand(folder) : null
}

/** Returns the folder a session outside any ticket starts in: OTHER_SESSION_DIR, else the folder that holds DEFAULT_REPO, else home. */
export function otherSessionFolder(): string {
  if (config.otherSessionDir) return expand(config.otherSessionDir)
  return config.defaultRepo ? path.dirname(expand(config.defaultRepo)) : os.homedir()
}

export { expand }
