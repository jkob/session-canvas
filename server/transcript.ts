import fs from 'node:fs'
import type { TranscriptItem } from '../shared.ts'

const MAX_RESULT = 6000

function clean(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<\/?pasted_content[^>]*>\n?/g, '')
    .trim()
}

function userText(text: string): string | null {
  if (/^\s*<(local-command-caveat|local-command-stdout|task-notification)>/.test(text)) return null
  if (text.startsWith('This session is being continued from a previous conversation that ran out of context.')) return null
  const command = text.match(/<command-name>([\s\S]*?)<\/command-name>/)
  if (command) {
    const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] ?? ''
    return `${command[1].trim()} ${args.trim()}`.trim()
  }
  return clean(text) || null
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part) => (part.type === 'text' ? part.text : part.type === 'tool_reference' ? part.tool_name : `[${part.type}]`)).join('\n')
}

/** Turns one transcript line into the items shown in the conversation view. */
export function parseLine(line: string): TranscriptItem[] {
  if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) return []
  let entry: any
  try {
    entry = JSON.parse(line)
  } catch {
    return []
  }
  if ((entry.type !== 'user' && entry.type !== 'assistant') || entry.isMeta || entry.isSidechain || entry.isCompactSummary) return []
  const content = entry.message?.content
  const base = { role: entry.type as 'user' | 'assistant', ts: entry.timestamp ?? null }
  if (typeof content === 'string') {
    const text = entry.type === 'user' ? userText(content) : content
    return text ? [{ ...base, id: entry.uuid, kind: 'text', text }] : []
  }
  if (!Array.isArray(content)) return []
  const items: TranscriptItem[] = []
  content.forEach((part: any, index: number) => {
    const id = `${entry.uuid}:${index}`
    if (part.type === 'text') {
      const text = entry.type === 'user' ? userText(part.text) : part.text.trim()
      if (text) items.push({ ...base, id, kind: 'text', text })
    } else if (part.type === 'tool_use') {
      items.push({
        ...base,
        id,
        kind: 'tool',
        text: '',
        toolName: part.name,
        toolUseId: part.id,
        toolInput: part.input,
      })
    } else if (part.type === 'tool_result') {
      items.push({
        ...base,
        id,
        kind: 'result',
        text: clean(resultText(part.content)).slice(0, MAX_RESULT),
        toolUseId: part.tool_use_id,
        isError: Boolean(part.is_error),
      })
    }
  })
  return items
}

/** Reads the complete lines written after an offset and returns them with the new offset; a file that shrank starts over at 0. */
export function readLinesFrom(file: string, offset: number): { lines: string[]; offset: number } {
  const size = fs.statSync(file).size
  if (size <= offset) return { lines: [], offset: size < offset ? 0 : offset }
  const buffer = Buffer.alloc(size - offset)
  const fd = fs.openSync(file, 'r')
  fs.readSync(fd, buffer, 0, buffer.length, offset)
  fs.closeSync(fd)
  const end = buffer.lastIndexOf(10)
  if (end < 0) return { lines: [], offset }
  return { lines: buffer.subarray(0, end).toString('utf8').split('\n'), offset: offset + end + 1 }
}

/** Reads complete transcript lines from an offset and returns the items and the new offset. */
export function readFrom(file: string, offset: number): { items: TranscriptItem[]; offset: number } {
  const { lines, offset: next } = readLinesFrom(file, offset)
  return { items: lines.flatMap(parseLine), offset: next }
}
