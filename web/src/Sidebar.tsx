import { memo, useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { modelLabel, type Lane, type Project, type Session, type TranscriptItem, type WallEntry } from '../../shared'
import { BossOverview } from './BossOverview'
import { api, ApiError } from './api'
import { loadDraft, saveDraft } from './drafts'
import { LinearIcon } from './icons'
import { LinearTab } from './LinearTab'
import { PullRequests } from './PullRequests'
import { reflow, screenOptions } from './screen'
import { Verification } from './Verification'
import { sessionTone, type TicketView } from './status'
import { ToolCall } from './ToolCall'

interface Props {
  view: TicketView | null
  boss: { project: Project; hasHistory: boolean; views: TicketView[]; wall: WallEntry[]; lanes: Lane[] } | null
  onOpenTicket: (ticketId: number) => void
  sessions: Session[]
  session: Session | null
  transcript: TranscriptItem[]
  onPickSession: (paneId: string) => void
  onClose: () => void
  onLocate: (ticketId: number) => void
  width: number
  onResize: (width: number) => void
  sessionTabSignal: number
}

const BOSS_STARTERS = [
  'Where does this project stand, and what is waiting on me?',
  'What should be picked up next, and why?',
  'Which decisions are still open?',
]

const KEYS: Array<[label: string, key: string]> = [
  ['↑', 'up'],
  ['↓', 'down'],
  ['Enter', 'enter'],
  ['Esc', 'esc'],
  ['Tab', 'tab'],
  ['Space', 'space'],
]

const KEY_NAMES: Record<string, string> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Enter: 'enter',
  Escape: 'esc',
  Tab: 'tab',
  Backspace: 'backspace',
  ' ': 'space',
}

const AssistantText = memo(({ text }: { text: string }) => (
  <div className="message from-assistant">
    <Markdown remarkPlugins={[remarkGfm]} components={{ a: (props) => <a {...props} target="_blank" rel="noreferrer" /> }}>
      {text}
    </Markdown>
  </div>
))

function Conversation({ items }: { items: TranscriptItem[] }) {
  const results = useMemo(() => new Map(items.filter((i) => i.kind === 'result').map((i) => [i.toolUseId, i])), [items])
  return (
    <>
      {items.map((item) => {
        if (item.kind === 'result') return null
        if (item.kind === 'tool') {
          return <ToolCall key={item.id} item={item} result={results.get(item.toolUseId)} />
        }
        if (item.role === 'assistant') return <AssistantText key={item.id} text={item.text} />
        return (
          <div key={item.id} className="message from-user">
            {item.text}
          </div>
        )
      })}
    </>
  )
}

/** Asks whether to take over a ticket someone else is assigned to, when the server refused to start work on it. */
const takesOver = (err: unknown) =>
  err instanceof ApiError && err.code === 'assigned' && window.confirm(`${err.message}. Take it over? It will be assigned to you in Linear.`)

