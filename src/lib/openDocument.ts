import type { MemoryFolder } from './folders'
import { readXml, type Sheet } from './office'
import { childOf, countOf, type PreviewHtml, valueOf } from './previewHtml'
import { MAX_COLUMNS, MAX_ROWS } from './sheetCells'
import { slideTitle } from './slides'
import { NUMBER_FORMATS } from './wordNumbers'

/** Settings, deleted text, comments, and what a page repeats. */
const SKIPPED = new Set(
  ('tracked-changes annotation annotation-end sequence-decls variable-decls user-field-decls ' +
    'dde-connection-decls forms event-listeners desc notes ruby-text hidden-text hidden-paragraph ' +
    'covered-table-cell shapes').split(' '),
)
const SKIPPED_PLACES = new Set(['date-time', 'header', 'footer', 'page-number', 'notes', 'page'])
const BLOCKS = new Set(['p', 'h', 'list', 'table'])
const MAX_SPAN = 1000
/** Something to read outside the tags. */
const HAS_TEXT = /(?:^|>)[^<]*[^<\s]/
/** A larger number would only make the preview slow. */
const MAX_NUMBER = 10_000

const NUMBERS = new Map([
  ['1', NUMBER_FORMATS.decimal!],
  ['a', NUMBER_FORMATS.lowerLetter!],
  ['A', NUMBER_FORMATS.upperLetter!],
  ['i', NUMBER_FORMATS.lowerRoman!],
  ['I', NUMBER_FORMATS.upperRoman!],
])

const isDrawing = (element: Element) => !!element.namespaceURI?.includes(':drawing:')
const childrenNamed = (parent: Element, ...names: string[]) =>
  Array.from(parent.children).filter(({ localName }) => names.includes(localName))

/** The styles of a document. An automatic style is based on one with a name. */
class Styles {
  private readonly byName = new Map<string, Element>()
  readonly lists = new Map<string, Element>()
  readonly outline: Element | undefined

  constructor(documents: (Document | null)[]) {
    const groups = documents.flatMap((document) =>
      document ? childrenNamed(document.documentElement, 'styles', 'automatic-styles') : [],
    )
    for (const style of groups.flatMap((group) => Array.from(group.children))) {
      const name = valueOf(style, 'name') ?? ''
      if (style.localName === 'list-style') this.lists.set(name, style)
      else this.byName.set(`${valueOf(style, 'family')} ${name}`, style)
    }
    this.outline = groups.flatMap((group) => childrenNamed(group, 'outline-style'))[0]
  }

  /** A setting of the style of this element, or of a style that it is based on. */
  setting(element: Element, family: string, kind: string, name: string): string | undefined {
    const seen = new Set<string>()
    let id = valueOf(element, 'style-name')
    while (id && !seen.has(id)) {
      seen.add(id)
      const style = this.byName.get(`${family} ${id}`)
      const value = valueOf(childOf(style, kind), name)
      if (value !== undefined) return value
      id = valueOf(style, 'parent-style-name')
    }
    return undefined
  }

  isBasedOn(element: Element, wanted: string): boolean {
    const seen = new Set<string>()
    let id = valueOf(element, 'style-name')
    while (id && !seen.has(id)) {
      if (id === wanted) return true
      seen.add(id)
      id = valueOf(this.byName.get(`paragraph ${id}`), 'parent-style-name')
    }
    return false
  }
}

interface Level {
  style: string
  depth: number
  /** The numbers of this level and those around it. */
  counters: number[]
}

/** The number in front of an item, or an empty text for a bullet. */
function labelOf(style: Element | undefined, { depth, counters }: Level): string {
  const levels = Array.from(style?.children ?? [])
  const levelAt = (wanted: number) => levels.find((level) => Number(valueOf(level, 'level')) === wanted)
  const own = levelAt(depth)
  if (!own || !valueOf(own, 'num-format')) return ''
  const from = Math.max(depth - countOf(own, 'display-levels', depth) + 1, 1)
  const numbers: string[] = []
  for (let level = from; level <= depth; level++) {
    const format = NUMBERS.get(valueOf(levelAt(level), 'num-format') ?? '')
    if (format) numbers.push(format(Math.min(counters[level] ?? 1, MAX_NUMBER)))
  }
  return `${valueOf(own, 'num-prefix') ?? ''}${numbers.join('.')}${valueOf(own, 'num-suffix') ?? ''} `
}

