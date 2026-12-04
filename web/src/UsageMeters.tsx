import { useEffect, useState } from 'react'
import type { Usage } from '../../shared'
import { api } from './api'

const short = (label: string) => {
  const model = label.match(/\((.+)\)/)?.[1]
  if (/session/i.test(label)) return 'Session'
  return model && !/all models/i.test(model) ? `Week · ${model}` : 'Week'
}
const level = (percent: number) => (percent >= 95 ? 'is-high' : percent >= 80 ? 'is-warn' : '')

/** Returns the time left until a reset, like "42m", "4h 50m" or "2d 3h". */
function timeLeft(resetsAt: number, now: number): string {
  const minutes = Math.ceil((resetsAt - now) / 60000)
  if (minutes <= 0) return 'reset'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

/** Shows how much of each Claude usage limit is spent; clicking checks again. */
export function UsageMeters({ usage }: { usage: Usage | null }) {
  const [checking, setChecking] = useState(false)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [])
  if (!usage) return null
  const checked = new Date(usage.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  const refresh = () => {
    setChecking(true)
    api('POST', '/usage').catch(() => {}).finally(() => setChecking(false))
  }
  return (
    <button className="usage" onClick={refresh} disabled={checking} title={`Claude usage, checked ${checked}. Click to check again.`}>
      {usage.meters.map((meter) => (
        <span key={meter.label} className={`usage-meter ${level(meter.percent)}`} title={`${meter.label}: ${meter.percent}% used${meter.resets ? `, resets ${meter.resets}` : ''}`}>
          {short(meter.label)}
          <span className="usage-bar">
            <span style={{ width: `${Math.min(meter.percent, 100)}%` }} />
          </span>
          <b>{meter.percent}%</b>
          {meter.resetsAt && <span className="usage-reset">{timeLeft(meter.resetsAt, now)}</span>}
        </span>
      ))}
    </button>
  )
}
