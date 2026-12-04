const KEY = 'drafts'
const MAX_AGE_MS = 24 * 60 * 60 * 1000

type Drafts = Record<string, { text: string; at: number }>

function read(): Drafts {
  try {
    const drafts: Drafts = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    const cutoff = Date.now() - MAX_AGE_MS
    return Object.fromEntries(Object.entries(drafts).filter(([, draft]) => draft.at > cutoff))
  } catch {
    return {}
  }
}

/** Returns the unsent message saved for a session, if it was touched in the last 24 hours. */
export function loadDraft(sessionKey: string): string {
  return read()[sessionKey]?.text ?? ''
}

/** Saves a session's unsent message, or forgets it when empty, and drops drafts older than 24 hours. */
export function saveDraft(sessionKey: string, text: string): void {
  const drafts = read()
  if (text) drafts[sessionKey] = { text, at: Date.now() }
  else delete drafts[sessionKey]
  try {
    localStorage.setItem(KEY, JSON.stringify(drafts))
  } catch {}
}
