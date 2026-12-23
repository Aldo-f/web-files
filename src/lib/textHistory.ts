interface Step {
  start: number
  removed: string
  inserted: string
  caretBefore: number
  caretAfter: number
}

/** What to put in the text area, and where the cursor goes. */
export interface TextChange {
  start: number
  end: number
  text: string
  caret: number
}

/** The part that differs. After typing, everything behind the cursor is still the same. */
function difference(before: string, after: string, caret: number) {
  const shortest = Math.min(before.length, after.length)
  const mostAtEnd = Math.min(shortest, after.length - caret)
  let same = 0
  while (same < mostAtEnd && before[before.length - 1 - same] === after[after.length - 1 - same]) same++
  let start = 0
  while (start < shortest - same && before[start] === after[start]) start++
  return {
    start,
    removed: before.slice(start, before.length - same),
    inserted: after.slice(start, after.length - same),
  }
}

/** Adds a typed or deleted character to the step before it, so undo goes back a word at a time. */
function join(last: Step | undefined, next: Step): boolean {
  if (!last || next.inserted.length + next.removed.length !== 1) return false
  if (next.inserted) {
    const isNext = last.inserted !== '' && next.start === last.start + last.inserted.length
    if (!isNext || next.inserted === '\n' || (/\s$/.test(last.inserted) && /\S/.test(next.inserted))) return false
    last.inserted += next.inserted
    last.caretAfter = next.caretAfter
    return true
  }
  if (last.inserted) return false
  if (next.start === last.start) last.removed += next.removed
  else if (next.start === last.start - 1) {
    last.removed = next.removed + last.removed
    last.start = next.start
    last.caretAfter = next.caretAfter
  } else return false
  return true
}

/**
 * Remembers the edits of a text. The browser forgets its own when a script changes the text,
 * and letting it type a long text instead takes minutes.
 */
export class TextHistory {
  private readonly done: Step[] = []
  private undone: Step[] = []
  private canJoin = false

  constructor(private text: string) {}

  /** Call this after the user typed, with the new text. */
  typed(text: string, caret: number) {
    const { start, removed, inserted } = difference(this.text, text, caret)
    if (!removed && !inserted) return
    const step = {
      start,
      removed,
      inserted,
      caretBefore: start + removed.length,
      caretAfter: start + inserted.length,
    }
    if (!this.canJoin || !join(this.done.at(-1), step)) this.done.push(step)
    this.text = text
    this.undone = []
    this.canJoin = true
  }

  /** Changes the whole text as one step. */
  replace(text: string, caretBefore: number, caretAfter: number): TextChange | null {
    const change = difference(this.text, text, 0)
    if (!change.removed && !change.inserted) return null
    const step = { ...change, caretBefore, caretAfter }
    this.done.push(step)
    this.undone = []
    return this.apply(step.start, step.removed, step.inserted, caretAfter)
  }

  undo(): TextChange | null {
    const step = this.done.pop()
    if (!step) return null
    this.undone.push(step)
    return this.apply(step.start, step.inserted, step.removed, step.caretBefore)
  }

  redo(): TextChange | null {
    const step = this.undone.pop()
    if (!step) return null
    this.done.push(step)
    return this.apply(step.start, step.removed, step.inserted, step.caretAfter)
  }

  private apply(start: number, from: string, to: string, caret: number): TextChange {
    const end = start + from.length
    this.text = this.text.slice(0, start) + to + this.text.slice(end)
    this.canJoin = false
    return { start, end, text: to, caret }
  }
}
