import type { Locator, Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

test.skip(({ browserName }) => browserName !== 'chromium', 'Only Chromium can pretend a contrast theme')

type Point = [x: number, y: number]

/** How light the screen is at some places in an element, from 0 to 255. Places are parts of its size. */
const lightness = async (element: Locator, places: Point[]) => lightnessIn(element.page(), await element.screenshot(), places)

function lightnessIn(page: Page, picture: Buffer, places: Point[]): Promise<number[]> {
  return page.evaluate(
    async ([data, wanted]) => {
      const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const context = canvas.getContext('2d')!
      context.drawImage(bitmap, 0, 0)
      return wanted.map(([x, y]) => {
        const [red, green, blue] = context.getImageData(x * bitmap.width, y * bitmap.height, 1, 1).data
        return (red! + green! + blue!) / 3
      })
    },
    [picture.toString('base64'), places] as const,
  )
}

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`a ${colorScheme} contrast theme`, () => {
    test.beforeEach(({ page }) => page.emulateMedia({ forcedColors: 'active', colorScheme }))

    test('keeps the line of a signature visible', async ({ page }) => {
      const pdf = await PDFDocument.create()
      pdf.addPage()
      await page.goto('./')
      await openFiles(page, testFile('a.pdf', await pdf.save()))
      await page.getByRole('button', { name: 'Edit pages' }).click()
      await page.getByRole('button', { name: 'Page 1' }).click()
      await page.getByRole('button', { name: 'Add text or signature' }).click()
      await page.getByRole('button', { name: 'Add signature' }).click()
      const pad = page.getByRole('img', { name: /signature/i })
      const { x, y, width, height } = (await pad.boundingBox())!
      await page.mouse.move(x + width * 0.2, y + height * 0.5)
      await page.mouse.down()
      await page.mouse.move(x + width * 0.8, y + height * 0.5)
      await page.mouse.up()

      const [line, around] = await lightness(pad, [[0.5, 0.5], [0.5, 0.2]])
      expect(line).toBeLessThan(80)
      expect(around).toBeGreaterThan(240)
    })

    test('shows the edges of an empty page', async ({ page }) => {
      const pdf = await PDFDocument.create()
      pdf.addPage()
      await page.goto('./')
      await openFiles(page, testFile('a.pdf', await pdf.save()))
      for (const button of [null, 'Edit pages']) {
        if (button) await page.getByRole('button', { name: button }).click()
        const sheet = page.locator('.page:has(canvas)')
        // The page of the view before can still be there for a moment.
        await expect(async () => {
          await expect(sheet).toHaveCount(1)
          const { x, y, height } = (await sheet.boundingBox())!
          const clip = { x: Math.round(x) - 5, y: y + height / 2, width: 10, height: 2 }
          const strip = await page.screenshot({ clip })
          const found = await lightnessIn(page, strip, Array.from({ length: 10 }, (_, index) => [(index + 0.5) / 10, 0.5]))
          expect(Math.max(...found) - Math.min(...found)).toBeGreaterThan(100)
        }).toPass({ timeout: 10_000 })
      }
    })

    test('shows which part is cut off', async ({ page }) => {
      await page.goto('./')
      const white = await page.evaluate(() => {
        const canvas = document.createElement('canvas')
        Object.assign(canvas, { width: 200, height: 200 })
        const context = canvas.getContext('2d')!
        context.fillStyle = '#fff'
        context.fillRect(0, 0, 200, 200)
        return canvas.toDataURL('image/png').split(',')[1]!
      })
      await openFiles(page, testFile('a.png', Buffer.from(white, 'base64')))
      await page.getByRole('button', { name: 'Crop' }).click()
      await page.getByRole('spinbutton', { name: 'Width' }).fill('100')
      await page.getByRole('spinbutton', { name: 'Width' }).press('Tab')

      const [kept, removed] = await lightness(page.getByRole('img', { name: 'a.png' }), [[0.25, 0.5], [0.75, 0.5]])
      expect(kept).toBeGreaterThan(240)
      expect(removed).toBeLessThan(160)
    })
  })
}
