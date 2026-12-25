import { extensionOf, searchable } from './names'

/** Whether the whole text has this shape. `*` stands for any characters, and `?` for one. */
function hasShape(text: string, shape: string): boolean {
  let [at, next] = [0, 0]
  let star = -1
  let resume = 0
  while (at < text.length) {
    if (shape[next] === '*') {
      star = next++
      resume = at
    } else if (next < shape.length && (shape[next] === '?' || shape[next] === text[at])) {
      at++
      next++
    } else if (star >= 0) {
      // The last star takes one character more.
      next = star + 1
      at = ++resume
    } else return false
  }
  return /^\**$/.test(shape.slice(next))
}

/** Where a word can start: "IMG_00??.jpg" is also in "Copy of IMG_0012.jpg". */
const startsIn = (name: string) => [0, ...[...name.matchAll(/[^\p{L}\p{N}]/gu)].map(({ index }) => index + 1)]

/** With a dot the shape is about the end of the name, so "*.doc" doesn't find "a.docx" or "a.doc.pdf". */
function endsIn(name: string, shape: string): number[] {
  if (shape.includes('.')) return [name.length]
  const extension = extensionOf(name)
  const beforeExtension = extension ? [name.length - extension.length - 1] : []
  return [name.length, ...beforeExtension, ...[...name.matchAll(/\s/g)].map(({ index }) => index)]
}

function containsShape(name: string, shape: string): boolean {
  const ends = endsIn(name, shape)
  return startsIn(name).some((start) => ends.some((end) => end >= start && hasShape(name.slice(start, end), shape)))
}

export interface Query {
  /** Whether a name has every word, in any order. */
  matches(name: string): boolean
  /**
   * The words that are not in the name, and can still be inside the file. Null when the file can't
   * match, because a word with `*` or `?` is only about the name.
   */
  missing(name: string): string[] | null
}

export function parseQuery(text: string): Query {
  const words = [...new Set(searchable(text).split(/\s+/).filter(Boolean))]
  const shapes = words.filter((word) => /[*?]/.test(word)).map((word) => word.replace(/\*+/g, '*'))
  const plain = words.filter((word) => !/[*?]/.test(word))
  const missing = (name: string) => {
    const key = searchable(name)
    return shapes.every((shape) => containsShape(key, shape)) ? plain.filter((word) => !key.includes(word)) : null
  }
  return { missing, matches: (name) => missing(name)?.length === 0 }
}

export interface FoundLine {
  before: string
  word: string
  after: string
}

const BEFORE = 40
const AFTER = 120

/** Puts the place of a word in the searchable text back in the text itself, where accents can take room. */
function placeIn(line: string, index: number): number {
  let [place, length] = [0, 0]
  for (const character of line) {
    const taken = searchable(character).length
    // A separate accent belongs to the letter before it.
    if (taken && length >= index) break
    length += taken
    place += character.length
  }
  return place
}

function cutLine(line: string, word: string): FoundLine {
  const index = searchable(line).indexOf(word)
  const start = placeIn(line, index)
  const end = placeIn(line, index + word.length)
  const from = Math.max(0, start - BEFORE)
  return {
    before: (from ? '…' : '') + line.slice(from, start).replace(/^[\udc00-\udfff]/, '').trimStart(),
    word: line.slice(start, end),
    after: line.slice(end, end + AFTER).replace(/[\ud800-\udbff]$/, '').trimEnd() + (line.length > end + AFTER ? '…' : ''),
  }
}

/** Looks for words in a text that comes in pieces of whole lines. */
export class LineFinder {
  private readonly left: Set<string>
  private best: { line: string; word: string; count: number } | null = null

  constructor(private readonly words: string[]) {
    this.left = new Set(words)
  }

  /** Returns true when every word was found. */
  push(piece: string): boolean {
    const text = searchable(piece)
    let lines: string[] | undefined
    for (const word of this.words) {
      const index = text.indexOf(word)
      if (index < 0) continue
      this.left.delete(word)
      lines ??= piece.split('\n')
      this.consider(lines[text.slice(0, index).split('\n').length - 1]!, word)
    }
    return !this.left.size
  }

  /** The line with the most words tells the most. */
  private consider(line: string, word: string) {
    const text = searchable(line)
    const count = this.words.filter((other) => text.includes(other)).length
    if (count > (this.best?.count ?? 0)) this.best = { line, word, count }
  }

  get line(): FoundLine | undefined {
    return this.best ? cutLine(this.best.line, this.best.word) : undefined
  }
}
