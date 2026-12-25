import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

test.skip(({ browserName }) => browserName !== 'chromium', 'Only Chrome and Edge can add a folder')

const COUNT = 700
const rows = (page: Page) => page.locator('[data-row]')
const state = (page: Page) => page.evaluate(() => (window as unknown as { reads: { count: number; open(): void } }).reads.count)
const release = (page: Page) => page.evaluate(() => (window as unknown as { reads: { open(): void } }).reads.open())
const loadingText = (page: Page) => page.getByText('Sizes and dates are still loading.')

/** A folder where sizes and dates wait until the test lets them through. */
test.beforeEach(async ({ page }) => {
  await page.goto('./')
  await page.evaluate(async (count) => {
    const root = await navigator.storage.getDirectory()
    const make = async (index: number) => {
      const writable = await (await root.getFileHandle(`file ${index}.txt`, { create: true })).createWritable()
      await writable.write('x'.repeat((index % 9) + 1))
      await writable.close()
    }
    for (let from = 0; from < count; from += 50) await Promise.all(Array.from({ length: 50 }, (_, index) => make(from + index)))
    let open = () => {}
    let gate = new Promise<void>((resolve) => (open = resolve))
    const reads = { count: 0, open: () => open(), close: () => void (gate = new Promise((resolve) => (open = resolve))) }
    const original = FileSystemFileHandle.prototype.getFile
    FileSystemFileHandle.prototype.getFile = async function (this: FileSystemFileHandle) {
      reads.count++
      await gate
      return original.call(this)
    }
    Object.assign(window, { reads, showDirectoryPicker: async () => root })
  }, COUNT)
  await page.getByRole('button', { name: 'Add folder' }).first().click()
})

test('shows names before sizes and dates, and sorts when everything is known', async ({ page }) => {
  await expect(rows(page).first()).toContainText('file 0.txt')
  await expect(rows(page).first()).toContainText('…')
  await expect(loadingText(page)).toBeVisible()
  await release(page)
  await expect(loadingText(page)).toHaveCount(0)
  await expect(rows(page).first()).toContainText(/\d B/)
  await page.getByRole('columnheader', { name: 'Size' }).getByRole('button').click()
  await expect(rows(page).first()).toContainText('9 B')
})

test('keeps the list while it checks for changes after coming back', async ({ page }) => {
  await release(page)
  await expect(rows(page).first()).toContainText(/\d B/)
  await expect(loadingText(page)).toHaveCount(0)
  const first = await rows(page).first().textContent()
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const writable = await (await root.getFileHandle('file 5.txt')).createWritable()
    await writable.write('changed by another program')
    await writable.close()
    ;(window as unknown as { reads: { close(): void } }).reads.close()
  })
  const before = await state(page)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => state(page)).toBeGreaterThan(before)
  // The details are still being read, and nobody has to wait for that.
  await expect(rows(page).first()).toHaveText(first!)
  await expect(loadingText(page)).toHaveCount(0)
  await expect(page.locator('.list')).toHaveAttribute('aria-busy', 'false')
  await release(page)
  await page.getByRole('searchbox').fill('file 5.txt')
  await expect(rows(page).first()).toContainText('26 B')
})
