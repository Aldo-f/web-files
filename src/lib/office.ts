import type { Folder, MemoryFolder } from './folders'
import { ZipArchive } from './zip'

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

/**
 * The Excel library makes room for every cell up to the last one. One cell in the far corner
 * of a sheet would then take billions of cells.
 */
export function sheetIsTooLarge(xml: string): boolean {
  let rows = 0
  let columns = 0
  for (const [, reference = ''] of xml.matchAll(/\sr\s*=\s*["']([^"']*)["']/g)) {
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

/** Turns a Word document into safe HTML: no scripts, styles, forms or links. */
export async function readDocument(file: File): Promise<string> {
  await openPackage(file)
  const [{ default: mammoth }, { default: purify }] = await Promise.all([
    import('mammoth'),
    import('dompurify'),
  ])
  const { value } = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() })
  return purify.sanitize(showCheckboxes(value), {
    ALLOWED_TAGS:
      'p h1 h2 h3 h4 h5 h6 strong em b i u s sub sup br ul ol li table thead tbody tr th td img blockquote pre'.split(' '),
    ALLOWED_ATTR: ['src', 'alt', 'colspan', 'rowspan'],
    // Only pictures that are part of the document.
    ALLOWED_URI_REGEXP: /^data:image\/(png|jpe?g|gif|webp|bmp);base64,/i,
  })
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