export function Sidebar({ view, boss, onOpenTicket, sessions, session, transcript, onPickSession, onClose, onLocate, width, onResize, sessionTabSignal }: Props) {
  const [tab, setTab] = useState<'session' | 'linear'>('session')
  const subjectId = view ? `t${view.ticket.id}` : boss ? `b${boss.project.id}` : null
  useEffect(() => setTab('session'), [subjectId, sessionTabSignal])
  const showLinear = Boolean(view || boss) && tab === 'linear'

  const startResize = (event: React.PointerEvent) => {
    event.preventDefault()
    const move = (e: PointerEvent) => onResize(window.innerWidth - e.clientX)
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      document.body.classList.remove('is-resizing')
    }
    document.body.classList.add('is-resizing')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
  }

  const [draft, setDraftText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [screen, setScreen] = useState<string | null>(null)
  const [sentAt, setSentAt] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const paneId = session?.paneId ?? null
  const draftKey = session ? (session.sessionId ?? session.paneId) : null
  const setDraft = (text: string) => {
    setDraftText(text)
    if (draftKey) saveDraft(draftKey, text)
  }
  const blocked = session?.status === 'blocked'
  const working = session?.status === 'working'
  useEffect(() => {
    if (!sentAt) return
    if (working) return setSentAt(0)
    const timer = setTimeout(() => setSentAt(0), 8000)
    return () => clearTimeout(timer)
  }, [sentAt, working])
  useEffect(() => setSentAt(0), [paneId])
  const options = blocked ? screenOptions(screen) : []
  const screenBox = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)

  // From anywhere but a text field: I jumps to the open session's message box (its terminal while it asks something), Esc closes the sidebar.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (event.key === 'Escape') {
        // A dialog over the canvas is what Esc is meant for then, not the sidebar under it.
        if (document.querySelector('.scrim')) return
        event.preventDefault()
        onClose()
      } else if (event.key.toLowerCase() === 'i') {
        const box = blocked ? screenBox.current : composer.current
        if (!box) return
        event.preventDefault()
        box.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [blocked, onClose])

  useEffect(() => {
    setError(null)
    setDraftText(draftKey ? loadDraft(draftKey) : '')
    stick.current = true
  }, [paneId, draftKey])

  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
    if (screenBox.current) screenBox.current.scrollTop = screenBox.current.scrollHeight
  }, [transcript, screen, blocked, working, sentAt])

  const unread = session?.status === 'done' && !showLinear
  const stateSeq = session?.stateSeq
  useEffect(() => {
    if (!unread || !paneId) return
    const mark = () => {
      if (document.visibilityState === 'visible') api('POST', `/sessions/${encodeURIComponent(paneId)}/seen`).catch(() => {})
    }
    mark()
    document.addEventListener('visibilitychange', mark)
    return () => document.removeEventListener('visibilitychange', mark)
  }, [unread, paneId, stateSeq])

  useEffect(() => {
    if (blocked) screenBox.current?.focus()
  }, [blocked, paneId])

  const onScreenKey = (event: React.KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const key = KEY_NAMES[event.key] ?? (/^[a-z0-9]$/i.test(event.key) ? event.key.toLowerCase() : null)
    if (!key) return
    event.preventDefault()
    sendKeys([key])
  }

  useEffect(() => {
    if (!paneId || !blocked) {
      setScreen(null)
      return
    }
    let live = true
    const load = () =>
      api('GET', `/sessions/${encodeURIComponent(paneId)}/screen`)
        .then((r) => live && setScreen(r.text.replace(/\s+$/g, '').replace(/^\s*\n/, '')))
        .catch(() => {})
    load()
    const timer = setInterval(load, 1500)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [paneId, blocked])

  const call = async (path: string, body: Record<string, unknown>, onDone?: () => void): Promise<void> => {
    if (!paneId) return
    setBusy(true)
    setError(null)
    try {
      await api('POST', `/sessions/${encodeURIComponent(paneId)}/${path}`, body)
      onDone?.()
    } catch (err) {
      if (!body.takeOver && takesOver(err)) return await call(path, { ...body, takeOver: true }, onDone)
      const blockedReply = err instanceof ApiError && err.code === 'agent_blocked'
      setError(blockedReply ? 'The session is asking a question. Answer it above first.' : (err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const sendKeys = (keys: string[]) => call('keys', { keys })
  const sendPrompt = () => {
    if (!draft.trim()) return
    stick.current = true
    call('prompt', { text: draft }, () => {
      setDraft('')
      setSentAt(Date.now())
    })
  }

  const startSession = async (implement: boolean, takeOver = false): Promise<void> => {
    if (!view) return
    setBusy(true)
    setError(null)
    try {
      await api('POST', `/tickets/${view.ticket.id}/start`, { implement, takeOver })
    } catch (err) {
      if (!takeOver && takesOver(err)) return await startSession(implement, true)
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const tone = session ? sessionTone(session) : view ? { tone: view.tone, label: view.label } : boss ? { tone: 'ready', label: 'Not running' } : null

  const startBoss = async () => {
    if (!boss) return
    setBusy(true)
    setError(null)
    try {
      await api('POST', `/projects/${boss.project.id}/boss`)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const noUserMessage = !transcript.some((item) => item.role === 'user' && item.kind === 'text')

  return (
    <aside className="sidebar" style={{ width }}>
      <div className="sidebar-grip" onPointerDown={startResize} role="separator" aria-orientation="vertical" aria-label="Resize sidebar" />
      <header className="sidebar-head">
        <div className="sidebar-title">
          {view ? (
            <>
<button className="identifier locate" onClick={() => onLocate(view.ticket.id)} title="Show this ticket on the canvas">
                {view.ticket.identifier}
              </button>
              <h2>{view.ticket.title}</h2>
            </>
          ) : boss ? (
            <>
              <span className="eyebrow">Project boss</span>
              <h2>{boss.project.name}</h2>
            </>
          ) : (
            <h2>{session?.title || 'Session'}</h2>
          )}
        </div>
        <button className="ghost" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </header>
      <div className="sidebar-meta">
        {tone && <span className={`pill tone-${tone.tone}`}>{tone.label}</span>}
        {session && <span className="path" title={session.cwd}>{session.cwd.split(/[\\/]/).slice(-2).join('/')}</span>}
        <span className="spacer" />
        {(view || boss?.project.linearUrl) && (
          <a className="button" href={view ? view.ticket.url : boss!.project.linearUrl!} target="_blank" rel="noreferrer">
            <LinearIcon />
            Open in Linear
          </a>
        )}
        {session && (
          <button className="ghost" onClick={() => call('focus', {})} title="Switch herdr to this session's terminal">
            Show in herdr
          </button>
        )}
      </div>
      {view && <PullRequests ticket={view.ticket} />}
      {view && <Verification view={view} />}
      {view && (
        <nav className="view-tabs">
          <button className={tab === 'session' ? 'is-active' : ''} onClick={() => setTab('session')}>
            Session
          </button>
          <button className={tab === 'linear' ? 'is-active' : ''} onClick={() => setTab('linear')}>
            <LinearIcon /> Linear ticket
          </button>
        </nav>
      )}
      {boss && (
        <nav className="view-tabs">
          <button className={tab === 'session' ? 'is-active' : ''} onClick={() => setTab('session')}>
            Conversation
          </button>
          <button className={tab === 'linear' ? 'is-active' : ''} onClick={() => setTab('linear')}>
            Overview
          </button>
        </nav>
      )}
      {showLinear && view && <LinearTab ticket={view.ticket} />}
      {showLinear && boss && <BossOverview views={boss.views} wall={boss.wall} lanes={boss.lanes} onOpenTicket={onOpenTicket} />}
      {!showLinear && !session && boss && (
        <div className="empty">
          <p>
            The project boss is a session for the project as a whole. Ask it how something is meant to work, where the project stands, or
            what changing direction would affect. It reads the tickets, the code and the wall, and does not implement tickets itself.
          </p>
          <button className="primary" disabled={busy} onClick={startBoss}>
            {busy ? 'Starting…' : boss.hasHistory ? 'Resume project boss' : 'Start project boss'}
          </button>
          {boss.hasHistory && <p className="hint">Resuming continues its earlier conversation.</p>}
          {error && <p className="error">{error}</p>}
        </div>
      )}
      {!showLinear && sessions.length > 1 && (
        <nav className="tabs">
          {sessions.map((s, index) => (
            <button key={s.paneId} className={s.paneId === paneId ? 'is-active' : ''} onClick={() => onPickSession(s.paneId)}>
              <span className={`dot tone-${sessionTone(s).tone}`} />
              {s.verifierTicketId !== null ? 'Verifier' : s.title || `Session ${index + 1}`}
            </button>
          ))}
        </nav>
      )}

      {!showLinear && !session && view && (
        <div className="empty">
          <p>
            {view.tone === 'done'
              ? `This ticket is ${view.ticket.stateName.toLowerCase()} and has no running session.`
              : 'No session is running for this ticket.'}
          </p>
          {view.openBlockers.length > 0 && <p className="warn">Blocked by {view.openBlockers.join(', ')}, which is not done yet.</p>}
          {view.tone !== 'done' && (
            <div className="start-actions">
              <button className="primary" disabled={busy} onClick={() => startSession(true)}>
                {busy ? 'Starting…' : 'Start and implement'}
              </button>
              <button disabled={busy} onClick={() => startSession(false)}>
                Start empty session
              </button>
            </div>
          )}
          <p className="hint">
            Both create a git worktree for the ticket's branch in herdr and open Claude there. "Start and implement" also
            tells it to read and implement the ticket; an empty session waits for your first message.
          </p>
          {error && <p className="error">{error}</p>}
        </div>
      )}

      {!showLinear && session && (
        <>
          <div
            className="conversation"
            ref={scroller}
            onScroll={(e) => {
              const el = e.currentTarget
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
            }}
          >
            {!session.sessionId && <p className="hint">This session has no conversation yet.</p>}
            <Conversation items={transcript} />
            {(working || sentAt > 0) && (
              <div className="working-note" role="status">
                <span className="working-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                {working ? 'Working…' : 'Sent, waiting for the session to pick it up…'}
              </div>
            )}
            {blocked && (
              <div className="ask">
                <strong>This session is asking you something</strong>
<div
                  className="screen"
                  ref={screenBox}
                  tabIndex={0}
                  onKeyDown={onScreenKey}
                  aria-label="Session terminal, keys you press here go to the session"
                >
                  {screen === null
                    ? 'Loading…'
                    : reflow(screen).map((line, index) =>
                        line.rule ? (
                          <hr key={index} />
                        ) : (
                          <div key={index} style={{ paddingLeft: `${line.indent}ch`, textIndent: `-${line.indent}ch` }}>
                            {line.text || ' '}
                          </div>
                        ),
                      )}
                </div>
                {options.length > 0 && (
                  <div className="ask-options">
                    {options.map((option) => (
                      <button key={option.label} disabled={busy} onClick={() => sendKeys(option.keys)}>
                        {option.label}
                      </button>
                    ))}
                  </div>
                )}
                <span className="hint">Click the terminal to answer with your keyboard, or use the buttons.</span>
                <div className="keys">
                  {KEYS.map(([label, key]) => (
                    <button key={key} disabled={busy} onClick={() => sendKeys([key])}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <footer className="composer">
            {error && <p className="error">{error}</p>}
            {boss && !blocked && noUserMessage && !draft && (
              <div className="starters">
                {BOSS_STARTERS.map((text) => (
                  <button key={text} onClick={() => setDraft(text)}>
                    {text}
                  </button>
                ))}
              </div>
            )}
            <textarea
              ref={composer}
              value={draft}
              rows={3}
              placeholder={blocked ? 'Answer the question above first' : session.status === 'working' ? 'Add a message while it works…' : boss ? 'Ask about the project…' : 'Message this session…'}
              disabled={blocked}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  sendPrompt()
                } else if (e.key === 'Escape') {
                  e.currentTarget.blur()
                }
              }}
            />
            <div className="composer-actions">
              {modelLabel(session) && (
                <span className="model-note" title="Model and effort of this session's latest reply">
                  {modelLabel(session)}
                </span>
              )}
              <span className="hint">Enter to send, Shift+Enter for a new line · I to type here, Esc to leave, Esc again to close</span>
              <span className="spacer" />
              {view && !blocked && !transcript.some((item) => item.role === 'user' && item.kind === 'text') && (
                <button disabled={busy} onClick={() => call('implement', { ticketId: view.ticket.id })}>
                  Implement this ticket
                </button>
              )}
              {session.status === 'working' && (
                <button disabled={busy} onClick={() => sendKeys(['esc'])}>
                  Interrupt
                </button>
              )}
              <button className="primary" disabled={busy || blocked || !draft.trim()} onClick={sendPrompt}>
                Send
              </button>
            </div>
          </footer>
        </>
      )}
    </aside>
  )
}
