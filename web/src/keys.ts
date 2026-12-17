/** Returns true when a key press is free for a canvas shortcut: no modifier key, not typed into a field or a session's terminal, and no dialog open. */
export function isShortcut(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return false
  const target = event.target as HTMLElement | null
  return !target?.closest('input, textarea, select, [contenteditable], .screen') && !document.querySelector('.scrim')
}

/** Opens the next or previous session in the left list, in the order it shows them, stopping at either end. */
export function stepSession(step: 1 | -1) {
  const rows = [...document.querySelectorAll<HTMLElement>('.session-panel .session-row')].filter(
    (row) => row.offsetParent !== null && row.querySelector('.session-open'),
  )
  if (!rows.length) return
  const at = rows.findIndex((row) => row.classList.contains('is-selected'))
  const next = rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + step))]
  next.querySelector<HTMLButtonElement>('.session-open')!.click()
  next.scrollIntoView({ block: 'nearest' })
}

/** Opens the ticket session at this place in the left list, counting from 0; returns false when there is none. */
export function openTicketSession(index: number): boolean {
  const row = document.querySelectorAll<HTMLElement>('.session-panel .ticket-sessions .session-row')[index]
  const open = row?.querySelector<HTMLButtonElement>('.session-open')
  if (!open) return false
  open.click()
  row.scrollIntoView({ block: 'nearest' })
  return true
}
