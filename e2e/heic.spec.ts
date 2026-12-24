import type { Locator, Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'
import { HEIC, HEIC_TURNED, HEIC_WIDE } from './heicFiles'

/** The size of a picture on screen, with the color near its first and its last corner. */
const look = (picture: Locator) =>
  picture.evaluate((element: HTMLImageElement | HTMLCanvasElement) => {
    const [width, height] = element instanceof HTMLImageElement ? [element.naturalWidth, element.naturalHeight] : [element.width, element.height]
    const canvas = Object.assign(document.createElement('canvas'), { width, height })
    const context = canvas.getContext('2d')!
    context.drawImage(element, 0, 0)
    const name = (x: number, y: number) => {
      const [red, , blue] = context.getImageData(x, y, 1, 1).data
      return red! > 200 && blue! < 60 ? 'red' : blue! > 200 && red! < 60 ? 'blue' : `${red} ${blue}`
    }
    return [width, height, name(3, 3), name(width - 4, height - 4)]
  })

const programs = (page: Page) => {
  const loaded: string[] = []
  page.on('request', ({ url }) => {
    if (url().includes('heic')) loaded.push(url())
  })
  return loaded
}

test('shows a photo of an iPhone upright, and saves it as a JPG', async ({ page }) => {
  const loaded = programs(page)
  await page.goto('./')
  await openFiles(page, testFile('photo.heic', HEIC_TURNED), testFile('wide.HEIC', HEIC_WIDE), testFile('broken.heic', HEIC.subarray(0, 300)))
  await page.getByRole('button', { name: 'Thumbnails' }).click()
  await expect(page.getByRole('button', { name: 'photo.heic', exact: true })).toBeVisible()
  expect(loaded).toEqual([])

  await page.getByRole('button', { name: 'photo.heic', exact: true }).click()
  await expect.poll(() => look(page.getByRole('img', { name: 'photo.heic' }))).toEqual([32, 64, 'red', 'blue'])
  await expect.poll(() => look(page.locator('.thumbnail canvas').first())).toEqual([32, 64, 'red', 'blue'])

  await page.getByRole('button', { name: 'Save as JPG' }).click()
  await page.getByRole('button', { name: 'photo.jpg', exact: true }).click()
  await expect.poll(() => look(page.getByRole('img', { name: 'photo.jpg' }))).toEqual([32, 64, 'red', 'blue'])
  await expect(page.getByRole('button', { name: 'photo.heic', exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'wide.HEIC', exact: true }).click()
  await expect.poll(() => look(page.getByRole('img', { name: 'wide.HEIC' }))).toEqual([64, 32, 'red', 'blue'])
  await page.getByRole('button', { name: 'broken.heic', exact: true }).click()
  await expect(page.getByText('The browser can’t show this file.')).toBeVisible()
  // Everything uses the same program.
  expect(loaded).toHaveLength(1)
})

test('puts a photo of an iPhone in a PDF', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('photo.heic', HEIC))
  await page.getByRole('checkbox', { name: 'photo.heic' }).check()
  await page.getByRole('button', { name: 'Create PDF' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Create PDF' }).click()
  await expect(page.getByRole('button', { name: /\.pdf$/ }).first()).toBeVisible()
})

test('works without a connection after the first photo', async ({ page, context }) => {
  await page.goto('./')
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) {
      await new Promise((done) => navigator.serviceWorker.addEventListener('controllerchange', done))
    }
  })
  await openFiles(page, testFile('photo.heic', HEIC))
  const picture = page.getByRole('img', { name: 'photo.heic' })
  await page.getByRole('button', { name: 'photo.heic', exact: true }).click()
  await expect.poll(() => look(picture)).toEqual([64, 32, 'red', 'blue'])
  await context.setOffline(true)
  await page.reload()
  await openFiles(page, testFile('photo.heic', HEIC))
  await page.getByRole('button', { name: 'photo.heic', exact: true }).click()
  await expect.poll(() => look(picture)).toEqual([64, 32, 'red', 'blue'])
})
