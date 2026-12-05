import type { SourceKind } from '../../shared.ts'

/** A repository named by its web address: the host and the path below it, such as owner/repo or group/sub/project. */
export interface RepoRef {
  host: string
  path: string
  /** The last part of the path, the repository's own name. */
  name: string
  url: string
}

/**
 * Turns what the user typed (owner/repo, a host and path, or any web address inside the repository)
 * into the repository's web address. GitHub paths are cut to owner/repo; GitLab keeps nested groups.
 */
export function normalizeRepo(source: Exclude<SourceKind, 'linear'>, input: string, defaultHost: string): string {
  let text = input.trim().replace(/\.git$/, '').replace(/\/+$/, '')
  if (!text) throw new Error('Name the repository, for example owner/repo')
  if (/^git@/.test(text)) text = text.replace(/^git@([^:]+):/, 'https://$1/')
  if (!/^https?:\/\//.test(text)) {
    const first = text.split('/')[0]
    text = first.includes('.') ? `https://${text}` : `https://${defaultHost}/${text}`
  }
  const url = new URL(text)
  let parts = url.pathname.split('/').filter(Boolean)
  if (source === 'gitlab') {
    const dash = parts.indexOf('-')
    if (dash >= 0) parts = parts.slice(0, dash)
  } else {
    parts = parts.slice(0, 2)
  }
  if (parts.length < 2) throw new Error(`"${input}" is not a repository: write it as ${source === 'github' ? 'owner/repo' : 'group/project'} or paste its address`)
  return `${url.protocol}//${url.host}/${parts.join('/')}`
}

export function parseRepo(url: string): RepoRef {
  const parsed = new URL(url)
  const path = parsed.pathname.split('/').filter(Boolean).join('/')
  return { host: parsed.host, path, name: path.split('/').pop()!, url: `${parsed.protocol}//${parsed.host}/${path}` }
}

/** Returns a short ticket prefix from a repository name: the initials of a multi-word name, else the name itself. */
export function defaultTicketKey(repoName: string, fallback: string): string {
  const words = repoName.split(/[^a-zA-Z]+/).filter(Boolean)
  const key = words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 6) : (words[0] ?? '').slice(0, 6)
  return key.length >= 2 ? key.toUpperCase() : fallback
}

/** Ticket prefixes are letters only, so a branch such as sc-12 names its ticket the way Linear branches do. */
export const validTicketKey = (key: string) => /^[A-Za-z]{2,10}$/.test(key)

/** Returns the issue numbers a pull request says it closes, from closing keywords in its title or body. */
export function closedIssues(text: string, repo: RepoRef): number[] {
  const found = new Set<number>()
  const pattern = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|implement(?:s|ed)?)\b:?\s+(\S+)/gi
  for (const match of text.matchAll(pattern)) {
    const target = match[1].replace(/[.,;:)]+$/, '')
    const short = target.match(/^([\w.-]+(?:\/[\w.-]+)+)?#(\d+)$/)
    if (short && (!short[1] || short[1].toLowerCase() === repo.path.toLowerCase())) found.add(Number(short[2]))
    const long = target.match(/^https?:\/\/([^/]+)\/(.+?)\/(?:-\/)?(?:issues|work_items)\/(\d+)$/)
    if (long && long[1] === repo.host && long[2].toLowerCase() === repo.path.toLowerCase()) found.add(Number(long[3]))
  }
  return [...found]
}

/** Runs tasks a few at a time and returns their results in order. */
export async function mapLimit<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await task(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

export const CLOSED_DAYS = 30
export const closedSince = () => new Date(Date.now() - CLOSED_DAYS * 24 * 60 * 60 * 1000).toISOString()
