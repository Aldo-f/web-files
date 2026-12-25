import type { Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

async function openPdf(page: Page) {
  const pdf = await PDFDocument.create()
  pdf.addPage()
  await page.goto('./')
  await openFiles(page, testFile('a.pdf', await pdf.save()))
  await page.getByRole('button', { name: 'Edit pages' }).click()
}

test('a new size for an image needs both sides', async ({ page }) => {
  await page.goto('./')
  const picture = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    Object.assign(canvas, { width: 200, height: 100 })
    canvas.getContext('2d')!.fillRect(0, 0, 200, 100)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  await openFiles(page, testFile('a.png', Buffer.from(picture, 'base64')))
  await page.getByRole('button', { name: 'Resize' }).click()
  const width = page.getByRole('spinbutton', { name: 'Width' })
  const height = page.getByRole('spinbutton', { name: 'Height' })
  const apply = page.getByRole('button', { name: 'Apply' })

  for (const wrong of ['', '99999']) {
    await width.fill(wrong)
    if (!wrong) await expect(height).toHaveValue('100')
    await apply.click()
    await expect(width).toBeFocused()
    expect(await width.evaluate((field: HTMLInputElement) => field.validationMessage)).not.toBe('')
  }
  await width.fill('50')
  await expect(height).toHaveValue('25')
  await apply.click()
  await expect(width).toHaveCount(0)
})

test('the field for the text size shows the size that is used', async ({ page }) => {
  await openPdf(page)
  await page.getByRole('button', { name: 'Page 1' }).click()
  await page.getByRole('button', { name: 'Add text or signature' }).click()
  await page.getByRole('button', { name: 'Add text', exact: true }).click()
  const size = page.getByRole('spinbutton', { name: 'Text size (4 to 200)' })
  const text = page.getByRole('button', { name: /^Text:/ })
  const heights: number[] = []
  for (const [typed, used] of [['300', '200'], ['300', '200'], ['2', '4'], ['', '4'], ['20', '20']] as const) {
    await size.fill(typed)
    await size.press('Tab')
    await expect(size).toHaveValue(used)
    heights.push((await text.boundingBox())!.height)
  }
  expect(heights[1]).toBeCloseTo(heights[0]!)
  expect(heights[2]).toBeLessThan(heights[0]! / 10)
  expect(heights[3]).toBeCloseTo(heights[2]!)
  expect(heights[4]).toBeGreaterThan(heights[3]!)
})

test('the message about the pages belongs to its field', async ({ page }) => {
  await openPdf(page)
  await page.getByRole('button', { name: 'Save pages as a new PDF' }).click()
  const pages = page.getByRole('textbox', { name: /^Pages/ })
  await pages.fill('9')
  await pages.press('Enter')
  await expect(pages).toHaveAttribute('aria-invalid', 'true')
  await expect(pages).toHaveAccessibleDescription('Enter pages from 1 to 1, such as 1-3, 5.')
})
