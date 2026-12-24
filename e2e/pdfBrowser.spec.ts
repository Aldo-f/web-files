import type { Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

/** Functions that browsers only have since 2025 or 2026. */
const OLDER_BROWSER = `
  delete Map.prototype.getOrInsertComputed
  delete Map.prototype.getOrInsert
  delete WeakMap.prototype.getOrInsertComputed
  delete WeakMap.prototype.getOrInsert
  delete Math.sumPrecise
  delete Uint8Array.fromBase64
  delete Uint8Array.prototype.toBase64
  delete Uint8Array.prototype.toHex
`

/** Runs a script at the start of the page and of every worker, which all start from a blob here. */
async function startWith(page: Page, script: string, workerScript = script) {
  await page.addInitScript(script)
  await page.addInitScript((start) => {
    const Original = Blob
    window.Blob = class extends Original {
      constructor(parts: BlobPart[] = [], options?: BlobPropertyBag) {
        super(options?.type?.includes('javascript') ? [start, '\n;', ...parts] : parts, options)
      }
    }
  }, workerScript)
}

async function openEditor(page: Page, change = (bytes: Uint8Array) => bytes) {
  const document = await PDFDocument.create()
  document.addPage([200, 200]).drawText('Hello')
  await page.goto('./')
  await openFiles(page, testFile('valid.pdf', change(await document.save())))
  await page.getByRole('button', { name: 'Edit pages' }).click()
}

const inked = (page: Page) =>
  page.locator('.pages canvas').evaluate((canvas: HTMLCanvasElement) => {
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
    return data.some((value, index) => index % 4 === 0 && value < 100)
  })

test('edits a PDF in a browser that is not up to date', async ({ page }) => {
  await startWith(page, OLDER_BROWSER)
  await openEditor(page)
  await expect.poll(() => inked(page)).toBe(true)
})

test('does not blame the file when the browser fails', async ({ page }) => {
  await startWith(page, '', 'Uint8Array.prototype.subarray = undefined')
  await openEditor(page)
  await expect(page.getByText('This PDF can’t be opened in this browser.')).toBeVisible()
  await expect(page.getByText('may be damaged')).toHaveCount(0)
})

test('still says so when the PDF is damaged', async ({ page }) => {
  await openEditor(page, (bytes) => bytes.slice(0, 40))
  await expect(page.getByText('This PDF may be damaged, so it can’t be changed here.')).toBeVisible()
})
