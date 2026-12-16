import { useEffect, useMemo, useRef, useState } from 'react'
import type { SlashCommand } from '../../shared'
import { api } from './api'

const rank = (command: SlashCommand, query: string) => {
  const short = command.name.split(':').pop()!
  if (short.startsWith(query)) return 0
  if (command.name.startsWith(query)) return 1
  return command.name.includes(query) ? 2 : -1
}

/** Suggests the session's slash commands while the message is a lone "/word", and picks one with the arrow keys and Enter or Tab. */
export function useCommandMenu(paneId: string | null, draft: string, setDraft: (text: string) => void) {
  const [commands, setCommands] = useState<{ paneId: string; list: SlashCommand[] } | null>(null)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const typed = /^\/(\S*)$/.exec(draft)
  const query = typed ? typed[1].toLowerCase() : null

  useEffect(() => {
    if (query === null) setDismissed(false)
  }, [query])
  useEffect(() => setActive(0), [query])
  useEffect(() => {
    if (!paneId || query === null || commands?.paneId === paneId) return
    let live = true
    api<{ commands: SlashCommand[] }>('GET', `/sessions/${encodeURIComponent(paneId)}/commands`)
      .then((r) => live && setCommands({ paneId, list: r.commands }))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [paneId, query === null, commands?.paneId])

  const items = useMemo(() => {
    if (query === null || commands?.paneId !== paneId) return []
    return commands.list
      .map((command) => ({ command, score: rank(command, query) }))
      .filter((item) => item.score >= 0)
      .sort((a, b) => a.score - b.score || Number(b.command.builtIn) - Number(a.command.builtIn) || a.command.name.localeCompare(b.command.name))
      .map((item) => item.command)
  }, [commands, paneId, query])
  const open = query !== null && !dismissed && items.length > 0

  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  const pick = (command: SlashCommand) => setDraft(`/${command.name} `)

  /** Handles the menu's keys; returns true when the key was used. */
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open || event.nativeEvent.isComposing) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((index) => (index + step + items.length) % items.length)
    } else if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      pick(items[active])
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
          aria-selected={index === active}
          className={index === active ? 'is-active' : ''}
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => setActive(index)}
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