class TextReader {
  private readonly notes: string[] = []
  private readonly headings: number[] = []
  /** For lists that go on after other text. */
  private readonly lastNumbers = new Map<string, number>()
  /** Goes in front of the next paragraph. */
  private label = ''

  constructor(private readonly styles: Styles, private readonly html: PreviewHtml) {}

  async read(body: Element): Promise<string> {
    const contents = await this.blocks(body)
    return contents + this.notes.join('')
  }

  async slides(body: Element): Promise<string> {
    const parts: string[] = []
    for (const [index, page] of childrenNamed(body, 'page').entries()) {
      const frames = Array.from(page.children)
      const title = frames.find((frame) => valueOf(frame, 'class') === 'title')
      const isHidden = this.styles.setting(page, 'drawing-page', 'drawing-page-properties', 'visibility') === 'hidden'
      parts.push(slideTitle(this.html, index + 1, title ? plainText(title).replace(/\s+/g, ' ').trim() : '', isHidden))
      for (const frame of frames) if (frame !== title) parts.push(await this.block(frame))
    }
    return parts.join('') + this.notes.join('')
  }

  private async blocks(parent: Element, list?: Level): Promise<string> {
    const parts: string[] = []
    for (const element of parent.children) parts.push(await this.block(element, list))
    return parts.join('')
  }

  private async block(element: Element, list?: Level): Promise<string> {
    const { localName } = element
    if (SKIPPED.has(localName) || valueOf(element, 'display') === 'none') return ''
    if (localName === 'p' || localName === 'h') return this.paragraph(element)
    if (localName === 'list') return this.list(element, list)
    if (localName === 'table') return this.table(element)
    if (isDrawing(element) && localName === 'frame') {
      const { picture, contents } = await this.frame(element)
      return (picture && this.html.element('p', picture)) + contents
    }
    return this.blocks(element, list)
  }

  private async paragraph(element: Element): Promise<string> {
    const label = element.localName === 'h' ? this.headingNumber(element) : this.label
    this.label = ''
    const after: string[] = []
    const contents = await this.inline(element, after)
    const isEmpty = !contents.includes('<img') && !HAS_TEXT.test(contents)
    const drawn = after.join('')
    if (isEmpty) return drawn
    const isTitle = this.styles.isBasedOn(element, 'Title')
    const level = element.localName === 'h' ? countOf(element, 'outline-level', 6) : 1
    const name = element.localName === 'h' || isTitle ? `h${level}` : 'p'
    return this.html.element(name, this.html.text(label) + contents) + drawn
  }

  private headingNumber(element: Element): string {
    const depth = countOf(element, 'outline-level', 10)
    if (valueOf(element, 'is-list-header') === 'true') return ''
    this.headings.length = Math.min(this.headings.length, depth + 1)
    this.headings[depth] = (this.headings[depth] ?? 0) + 1
    return labelOf(this.styles.outline, { style: '', depth, counters: this.headings })
  }

  /** `after` gets what can't be inside a paragraph, such as a text box. */
  private async inline(parent: Element, after: string[]): Promise<string> {
    const parts: string[] = []
    for (const node of parent.childNodes) {
      if (node.nodeType === 3) parts.push(this.html.text((node.nodeValue ?? '').replace(/[ \t\r\n]+/g, ' ')))
      else if (node.nodeType === 1) parts.push(await this.inlineElement(node as Element, after))
    }
    return parts.join('')
  }

  private async inlineElement(element: Element, after: string[]): Promise<string> {
    const { localName } = element
    if (SKIPPED.has(localName) || valueOf(element, 'display') === 'none') return ''
    if (localName === 's') return this.html.text('\u00a0'.repeat(countOf(element, 'c', 100)))
    if (localName === 'tab') return this.html.text('\u2003')
    if (localName === 'line-break') return '<br>'
    if (localName === 'note') return this.note(element)
    if (localName === 'span') return this.span(element, after)
    if (isDrawing(element) && localName === 'frame') {
      const { picture, contents } = await this.frame(element)
      after.push(contents)
      return picture
    }
    // The title of a drawing, and not the field with the title of the document.
    if (localName === 'title' && isDrawing(element.parentElement!)) return ''
    if (BLOCKS.has(localName)) {
      after.push(await this.block(element))
      return ''
    }
    return this.inline(element, after)
  }

