import { useEffect, useRef, useState } from 'react'
import { DEFAULT_SETTINGS, type BoardState, type ClientMessage, type ServerMessage, type Session, type TranscriptItem } from '../../shared'

export class ApiError extends Error {
  constructor(
    message: string,
    public code?: string,
  ) {
    super(message)
  }
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: method === 'GET' ? undefined : { 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  })
  const data = await response.json()
  if (!response.ok) throw new ApiError(data.error ?? 'Request failed', data.code)
  return data
}

const emptyBoard: BoardState = { projects: [], tickets: [], edges: [], lanes: [], wall: [], bossHistory: [], cruises: [], runs: [], usage: null, plans: [], defaultRepo: '', linearConfigured: false, me: null, wallDocs: {}, reviewRequests: [], watches: [], settings: DEFAULT_SETTINGS }

/** Keeps the board, the session list and one watched transcript in sync with the server. */
export function useLive(watchedSessionId: string | null) {
  const [board, setBoard] = useState(emptyBoard)
  const [sessions, setSessions] = useState<Session[]>([])
  const [herdrError, setHerdrError] = useState<string | null>(null)
  const [connected, setConnected] = useState(false)
  const [transcript, setTranscript] = useState<{ sessionId: string | null; items: TranscriptItem[] }>({
    sessionId: null,
    items: [],
  })
  const socketRef = useRef<WebSocket | null>(null)
  const watchedRef = useRef(watchedSessionId)
  watchedRef.current = watchedSessionId

  const sendWatch = () => {
    const socket = socketRef.current
    if (socket?.readyState !== WebSocket.OPEN) return
    const message: ClientMessage = { type: 'watch', sessionId: watchedRef.current }
    socket.send(JSON.stringify(message))
  }

  useEffect(() => {
    let closed = false
    let retry: ReturnType<typeof setTimeout>
    const connect = () => {
      const socket = new WebSocket(`ws://${location.host}/ws`)
      socketRef.current = socket
      socket.onopen = () => {
        setConnected(true)
        sendWatch()
      }
      socket.onmessage = (event) => {
        const message: ServerMessage = JSON.parse(event.data)
        if (message.type === 'board') setBoard(message.board)
        if (message.type === 'sessions') {
          setSessions(message.sessions)
          setHerdrError(message.herdrError)
        }
        if (message.type === 'transcript' && message.sessionId === watchedRef.current) {
          setTranscript((current) => ({
            sessionId: message.sessionId,
            items: message.reset ? message.items : [...current.items, ...message.items],
          }))
        }
      }
      socket.onclose = () => {
        setConnected(false)
        if (!closed) retry = setTimeout(connect, 1500)
      }
    }
    connect()
    return () => {
      closed = true
      clearTimeout(retry)
      socketRef.current?.close()
    }
  }, [])

  useEffect(() => {
    setTranscript({ sessionId: watchedSessionId, items: [] })
    sendWatch()
  }, [watchedSessionId])

  return { board, sessions, herdrError, connected, transcript: transcript.items }
}
