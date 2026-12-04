export interface ScreenOption {
  label: string
  keys: string[]
}

/** Reads the choices of a terminal dialog and the key presses that pick each one. */
export function screenOptions(screen: string | null): ScreenOption[] {
  if (!screen) return []
  const lines = screen.split('\n')
  let numbered: ScreenOption[] = []
  let hasCursor = false
  for (const line of lines) {
    const match = line.match(/^\s*([❯>]\s*)?(\d)\.\s+(\S.*)$/)
    if (!match) continue
    const number = Number(match[2])
    // Numbered lists in the conversation come first; the dialog's own list is the last one and holds the cursor.
    if (number === 1) {
      numbered = []
      hasCursor = false
    }
    if (number === numbered.length + 1) {
      numbered.push({ label: `${match[2]}. ${match[3].trim()}`, keys: [match[2]] })
      hasCursor ||= Boolean(match[1])
    }
  }
  if (numbered.length && hasCursor) return numbered

  const cursor = lines.findLastIndex((line) => /^\s*❯\s+\S/.test(line))
  if (cursor < 0) return []
  const column = lines[cursor].indexOf('❯') + 2
  const isChoice = (line: string | undefined) =>
    line !== undefined && line.trim() !== '' && line.slice(0, column).replace('❯', ' ').trim() === ''
  let first = cursor
  let last = cursor
  while (isChoice(lines[first - 1])) first--
  while (isChoice(lines[last + 1])) last++
  if (first === last) return []
  return lines.slice(first, last + 1).map((line, i) => {
    const steps = first + i - cursor
    return {
      label: line.slice(column).trim(),
      keys: [...Array(Math.abs(steps)).fill(steps > 0 ? 'down' : 'up'), 'enter'],
    }
  })
}

const GUTTER = /^(\s*(?:[│❯⏺✻›⎿☐☒✔←]\s*)?(?:\d\.\s+)?)/
const STARTS_ITEM = /^\s*(?:[❯⏺✻›⎿☐☒✔←]|\d\.\s)/

/** Rejoins lines the terminal broke at its own width, so the text can wrap to the sidebar instead. */
export function reflow(screen: string): Array<{ text: string; indent: number; rule: boolean }> {
  const raw = screen.split('\n')
  const width = Math.max(...raw.map((line) => line.length))
  const out: Array<{ text: string; indent: number; rule: boolean; lastLength: number; bar: boolean }> = []
  for (const line of raw) {
    if (/^\s*[─━═]{8,}\s*$/.test(line)) {
      out.push({ text: '', indent: 0, rule: true, lastLength: 0, bar: false })
      continue
    }
    const previous = out.at(-1)
    const bar = /^\s*│/.test(line)
    const continues =
      previous && !previous.rule && line.trim() !== '' && previous.lastLength >= width - 30 && previous.bar === bar && !STARTS_ITEM.test(line)
    if (continues) {
      previous.text += ` ${line.replace(/^\s*│?\s*/, '')}`
      previous.lastLength = line.length
    } else {
      out.push({ text: line, indent: Math.min(line.match(GUTTER)![1].length, 12), rule: false, lastLength: line.length, bar })
    }
  }
  return out
}
