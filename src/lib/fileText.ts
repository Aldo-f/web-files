import type { FileEntry, Folder, MemoryFolder } from './folders'
import { extensionOf } from './names'
import { openPackage } from './office'
import { openDocument } from './pdfPages'
import { previewType, readText, TEXT_LIMIT } from './preview'

/** Why a file could not be searched. */
export type SkipReason = 'scan' | 'large' | 'kind' | 'unreadable'

export class NoTextError extends Error {
  constructor(readonly reason: SkipReason) {
    super(reason)
  }
}

const SIZE_LIMIT = 50 * 1024 * 1024
const PIECE = 1024 * 1024
/** Longer without a pause makes typing and scrolling stutter. */
const BUSY = 30

const OFFICE = new Set('docx docm dotx pptx pptm potx xlsx xlsm xltx odt odp ods'.split(' '))
/** Documents with text that only other programs can read. */
const OTHERS = new Set('doc dot xls xlsb ppt pps rtf eml msg epub pages numbers key one'.split(' '))

export type TextSource = 'text' | 'office' | 'pdf' | 'other'

/** How to get the text out of a file, or null for a kind that has none, such as a photo. */
export function sourceOf(name: string): TextSource | null {
  const extension = extensionOf(name)
  if (extension === 'pdf') return 'pdf'
  if (OFFICE.has(extension)) return 'office'
  if (OTHERS.has(extension)) return 'other'
  return previewType(name)?.kind === 'text' ? 'text' : null
}

/** Lets the page react when the work took long since the last pause. */
function pauses(signal: AbortSignal) {
  let last = performance.now()
  return async () => {
    if (performance.now() - last > BUSY) {
      await new Promise((resolve) => setTimeout(resolve))
      last = performance.now()
    }
    signal.throwIfAborted()
  }
}

/** Puts pieces together to whole lines, so a word is never cut in two. */
async function* wholeLines(pieces: AsyncIterable<string>): AsyncGenerator<string> {
  let rest = ''
  for await (const piece of pieces) {
    const text = rest + piece
    let end = text.lastIndexOf('\n')
    // A file can be one enormous line.
    if (end < 0 && text.length > PIECE) end = text.lastIndexOf(' ')
    if (end < 0 && text.length > PIECE) end = text.length
    if (end > 0) yield text.slice(0, end)
    rest = end < 0 ? text : text.slice(end)
  }
  if (rest) yield rest
}

async function* textPieces(file: File): AsyncGenerator<string> {
  const { text, encoding } = await readText(file)
  if (file.size <= TEXT_LIMIT) {
    for (let from = 0; from < text.length; from += PIECE) yield text.slice(from, from + PIECE)
    return
  }
  const decoder = new TextDecoder(encoding)
  for (let from = 0; from < file.size; from += PIECE) {
    yield decoder.decode(await file.slice(from, from + PIECE).arrayBuffer(), { stream: true })
  }
  yield decoder.decode()
}

// --- Office --------------------------------------------------------------

/** The parts with text that a reader sees. */
const PARTS = new RegExp(
  '^(' +
  [
    'word/(document|header|footer|footnotes|endnotes|comments)\\d*\\.xml',
    'ppt/(slides/slide|notesSlides/notesSlide)\\d+\\.xml',
    'xl/(sharedStrings|worksheets/[^/]+)\\.xml',
    'content\\.xml',
  ].join('|') +
  ')$',
  'i',
)

async function* filesIn(folder: Folder, path = ''): AsyncGenerator<{ path: string; entry: FileEntry }> {
  for (const entry of await folder.list()) {
    if (entry.kind === 'file') yield { path: path + entry.name, entry }
    else yield* filesIn(await entry.open(), `${path}${entry.name}/`)
  }
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }

const decodeXml = (text: string) =>
  text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(\w+));/gi, (whole, hex, number, name) => {
    if (name) return ENTITIES[name] ?? whole
    const code = parseInt(hex ?? number, hex ? 16 : 10)
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole
  })

