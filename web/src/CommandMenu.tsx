import { useEffect, useMemo, useRef, useState } from 'react'
import { MODEL_DEFAULT_NOTE, MODELS, type SlashCommand } from '../../shared'
import { api } from './api'

const rank = (command: SlashCommand, query: string) => {
  const name = command.name.toLowerCase()
  const short = name.split(':').pop()!
  if (name === query || short === query) return 0
  if (short.startsWith(query)) return 1
  if (name.startsWith(query)) return 2
  return name.includes(query) ? 3 : -1
}

const MODEL_CHOICES: SlashCommand[] = MODELS.map((model) => ({ name: `model ${model.alias}`, description: `${model.label}. ${model.note}. ${MODEL_DEFAULT_NOTE}`, builtIn: true }))

/** Suggests slash commands for a lone "/word" and models after "/model ", picked with the arrow keys and Enter or Tab. */
export function useCommandMenu(paneId: string | null, draft: string, setDraft: (text: string) => void, enabled: boolean) {
  const [commands, setCommands] = useState<{ paneId: string; list: SlashCommand[] } | null>(null)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  // After "/model " the menu lists the models instead of the commands.
  const model = /^\/model (\S*)$/i.exec(draft)
  const typed = model ? null : /^\/(\S*)$/.exec(draft)
  const query = model ? `model ${model[1].toLowerCase()}` : typed ? typed[1].toLowerCase() : null

  // Esc on the command list does not also hide the model list.
  useEffect(() => setDismissed(false), [query === null, Boolean(model)])
  useEffect(() => setActive(0), [query, paneId])
  // Fetched again for every new "/": a fresh session's skills, a /clear or a new plugin change the list.
  useEffect(() => {
    if (!paneId || query === null || model) return
    let live = true
    api<{ commands: SlashCommand[] }>('GET', `/sessions/${encodeURIComponent(paneId)}/commands`)
      .then((r) => live && setCommands({ paneId, list: r.commands }))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [paneId, query === null, Boolean(model)])

  const items = useMemo(() => {
    if (model && query !== null) return MODEL_CHOICES.filter((choice) => choice.name.startsWith(query))
    if (query === null || commands?.paneId !== paneId) return []
    return commands.list
      .map((command) => ({ command, score: rank(command, query) }))
      .filter((item) => item.score >= 0)
      .sort((a, b) => a.score - b.score || Number(b.command.builtIn) - Number(a.command.builtIn) || a.command.name.length - b.command.name.length || a.command.name.localeCompare(b.command.name))
      .map((item) => item.command)
  }, [commands, paneId, query])
  const open = enabled && query !== null && !dismissed && items.length > 0
  const current = Math.min(active, items.length - 1)

  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    list.current?.children[current]?.scrollIntoView({ block: 'nearest' })
  }, [current, open])

  const pick = (command: SlashCommand) => setDraft(`/${command.name} `)

  /** Handles the menu's keys; returns true when the key was used. */
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open || event.nativeEvent.isComposing) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((index) => (index + step + items.length) % items.length)
    } else if (event.key === 'Enter' && items[current].name.toLowerCase() === query) {
      return false
    } else if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      pick(items[current])
    } else if (event.key === 'Escape') {
      setDismissed(true)
    } else {
      return false
    }
    event.preventDefault()
    return true
  }

  const menu = open && (
    <ul className="command-menu" ref={list} role="listbox" aria-label="Slash commands">
      {items.map((command, index) => (
        <li
          key={command.name}
          role="option"
          aria-selected={index === current}
          className={index === current ? 'is-active' : ''}
          onMouseDown={(e) => e.preventDefault()}
          onMouseMove={() => index !== current && setActive(index)}
          onClick={() => pick(command)}
        >
          <code>/{command.name}</code>
          <span>{command.description.split('\n')[0]}</span>
        </li>
      ))}
    </ul>
  )

  return { onKeyDown, menu }
}
