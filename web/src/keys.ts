/** Returns true when a key press is free for a canvas shortcut: no modifier key, not typed into a field or a session's terminal, and no dialog open. */
export function isShortcut(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return false
  const target = event.target as HTMLElement | null
  return !target?.closest('input, textarea, select, [contenteditable], .screen') && !document.querySelector('.scrim')
}

/** The session rows the left list shows, in its order; `within` narrows them to one section. */
const sessionRows = (within = '') =>
  [...document.querySelectorAll<HTMLElement>(`.session-panel ${within} .session-row`)].filter((row) => row.offsetParent !== null && row.querySelector('.session-open'))

function openRow(row: HTMLElement) {
  row.querySelector<HTMLButtonElement>('.session-open')!.click()
  row.scrollIntoView({ block: 'nearest' })
}

/** Opens the next or previous session in the left list, in the order it shows them, stopping at either end. */
export function stepSession(step: 1 | -1) {
  const rows = sessionRows()
  if (!rows.length) return
  const at = rows.findIndex((row) => row.classList.contains('is-selected'))
  openRow(rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + step))])
}

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform)

/** The modifier for the session number keys, as shown: Control on a Mac and Alt elsewhere, since Chrome takes Cmd or Ctrl and Option types characters. */
export const SESSION_KEY = IS_MAC ? '⌃' : 'Alt+'

/** Returns true for the session number keys' modifier alone. */
export const isSessionKey = (event: KeyboardEvent) =>
  !event.metaKey && !event.shiftKey && (IS_MAC ? event.ctrlKey && !event.altKey : event.altKey && !event.ctrlKey)

/** Opens the ticket session at this place in the left list, counting from 0; returns false when there is none. */
export function openTicketSession(index: number): boolean {
  const row = sessionRows('.ticket-sessions')[index]
  if (!row) return false
  openRow(row)
  return true
}
