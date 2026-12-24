import { crc32 } from 'node:zlib'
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

function chunk(kind: string, ...data: Buffer[]) {
  const contents = Buffer.concat([Buffer.from(kind), ...data])
  const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)]
  length.writeUInt32BE(contents.length - 4)
  check.writeUInt32BE(crc32(contents))
  return Buffer.concat([length, contents, check])
}

const numbers = (...values: number[]) => Buffer.concat(values.map((value) => {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(value)
  return bytes
}))

/** Shows the same picture twice. */
function animate(photo: Uint8Array, width: number, height: number) {
  const still = Buffer.from(photo)
  const [start, data] = [still.subarray(0, 33), [] as Buffer[]]
  for (let offset = 33; offset < still.length; offset += 12 + still.readUInt32BE(offset)) {
    if (still.toString('latin1', offset + 4, offset + 8) === 'IDAT') {
      data.push(still.subarray(offset + 8, offset + 8 + still.readUInt32BE(offset)))
    }
  }
  const frame = (order: number) => chunk('fcTL', numbers(order, width, height, 0, 0), Buffer.from([0, 1, 0, 1, 0, 0]))
  return Buffer.concat([
    start, chunk('acTL', numbers(2, 0)),
    frame(0), chunk('IDAT', ...data),
    frame(1), chunk('fdAT', numbers(2), ...data),
    chunk('IEND'),
  ])
}

test('shows an animated PNG without tools to change it', async ({ page }) => {
  const photo = await makePhoto(page, 60, 40)
  await openFiles(page, testFile('moving.png', animate(photo, 60, 40)))
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 60)
  await expect(page.getByText('This image is animated.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Rotate right' })).toHaveCount(0)
})

test('changes a WebP and saves it as WebP', async ({ page }) => {
  await openFiles(page, testFile('photo.webp', await makePhoto(page, 60, 40, 'image/webp')))
  await page.getByRole('button', { name: 'Rotate right' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved photo.webp.')).toBeVisible()
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 40)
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
