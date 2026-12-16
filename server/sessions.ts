import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Session } from '../shared.ts'
import { config } from './config.ts'
import { herdr } from './herdr.ts'
import { isWindows } from './platform.ts'

interface HerdrAgent {
  agent: string
  agent_status: Session['status']
  cwd: string
  pane_id: string
  workspace_id: string
  terminal_id: string
  terminal_title_stripped: string
  state_change_seq: number
}

const pidByTerminal = new Map<string, number>()
const transcriptPaths = new Map<string, string>()
interface TranscriptMeta {
  mtime: number
  branch: string | null
  model: string | null
  effort: string | null
}
const metaCache = new Map<string, TranscriptMeta>()

async function claudePid(agent: HerdrAgent): Promise<number | null> {
  const cached = pidByTerminal.get(agent.terminal_id)
  if (cached && fs.existsSync(path.join(config.claudeDir, 'sessions', `${cached}.json`))) return cached
  if (isWindows) return windowsClaudePid(agent)
  const { process_info } = await herdr('pane.process_info', { pane_id: agent.pane_id })
  const pids: number[] = process_info.foreground_processes.map((p: { pid: number }) => p.pid)
  const pid = pids.find((p) => fs.existsSync(path.join(config.claudeDir, 'sessions', `${p}.json`)))
  if (!pid) return null
  pidByTerminal.set(agent.terminal_id, pid)
  return pid
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const samePath = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()

/**
 * Windows has no foreground process group, so herdr may not name Claude's process in pane.process_info. Takes any
 * process ID herdr does report, and otherwise picks the newest running Claude session started in the pane's folder
 * that no other pane has claimed.
 */
async function windowsClaudePid(agent: HerdrAgent): Promise<number | null> {
  const dir = path.join(config.claudeDir, 'sessions')
  const known = (pid: number) => fs.existsSync(path.join(dir, `${pid}.json`))
  const info = await herdr('pane.process_info', { pane_id: agent.pane_id }).then((r) => r?.process_info, () => null)
  const reported = Object.values(info ?? {})
    .flatMap((value) => (Array.isArray(value) ? value : []))
    .map((p: { pid?: unknown }) => p?.pid)
    .filter((pid): pid is number => typeof pid === 'number')
  let pid = reported.find(known) ?? null
  if (!pid && fs.existsSync(dir)) {
    const claimed = new Set([...pidByTerminal].filter(([terminal]) => terminal !== agent.terminal_id).map(([, p]) => p))
    const candidates = fs
      .readdirSync(dir)
      .filter((name) => /^\d+\.json$/.test(name))
      .map((name) => ({ pid: Number(name.slice(0, -5)), file: path.join(dir, name) }))
      .filter((c) => !claimed.has(c.pid) && alive(c.pid))
      .flatMap((c) => {
        try {
          const { cwd } = JSON.parse(fs.readFileSync(c.file, 'utf8'))
          return typeof cwd === 'string' && samePath(cwd, agent.cwd) ? [{ ...c, mtime: fs.statSync(c.file).mtimeMs }] : []
        } catch {
          return []
        }
      })
      .sort((a, b) => b.mtime - a.mtime)
    pid = candidates[0]?.pid ?? null
  }
  if (pid) pidByTerminal.set(agent.terminal_id, pid)
  return pid
}

/** The folder Claude Code keeps a working directory's transcripts in. */
export const projectDir = (cwd: string) => path.join(config.claudeDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))

/** Returns the transcript file for a session, or null when it has not been written yet. */
export function transcriptPath(sessionId: string, cwd?: string): string | null {
  const known = transcriptPaths.get(sessionId)
  if (known) return known
  const root = path.join(config.claudeDir, 'projects')
  const candidates = cwd ? [path.basename(projectDir(cwd))] : []
  let found = candidates.map((dir) => path.join(root, dir, `${sessionId}.jsonl`)).find(fs.existsSync)
  if (!found) {
    const dirs = fs.existsSync(root) ? fs.readdirSync(root) : []
    found = dirs.map((dir) => path.join(root, dir, `${sessionId}.jsonl`)).find(fs.existsSync)
  }
  if (found) transcriptPaths.set(sessionId, found)
  return found ?? null
}

function readMeta(file: string): TranscriptMeta {
  const stat = fs.statSync(file)
  const cached = metaCache.get(file)
  if (cached && cached.mtime === stat.mtimeMs) return cached
  const size = Math.min(stat.size, 256 * 1024)
  const buffer = Buffer.alloc(size)
  const fd = fs.openSync(file, 'r')
  fs.readSync(fd, buffer, 0, size, stat.size - size)
  fs.closeSync(fd)
  const tail = buffer.toString('utf8')
  const last = (pattern: RegExp) => [...tail.matchAll(pattern)].at(-1)?.[1]
  const branch = last(/"gitBranch":"([^"]*)"/g)
  const meta = {
    mtime: stat.mtimeMs,
    branch: (branch && branch !== 'HEAD' ? branch : cached?.branch) ?? null,
    model: last(/"model":"(claude-[^"]+)"/g) ?? cached?.model ?? null,
    effort: last(/"effort":"([a-z]+)"/g) ?? cached?.effort ?? null,
  }
  metaCache.set(file, meta)
  return meta
}

const branchCache = new Map<string, { branch: string | null; at: number }>()

/** Returns the branch a folder has checked out, asked from git at most every 20 seconds. */
function folderBranch(cwd: string): string | null {
  const cached = branchCache.get(cwd)
  if (cached && Date.now() - cached.at < 20000) return cached.branch
  let branch: string | null = null
  try {
    branch = execFileSync('git', ['-C', cwd, 'branch', '--show-current'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null
  } catch {}
  branchCache.set(cwd, { branch, at: Date.now() })
  return branch
}

async function describe(agent: HerdrAgent): Promise<Session> {
  const session: Session = {
    paneId: agent.pane_id,
    workspaceId: agent.workspace_id,
    terminalId: agent.terminal_id,
    stateSeq: agent.state_change_seq,
    status: agent.agent_status,
    cwd: agent.cwd,
    title: agent.terminal_title_stripped,
    sessionId: null,
    gitBranch: null,
    model: null,
    effort: null,
    claudeVersion: null,
    claudePid: null,
    updatedAt: null,
    bossProjectId: null,
    verifierTicketId: null,
  }
  try {
    const pid = await claudePid(agent)
    if (!pid) return session
    session.claudePid = pid
    const file = path.join(config.claudeDir, 'sessions', `${pid}.json`)
    const info = JSON.parse(fs.readFileSync(file, 'utf8'))
    session.sessionId = info.sessionId
    session.claudeVersion = typeof info.version === 'string' ? info.version : null
    const transcript = transcriptPath(info.sessionId, info.cwd)
    if (transcript) {
      const meta = readMeta(transcript)
      session.gitBranch = meta.branch
      session.model = meta.model
      session.effort = meta.effort
      session.updatedAt = Math.round(meta.mtime)
    }
  } catch {
    pidByTerminal.delete(agent.terminal_id)
  }
  session.gitBranch ??= folderBranch(agent.cwd)
  return session
}

/** Returns every Claude session herdr is running, matched to its transcript. */
export async function listSessions(): Promise<Session[]> {
  const { agents } = await herdr<{ agents: HerdrAgent[] }>('agent.list')
  return Promise.all(agents.filter((a) => a.agent === 'claude').map(describe))
}
