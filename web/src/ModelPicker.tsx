import { useEffect, useRef, useState } from 'react'
import { MODEL_DEFAULT_NOTE, MODELS, modelLabel, type Session } from '../../shared'

/** Shows the session's model and switches it: picking one sends `/model <alias>` to the session. */
export function ModelPicker({ session, disabled, onPick }: { session: Session; disabled: boolean; onPick: (alias: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false)
  // The transcript names the new model only with the next reply, so the choice is shown until then.
  const [picked, setPicked] = useState<{ paneId: string; from: string | null; label: string } | null>(null)
  const box = useRef<HTMLSpanElement>(null)
  const pending = picked && picked.paneId === session.paneId && picked.from === session.model ? picked.label : null

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => !box.current?.contains(event.target as Node) && setOpen(false)
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open])
  useEffect(() => setOpen(false), [session.paneId])

  const pick = async (model: (typeof MODELS)[number]) => {
    setOpen(false)
    if (await onPick(model.alias)) setPicked(session.model?.includes(model.alias) ? null : { paneId: session.paneId, from: session.model, label: model.label })
  }

  return (
    <span
      className="model-picker"
      ref={box}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.preventDefault()
        setOpen(false)
      }}
    >
      <button
        className="ghost model-note"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={pending ? 'Applies from the next reply. Click to switch again.' : "This session's model. Click to switch."}
      >
        {pending ?? modelLabel(session) ?? 'Model'}
        <span aria-hidden> ▾</span>
      </button>
      {open && (
        <ul className="command-menu model-menu" role="listbox" aria-label="Switch model">
          {MODELS.map((model) => (
            <li key={model.alias} role="option" aria-selected={Boolean(session.model?.includes(model.alias))} onClick={() => pick(model)}>
              <code>{model.label}</code>
              <span>{session.model?.includes(model.alias) && !pending ? 'Current' : model.note}</span>
            </li>
          ))}
          <li className="model-menu-note">{MODEL_DEFAULT_NOTE} Settings can pin the canvas's own.</li>
        </ul>
      )}
    </span>
  )
}