/**
 * Text of Word, PowerPoint and Excel is in `t`, and a word can be split over several of them. In
 * Excel the numbers are in `v`, which can also be the place of a text in another part.
 */
const MICROSOFT =
  /<(?:\w+:)?t(?:\s[^>]*)?>([^<]*)|<(?:\w+:)?v>([^<]*)|<(?:\w+:)?c(\s[^>]*)?>|<\/(?:\w+:)?(p|si|row)>|<(?:\w+:)?(br|cr|tab)\b[^>]*>/g
const OPEN_DOCUMENT =
  /<text:tracked-changes\b.*?<\/text:tracked-changes>|<\/text:(p|h)>|<text:(line-break)\b[^>]*>|<text:(tab|s)\b[^>]*>|<[^>]*>|[^<]+/gs

const IS_REFERENCE = /\bt="[seb]"/

function microsoftText() {
  let isReference = false
  return ([, text, value, cell, end, gap]: RegExpExecArray): string => {
    if (text !== undefined) return text
    if (value !== undefined) return isReference ? '' : value
    if (end) return '\n'
    if (gap) return gap === 'tab' ? '\t' : '\n'
    isReference = IS_REFERENCE.test(cell ?? '')
    return '\t'
  }
}

const openDocumentText = () => ([found, end, line, gap]: RegExpExecArray): string => {
  if (end || line) return '\n'
  if (gap) return ' '
  return found.startsWith('<') ? '' : found.replace(/\s+/g, ' ')
}

const ENOUGH = 64 * 1024

async function* xmlPieces(xml: string, isOpenDocument: boolean, pause: () => Promise<void>): AsyncGenerator<string> {
  const pattern = new RegExp(isOpenDocument ? OPEN_DOCUMENT : MICROSOFT)
  const toText = isOpenDocument ? openDocumentText() : microsoftText()
  if (isOpenDocument) pattern.lastIndex = Math.max(0, xml.indexOf('<office:body'))
  let text = ''
  let count = 0
  for (let found = pattern.exec(xml); found; found = pattern.exec(xml)) {
    text += toText(found)
    if (++count % 1000 === 0) await pause()
    if (text.length < ENOUGH) continue
    yield decodeXml(text)
    text = ''
  }
  yield `${decodeXml(text)}\n`
}

async function* officePieces(file: File, pause: () => Promise<void>): AsyncGenerator<string> {
  const root: MemoryFolder = await openPackage(file)
  for await (const { path, entry } of filesIn(root)) {
    if (!PARTS.test(path)) continue
    yield* xmlPieces(await (await entry.read()).text(), path === 'content.xml', pause)
  }
}

// --- PDF -----------------------------------------------------------------

async function* pdfPieces(file: File, signal: AbortSignal): AsyncGenerator<string> {
  const { doc, close } = await openDocument(file)
  let hasText = false
  try {
    for (let number = 1; number <= doc.numPages; number++) {
      signal.throwIfAborted()
      const page = await doc.getPage(number)
      const { items } = await page.getTextContent()
      page.cleanup()
      const text = items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('')
      hasText ||= !!text.trim()
      yield `${text}\n`
    }
  } finally {
    close()
  }
  if (!hasText) throw new NoTextError('scan')
}

/** The text of a file in pieces of whole lines. Fails with a `NoTextError` when it can't be searched. */
export async function* textOf(entry: FileEntry, signal: AbortSignal): AsyncGenerator<string> {
  const source = sourceOf(entry.name)
  if (!source || source === 'other') throw new NoTextError('kind')
  if ((entry.size ?? 0) > SIZE_LIMIT) throw new NoTextError('large')
  const file = await entry.read(signal)
  if (file.size > SIZE_LIMIT) throw new NoTextError('large')
  const pause = pauses(signal)
  const pieces = { text: textPieces, office: officePieces, pdf: () => pdfPieces(file, signal) }[source](file, pause)
  for await (const piece of wholeLines(pieces)) {
    await pause()
    yield piece
  }
}
