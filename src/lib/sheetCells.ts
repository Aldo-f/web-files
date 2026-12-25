export const MAX_ROWS = 500
export const MAX_COLUMNS = 50
const CELL_LIMIT = 2_000_000

/** A whole tag of a row or cell. A quoted value can have a > in it, so look past those. */
const CELL_TAG = /<(\/?)(?:\w+:)?(c|row)\b((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/g
const REFERENCE = /(?:^|\s)r\s*=\s*(?:"([^"]*)"|'([^']*)')/g
/** Something that is shown. An empty cell can still have a format. */
const VALUE = /<(?:\w+:)?(?:v|t)\b[^<>]*>[^<]|<(?:\w+:)?f\b/

interface CellTag {
  kind: 'row' | 'c'
  isEnd: boolean
  /** Has no contents, and no closing tag either. */
  isEmpty: boolean
  references: string[]
  start: number
  end: number
}

/** All tags of rows and cells, but not text in a cell that looks like one. */
export function* cellTags(xml: string): Generator<CellTag> {
  for (const found of xml.matchAll(CELL_TAG)) {
    const [tag, slash, kind, attributes = ''] = found
    yield {
      kind: kind as 'row' | 'c',
      isEnd: slash === '/',
      isEmpty: attributes.endsWith('/'),
      references: Array.from(attributes.matchAll(REFERENCE), ([, double, single]) => double ?? single ?? ''),
      start: found.index,
      end: found.index + tag.length,
    }
  }
}

const columnNumber = (letters: string) =>
  [...letters.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0)

/** Reads a place such as "B12", or "12" for a whole row. Null when Excel never writes it like that. */
export function parsePlace(reference: string): { row: number; column: number } | null {
  const parts = /^([A-Z]{0,3})(\d{1,7})$/i.exec(reference.trim())
  return parts && { row: Number(parts[2]), column: columnNumber(parts[1]!) }
}

/** The name of a column, such as "AB" for the 28th. */
export function columnLetters(column: number): string {
  let letters = ''
  for (let left = column; left > 0; left = Math.floor((left - 1) / 26)) {
    letters = String.fromCharCode(65 + ((left - 1) % 26)) + letters
  }
  return letters
}

/**
 * Leaves out the rows and cells that are not shown. Formatting a whole column can put a cell
 * in the very last row, and the Excel library makes room for everything up to there.
 */
export function trimSheet(xml: string): { xml: string; cut: boolean } {
  const kept: string[] = []
  let keptUntil = 0
  let cut = false
  let row = 0
  let column = 0
  /** Where the part starts that is left out, while going through it. */
  let droppedRow: number | null = null
  let cell: CellTag | null = null

  const drop = (start: number, end: number) => {
    kept.push(xml.slice(keptUntil, start))
    keptUntil = end
  }
  const closeCell = (opened: CellTag, contentsEnd: number, end: number) => {
    if (row <= MAX_ROWS && column <= MAX_COLUMNS) return
    if (VALUE.test(xml.slice(opened.end, contentsEnd))) cut = true
    if (droppedRow === null) drop(opened.start, end)
  }

  for (const tag of cellTags(xml)) {
    const place = parsePlace(tag.references[0] ?? '')
    if (tag.kind === 'row' && !tag.isEnd) {
      row = place?.row ?? row + 1
      column = 0
      if (row <= MAX_ROWS) continue
      if (tag.isEmpty) drop(tag.start, tag.end)
      else droppedRow = tag.start
    } else if (tag.kind === 'row') {
      if (droppedRow !== null) drop(droppedRow, tag.end)
      droppedRow = null
    } else if (!tag.isEnd) {
      row = place?.row ?? row
      column = place?.column ?? column + 1
      if (tag.isEmpty) closeCell(tag, tag.end, tag.end)
      else cell = tag
    } else if (cell) {
      closeCell(cell, tag.start, tag.end)
      cell = null
    }
  }
  kept.push(xml.slice(keptUntil))
  return { xml: kept.join(''), cut }
}

/**
 * The Excel library makes room for every cell up to the last one. One cell in the far corner
 * of a sheet would then take billions of cells.
 */
export function sheetIsTooLarge(xml: string): boolean {
  let rows = 0
  let columns = 0
  for (const reference of Array.from(cellTags(xml), (tag) => tag.references).flat()) {
    const place = parsePlace(reference)
    // Excel never writes references in another way, so don't trust them.
    if (!place) return true
    columns = Math.max(columns, place.column)
    rows = Math.max(rows, place.row)
  }
  return rows * Math.max(columns, 1) > CELL_LIMIT
}
