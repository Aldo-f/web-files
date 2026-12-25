import readExcelFile from 'read-excel-file/universal-single-thread'
import { sheetIsTooLarge, trimSheet } from './sheetCells'

/** The work on a spreadsheet that takes long, which `sheet.worker.ts` does apart from the page. */
export type SheetRequest = { task: 'trim'; parts: { path: string; file: Blob }[] } | { task: 'read'; file: File }

export interface TrimmedPart {
  path: string
  /** Null when nothing is left out. */
  xml: string | null
  cut: boolean
}

export interface SheetValues {
  name: string
  rows: unknown[][]
}

export type SheetAnswer =
  | { status: 'trimmed'; parts: TrimmedPart[] }
  | { status: 'read'; sheets: SheetValues[] }
  | { status: 'large' | 'damaged' }

async function trim(parts: { path: string; file: Blob }[]): Promise<SheetAnswer> {
  const trimmed: TrimmedPart[] = []
  // One at a time, because the text of a sheet can take a lot of memory.
  for (const { path, file } of parts) {
    const original = await file.text()
    const { xml, cut } = trimSheet(original)
    if (sheetIsTooLarge(xml)) return { status: 'large' }
    trimmed.push({ path, xml: xml === original ? null : xml, cut })
  }
  return { status: 'trimmed', parts: trimmed }
}

/** Always gives an answer, because the page waits for it. */
export async function doSheetWork(request: SheetRequest): Promise<SheetAnswer> {
  try {
    if (request.task === 'trim') return await trim(request.parts)
    const sheets = await readExcelFile(request.file)
    // The library gives no data for a sheet without cells.
    return { status: 'read', sheets: sheets.map(({ sheet, data }) => ({ name: sheet, rows: data ?? [] })) }
  } catch (error) {
    // A text that is too long for the browser.
    return { status: error instanceof RangeError ? 'large' : 'damaged' }
  }
}
