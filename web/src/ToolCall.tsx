import { useState } from 'react'
import type { TranscriptItem } from '../../shared'

type Input = Record<string, unknown>

const MAX_TEXT = 8000
const cap = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n… (cut)` : text)
const str = (value: unknown) => (typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value))
const firstLine = (text: string) => text.trim().split('\n')[0].slice(0, 160)
const shortPath = (path: unknown) => str(path).split('/').slice(-3).join('/')

/** Splits a tool name into what is shown as its name and action, so `mcp__claude_ai_Planetscale__execute_write_query` reads as Planetscale, execute write query. */
export function toolTitle(name: string): { name: string; action: string | null } {
  const mcp = name.match(/^mcp__(.+)__([^_].*)$/)
  if (!mcp) return { name, action: null }
  const server = mcp[1]
    .replace(/^claude_ai_/, '')
    .replace(/^plugin_.*_(?=[^_]+$)/, '')
    .replace(/_/g, ' ')
  const prefix = `${server.toLowerCase().replace(/ /g, '_')}_`
  const action = (mcp[2].toLowerCase().startsWith(prefix) ? mcp[2].slice(prefix.length) : mcp[2]).replace(/_/g, ' ')
  return { name: server, action }
}

const toolNames = (names: string[]) =>
  names.map((name) => {
    const title = toolTitle(name)
    return title.action ? `${title.name} ${title.action}` : title.name
  })

/** The text an MCP tool call is most about, such as its query, when it has one. */
function mainArgument(input: Input): string {
  for (const key of ['query', 'sql', 'command', 'body', 'url', 'path', 'title', 'id', 'name']) {
    if (typeof input[key] === 'string' && input[key]) return input[key] as string
  }
  return Object.values(input).find((value): value is string => typeof value === 'string' && value.length > 0) ?? ''
}

/** Returns the one line shown next to a tool's name. */
function summary(tool: string, input: Input): string {
  switch (tool) {
    case 'Bash':
      return firstLine(str(input.description || input.command))
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return shortPath(input.file_path ?? input.notebook_path)
    case 'Grep':
      return `${str(input.pattern)}${input.path ? ` in ${shortPath(input.path)}` : ''}`
    case 'Agent':
      return `${str(input.description)}${input.subagent_type ? ` (${str(input.subagent_type)})` : ''}`
    case 'SendMessage':
      return `${str(input.to)}: ${firstLine(str(input.summary || input.message))}`
    case 'Skill':
      return `${str(input.skill)} ${str(input.args)}`.trim()
    case 'ToolSearch': {
      const query = str(input.query)
      return query.startsWith('select:') ? toolNames(query.slice(7).split(',')).join(', ') : query
    }
    case 'TodoWrite':
      return Array.isArray(input.todos) ? `${input.todos.length} to-dos` : ''
    default:
      return firstLine(tool.startsWith('mcp__') ? mainArgument(input) : str(input.description ?? input.url ?? input.query ?? input.pattern ?? input.prompt ?? ''))
  }
}

function Diff({ before, after }: { before: string; after: string }) {
  return (
    <pre className="tool-code tool-diff">
      {(before ? cap(before).split('\n') : []).map((line, i) => (
        <span key={`-${i}`} className="is-removed">{`- ${line}\n`}</span>
      ))}
      {cap(after).split('\n').map((line, i) => (
        <span key={`+${i}`} className="is-added">{`+ ${line}\n`}</span>
      ))}
    </pre>
  )
}

/** Lists a call's arguments: short ones as label and value, long text as its own block. */
function Fields({ input, skip = [] }: { input: Input; skip?: string[] }) {
  const entries = Object.entries(input).filter(([key, value]) => !skip.includes(key) && value != null && value !== '')
  const isBlock = (value: unknown) =>
    typeof value === 'string' ? value.includes('\n') || value.length > 80 : typeof value === 'object' && value !== null && JSON.stringify(value).length > 80
  const short = entries.filter(([, value]) => !isBlock(value))
  const long = entries.filter(([, value]) => isBlock(value))
  return (
    <>
      {short.length > 0 && (
        <dl className="tool-fields">
          {short.map(([key, value]) => (
            <div key={key}>
              <dt>{key.replace(/_/g, ' ')}</dt>
              <dd>{str(value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {long.map(([key, value]) => (
        <div key={key} className="tool-block">
          <span className="tool-label">{key.replace(/_/g, ' ')}</span>
          <pre className="tool-code">{cap(typeof value === 'string' ? value : JSON.stringify(value, null, 2))}</pre>
        </div>
      ))}
    </>
  )
}

function Body({ tool, input }: { tool: string; input: Input }) {
  switch (tool) {
    case 'Bash':
      return (
        <>
          {Boolean(input.description) && <p className="tool-note">{str(input.description)}</p>}
          <pre className="tool-code">$ {cap(str(input.command))}</pre>
          <Fields input={input} skip={['command', 'description']} />
        </>
      )
    case 'Edit':
      return (
        <>
          <p className="tool-note">{str(input.file_path)}{input.replace_all ? ' (every match)' : ''}</p>
          <Diff before={str(input.old_string)} after={str(input.new_string)} />
        </>
      )
    case 'Write':
      return (
        <>
          <p className="tool-note">{str(input.file_path)}</p>
          <pre className="tool-code">{cap(str(input.content))}</pre>
        </>
      )
    case 'MultiEdit':
      return (
        <>
          <p className="tool-note">{str(input.file_path)}</p>
          {(Array.isArray(input.edits) ? (input.edits as Input[]) : []).map((edit, i) => (
            <Diff key={i} before={str(edit.old_string)} after={str(edit.new_string)} />
          ))}
        </>
      )
    default:
      return <Fields input={input} />
  }
}

/** Shows a result as written, with JSON laid out and the tools a search loaded named plainly. */
function resultText(tool: string, text: string): string {
  if (tool === 'ToolSearch') return toolNames(text.split('\n').filter(Boolean)).join('\n')
  const trimmed = text.trim()
  // Long numbers would lose digits on the way through JSON.parse.
  if (!/^[[{]/.test(trimmed) || /\d{16,}/.test(trimmed)) return text
  try {
    const data = JSON.parse(trimmed)
    const keys = data && typeof data === 'object' && !Array.isArray(data) ? Object.keys(data) : []
    // A reply that is only a message, as MCP errors are, reads better as that message.
    if (keys.length === 1 && ['message', 'error'].includes(keys[0]) && typeof data[keys[0]] === 'string') return data[keys[0]]
    return JSON.stringify(data, null, 2)
  } catch {
    return text
  }
}

/** Shows one tool call as Claude's terminal does: the tool, what it was asked, and what came back. */
export function ToolCall({ item, result }: { item: TranscriptItem; result: TranscriptItem | undefined }) {
  const tool = item.toolName ?? ''
  const input = (item.toolInput ?? {}) as Input
  const title = toolTitle(tool)
  // The body is built only once opened, so a long session does not lay out every call's input on each update.
  const [open, setOpen] = useState(false)
  return (
    <details className={`tool${result?.isError ? ' is-error' : ''}`} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="tool-name">{title.name}</span>
        {title.action && <span className="tool-action">{title.action}</span>}
        <span className="tool-summary">{summary(tool, input)}</span>
        {!result && <span className="tool-running">running</span>}
      </summary>
      {open && !(tool === 'ToolSearch' && str(input.query).startsWith('select:')) && (
        <div className="tool-body">
          <Body tool={tool} input={input} />
        </div>
      )}
      {open && result && <pre className="tool-result">{result.text ? resultText(tool, result.text) : '(no output)'}</pre>}
    </details>
  )
}
