#!/usr/bin/env node
// Starts Claude in a herdr pane on Windows, where the pane's shell (PowerShell or cmd.exe) cannot run the POSIX command
// line the canvas types on macOS. The server writes the launch to a JSON file (see claudeCommandLine in
// server/platform.ts) and types "node bin/launch.mjs <file>". Not used on macOS or Linux.
import { readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import spawn from 'cross-spawn'

const expand = (value) => (value.startsWith('~') ? path.join(os.homedir(), value.slice(1)) : value)

const file = process.argv[2]
const spec = JSON.parse(readFileSync(file, 'utf8'))
rmSync(file, { force: true })

// CLAUDE_CMD may start with NAME=value words, for example "CLAUDE_CONFIG_DIR=~/.claude-work claude".
const env = { ...process.env }
const words = spec.command.split(/\s+/).filter(Boolean)
while (words.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) {
  const word = words.shift()
  const at = word.indexOf('=')
  env[word.slice(0, at)] = expand(word.slice(at + 1))
}
for (const [name, value] of Object.entries(spec.env)) env[name] = expand(value)

const [program, ...commandArgs] = words
const args = [...commandArgs, ...spec.args.map((arg) => ('file' in arg ? readFileSync(arg.file, 'utf8') : arg.text))]

// Ctrl+C reaches every process in the console on Windows; Claude handles it, so this wrapper must not exit on it.
process.on('SIGINT', () => {})
const child = spawn(program, args, { stdio: 'inherit', env })
child.on('error', (err) => {
  console.error(`Could not start ${program}: ${err.message}`)
  process.exit(1)
})
child.on('exit', (code) => process.exit(code ?? 0))
