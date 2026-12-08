import { useEffect } from 'react'

/** Calls onClose when Esc is pressed; in a text field the first Esc only leaves the field, so a draft is not lost to one keystroke. */
export function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select')) target.blur()
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
}
