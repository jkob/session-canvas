import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ATTACHMENT_MAX_MB, ATTACHMENTS_TOTAL_MAX_MB, type Lane, type Project, type Session, type TranscriptItem, type WallEntry } from '../../shared'
import { BossOverview } from './BossOverview'
import { api, ApiError } from './api'
import { loadDraft, saveDraft } from './drafts'
import { LinearIcon, PaperclipIcon } from './icons'
import { LinearTab } from './LinearTab'
import { PullRequests } from './PullRequests'
import { reflow, screenOptions } from './screen'
import { testStage, Verification } from './Verification'
import { sessionTone, type TicketView } from './status'
import { ToolCall } from './ToolCall'
import { isShortcut } from './keys'
import { ModelPicker } from './ModelPicker'
import { useCommandMenu } from './CommandMenu'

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
  /** Set when a shortcut opened this session: focus its input once it shows. */
  focusComposer: boolean
  onComposerFocused: () => void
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

interface Attachment {
  id: number
  file: File
  preview: string | null
}

const NO_ATTACHMENTS: Attachment[] = []

const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,?/, ''))
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`))
    reader.readAsDataURL(file)
  })

/** Asks whether to take over a ticket someone else is assigned to, when the server refused to start work on it. */
const takesOver = (err: unknown) =>
  err instanceof ApiError && err.code === 'assigned' && window.confirm(`${err.message}. Take it over? It will be assigned to you in Linear.`)

export function Sidebar({ view, boss, onOpenTicket, sessions, session, transcript, onPickSession, onClose, onLocate, width, onResize, sessionTabSignal, focusComposer, onComposerFocused }: Props) {
  const [chosenTab, setTab] = useState<'session' | 'testing' | 'linear'>('session')
  const subjectId = view ? `t${view.ticket.id}` : boss ? `b${boss.project.id}` : null
  useEffect(() => setTab('session'), [subjectId, sessionTabSignal])
  const test = view ? testStage(view) : null
  const tab = chosenTab === 'testing' && !test ? 'session' : chosenTab
  const showLinear = Boolean(view || boss) && tab === 'linear'
  const showTesting = Boolean(view) && tab === 'testing'
  const awayFromSession = showLinear || showTesting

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
  const [attachmentsByPane, setAttachmentsByPane] = useState<Record<string, Attachment[]>>({})
  const [dragging, setDragging] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const nextAttachment = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const place = useRef(0)
  const paneId = session?.paneId ?? null
  const currentPane = useRef(paneId)
  currentPane.current = paneId
  const draftKey = session ? (session.sessionId ?? session.paneId) : null
  const attachments = (paneId && attachmentsByPane[paneId]) || NO_ATTACHMENTS
  const allAttachments = useRef(attachmentsByPane)
  allAttachments.current = attachmentsByPane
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
  const commandMenu = useCommandMenu(paneId, draft, setDraft, !blocked)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isShortcut(event)) return
      if (event.key === 'Escape') {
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

  /** Removes the given attachments from a session's pane and frees their previews. */
  const dropAttachments = (pane: string, ids: Set<number>) =>
    setAttachmentsByPane((current) => {
      const list = current[pane] ?? []
      list.forEach((item) => ids.has(item.id) && item.preview && URL.revokeObjectURL(item.preview))
      return { ...current, [pane]: list.filter((item) => !ids.has(item.id)) }
    })
  useEffect(() => setDragging(false), [paneId, blocked])
  useEffect(() => () => Object.values(allAttachments.current).flat().forEach((item) => item.preview && URL.revokeObjectURL(item.preview)), [])
  useEffect(() => {
    // A file dropped beside the input would otherwise make the browser open it in place of the canvas.
    const ignoreFileDrop = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    }
    window.addEventListener('dragover', ignoreFileDrop)
    window.addEventListener('drop', ignoreFileDrop)
    return () => {
      window.removeEventListener('dragover', ignoreFileDrop)
      window.removeEventListener('drop', ignoreFileDrop)
    }
  }, [])
  const addFiles = (files: File[]) => {
    if (!paneId) return
    const maxBytes = ATTACHMENT_MAX_MB * 1024 * 1024
    const tooBig = files.filter((file) => file.size > maxBytes)
    if (tooBig.length) setError(`${tooBig.map((file) => file.name).join(', ')} is larger than ${ATTACHMENT_MAX_MB} MB, so it was not attached.`)
    const added = files
      .filter((file) => file.size <= maxBytes)
      .map((file) => ({ id: nextAttachment.current++, file, preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null }))
    setAttachmentsByPane((current) => ({ ...current, [paneId]: [...(current[paneId] ?? []), ...added] }))
  }
  const removeAttachment = (id: number) => paneId && dropAttachments(paneId, new Set([id]))

  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
    if (screenBox.current) screenBox.current.scrollTop = screenBox.current.scrollHeight
  }, [transcript, screen, blocked, working, sentAt])

  // The conversation is built again when its tab comes back, which would leave it at the top.
  useLayoutEffect(() => {
    const el = scroller.current
    if (awayFromSession || !el) return
    el.scrollTop = stick.current ? el.scrollHeight : place.current
  }, [awayFromSession])

  const unread = session?.status === 'done' && !awayFromSession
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

  useEffect(() => {
    if (!focusComposer) return
    const box = blocked ? screenBox.current : composer.current
    if (!box) return
    box.focus()
    onComposerFocused()
  }, [focusComposer, blocked, paneId, tab])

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
  const canSend = Boolean(draft.trim() || attachments.length)
  const sendPrompt = async () => {
    if (!canSend || busy) return
    if (attachments.reduce((sum, item) => sum + item.file.size, 0) > ATTACHMENTS_TOTAL_MAX_MB * 1024 * 1024) {
      return setError(`Attachments together are larger than ${ATTACHMENTS_TOTAL_MAX_MB} MB. Remove some and send them in another message.`)
    }
    stick.current = true
    setBusy(true)
    const sent = { pane: paneId, key: draftKey, text: draft, ids: new Set(attachments.map((item) => item.id)) }
    let files
    try {
      files = await Promise.all(attachments.map(async (item) => ({ name: item.file.name, data: await toBase64(item.file) })))
    } catch (err) {
      setBusy(false)
      return setError((err as Error).message)
    }
    await call('prompt', { text: sent.text, attachments: files }, () => {
      // Only clear what was sent: the user may have typed, attached or switched session meanwhile.
      if (sent.key && loadDraft(sent.key) === sent.text) saveDraft(sent.key, '')
      if (sent.pane) dropAttachments(sent.pane, sent.ids)
      if (currentPane.current !== sent.pane) return
      setDraftText((current) => (current === sent.text ? '' : current))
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
  const showInHerdr = session && (
    <button className="locate herdr-link" onClick={() => call('focus', {})} title="Switch herdr to this session's terminal">
      Show in herdr
    </button>
  )
  const noUserMessage = !transcript.some((item) => item.role === 'user' && item.kind === 'text')

  return (
    <aside className="sidebar" style={{ width }}>
      <div className="sidebar-grip" onPointerDown={startResize} role="separator" aria-orientation="vertical" aria-label="Resize sidebar" />
      <header className="sidebar-head">
        <div className="sidebar-title">
          {view ? (
            <>
              <div className="title-line">
                <button className="identifier locate" onClick={() => onLocate(view.ticket.id)} title="Show this ticket on the canvas">
                  {view.ticket.identifier}
                </button>
                {showInHerdr}
              </div>
              <h2>{view.ticket.title}</h2>
            </>
          ) : boss ? (
            <>
              <div className="title-line">
                <span className="eyebrow">Project boss</span>
                {showInHerdr}
              </div>
              <h2>{boss.project.name}</h2>
            </>
          ) : (
            <>
              {showInHerdr && <div className="title-line">{showInHerdr}</div>}
              <h2>{session?.title || 'Session'}</h2>
            </>
          )}
        </div>
        <button className="ghost" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </header>
      <div className="sidebar-meta">
        {tone && <span className={`pill tone-${tone.tone}`}>{tone.label}</span>}
        {session && <span className="path" title={session.cwd}>{session.cwd.split(/[\\/]/).slice(-2).join('/')}</span>}
      </div>
      {view && <PullRequests key={view.ticket.id} view={view} />}
      {view && (
        <nav className="view-tabs">
          <button className={tab === 'session' ? 'is-active' : ''} onClick={() => setTab('session')}>
            Session
          </button>
          {test && (
            <button className={tab === 'testing' ? 'is-active' : ''} onClick={() => setTab('testing')}>
              <span className={`dot test-mark is-${test.stage ?? 'none'}`} aria-hidden="true" />
              {test.label}
            </button>
          )}
          <button className={tab === 'linear' ? 'is-active' : ''} onClick={() => setTab('linear')}>
            <LinearIcon /> Linear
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
      {showTesting && view && (
        <div className="tab-panel">
          <Verification
            view={view}
            onOpenSession={(pane) => {
              onPickSession(pane)
              setTab('session')
            }}
          />
        </div>
      )}
      {showLinear && view && <LinearTab ticket={view.ticket} />}
      {showLinear && boss && <BossOverview views={boss.views} wall={boss.wall} lanes={boss.lanes} linearUrl={boss.project.linearUrl} onOpenTicket={onOpenTicket} />}
      {!awayFromSession && !session && boss && (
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
      {!awayFromSession && sessions.length > 1 && (
        <nav className="tabs">
          {sessions.map((s, index) => (
            <button key={s.paneId} className={s.paneId === paneId ? 'is-active' : ''} onClick={() => onPickSession(s.paneId)}>
              <span className={`dot tone-${sessionTone(s).tone}`} />
              {s.verifierTicketId !== null ? 'Verifier' : s.title || `Session ${index + 1}`}
            </button>
          ))}
        </nav>
      )}

      {!awayFromSession && !session && view && (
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

      {!awayFromSession && session && (
        <>
          <div
            className="conversation"
            ref={scroller}
            onScroll={(e) => {
              const el = e.currentTarget
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
              place.current = el.scrollTop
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
          <footer
            className={`composer${dragging ? ' is-dragging' : ''}`}
            onDragOver={(e) => {
              if (blocked || !e.dataTransfer.types.includes('Files')) return
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
            }}
            onDrop={(e) => {
              setDragging(false)
              if (blocked || !e.dataTransfer.files.length) return
              e.preventDefault()
              addFiles([...e.dataTransfer.files])
            }}
          >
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
            {commandMenu.menu}
            {attachments.length > 0 && (
              <ul className="attachments" aria-label="Attached files">
                {attachments.map((item) => (
                  <li key={item.id} title={item.file.name}>
                    {item.preview ? <img src={item.preview} alt="" /> : <span className="attachment-ext">{item.file.name.split('.').pop()?.slice(0, 4) || 'file'}</span>}
                    <span className="attachment-name">{item.file.name}</span>
                    <button className="ghost" onClick={() => removeAttachment(item.id)} aria-label={`Remove ${item.file.name}`}>
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <textarea
              ref={composer}
              value={draft}
              rows={2}
              placeholder={blocked ? 'Answer the question above first' : session.status === 'working' ? 'Add a message while it works…' : boss ? 'Ask about the project…' : 'Message this session…'}
              disabled={blocked}
              onChange={(e) => setDraft(e.target.value)}
              onPaste={(e) => {
                const files = [...e.clipboardData.files]
                const html = e.clipboardData.getData('text/html')
                const page = html ? new DOMParser().parseFromString(html, 'text/html').body : null
                const onlyImage = !page || (page.querySelectorAll('img').length === 1 && !page.textContent?.trim())
                // Office and Numbers put a picture of copied cells next to the text; paste the text then.
                if (!files.length || !onlyImage) return
                e.preventDefault()
                addFiles(files)
              }}
              onKeyDown={(e) => {
                if (commandMenu.onKeyDown(e)) return
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  sendPrompt()
                } else if (e.key === 'Escape') {
                  e.currentTarget.blur()
                }
              }}
            />
            <div className="composer-actions">
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  addFiles([...(e.target.files ?? [])])
                  e.target.value = ''
                }}
              />
              <button
                className="ghost attach"
                disabled={blocked}
                onClick={() => picker.current?.click()}
                title="Attach files. You can also paste a screenshot or drop files here."
                aria-label="Attach files"
              >
                <PaperclipIcon />
              </button>
              <ModelPicker
                session={session}
                disabled={busy || blocked}
                onPick={async (alias) => {
                  let sent = false
                  await call('prompt', { text: `/model ${alias}` }, () => (sent = true))
                  return sent
                }}
              />
              <span className="hint">{blocked ? 'I to answer in the terminal above' : 'Enter to send, Shift+Enter for a new line · Esc to leave · ? for all shortcuts'}</span>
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
              <button className="primary" disabled={busy || blocked || !canSend} onClick={sendPrompt}>
                Send
              </button>
            </div>
          </footer>
        </>
      )}
    </aside>
  )
}
