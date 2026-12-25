import type { Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

async function makePdf(name: string) {
  const document = await PDFDocument.create()
  document.addPage([400, 400])
  return testFile(name, await document.save())
}

async function openPad(page: Page, name: string) {
  await page.getByRole('button', { name: new RegExp(`^${name}`) }).first().click()
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await page.getByRole('button', { name: 'Page 1', exact: true }).click()
  await page.getByRole('button', { name: 'Add text or signature' }).click()
  await page.getByRole('button', { name: 'Add signature' }).press('Enter')
}

/** The points of the placed signature: how see-through the corners are, and the colour and share of the ink. */
const inkOf = (page: Page) =>
  page.locator('.stamp img').evaluate(async (image: HTMLImageElement) => {
    await image.decode()
    const { naturalWidth: width, naturalHeight: height } = image
    const context = new OffscreenCanvas(width, height).getContext('2d')!
    context.drawImage(image, 0, 0)
    const { data } = context.getImageData(0, 0, width, height)
    const points = Array.from({ length: width * height }, (_, index) => [...data.subarray(index * 4, index * 4 + 4)])
    const ink = points.filter(([, , , alpha]) => alpha! > 200)
    return {
      corners: [0, width - 1, width * (height - 1), width * height - 1].map((index) => points[index]![3]),
      share: ink.length / points.length,
      color: ink[Math.floor(ink.length / 2)]?.slice(0, 3) ?? [],
    }
  })

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

test('places a typed name with only the keyboard, and again in another file until a reload', async ({ page }) => {
  await openFiles(page, await makePdf('one.pdf'), await makePdf('two.pdf'))
  await openPad(page, 'one.pdf')
  await page.getByRole('radio', { name: 'Draw' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('radio', { name: 'Type' })).toBeChecked()
  const place = page.getByRole('button', { name: 'Place on page' })
  await expect(place).toBeDisabled()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: 'Your name' })).toBeFocused()
  await page.keyboard.type('Łukasz de Vries')
  await expect(place).toBeEnabled()
  await page.keyboard.press('Enter')
  const signature = page.getByRole('button', { name: 'Signature', exact: true })
  await expect(signature).toBeFocused()
  const { corners, share } = await inkOf(page)
  expect(corners).toEqual([0, 0, 0, 0])
  expect(share).toBeGreaterThan(0.01)
  const typed = await page.locator('.stamp img').getAttribute('src')
  await page.getByRole('button', { name: 'Back to all pages' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved one.pdf in the working copy.')).toBeVisible()

  await openPad(page, 'two.pdf')
  await page.getByRole('button', { name: 'Use again' }).press('Enter')
  await expect(signature).toBeFocused()
  expect(await page.locator('.stamp img').getAttribute('src')).toBe(typed)
  await page.getByRole('button', { name: 'Add signature' }).press('Enter')
  await page.getByRole('button', { name: 'Forget' }).press('Enter')
  await expect(page.getByRole('button', { name: 'Use again' })).toHaveCount(0)
  await expect(page.getByRole('radio', { name: 'Draw' })).toBeFocused()

  await page.getByRole('radio', { name: 'Type' }).check()
  await page.getByRole('textbox', { name: 'Your name' }).fill('Ann')
  await place.click()
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain('data:image')
  page.on('dialog', (dialog) => dialog.accept())
  await page.reload()
  await openFiles(page, await makePdf('three.pdf'))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await page.getByRole('button', { name: 'Page 1', exact: true }).click()
  await page.getByRole('button', { name: 'Add text or signature' }).click()
  await page.getByRole('button', { name: 'Add signature' }).click()
  await expect(page.getByRole('radio', { name: 'Draw' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Use again' })).toHaveCount(0)
})

test('makes the paper of a photo transparent', async ({ page }) => {
  const picture = async (hasInk: boolean) =>
    Buffer.from(await page.evaluate(async (hasInk) => {
      const canvas = new OffscreenCanvas(2000, 1000)
      const context = canvas.getContext('2d')!
      const light = context.createLinearGradient(0, 0, 2000, 1000)
      light.addColorStop(0, '#f4f1ea')
      light.addColorStop(1, '#8f8c86')
      context.fillStyle = light
      context.fillRect(0, 0, 2000, 1000)
      Object.assign(context, { strokeStyle: '#1c2f8a', lineWidth: 12 })
      context.beginPath()
      context.moveTo(400, 600)
      context.bezierCurveTo(700, 100, 900, 900, 1500, 400)
      if (hasInk) context.stroke()
      return [...new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg' })).arrayBuffer())]
    }, hasInk))
  const choose = async (name: string, contents: Buffer) => {
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Choose picture' }).click()
    await (await chooser).setFiles(testFile(name, contents))
  }
  await openFiles(page, await makePdf('one.pdf'))
  await openPad(page, 'one.pdf')
  await page.getByRole('radio', { name: 'Picture' }).check()
  const place = page.getByRole('button', { name: 'Place on page' })
  await choose('broken.jpg', Buffer.from('no picture'))
  await expect(page.getByRole('alert').filter({ hasText: 'This image can’t be put in a PDF.' })).toBeVisible()
  await choose('empty.jpg', await picture(false))
  await expect(page.getByText('No signature found in this picture.')).toBeVisible()
  await expect(place).toBeDisabled()
  await choose('photo.jpg', await picture(true))
  await expect(place).toBeEnabled()
  await expect(page.getByText('No signature found in this picture.')).toHaveCount(0)
  await place.click()
  const { corners, share, color } = await inkOf(page)
  expect(corners).toEqual([0, 0, 0, 0])
  // Only a thin line is left.
  expect(share).toBeGreaterThan(0.005)
  expect(share).toBeLessThan(0.1)
  expect(color[2]).toBeGreaterThan(color[0]! + 40)
})