  private async span(element: Element, after: string[]): Promise<string> {
    const setting = (name: string) => this.styles.setting(element, 'text', 'text-properties', name)
    if (setting('display') === 'none') return ''
    let contents = await this.inline(element, after)
    if (!contents) return ''
    if (setting('font-style') === 'italic') contents = this.html.element('em', contents)
    return /^(bold|[6-9]00)$/.test(setting('font-weight') ?? '') ? this.html.element('strong', contents) : contents
  }

  /** The text of a note goes below the document. */
  private async note(element: Element): Promise<string> {
    const mark = this.html.element('sup', this.html.text(plainText(childOf(element, 'note-citation'))))
    const body = childOf(element, 'note-body')
    const contents = body ? await this.blocks(body) : ''
    this.notes.push(contents.replace(/^<p>/, `<p>${mark} `))
    return mark
  }

  private async list(element: Element, outer?: Level): Promise<string> {
    const style = valueOf(element, 'style-name') ?? outer?.style ?? ''
    const level: Level = { style, depth: (outer?.depth ?? 0) + 1, counters: [...(outer?.counters ?? [])] }
    const definition = this.styles.lists.get(style)
    const own = Array.from(definition?.children ?? []).find((found) => Number(valueOf(found, 'level')) === level.depth)
    const isNumbered = !!labelOf(definition, level)
    const key = `${level.depth} ${style}`
    const goesOn = valueOf(element, 'continue-numbering') === 'true' || valueOf(element, 'continue-list') !== undefined
    let number = goesOn ? (this.lastNumbers.get(key) ?? 0) : (Number(valueOf(own, 'start-value') ?? 1) || 1) - 1
    const parts: string[] = []
    for (const item of childrenNamed(element, 'list-item', 'list-header')) {
      // An item with only a deeper list has no sign of its own.
      const isDeeper = Array.from(item.children).every(({ localName }) => localName === 'list')
      const hasSign = item.localName === 'list-item' && !isDeeper
      if (hasSign) number = Number(valueOf(item, 'start-value')) || number + 1
      level.counters[level.depth] = Math.max(number, 1)
      this.label = hasSign && isNumbered ? labelOf(definition, level) : ''
      const contents = await this.blocks(item, level)
      this.label = ''
      // A paragraph with space around it would make the list hard to read.
      const short = /^<p>((?:(?!<p>).)*?)<\/p>/s.exec(contents)
      const shown = short ? short[1] + contents.slice(short[0].length) : contents
      if (contents) parts.push(hasSign ? this.html.element('li', shown) : contents)
    }
    this.lastNumbers.set(key, number)
    return parts.length ? this.html.element(isNumbered ? 'ol' : 'ul', parts.join('')) : ''
  }

  private async table(element: Element): Promise<string> {
    const rows: string[] = []
    for (const { row, isHeader } of rowsOf(element)) {
      const cells: string[] = []
      for (const cell of childrenNamed(row, 'table-cell')) {
        const shown = this.html.element(isHeader ? 'th' : 'td', await this.blocks(cell), {
          colspan: valueOf(cell, 'number-columns-spanned') && countOf(cell, 'number-columns-spanned', MAX_SPAN),
          rowspan: valueOf(cell, 'number-rows-spanned') && countOf(cell, 'number-rows-spanned', MAX_SPAN),
        })
        for (let count = countOf(cell, 'number-columns-repeated', MAX_COLUMNS); count > 0; count--) cells.push(this.again(shown))
      }
      const shown = this.html.element('tr', cells.join(''))
      for (let count = countOf(row, 'number-rows-repeated', MAX_ROWS); count > 0; count--) rows.push(this.again(shown))
    }
    return this.html.element('table', rows.join(''))
  }

  /** Counts a copy too, because a few cells can be repeated without end. */
  private again(contents: string): string {
    this.html.spend(contents.length)
    return contents
  }

  /** A frame can have the same picture in more than one format. The first that can be shown is used. */
  private async frame(element: Element): Promise<{ picture: string; contents: string }> {
    if (SKIPPED_PLACES.has(valueOf(element, 'class') ?? '')) return { picture: '', contents: '' }
    const text = childrenNamed(element, 'text-box', 'table')
    const contents: string[] = []
    for (const box of text) contents.push(box.localName === 'table' ? await this.table(box) : await this.blocks(box))
    if (text.length) return { picture: '', contents: contents.join('') }
    const description = childOf(element, 'desc')?.textContent ?? childOf(element, 'title')?.textContent ?? ''
    for (const image of childrenNamed(element, 'image')) {
      const picture = await this.html.picture(valueOf(image, 'href') ?? '', description)
      if (picture) return { picture, contents: '' }
    }
    if (valueOf(element, 'placeholder') !== 'true' && element.children.length) this.html.isIncomplete = true
    return { picture: '', contents: '' }
  }
}

