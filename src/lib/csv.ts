import type { Sheet } from './office'
import { MAX_COLUMNS, MAX_ROWS } from './sheetCells'

/** When more than one gives equal rows, the first wins: `1,5;2,5` has decimal commas. */
const SEPARATORS = ['\t', ';', ',']
const SAMPLE_ROWS = 20
const SAMPLE_SIZE = 64 * 1024
/** As in Excel. A quote that never closes would otherwise put the rest of the file in one cell. */
const MAX_CELL = 32_767
const MAX_SHOWN = 2_000_000
const PIECE = 1024 * 1024

const QUOTE = 34
const LINE_FEED = 10
const RETURN = 13

type Place = 'start' | 'plain' | 'quoted' | 'closing'

/** Reads a file in pieces. Keeps the first rows, and only counts the others. */
export class CsvReader {
  readonly rows: string[][] = []
  total = 0
  isCut = false
  private readonly separator: number
  private row: string[] = []
  private column = 0
  private value = ''
  private place: Place = 'start'
  private shown = 0
  private isAfterReturn = false

  constructor(separator: string, private readonly maxRows = MAX_ROWS) {
    this.separator = separator.charCodeAt(0)
  }

  push(text: string) {
    let from = 0
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index)
      const isLineFeedOfReturn = code === LINE_FEED && this.isAfterReturn
      this.isAfterReturn = false
      if (isLineFeedOfReturn) {
        from = index + 1
        continue
      }
      if (this.place === 'quoted') {
        if (code !== QUOTE) continue
        this.keep(text, from, index)
        this.place = 'closing'
        from = index + 1
        continue
      }
      if (code === QUOTE && this.place !== 'plain') {
        // Two quotes in a quoted value mean one.
        from = this.place === 'closing' ? index : index + 1
        this.place = 'quoted'
        continue
      }
      if (code === this.separator || code === LINE_FEED || code === RETURN) {
        this.keep(text, from, index)
        from = index + 1
        this.endValue()
        if (code !== this.separator) this.endRow()
        this.isAfterReturn = code === RETURN
        continue
      }
      this.place = 'plain'
    }
    this.keep(text, from, text.length)
  }

  /** The last row often has no line break after it. */
  end() {
    if (this.place === 'start' && !this.column) return
    this.endValue()
    this.endRow()
  }

  private keep(text: string, from: number, to: number) {
    if (from >= to || this.total >= this.maxRows || this.column >= MAX_COLUMNS) return
    const room = Math.min(MAX_CELL - this.value.length, MAX_SHOWN - this.shown)
    if (to - from > room) this.isCut = true
    const part = text.slice(from, Math.min(to, from + Math.max(room, 0)))
    this.value += part
    this.shown += part.length
  }

  private endValue() {
    if (this.column >= MAX_COLUMNS) this.isCut = true
    else if (this.total < this.maxRows) this.row.push(this.value.replace(/\r\n?/g, '\n'))
    this.column++
    this.value = ''
    this.place = 'start'
  }

  private endRow() {
    if (this.total < this.maxRows) this.rows.push(this.row)
    else this.isCut = true
    this.total++
    this.row = []
    this.column = 0
  }
}

/** How many of the first rows have the same number of columns, when that is more than one. */
function equalRows(text: string, separator: string, isWhole: boolean): number {
  const reader = new CsvReader(separator, SAMPLE_ROWS)
  reader.push(text)
  if (isWhole) reader.end()
  const counts = new Map<number, number>()
  for (const { length } of reader.rows) if (length > 1) counts.set(length, (counts.get(length) ?? 0) + 1)
  return Math.max(0, ...counts.values())
}

/** The separator, and where the table starts: Excel can name the separator on the first line. */
export function findSeparator(text: string, name: string): { separator: string; start: number } {
  const named = /^sep=([^\r\n])(?:\r\n?|\n|$)/i.exec(text)
  if (named) return { separator: named[1]!, start: named[0].length }
  if (/\.tsv$/i.test(name)) return { separator: '\t', start: 0 }
  const sample = text.slice(0, SAMPLE_SIZE)
  const scores = SEPARATORS.map((separator) => equalRows(sample, separator, sample.length === text.length))
  return { separator: SEPARATORS[scores.indexOf(Math.max(...scores))]!, start: 0 }
}

export interface Table {
  sheet: Sheet
  /** Null when only a part was read. */
  total: number | null
}

function tableOf({ rows, isCut, total }: CsvReader, name: string, isWhole: boolean): Table {
  const width = Math.max(0, ...rows.map((row) => row.length))
  const filled = rows.map((row) => [...row, ...Array<string>(width - row.length).fill('')])
  return {
    sheet: { name, rows: filled, cut: isCut || !isWhole, isChart: false, isHidden: false },
    total: isWhole ? total : null,
  }
}

/** `isWhole` is false for the first part of a file. Its last row can be half a row. */
export function readTable(text: string, name: string, isWhole = true): Table {
  const { separator, start } = findSeparator(text, name)
  const reader = new CsvReader(separator)
  reader.push(text.slice(start))
  if (isWhole) reader.end()
  return tableOf(reader, name, isWhole)
}

/** Reads all of a large file, so the number of rows is known. `text` is its first part. */
export async function readWholeTable(file: File, text: string, encoding: string, signal: AbortSignal): Promise<Table> {
  const { separator, start } = findSeparator(text, file.name)
  const reader = new CsvReader(separator)
  const decoder = new TextDecoder(encoding)
  let skip = start
  for (let from = 0; from < file.size; from += PIECE) {
    const piece = decoder.decode(await file.slice(from, from + PIECE).arrayBuffer(), { stream: true })
    signal.throwIfAborted()
    reader.push(piece.slice(skip))
    skip = 0
  }
  reader.push(decoder.decode())
  reader.end()
  return tableOf(reader, file.name, true)
}
