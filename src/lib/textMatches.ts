/** More are not counted, because a letter can be in a large file millions of times. */
export const MAX_MATCHES = 100_000

/** The text is matched literally, so what means something in a pattern is escaped. */
const patternOf = (find: string, matchCase: boolean) =>
  new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'g' : 'gi')

/** Where the matches start. */
export function findMatches(text: string, find: string, matchCase: boolean, limit = MAX_MATCHES): number[] {
  const starts: number[] = []
  if (!find) return starts
  for (const { index } of text.matchAll(patternOf(find, matchCase))) {
    if (starts.push(index) >= limit) break
  }
  return starts
}

/** The first match that starts here or later, or else the first one of the text. */
export function matchFrom(text: string, find: string, matchCase: boolean, from: number): number | null {
  if (!find) return null
  const pattern = patternOf(find, matchCase)
  pattern.lastIndex = from
  const found = pattern.exec(text) ?? patternOf(find, matchCase).exec(text)
  return found ? found.index : null
}

export interface Replaced {
  /** The part from the first match to the last one. */
  from: number
  to: number
  insert: string
  caret: number
}

/** Replaces every match, also above the maximum. The cursor stays at the same place in the text. */
export function replaceMatches(text: string, find: string, matchCase: boolean, replacement: string, caret: number): Replaced | null {
  if (!find) return null
  let from = -1
  let end = 0
  let newCaret = caret
  let insert = ''
  for (const { index, 0: match } of text.matchAll(patternOf(find, matchCase))) {
    if (from < 0) from = index
    else insert += text.slice(end, index)
    if (index < caret) newCaret = from + insert.length + replacement.length + Math.max(0, caret - index - match.length)
    insert += replacement
    end = index + match.length
  }
  return from < 0 ? null : { from, to: end, insert, caret: newCaret }
}
