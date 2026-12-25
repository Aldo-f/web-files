import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { degrees, PDFDocument } from 'pdf-lib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { expect, openFiles, test, testFile } from './fixtures'

const LINES = ['Café Zoë', 'Łukasz Đorđević', 'Русский', '日本語', 'مرحبا']
const SIZE = 30
/** A line is this many font sizes high. */
const LINE_HEIGHT = 1.2
/** The page as it is shown, in points. */
const SHOWN = { width: 400, height: 260 }

async function openStamps(page: Page) {
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await page.getByRole('button', { name: 'Page 1', exact: true }).click()
  await page.getByRole('button', { name: 'Add text or signature, or black out' }).click()
}

/** The edges of the ink of each line on the page, in fractions of the page. */
async function inkOf(page: Page) {
  // The lines around the text and the round handle are only there while editing.
  await page.locator('.stamp').evaluateAll((stamps: HTMLElement[]) => {
    for (const stamp of stamps) {
      stamp.style.outline = 'none'
      stamp.querySelector<HTMLElement>('.handle')?.style.setProperty('visibility', 'hidden')
    }
  })
  const picture = await page.locator('.stage .page').screenshot()
  return page.evaluate(
    async ({ base64, bands, count }) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))]))
      const { width, height } = bitmap
      const context = new OffscreenCanvas(width, height).getContext('2d')!
      context.drawImage(bitmap, 0, 0)
      const { data } = context.getImageData(0, 0, width, height)
      return Array.from({ length: count }, (_, line) => {
        const edges = { left: 1, top: 1, right: 0, bottom: 0 }
        const [start, end] = [line, line + 1].map((index) => Math.round((bands.top + index * bands.height) * height))
        // The page has a thin line around it.
        for (let y = start!; y < end!; y++) for (let x = 4; x < width - 4; x++) {
          if (data[(y * width + x) * 4]! > 128) continue
          edges.left = Math.min(edges.left, x / width)
          edges.right = Math.max(edges.right, x / width)
          edges.top = Math.min(edges.top, y / height)
          edges.bottom = Math.max(edges.bottom, y / height)
        }
        return edges
      })
    },
    { base64: picture.toString('base64'), bands: { top: 0.1, height: (SIZE * LINE_HEIGHT) / SHOWN.height }, count: LINES.length },
  )
}

async function textOf(file: Buffer) {
  const task = getDocument({ data: new Uint8Array(file), verbosity: 0 })
  const { items } = await (await (await task.promise).getPage(1)).getTextContent()
  await task.destroy()
  return items.map((item) => ('str' in item ? item.str : '')).join('')
}

for (const angle of [0, 90]) {
  test(`saves text in every language as it is shown, on a page turned ${angle} degrees`, async ({ page }) => {
    const document = await PDFDocument.create()
    const { width, height } = SHOWN
    document.addPage(angle ? [height, width] : [width, height]).setRotation(degrees(angle))
    await page.goto('./')
    await openFiles(page, testFile('form.pdf', await document.save()))
    await openStamps(page)
    await page.getByRole('button', { name: 'Add text', exact: true }).click()
    const note = page.getByText('is saved as a picture')
    await page.getByRole('textbox', { name: 'Text' }).fill(LINES[0]!)
    await page.getByRole('spinbutton').fill(String(SIZE))
    await page.getByRole('spinbutton').press('Tab')
    await expect(note).toHaveCount(0)
    await page.getByRole('textbox', { name: 'Text' }).fill(LINES.join('\n'))
    await expect(note).toBeVisible()
    const shown = await inkOf(page)

    await page.getByRole('button', { name: 'Back to all pages' }).click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Saved form.pdf in the working copy.')).toBeVisible()
    await openStamps(page)
    await expect(page.locator('.stamp')).toHaveCount(0)
    await expect.poll(async () => (await inkOf(page)).every(({ right }) => right > 0)).toBe(true)
    const saved = await inkOf(page)
    for (const [line, edges] of shown.entries()) {
      expect(edges.right, LINES[line]).toBeGreaterThan(edges.left)
      for (const edge of ['left', 'top', 'right', 'bottom'] as const) {
        expect(Math.abs(saved[line]![edge] - edges[edge]), `${LINES[line]} ${edge}`).toBeLessThan(0.01)
      }
    }

    await page.getByRole('button', { name: 'Back to all pages' }).click()
    await page.getByRole('button', { name: 'Back to preview' }).click()
    const download = page.waitForEvent('download')
    await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
    expect(await textOf(await readFile(await (await download).path()))).toBe(LINES[0])
  })
}
