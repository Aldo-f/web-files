import { t } from '@/i18n'
import { fileEntry, type Folder, type MemoryFolder } from './folders'
import { addListNumbers, attribute, find } from './wordNumbers'
import { showAllText } from './wordParts'
import { ZipArchive, zipFile } from './zip'

export interface Sheet {
  name: string
  rows: string[][]
  /** True when only the first part is shown. */
  cut: boolean
}

export const OFFICE_LIMIT = 30 * 1024 * 1024
const MAX_ROWS = 500
const MAX_COLUMNS = 50

export class OfficeTooLargeError extends Error {}

const UNPACKED_LIMIT = 150 * 1024 * 1024
const CELL_LIMIT = 2_000_000

/** A small file can unpack to an enormous one, which would crash the page. */
async function openPackage(file: File): Promise<MemoryFolder> {
  const { root } = await ZipArchive.open(file)
  const sizeOf = async (folder: Folder): Promise<number> => {
    let total = 0
    for (const entry of await folder.list()) {
      total += entry.kind === 'file' ? (entry.size ?? 0) : await sizeOf(await entry.open())
    }
    return total
  }
  if ((await sizeOf(root)) > UNPACKED_LIMIT) throw new OfficeTooLargeError()
  return root
}

const columnNumber = (letters: string) =>
  [...letters].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0)

