import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

/** Holds the work with every file until `next` is called, as on a slow disk. */
async function holdFiles(page: Page) {
  await page.addInitScript(() => {
    const slice = Blob.prototype.slice
    const waiting: (() => void)[] = []
    let isHeld = false
    Object.assign(window, { hold: () => (isHeld = true), isWaiting: () => waiting.length > 0, next: () => waiting.shift()!() })
    const arrayBuffer = Blob.prototype.arrayBuffer
    Blob.prototype.slice = function (...args) {
      const part = slice.apply(this, args)
      // The app reads the first byte of each file before it is used.
      if (isHeld && this instanceof File && args[0] === 0 && args[1] === 1)
        part.arrayBuffer = () => new Promise((resolve) => waiting.push(() => resolve(arrayBuffer.call(part))))
      return part
    }
  })
}

type Hold = Record<'hold' | 'next', () => void> & { isWaiting(): boolean }

const hold = (page: Page) => page.evaluate(() => (window as unknown as Hold).hold())

/** Lets the work go on with one file. */
async function next(page: Page) {
  await page.waitForFunction(() => (window as unknown as Hold).isWaiting())
  await page.evaluate(() => (window as unknown as Hold).next())
}

test('shows a total and a bar that never goes back', async ({ page }) => {
  await holdFiles(page)
  await page.goto('./')
  await openFiles(page, ...['a.txt', 'b.txt', 'c.txt', 'd.txt'].map((name) => testFile(name, 'x'.repeat(100))))
  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await hold(page)
  await page.getByRole('group', { name: 'Actions for the selection' }).getByRole('button', { name: /Download/ }).first().click()

  const bar = page.getByRole('progressbar', { name: 'Preparing download' })
  await expect(bar).toBeVisible()
  const values: number[] = []
  for (const done of [1, 2, 3]) {
    await next(page)
    await expect(page.getByText(`${done} of 4, `)).toBeVisible()
    values.push(Number(await bar.getAttribute('value')))
  }
  expect(values).toEqual([...values].sort((a, b) => a - b))
  expect(new Set(values).size).toBe(3)
  expect(values.at(-1)).toBeLessThan(1)
  await expect(page.getByText('Keep the drive connected')).toHaveCount(0)
  // The rest of the page can't be used during a job.
  const { violations } = await new AxeBuilder({ page }).include('.toast').analyze()
  expect(violations.map(({ id }) => id)).toEqual([])
  await next(page)
  await expect(bar).toHaveCount(0)
})

test('shows no message for something that is done quickly', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('a.txt', 'x'), testFile('b.txt', 'x'))
  await page.evaluate(() => {
    const seen = new MutationObserver(() => {
      if (document.querySelector('progress')) document.title = 'seen'
    })
    seen.observe(document.body, { childList: true, subtree: true })
  })
  await page.getByRole('checkbox', { name: 'Select a.txt' }).check()
  await page.keyboard.press('Delete')
  await expect(page.locator('.toast')).toContainText('Deleted a.txt')
  expect(await page.title()).not.toBe('seen')
})

test.describe('on a disk', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Only Chrome and Edge can add a folder')

  test('shows movement in one large file, and asks to keep the drive connected', async ({ page }) => {
    await page.addInitScript(() => {
      Object.assign(window, { showDirectoryPicker: () => navigator.storage.getDirectory() })
      Reflect.deleteProperty(FileSystemFileHandle.prototype, 'move')
      // A slow drive.
      const getWriter = WritableStream.prototype.getWriter
      WritableStream.prototype.getWriter = function () {
        const writer = getWriter.call(this)
        const send = writer.write.bind(writer)
        if (this instanceof FileSystemWritableFileStream)
          writer.write = async (part) => {
            await new Promise((resolve) => setTimeout(resolve, 60))
            return send(part)
          }
        return writer
      }
    })
    await page.goto('./')
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      await root.getDirectoryHandle('To', { create: true })
      const writable = await (await root.getFileHandle('film.mp4', { create: true })).createWritable()
      await writable.write(new Uint8Array(64 * 1024 * 1024))
      await writable.close()
    })
    await page.getByRole('button', { name: 'Add folder' }).first().click()
    await page.getByRole('checkbox', { name: 'Select film.mp4' }).check()
    await page.getByRole('button', { name: 'Copy to' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'To', exact: true }).click()
    await dialog.getByRole('button', { name: 'Copy to To' }).click()

    const bar = page.getByRole('progressbar', { name: 'Copying' })
    await expect(bar).toBeVisible()
    await expect(page.getByText('Keep the drive connected until this is done.')).toBeVisible()
    const value = async () => Number(await bar.getAttribute('value').catch(() => 1))
    const first = await value()
    expect(first).toBeLessThan(1)
    await expect.poll(value).toBeGreaterThan(first)
    await expect(page.locator('.toast')).toContainText('Copied film.mp4', { timeout: 30_000 })
  })
})
