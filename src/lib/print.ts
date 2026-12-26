/** More columns than this don't fit next to each other on a page, so the others go below. */
const MAX_COLUMNS = 30
/** Wider tables, in pixels, get a page on its side. */
const PAGE_WIDTH = 700

/** A table as wide as the paper, or several below each other. The first column has the row numbers. */
function printTables(table: HTMLTableElement): HTMLTableElement[] {
  const columns = (table.rows[0]?.cells.length ?? 1) - 1
  const tables: HTMLTableElement[] = []
  for (let first = 1; first <= columns; first += MAX_COLUMNS) {
    const part = table.cloneNode(true) as HTMLTableElement
    for (const row of part.rows) {
      for (let index = row.cells.length - 1; index > 0; index--) {
        if (index < first || index >= first + MAX_COLUMNS) row.deleteCell(index)
      }
    }
    tables.push(part)
  }
  return tables
}

const texts = new WeakMap<Element, () => string>()

/** For an editor that only has the visible lines on the page. */
export const setPrintText = (part: Element, text: () => string) => void texts.set(part, text)

/** A copy that shows everything. An editor and a drawing are empty or cut off when they are only copied. */
function copyOf(part: Element): Element[] {
  const text = texts.get(part)
  if (text) {
    const copy = document.createElement('pre')
    copy.textContent = text()
    return [copy]
  }
  if (part instanceof HTMLCanvasElement) {
    const copy = part.cloneNode() as HTMLCanvasElement
    if (part.width && part.height) copy.getContext('2d')!.drawImage(part, 0, 0)
    return [copy]
  }
  if (part instanceof HTMLTableElement) return printTables(part)
  return [part.cloneNode(true) as Element]
}

function sentence(text: string) {
  const line = document.createElement('p')
  line.textContent = text
  return line
}

/**
 * Puts the parts with `data-print` in a page of their own, for the time that the browser prints.
 * Or only a sentence. Everything else is hidden by the print styles in main.css. Works at once, because the browser doesn't wait.
 */
export function showForPrint(contents: Element | string, title: string): () => void {
  const isText = typeof contents === 'string'
  const parts = isText ? [] : [...contents.querySelectorAll('[data-print]')].filter((part) => part.getClientRects().length)
  // Still loading. An empty page would be worse than the app.
  if (!isText && !parts.length) return () => {}
  const page = document.createElement('div')
  page.className = 'print-page'
  page.setAttribute('translate', 'no')
  page.classList.toggle('wide', parts.some((part) => part instanceof HTMLTableElement && part.offsetWidth > PAGE_WIDTH))
  page.append(...(isText ? [sentence(contents)] : parts.flatMap(copyOf)))
  // The browser also suggests this as the name for "Save as PDF".
  const before = document.title
  document.title = title
  document.body.append(page)
  document.documentElement.classList.add('printing')
  return () => {
    page.remove()
    document.title = before
    document.documentElement.classList.remove('printing')
  }
}