/** A whole tag of a row or cell. A quoted value can have a > in it, so look past those. */
const CELL_TAG = /<(?:\w+:)?(?:c|row)\b((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/g
const REFERENCE = /(?:^|\s)r\s*=\s*(?:"([^"]*)"|'([^']*)')/g

/** The places of all rows and cells, but not text in a cell that looks like one. */
function* references(xml: string) {
  for (const [, attributes = ''] of xml.matchAll(CELL_TAG)) {
    for (const [, double, single] of attributes.matchAll(REFERENCE)) yield double ?? single ?? ''
  }
}

/**
 * The Excel library makes room for every cell up to the last one. One cell in the far corner
 * of a sheet would then take billions of cells.
 */
export function sheetIsTooLarge(xml: string): boolean {
  let rows = 0
  let columns = 0
  for (const reference of references(xml)) {
    const parts = /^([A-Z]{0,3})(\d{1,7})$/i.exec(reference.trim())
    // Excel never writes references in another way, so don't trust them.
    if (!parts) return true
    columns = Math.max(columns, columnNumber(parts[1]!.toUpperCase()))
    rows = Math.max(rows, Number(parts[2]))
  }
  return rows * Math.max(columns, 1) > CELL_LIMIT
}

async function checkSheets(file: File) {
  const sheets = (await openPackage(file)).descend(['xl', 'worksheets'])
  for (const entry of await sheets.list()) {
    if (entry.kind === 'file' && sheetIsTooLarge(await (await entry.read()).text())) {
      throw new OfficeTooLargeError()
    }
  }
}

/** Matches what mammoth writes. Text in a document can't look like this, because its `<` is escaped. */
const CHECKBOX = /<input type="checkbox"( checked="checked")? \/>/g

/** Form fields are removed from the preview, so a checkbox becomes a character. */
const showCheckboxes = (html: string) => html.replace(CHECKBOX, (_, checked) => (checked ? '☒' : '☐'))

/** A part of a Word document, such as word/styles.xml. */
class Part {
  private constructor(
    private readonly folder: MemoryFolder,
    private readonly name: string,
    readonly xml: Document,
  ) {}

  static async read(root: MemoryFolder, path: string): Promise<Part | undefined> {
    const folders = path.split('/').filter(Boolean)
    const name = folders.pop()
    const folder = root.descend(folders)
    const entry = (await folder.list()).find((found) => found.kind === 'file' && found.name === name)
    if (entry?.kind !== 'file') return undefined
    const xml = new DOMParser().parseFromString(await (await entry.read()).text(), 'application/xml')
    return xml.querySelector('parsererror') ? undefined : new Part(folder, entry.name, xml)
  }

  save() {
    return this.folder.put(this.name, fileEntry(new File([new XMLSerializer().serializeToString(this.xml)], this.name)))
  }
}

/** Finds a part by what it is for, because its name is up to the program that made the file. */
async function findPart(root: MemoryFolder, folder: string, owner: string, kind: string) {
  const links = await Part.read(root, `${folder}_rels/${owner}.rels`)
  const link = Array.from(links?.xml.documentElement.children ?? []).find((found) =>
    found.getAttribute('Type')?.endsWith(`/relationships/${kind}`),
  )
  const target = link?.getAttribute('Target')
  if (!target) return undefined
  return target.startsWith('/') ? target.slice(1) : folder + target
}

export interface WordPreview {
  html: string
  /** Something in the document is not in the preview, or only as a mark. */
  isIncomplete: boolean
}

/** Changes what the converter would leave out or show in a wrong way. */
async function prepareDocument(file: File): Promise<{ prepared: File; isIncomplete: boolean }> {
  const root = await openPackage(file)
  const path = (await findPart(root, '', '', 'officeDocument')) ?? 'word/document.xml'
  const split = path.lastIndexOf('/') + 1
  const related = async (kind: string) => {
    const found = await findPart(root, path.slice(0, split), path.slice(split), kind)
    return found ? Part.read(root, found) : undefined
  }
  const body = await Part.read(root, path)
  if (!body) return { prepared: file, isIncomplete: false }
  const [numbering, styleSheet] = [await related('numbering'), await related('styles')]
  const styles = new Map(
    (styleSheet ? find(styleSheet.xml, 'style') : []).map((style) => [attribute(style, 'styleId') ?? '', style]),
  )
  let isComplete = true
  for (const part of [body, await related('footnotes'), await related('endnotes')]) {
    if (part && !showAllText(part.xml, styles, t.value.formula)) isComplete = false
    if (part === body && numbering && !addListNumbers(body.xml, numbering.xml, styles)) isComplete = false
    await part?.save()
  }
  return { prepared: await zipFile(file.name, await root.list()).read(), isIncomplete: !isComplete }
}

const HEADINGS = [1, 2, 3, 4, 5, 6].flatMap((level) => [
  `p.Heading${level} => h${level}:fresh`,
  `p[style-name='Heading ${level}'] => h${level}:fresh`,
  `p[style-name='heading ${level}'] => h${level}:fresh`,
])

/**
 * The first item of a list can be on a deeper level. The converter then makes a bullet list
 * around it, which shows a bullet next to the number. Headings stay headings.
 */
const NESTED_LISTS = [2, 3, 4, 5].flatMap((level) => {
  const outer = 'ol|ul > li > '.repeat(level - 1)
  return [`p:ordered-list(${level}) => ${outer}ol > li:fresh`, `p:unordered-list(${level}) => ${outer}ul > li:fresh`]
})

/** Turns a Word document into safe HTML: no scripts, styles, forms or links. */
export async function readDocument(file: File): Promise<WordPreview> {
  const { prepared, isIncomplete } = await prepareDocument(file)
  const [{ default: mammoth }, { default: purify }] = await Promise.all([
    import('mammoth'),
    import('dompurify'),
  ])
  const { value } = await mammoth.convertToHtml(
    { arrayBuffer: await prepared.arrayBuffer() },
    { styleMap: [...HEADINGS, ...NESTED_LISTS] },
  )
  const html = purify.sanitize(showCheckboxes(value), {
    ALLOWED_TAGS:
      'p h1 h2 h3 h4 h5 h6 strong em b i u s sub sup br ul ol li table thead tbody tr th td img blockquote pre'.split(' '),
    ALLOWED_ATTR: ['src', 'alt', 'colspan', 'rowspan'],
    // Otherwise their numbers have to look like the addresses below.
    ADD_URI_SAFE_ATTR: ['colspan', 'rowspan'],
    // Only pictures that are part of the document.
    ALLOWED_URI_REGEXP: /^data:image\/(png|jpe?g|gif|webp|bmp);base64,/i,
  })
  return { html, isIncomplete }
}

/** Reads the values of an Excel file. Formulas show their last result. */
export async function readSheets(file: File, locale: string): Promise<Sheet[]> {
  await checkSheets(file)
  const { default: readExcelFile } = await import('read-excel-file/universal-single-thread')
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })
  const moment = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
  const show = (value: unknown) => {
    if (value === null || value === undefined) return ''
    if (value instanceof Date) return (value.getTime() % 86_400_000 ? moment : day).format(value)
    if (typeof value === 'number') return value.toLocaleString(locale, { useGrouping: false, maximumFractionDigits: 10 })
    return String(value)
  }
  return (await readExcelFile(file)).map(({ sheet, data }) => ({
    name: sheet,
    rows: data.slice(0, MAX_ROWS).map((row) => row.slice(0, MAX_COLUMNS).map(show)),
    cut: data.length > MAX_ROWS || data.some((row) => row.length > MAX_COLUMNS),
  }))
}
