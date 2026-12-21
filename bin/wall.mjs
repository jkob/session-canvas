#!/usr/bin/env node
const BASE = process.env.SESSION_CANVAS_URL ?? 'http://127.0.0.1:4310'
const [command, ...rest] = process.argv.slice(2)
const project = process.env.SESSION_CANVAS_PROJECT ?? ''

async function call(path, options, timeoutMs = 1500) {
  const response = await fetch(BASE + path, { ...options, signal: AbortSignal.timeout(timeoutMs) })
  return response.json()
}

async function stdinJson() {
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

try {
  if (command === 'hook') {
    const input = await stdinJson()
    const query = new URLSearchParams({
      cwd: input.cwd ?? process.cwd(),
      session: input.session_id ?? '',
      event: input.hook_event_name ?? 'SessionStart',
      project,
    })
    const { text } = await call(`/api/wall/context?${query}`)
    if (text) console.log(text)
  } else if (command === 'ask' || command === 'propose') {
    const whyAt = rest.indexOf('--why')
    const why = whyAt >= 0 ? rest[whyAt + 1] : undefined
    const text = (whyAt >= 0 ? rest.slice(0, whyAt) : rest).join(' ')
    const result = await call(`/api/wall/${command}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: process.cwd(), project, text, why }),
    })
    console.log(result.error ? `Not posted: ${result.error}` : `Posted your ${result.posted} to the wall. The user will see it on the canvas.`)
  } else if (command === 'decide' || command === 'remind' || command === 'merge') {
    const flag = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined)
    // Numbers may come as "3,5", "3, 5" or "[3] [5]": take every word up to the next flag.
    const numbers = (name) => {
      if (!rest.includes(name)) return undefined
      const words = rest.slice(rest.indexOf(name) + 1)
      const end = words.findIndex((word) => word.startsWith('--'))
      return (end < 0 ? words : words.slice(0, end)).join(' ').split(/[^0-9]+/).filter(Boolean).map(Number)
    }
    const firstFlag = rest.findIndex((word) => ['--answer', '--why', '--replaces'].includes(word))
    const text = (firstFlag >= 0 ? rest.slice(0, firstFlag) : rest).join(' ')
    const result = await call(`/api/wall/${command}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project, text, answer: flag('--answer'), why: flag('--why'), replaces: numbers('--replaces') }),
    })
    console.log(result.error ? `Not posted: ${result.error}` : `The ${result.posted} is on the wall.`)
  } else if (command === 'plan' || command === 'plan-created') {
    const { readFileSync } = await import('node:fs')
    const body = command === 'plan' ? { project, plan: JSON.parse(readFileSync(rest[0], 'utf8')) } : { project }
    const result = await call(`/api/plan/${command === 'plan' ? 'draft' : 'created'}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, 60000)
    if (result.error) console.log(`Not accepted: ${result.error}`)
    else console.log(command === 'plan' ? `The draft plan (${result.tickets} tickets) is on the canvas. Wait for the user to approve it or ask for changes.` : 'The canvas now shows the real tickets.')
  } else if (command === 'verdict') {
    const { readFileSync } = await import('node:fs')
    const result = await call('/api/verify/verdict', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticketId: process.env.SESSION_CANVAS_VERIFY, key: process.env.SESSION_CANVAS_VERIFY_KEY, result: JSON.parse(readFileSync(rest[0], 'utf8')) }),
    })
    console.log(result.error ? `Not recorded: ${result.error}` : 'Result recorded. Post it on the pull request, stop what you started, and end your turn.')
  } else if (command === 'overview') {
    const result = await call(`/api/wall/overview?${new URLSearchParams({ cwd: process.cwd(), project })}`)
    console.log(result.text ?? `No overview: ${result.error}`)
  } else {
    console.log('Usage: wall.mjs overview | ask "<question>" | propose "<text>" [--why "<reason>"]')
  }
} catch {
  if (command !== 'hook') console.log('Not posted: the Session Canvas server is not running.')
}
