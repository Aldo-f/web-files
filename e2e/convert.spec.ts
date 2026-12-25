import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'
import { cameraDetails, jpgWithDetails } from './pictureFiles'

/** Noise, because it stays large in every format. The left half can be transparent. */
async function makePicture(page: Page, type: string, width: number, height: number, isTransparent = false) {
  const bytes = await page.evaluate(async ({ type, width, height, isTransparent }) => {
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')!
    const image = context.createImageData(width, height)
    image.data.forEach((_, index) => {
      const isAlpha = index % 4 === 3
      const isLeft = ((index >> 2) % width) * 2 < width
      image.data[index] = isAlpha ? (isTransparent && isLeft ? 0 : 255) : Math.random() * 255
    })
    context.putImageData(image, 0, 0)
    return [...new Uint8Array(await (await canvas.convertToBlob({ type })).arrayBuffer())]
  }, { type, width, height, isTransparent })
  return Uint8Array.from(bytes)
}

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Convert or shrink' })
const row = (page: Page, name: string) => page.locator('[data-entry]', { hasText: name })

async function start(page: Page, name: string) {
  await row(page, name).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Convert or shrink' }).click()
}

async function downloaded(page: Page) {
  const download = page.waitForEvent('download')
  await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
  return readFile(await (await download).path())
}

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

test('turns a PNG into a smaller JPG, and shows the size before and after', async ({ page }) => {
  await openFiles(page, testFile('drawing.png', await makePicture(page, 'image/png', 300, 200, true)), testFile('other.txt', 'a'))
  await start(page, 'drawing.png')
  await dialog(page).getByLabel('Longest side in pixels').fill('150')
  await expect(dialog(page).getByText(/^Before .* KB, after .* KB\. 150 by 100 pixels\.$/)).toBeVisible()
  await dialog(page).getByRole('button', { name: 'Make a copy' }).click()
  await expect(page.getByText(/^Saved drawing\.jpg\. Before .* KB, after .* KB\.$/)).toBeVisible()
  await expect(row(page, 'drawing.png')).toBeVisible()

  await row(page, 'drawing.jpg').click()
  const image = page.locator('.stage img')
  await expect(image).toHaveJSProperty('naturalWidth', 150)
  const corner = await image.evaluate((picture: HTMLImageElement) => {
    const context = new OffscreenCanvas(1, 1).getContext('2d')!
    context.drawImage(picture, 0, 0)
    return [...context.getImageData(0, 0, 1, 1).data]
  })
  for (const value of corner) expect(value).toBeGreaterThan(245)
})

test('keeps 20 photos under a largest size, without their details', async ({ page }) => {
  test.slow()
  const photo = jpgWithDetails(await makePicture(page, 'image/jpeg', 500, 400), cameraDetails(6))
  const names = Array.from({ length: 20 }, (_, index) => `photo ${index + 1}.jpg`)
  await openFiles(page, ...names.map((name) => testFile(name, photo)))
  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await start(page, 'photo 20.jpg')
  await dialog(page).getByRole('radio', { name: 'At most' }).check()
  await dialog(page).getByLabel('At most, in MB').fill('0.05')
  await expect(dialog(page).getByText(/^Before .* KB, after .* KB\./)).toBeVisible()
  await dialog(page).getByRole('button', { name: 'Make 20 copies' }).click()
  await expect(page.getByText(/^Saved 20 pictures\. Before/)).toBeVisible({ timeout: 60_000 })
  await expect(page.locator('[data-row]')).toHaveCount(40)

  await row(page, 'photo 20 (smaller).jpg').click()
  const image = page.locator('.stage img')
  await expect(image).toBeVisible()
  // It stands upright without the orientation in the details.
  expect(await image.evaluate((picture: HTMLImageElement) => picture.naturalHeight > picture.naturalWidth)).toBe(true)
  const saved = await downloaded(page)
  expect(saved.length).toBeLessThanOrEqual(50_000)
  for (const word of ['Exif', 'Phone X', 'AUTHOR']) expect(saved.toString('latin1')).not.toContain(word)
})

test('stops halfway, and says when a picture can not be converted', async ({ page }) => {
  const photo = await makePicture(page, 'image/png', 700, 500)
  // Stop only shows after a moment, so a fast computer needs enough left to do.
  const names = Array.from({ length: 39 }, (_, index) => `${index + 10}.png`)
  await openFiles(page, ...names.map((name) => testFile(name, photo)), testFile('e.gif', 'GIF89a, but broken'))
  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await start(page, 'e.gif')
  await dialog(page).getByRole('radio', { name: 'At most' }).check()
  // So small that each picture takes several tries.
  await dialog(page).getByLabel('At most, in MB').fill('0.02')
  await dialog(page).getByRole('button', { name: 'Make 40 copies' }).click()
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0)
  expect(await page.locator('[data-row]').count()).toBeLessThan(80)

  await page.getByRole('button', { name: 'Clear selection' }).click()
  await start(page, 'e.gif')
  await expect(dialog(page).getByText('The browser can’t read this picture.')).toBeVisible()
  await expect(dialog(page).getByRole('button', { name: 'Make a copy' })).toBeDisabled()
})