/** Rows can be in groups, such as the rows of a header. */
function* rowsOf(table: Element, isHeader = false): Generator<{ row: Element; isHeader: boolean }> {
  for (const element of table.children) {
    if (element.localName === 'table-row') yield { row: element, isHeader }
    else if (['table-header-rows', 'table-rows', 'table-row-group'].includes(element.localName)) {
      yield* rowsOf(element, isHeader || element.localName === 'table-header-rows')
    }
  }
}

/** Text without its formatting. */
function plainText(parent: Element | undefined): string {
  const parts: string[] = []
  for (const node of parent?.childNodes ?? []) {
    if (node.nodeType === 3) parts.push((node.nodeValue ?? '').replace(/[ \t\r\n]+/g, ' '))
    if (node.nodeType !== 1) continue
    const element = node as Element
    if (SKIPPED.has(element.localName)) continue
    if (element.localName === 's') parts.push(' '.repeat(countOf(element, 'c', 100)))
    else if (element.localName === 'tab') parts.push('\t')
    else if (element.localName === 'line-break') parts.push('\n')
    else parts.push(plainText(element))
  }
  return parts.join('')
}

async function open(root: MemoryFolder) {
  const contents = await readXml(root, 'content.xml')
  const styles = new Styles([await readXml(root, 'styles.xml').catch(() => null), contents])
  const body = childOf(contents.documentElement, 'body')
  return { styles, body: (name: string) => childOf(body, name) }
}

/** Gives the contents of an .odt or .odp file. */
export async function openDocumentHtml(root: MemoryFolder, html: PreviewHtml): Promise<string> {
  const { styles, body } = await open(root)
  const reader = new TextReader(styles, html)
  const slides = body('presentation')
  if (slides) return reader.slides(slides)
  const text = body('text')
  if (!text) throw new Error('No text in this document')
  return reader.read(text)
}

/** Programs that show no text for a value still give the value itself. */
const valueInFile = (cell: Element) =>
  ['string-value', 'date-value', 'time-value', 'boolean-value', 'value'].map((name) => valueOf(cell, name)).find(Boolean) ?? ''

const textOfCell = (cell: Element) => {
  const lines = childrenNamed(cell, 'p', 'h')
  return lines.length ? lines.map((line) => plainText(line).trim()).join('\n') : valueInFile(cell)
}

/**
 * Empty cells are often repeated up to the last row and column of a sheet, so they are only
 * made when something comes after them.
 */
function readRows(table: Element, html: PreviewHtml): { rows: string[][]; cut: boolean } {
  const rows: string[][] = []
  let cut = false
  let place = 0
  for (const { row } of rowsOf(table)) {
    const cells: string[] = []
    let column = 0
    for (const cell of childrenNamed(row, 'table-cell', 'covered-table-cell')) {
      const text = cell.localName === 'table-cell' ? textOfCell(cell) : ''
      const next = column + countOf(cell, 'number-columns-repeated')
      if (text) {
        while (cells.length < Math.min(column, MAX_COLUMNS)) cells.push('')
        while (cells.length < Math.min(next, MAX_COLUMNS)) cells.push(text)
        if (next > MAX_COLUMNS) cut = true
      }
      column = next
    }
    const next = place + countOf(row, 'number-rows-repeated')
    if (cells.length) {
      // One long text can be repeated in every cell.
      html.spend(cells.join('').length * Math.min(next - place, MAX_ROWS))
      while (rows.length < Math.min(place, MAX_ROWS)) rows.push([])
      while (rows.length < Math.min(next, MAX_ROWS)) rows.push([...cells])
      if (next > MAX_ROWS) cut = true
    }
    place = next
  }
  const width = Math.max(0, ...rows.map((row) => row.length))
  for (const row of rows) while (row.length < width) row.push('')
  return { rows, cut }
}

export async function openDocumentSheets(root: MemoryFolder, html: PreviewHtml): Promise<Sheet[]> {
  const { styles, body } = await open(root)
  const sheets = body('spreadsheet')
  if (!sheets) throw new Error('No sheets in this file')
  return childrenNamed(sheets, 'table').map((table) => ({
    name: valueOf(table, 'name') ?? '',
    ...readRows(table, html),
    isChart: false,
    isHidden: styles.setting(table, 'table', 'table-properties', 'display') === 'false',
  }))
}
