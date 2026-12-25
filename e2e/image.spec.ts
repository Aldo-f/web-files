import { readFile, writeFile } from 'node:fs/promises'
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
  await expect(page.getByText('Saved photo.png in the working copy.')).toBeVisible()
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
  await expect(page.getByText('Saved photo.webp in the working copy.')).toBeVisible()
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 40)
})

/** A JPG with a date and the given orientation in its details. */
function withDetails(photo: Uint8Array, orientation: number) {
  const date = Buffer.from('2024:05:06 07:08:09\0')
  const details = Buffer.concat([
    Buffer.from('Exif\0\0MM\0*'), numbers(8),
    Buffer.from([0, 2, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0x01, 0x32, 0, 2]), numbers(date.length, 38, 0), date,
  ])
  const length = Buffer.from([0xff, 0xe1, 0, details.length + 2])
  return Buffer.concat([photo.subarray(0, 2), length, details, photo.subarray(2)])
}

/** The colors of the four corners, rounded because JPG changes them a little. */
const corners = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => {
    const picture = element as HTMLImageElement | HTMLCanvasElement
    const [width, height] = picture instanceof HTMLImageElement ? [picture.naturalWidth, picture.naturalHeight] : [picture.width, picture.height]
    const canvas = document.createElement('canvas')
    Object.assign(canvas, { width, height })
    const context = canvas.getContext('2d')!
    context.drawImage(picture, 0, 0)
    return [[4, 4], [width - 5, 4], [4, height - 5], [width - 5, height - 5]].map(([x, y]) =>
      [...context.getImageData(x!, y!, 1, 1).data].map((value) => (value > 127 ? 1 : 0)).join(''),
    )
  })

/** The picture itself, without what is written about it. */
const pictureOf = (jpg: Buffer) => jpg.subarray(jpg.indexOf(Buffer.from([0xff, 0xda])))

test('turns a JPG without losing its date or quality', async ({ page }) => {
  const photo = await makePhoto(page, 64, 32, 'image/jpeg')
  for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8]) {
    await page.goto('./')
    const original = withDetails(photo, orientation)
    await openFiles(page, testFile('photo.jpg', original))
    await page.getByRole('button', { name: 'Rotate right' }).click()
    const wanted = await corners(page, '.stage canvas')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', orientation < 5 ? 32 : 64)
    expect(await corners(page, '.stage img')).toEqual(wanted)

    const download = page.waitForEvent('download')
    await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
    const saved = await readFile(await (await download).path())
    expect(saved.length).toBe(original.length)
    expect(pictureOf(saved)).toEqual(pictureOf(original))
  }
})

test('keeps the date of a cropped JPG, and shows it upright', async ({ page }) => {
  const photo = withDetails(await makePhoto(page, 64, 32, 'image/jpeg'), 6)
  await openFiles(page, testFile('photo.jpg', photo))
  await page.getByRole('button', { name: 'Crop' }).click()
  await page.getByLabel('Height').fill('48')
  await page.getByRole('button', { name: 'Apply' }).click()
  const wanted = await corners(page, '.stage canvas')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalHeight', 48)
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 32)
  expect(await corners(page, '.stage img')).toEqual(wanted)

  const download = page.waitForEvent('download')
  await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
  expect(await readFile(await (await download).path(), 'latin1')).toContain('2024:05:06 07:08:09')
})

test('keeps the date of a JPG that another program replaced meanwhile', async ({ page }, info) => {
  const path = info.outputPath('photo.jpg')
  await writeFile(path, withDetails(await makePhoto(page, 64, 32, 'image/jpeg'), 1))
  await page.goto('./')
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Open files' }).first().click()
  await (await chooser).setFiles(path)
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 64)
  await writeFile(path, 'other contents')

  await page.getByRole('button', { name: 'Rotate right' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 32)
  const download = page.waitForEvent('download')
  await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
  expect(await readFile(await (await download).path(), 'latin1')).toContain('2024:05:06 07:08:09')
})

test('puts focus back on Save when saving fails', async ({ page }) => {
  await openFiles(page, testFile('photo.png', await makePhoto(page, 60, 40)))
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 60)
  await page.getByRole('button', { name: 'Rotate right' }).click()
  await page.evaluate(() => (HTMLCanvasElement.prototype.toBlob = (done) => setTimeout(done, 100, null)))
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await save.press('Enter')
  await expect(page.getByRole('alert').filter({ hasText: 'too large to change' })).toBeVisible()
  await expect(save).toBeFocused()
})

test('says that a changed photo is not saved yet', async ({ page }) => {
  await openFiles(page, testFile('photo.png', await makePhoto(page, 40, 20)))
  const status = page.getByRole('status').filter({ hasText: 'Not saved yet' })
  const rotate = page.getByRole('button', { name: 'Rotate right' })
  await expect(rotate).toBeEnabled()
  const before = await rotate.boundingBox()
  await expect(status).toHaveCount(0)
  await rotate.click()
  await expect(status).toBeVisible()
  expect(await rotate.boundingBox()).toEqual(before)
  await page.getByRole('button', { name: 'Undo all changes' }).click()
  await expect(status).toHaveCount(0)

  await rotate.click()
  await page.getByRole('button', { name: 'Resize' }).click()
  await expect(page.locator('section .button.primary')).toHaveText(['Save'])
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved photo.png in the working copy.')).toBeVisible()
  await expect(status).toHaveCount(0)
})
