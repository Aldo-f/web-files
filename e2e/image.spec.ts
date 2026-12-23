import { type Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

/** A photo with another color in each corner: red, green, blue and white. */
async function makePhoto(page: Page, width: number, height: number, type = 'image/png'): Promise<Uint8Array> {
  const bytes = await page.evaluate(
    async ([width, height, type]) => {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')!
      for (const [index, color] of ['red', 'lime', 'blue', 'white'].entries()) {
        context.fillStyle = color
        context.fillRect(((index % 2) * width) / 2, (Math.floor(index / 2) * height) / 2, width / 2, height / 2)
      }
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type))
      return [...new Uint8Array(await blob!.arrayBuffer())]
    },
    [width, height, type] as const,
  )
  return new Uint8Array(bytes)
}

const size = (page: Page) =>
  page.locator('.stage canvas').evaluate((canvas) => [(canvas as HTMLCanvasElement).width, (canvas as HTMLCanvasElement).height])

test('blocks the photo editor while the photo is saved', async ({ page }) => {
  await openFiles(page, testFile('photo.png', await makePhoto(page, 60, 40)))
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 60)
  await page.getByRole('button', { name: 'Rotate right' }).click()
  // Encoding a real photo takes seconds.
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob
    let count = 0
    HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) {
      document.body.dataset.encoded = String(++count)
      setTimeout(() => encode.call(this, callback, ...rest), 1500)
    }
  })
  await page.getByRole('button', { name: 'Save' }).dblclick()
  await expect(page.getByRole('button', { name: 'Saving…', includeHidden: true })).toBeDisabled()
  await expect(page.locator('section .editor')).toHaveAttribute('inert')
  await page.getByRole('button', { name: 'Rotate right', includeHidden: true }).click({ force: true, timeout: 500 }).catch(() => {})
  expect(await size(page)).toEqual([40, 60])
  await expect(page.getByText('Saved photo.png.')).toBeVisible()
  expect(await page.evaluate(() => document.body.dataset.encoded)).toBe('1')
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 40)
  await expect(page.locator('section .editor')).not.toHaveAttribute('inert')
})

test('saves a crop frame or size that was not applied', async ({ page }) => {
  await openFiles(page, testFile('photo.png', await makePhoto(page, 60, 40)))
  const image = page.locator('.stage img')
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await page.getByRole('button', { name: 'Crop' }).click()
  await expect(save).toBeDisabled()
  await page.getByLabel('Width').fill('30')
  await page.getByLabel('Height').fill('20')
  await save.click()
  await expect(image).toHaveJSProperty('naturalWidth', 30)
  await expect(image).toHaveJSProperty('naturalHeight', 20)

  await page.getByRole('button', { name: 'Resize' }).click()
  await expect(save).toBeDisabled()
  await page.getByLabel('Width').fill('')
  await expect(save).toBeDisabled()
  await page.getByLabel('Width').fill('15')
  await save.click()
  await expect(image).toHaveJSProperty('naturalWidth', 15)
  await expect(image).toHaveJSProperty('naturalHeight', 10)
})

test('saves only the rotation when Crop is open without a frame', async ({ page }) => {
  await openFiles(page, testFile('photo.png', await makePhoto(page, 60, 40)))
  await page.getByRole('button', { name: 'Rotate right' }).click()
  await page.getByRole('button', { name: 'Crop' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 40)
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalHeight', 60)
})

test('puts focus back on Save when saving fails', async ({ page }) => {
  await openFiles(page, testFile('photo.png', await makePhoto(page, 60, 40)))
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 60)
  await page.getByRole('button', { name: 'Rotate right' }).click()
  await page.evaluate(() => (HTMLCanvasElement.prototype.toBlob = (done) => setTimeout(done, 100, null)))
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await save.press('Enter')
  await expect(page.getByRole('alert').filter({ hasText: 'can’t be changed' })).toBeVisible()
  await expect(save).toBeFocused()
})
