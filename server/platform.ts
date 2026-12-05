import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Everything that differs between macOS/Linux and Windows lives here, so the rest of the server stays the same on
 * both. On macOS and Linux every function returns exactly what the server used before Windows support was added.
 */
export const isWindows = process.platform === 'win32'

/**
 * herdr's default socket: ~/.config/herdr/herdr.sock. On Windows herdr keeps it in its config folder,
 * %APPDATA%\herdr\herdr.sock unless XDG_CONFIG_HOME is set, and tells its panes the path in HERDR_SOCKET_PATH.
 */
export function defaultHerdrSocket(): string {
  if (!isWindows) return '~/.config/herdr/herdr.sock'
  if (process.env.HERDR_SOCKET_PATH) return process.env.HERDR_SOCKET_PATH
  const configHome = process.env.XDG_CONFIG_HOME || process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  return path.join(configHome, 'herdr', 'herdr.sock')
}

/** Turns herdr's socket path into what node:net connects to: on Windows herdr listens on the named pipe \\.\pipe\<path>. */
export function socketEndpoint(socketPath: string): string {
  if (!isWindows || socketPath.startsWith('\\\\')) return socketPath
  return `\\\\.\\pipe\\${socketPath}`
}

/**
 * Writes a path the way a Claude session should type it in a shell command. Claude Code runs its commands in Git Bash
 * on Windows, where backslashes are escape characters, so Windows paths are given with forward slashes.
 */
export const shellPath = (file: string) => (isWindows ? file.replace(/\\/g, '/') : file)

/**
 * The folder herdr keeps worktrees in, where short-lived sessions such as the usage check start. On Windows it is
 * created when missing instead of falling back to the home folder: Claude trusts a home folder for one session only,
 * so every session started there would stop at the "trust this folder" question.
 */
export function worktreesDir(): string {
  if (!isWindows) return os.homedir() + '/.herdr/worktrees'
  const dir = path.join(os.homedir(), '.herdr', 'worktrees')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** Brings the terminal app herdr runs in to the front. Only macOS has a way to do this. */
export function focusTerminalApp(app: string | null, run: (file: string, args: string[]) => void): void {
  if (app && process.platform === 'darwin') run('open', ['-a', app])
}

/**
 * True when a line of the screen shows Claude's input prompt. Windows terminals may draw it as ">" instead of "❯".
 * The prompt starts at the left edge: an indented "❯" is the cursor of a menu, such as "trust this folder".
 */
export const promptReady = isWindows ? /^[❯>]/m : /^❯/m

/** One word of a Claude command line: typed as is, quoted, or the contents of a file. */
export type Word = string | { quote: string } | { fileContents: string }

export interface ClaudeLaunch {
  /** Environment for the session, such as SESSION_ENV or SESSION_CANVAS_PROJECT=3. Written as NAME=value words. */
  env: string[]
  /** CLAUDE_CMD, which may itself start with NAME=value words. */
  command: string
  args: Word[]
}

const shellQuote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`

/** Splits NAME=value words, as written in SESSION_ENV, into an object. */
function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const at = word.indexOf('=')
    if (at > 0) env[word.slice(0, at)] = word.slice(at + 1)
  }
  return env
}

/**
 * Returns the text to type into a herdr pane to start Claude.
 *
 * On macOS and Linux the pane runs a POSIX shell, so this is the same shell command the canvas has always typed:
 * NAME=value prefixes, single quotes, and "$(cat file)" for file contents.
 *
 * On Windows the pane's shell may be PowerShell or cmd.exe, and neither understands that syntax. The launch is written
 * to a JSON file instead and the pane runs bin/launch.mjs with it, which sets the environment, reads the files and
 * starts Claude itself. The typed text is then only "node <script> <file>", which every Windows shell runs the same.
 */
export function claudeCommandLine(launch: ClaudeLaunch, dataDir: string): string {
  if (!isWindows) {
    const words = launch.args.map((word) =>
      typeof word === 'string' ? word : 'quote' in word ? shellQuote(word.quote) : `"$(cat ${shellQuote(word.fileContents)})"`,
    )
    return [...launch.env.filter(Boolean), launch.command, ...words].join(' ')
  }
  const dir = path.join(dataDir, 'launch')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`)
  const spec = {
    env: parseEnv(launch.env.join(' ')),
    command: launch.command,
    args: launch.args.map((word) => (typeof word === 'string' ? { text: word } : 'quote' in word ? { text: word.quote } : { file: word.fileContents })),
  }
  fs.writeFileSync(file, JSON.stringify(spec))
  const script = path.join(import.meta.dirname, '..', 'bin', 'launch.mjs')
  const quote = (p: string) => (/\s/.test(p) ? `"${p}"` : p)
  return `node ${quote(script)} ${quote(file)}`
}
