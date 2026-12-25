import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'
import { cameraDetails, jpgWithDetails, pngPart, pngWithParts } from './pictureFiles'

const HIDDEN = ['Phone X', '2024:05:06', 'AUTHOR', 'CITY', 'COMMENT', 'SECOND PHOTO']

/** A colourful picture, so that compressing it again would change it. */
async function makePicture(page: Page, type: string) {
  const bytes = await page.evaluate(async (type) => {
    const canvas = new OffscreenCanvas(60, 40)
    const context = canvas.getContext('2d')!
    for (let x = 0; x < 60; x += 3) {
      context.fillStyle = `hsl(${x * 6} 90% ${30 + x / 2}%)`
      context.fillRect(x, (x * 7) % 30, 9, 25)
    }
    return [...new Uint8Array(await (await canvas.convertToBlob({ type })).arrayBuffer())]
  }, type)
  return Uint8Array.from(bytes)
}

const pixels = (page: Page) =>
  page.locator('.stage img').evaluate(async (image: HTMLImageElement) => {
    await image.decode()
    const context = new OffscreenCanvas(image.naturalWidth, image.naturalHeight).getContext('2d')!
    context.drawImage(image, 0, 0)
    return [image.naturalWidth, ...context.getImageData(0, 0, image.naturalWidth, image.naturalHeight).data].join()
  })

async function downloaded(page: Page) {
  const download = page.waitForEvent('download')
  await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
  return readFile(await (await download).path(), 'latin1')
}

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

test('shows the location of a photo, and removes it without changing a pixel', async ({ page }) => {
  for (const [name, orientation] of [['photo.jpg', 6], ['photo.png', 1]] as const) {
    await page.goto('./')
    const details = cameraDetails(orientation)
    const photo = name.endsWith('jpg')
      ? jpgWithDetails(await makePicture(page, 'image/jpeg'), details)
      : pngWithParts(await makePicture(page, 'image/png'), pngPart('eXIf', details), pngPart('tEXt', Buffer.from('Author\0AUTHOR')))
    await openFiles(page, testFile(name, photo))
    await expect(page.getByText('Contains a location: 50.84673, 4.35250.')).toBeVisible()
    await expect(page.getByText('Camera: Phone X.')).toBeVisible()
    const before = await pixels(page)
    const save = page.getByRole('button', { name: 'Save', exact: true })
    await expect(save).toBeDisabled()

    const remove = page.getByRole('button', { name: 'Remove hidden details' })
    await remove.click()
    await expect(save).toBeFocused()
    await page.getByRole('button', { name: 'Undo all changes' }).click()
    await expect(page.getByText('Contains a location')).toBeVisible()
    await expect(save).toBeDisabled()

    await remove.click()
    await save.click()
    await expect(page.getByText(`Saved ${name} in the working copy.`)).toBeVisible()
    await expect(page.locator('.details')).toHaveCount(0)
    expect(await pixels(page) === before).toBe(true)
    const saved = await downloaded(page)
    for (const word of HIDDEN) expect(saved).not.toContain(word)
  }
})

test('removes the details together with another change', async ({ page }) => {
  await openFiles(page, testFile('photo.jpg', jpgWithDetails(await makePicture(page, 'image/jpeg'), cameraDetails(1))))
  await page.getByRole('button', { name: 'Remove hidden details' }).click()
  await page.getByRole('button', { name: 'Crop' }).click()
  await page.getByLabel('Width').fill('30')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 30)
  const saved = await downloaded(page)
  for (const word of HIDDEN) expect(saved).not.toContain(word)
})

test('makes clean copies of several photos at once', async ({ page }) => {
  const photo = jpgWithDetails(await makePicture(page, 'image/jpeg'), cameraDetails(1))
  await openFiles(page, testFile('one.jpg', photo), testFile('two.jpg', photo))
  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await page.locator('[data-entry]', { hasText: 'one.jpg' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Copies without hidden details' }).click()
  await expect(page.getByText('Saved 2 copies without hidden details.')).toBeVisible()
  await page.locator('[data-entry]', { hasText: 'two (without details).jpg' }).click()
  await expect(page.locator('.stage img')).toHaveJSProperty('naturalWidth', 60)
  const saved = await downloaded(page)
  for (const word of HIDDEN) expect(saved).not.toContain(word)
  await expect(page.locator('.details')).toHaveCount(0)
})
