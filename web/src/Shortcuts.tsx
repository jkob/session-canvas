import { SESSION_KEY } from './keys'
import { useEscape } from './useEscape'

const KEYS: Array<[keys: string[], what: string]> = [
  [['⌘', 'K'], 'Search tickets, pull requests and walls'],
  [['J'], 'Open the next session in the list'],
  [['K'], 'Open the previous session in the list'],
  [[SESSION_KEY.replace('+', ''), '1–9'], 'Open that ticket session, counting down the "Ticket sessions" list, with its input focused; each row shows its key'],
  [['I'], 'Type in the open session, or answer in its terminal while it asks something'],
  [['Enter'], 'Send the message; Shift+Enter starts a new line'],
  [['Esc'], 'Leave the field you are typing in, then close the dialog or the sidebar'],
  [['↑', '↓'], 'In search: move through the results; Enter opens one'],
  [['⌘', 'Enter'], 'In search: open a pull request on GitHub'],
  [['Pinch'], 'Zoom the canvas (⌘ and scroll with a mouse); swipe with two fingers to move around it'],
  [['?'], 'Show these shortcuts'],
]

/** Lists the canvas's keyboard shortcuts. */
export function Shortcuts({ onClose }: { onClose: () => void }) {
  useEscape(onClose)
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-label="Keyboard shortcuts">
        <h2>Keyboard shortcuts</h2>
        <dl className="shortcuts">
          {KEYS.map(([keys, what]) => (
            <div key={what}>
              <dt>
                {keys.map((key) => (
                  <kbd key={key}>{key}</kbd>
                ))}
              </dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
        <p className="hint">Letter keys work anywhere except while you type in a field. In a session's terminal every key, Esc too, goes to the session.</p>
        <div className="dialog-actions">
          <span className="spacer" />
          <button onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  )
}
