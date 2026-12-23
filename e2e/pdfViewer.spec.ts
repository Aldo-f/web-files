import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

async function openPdf(page: Page, pdfViewerEnabled: boolean) {
  await page.addInitScript((value) => Object.defineProperty(navigator, 'pdfViewerEnabled', { get: () => value }), pdfViewerEnabled)
  const document = await PDFDocument.create()
  for (let number = 1; number <= 30; number++) document.addPage([200, number === 2 ? 100 : 300]).drawText(`Page ${number}`)
  await page.goto('./')
  await openFiles(page, testFile('book.pdf', await document.save()))
}

test('shows the pages in a browser without a PDF viewer, and downloads nothing', async ({ page }) => {
  const downloads: string[] = []
  page.on('download', (download) => downloads.push(download.suggestedFilename()))
  await openPdf(page, false)
  const isDrawn = (number: number) =>
    page.getByRole('img', { name: `Page ${number}`, exact: true }).evaluate((canvas: HTMLCanvasElement) => {
      if (!canvas.width) return false
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
      return data.some((value, index) => index % 4 === 3 && value > 0 && data[index - 1]! < 100)
    })
  await expect.poll(() => isDrawn(1)).toBe(true)
  await expect(page.getByText('This browser can’t show PDFs itself')).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)

  const viewer = page.getByRole('group', { name: 'Pages' })
  const heights = await viewer.locator('.page').evaluateAll((all) => all.slice(0, 3).map((element) => element.clientHeight))
  expect(heights[1]! / heights[0]!).toBeCloseTo(1 / 3, 1)
  await viewer.focus()
  await page.keyboard.press('End')
  await expect.poll(() => isDrawn(30)).toBe(true)
  // Large drawings are only kept in view.
  await expect.poll(() => isDrawn(1)).toBe(false)
  await page.keyboard.press('Home')
  await expect.poll(() => isDrawn(1)).toBe(true)
  await expect(page.getByRole('button', { name: 'Edit pages' })).toBeVisible()
  expect((await new AxeBuilder({ page }).analyze()).violations.map(({ id }) => id)).toEqual([])
  expect(downloads).toEqual([])
})

test('keeps the viewer of a browser that has one', async ({ page }) => {
  await openPdf(page, true)
  await expect(page.locator('iframe[title="book.pdf"]')).toBeVisible()
  await expect(page.getByText('only saved with the download button inside the viewer')).toBeVisible()
})
