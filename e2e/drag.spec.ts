import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

const row = (page: Page, name: string) => page.locator('[data-row]').filter({ hasText: name })
const pathPart = (page: Page, name: string) => page.getByRole('navigation', { name: 'Path' }).getByRole('button', { name })
const location = (page: Page, name: string) => page.locator('aside li').filter({ hasText: name })
const status = (page: Page) => page.locator('.status')

async function newFolder(page: Page, name: string) {
  await page.getByRole('button', { name: 'New folder' }).click()
  await page.getByRole('dialog').getByRole('textbox').fill(name)
  await page.keyboard.press('Enter')
  await expect(row(page, name)).toBeVisible()
  // Some tests check that no message comes after this one.
  await page.getByRole('button', { name: 'Dismiss' }).click()
}

type Place = ReturnType<Page['locator']>

/** Drags by hand, because what happens before the drop counts too. */
async function dragOver(page: Page, from: Place, to: Place) {
  await from.hover()
  await page.mouse.down()
  await to.hover({ position: { x: 12, y: 12 } })
  // Chromium in a test tells the place only about a move within one element.
  const { x, y } = (await to.boundingBox())!
  await page.mouse.move(x + 13, y + 12)
  await page.mouse.move(x + 14, y + 12)
}

async function dragTo(page: Page, from: Place, to: Place) {
  await dragOver(page, from, to)
  await expect(page.locator('.drop-target')).toHaveCount(1)
  await page.mouse.up()
  await expect(page.locator('.drop-target')).toHaveCount(0)
}

test.describe('in a working copy', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('./')
    await openFiles(page, testFile('a.txt', 'a'), testFile('b.txt', 'b'), testFile('c.txt', 'c'))
    await newFolder(page, 'Work')
  })

  for (const view of ['List', 'Thumbnails']) {
    test(`moves files to a folder and to a part of the path (${view})`, async ({ page }) => {
      await page.getByRole('group', { name: 'View' }).getByRole('button', { name: view }).click()
      await dragTo(page, row(page, 'c.txt').locator('[data-entry]'), row(page, 'Work'))
      await expect(status(page)).toContainText('c.txt')
      await expect(row(page, 'c.txt')).toHaveCount(0)

      await row(page, 'a.txt').getByRole('checkbox').check()
      await row(page, 'b.txt').getByRole('checkbox').check()
      await dragTo(page, row(page, 'b.txt').locator('[data-entry]'), row(page, 'Work'))
      await expect(status(page)).toContainText('2 items')
      await expect(page.locator('[data-row]')).toHaveCount(1)

      await row(page, 'Work').locator('[data-entry]').click()
      await expect(page.locator('[data-row]')).toHaveCount(3)
      await dragTo(page, row(page, 'a.txt').locator('[data-entry]'), pathPart(page, 'Opened files'))
      await expect(page.locator('[data-row]')).toHaveCount(2)
      await pathPart(page, 'Opened files').click()
      await expect(row(page, 'a.txt')).toBeVisible()
    })
  }

  test('opens a folder after a while, and Ctrl copies', async ({ page }) => {
    await dragOver(page, row(page, 'a.txt').locator('[data-entry]'), row(page, 'Work'))
    await expect(pathPart(page, 'Work')).toBeVisible()
    await page.keyboard.down('Control')
    const { x, y } = (await pathPart(page, 'Work').boundingBox())!
    for (const step of [12, 13, 14]) await page.mouse.move(x + step, y + 12)
    await expect(page.locator('.drop-target')).toHaveCount(1)
    await page.mouse.up()
    await page.keyboard.up('Control')
    await expect(row(page, 'a.txt')).toBeVisible()
    await pathPart(page, 'Opened files').click()
    await expect(row(page, 'a.txt')).toBeVisible()
  })

  test('refuses a folder on itself and files on their own folder, and does not show the overlay for new files', async ({ page }) => {
    for (const place of [row(page, 'Work'), pathPart(page, 'Opened files'), row(page, 'b.txt')]) {
      const started = page.evaluate(() => new Promise((resolve) => window.addEventListener('dragover', () => resolve(true), { once: true })))
      await dragOver(page, row(page, 'Work').locator('[data-entry]'), place)
      expect(await started).toBe(true)
      await expect(page.locator('.drop-target')).toHaveCount(0)
      await expect(page.locator('.drop')).toHaveCount(0)
      await page.mouse.up()
    }
    await expect(page.locator('[data-row]')).toHaveCount(4)
    await expect(status(page)).toHaveText('')
  })

  test('Escape changes nothing', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Firefox gets this key from the system')
    await dragOver(page, row(page, 'a.txt').locator('[data-entry]'), row(page, 'Work'))
    await expect(page.locator('.drop-target')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.locator('.drop-target')).toHaveCount(0)
    await page.mouse.up()
    await expect(page.locator('[data-row]')).toHaveCount(4)
    await expect(status(page)).toHaveText('')
  })
})

test('copies to another location, and moves within one', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only Chrome and Edge can add a folder')
  await page.addInitScript(() => {
    const disk = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('disk', { create: true })
    Object.assign(window, { showDirectoryPicker: disk })
  })
  await page.goto('./')
  await page.getByRole('button', { name: 'Add folder' }).first().click()
  await newFolder(page, 'Sub')
  await openFiles(page, testFile('a.txt', 'a'), testFile('b.txt', 'b'))
  await expect(row(page, 'a.txt')).toBeVisible()

  await dragTo(page, row(page, 'a.txt').locator('[data-entry]'), location(page, 'disk'))
  await expect(status(page)).toContainText('a.txt')
  await expect(page.locator('[data-row]')).toHaveCount(2)

  await location(page, 'disk').locator('.location').click()
  await expect(row(page, 'a.txt')).toBeVisible()
  await dragTo(page, row(page, 'a.txt').locator('[data-entry]'), row(page, 'Sub'))
  await expect(row(page, 'a.txt')).toHaveCount(0)
  await row(page, 'Sub').locator('[data-entry]').click()
  await dragTo(page, row(page, 'a.txt').locator('[data-entry]'), location(page, 'disk'))
  await expect(page.locator('[data-row]')).toHaveCount(0)
})
