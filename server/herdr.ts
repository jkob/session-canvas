import net from 'node:net'
import { config } from './config.ts'
import { socketEndpoint } from './platform.ts'

export class HerdrError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message)
  }
}

/** Sends one request to herdr's socket API and resolves with its result. */
export function herdr<T = any>(method: string, params: object = {}, timeoutMs = 15000): Promise<T> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketEndpoint(config.herdrSocket))
    socket.setEncoding('utf8')
    let buffer = ''
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      fn()
    }
    const timer = setTimeout(
      () => finish(() => reject(new HerdrError('timeout', `herdr ${method} timed out`))),
      timeoutMs,
    )
    const parse = () => {
      const line = buffer.split('\n')[0]
      try {
        const reply = JSON.parse(line)
        if (reply.error) reject(new HerdrError(reply.error.code, reply.error.message))
        else resolve(reply.result)
      } catch {
        reject(new HerdrError('bad_reply', `herdr ${method} sent an unreadable reply`))
      }
    }
    socket.on('connect', () => socket.write(JSON.stringify({ id: method, method, params }) + '\n'))
    socket.on('data', (chunk) => {
      buffer += chunk
      if (buffer.includes('\n')) finish(parse)
    })
    socket.on('end', () => finish(parse))
    socket.on('error', (err) =>
      finish(() => reject(new HerdrError('unreachable', `herdr is not reachable: ${err.message}`))),
    )
  })
}
