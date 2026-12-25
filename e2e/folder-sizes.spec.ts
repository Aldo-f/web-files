import AxeBuilder from '@axe-core/playwright'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

async function makeZip(files: Record<string, string>, password?: string) {
  const writer = new ZipWriter(new BlobWriter(), { password })
  for (const [path, contents] of Object.entries(files)) await writer.add(path, new TextReader(contents))
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

const strip = (page: Page) => page.getByRole('region', { name: 'Folder sizes' })
const rowOf = (page: Page, name: string) => page.locator('[data-row]').filter({ hasText: name })
const names = (page: Page) => page.locator('[data-row]').evaluateAll((rows) => rows.map((row) => row.textContent!.match(/small|big|note/)![0]))

test.beforeEach(async ({ page }) => {
  await page.goto('./')
  const files = { 'small/a.txt': 'aa', 'big/deep/movie.txt': 'x'.repeat(3000), 'big/b.txt': 'bbbb', 'note.txt': 'n' }
  await openFiles(page, testFile('box.zip', await makeZip(files)))
  await expect(page.locator('[data-row]')).toHaveCount(3)
})

test('counts folder sizes only when asked, and sorts by them', async ({ page }) => {
  await expect(rowOf(page, 'big')).toContainText('Folder')
  await expect(strip(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Folder sizes' }).click()
  await expect(strip(page)).toContainText('4 files, 2.9 KB.')
  await expect(rowOf(page, 'big')).toContainText('2.9 KB')
  await expect(rowOf(page, 'small')).toContainText('2 B')
  await expect(strip(page).getByRole('button', { name: 'Count again' })).toBeFocused()
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(violations.map(({ id }) => id)).toEqual([])

  const size = page.getByRole('columnheader', { name: 'Size' }).getByRole('button')
  await size.click()
  await expect.poll(() => names(page)).toEqual(['big', 'small', 'note'])
  await size.click()
  await expect.poll(() => names(page)).toEqual(['small', 'big', 'note'])

  // Known for the folders below too.
  await rowOf(page, 'big').getByRole('button', { name: /big/ }).first().click()
  await expect(rowOf(page, 'deep')).toContainText('2.9 KB')
  await strip(page).getByRole('button', { name: 'Close folder sizes' }).click()
  await expect(rowOf(page, 'deep')).toContainText('Folder')
})

test('deletes one of the largest files with undo, and opens one in its folder', async ({ page }) => {
  await page.getByRole('button', { name: 'Folder sizes' }).click()
  await strip(page).getByRole('button', { name: 'Largest files' }).click()
  const items = page.getByRole('region', { name: 'Largest files' }).getByRole('listitem')
  await expect(items).toHaveCount(4)
  await expect(items.first()).toContainText('movie.txt')
  await expect(items.first()).toContainText('deep')
  await page.getByRole('button', { name: 'Delete movie.txt' }).click()
  await expect(items).toHaveCount(3)
  await expect(items.first()).toContainText('b.txt')
  await expect(strip(page)).toContainText('Something may have changed since.')
  await page.locator('.status').getByRole('button', { name: 'Undo' }).click()
  await expect(page.locator('.status')).toContainText('Restored')
  await strip(page).getByRole('button', { name: 'Count again' }).click()
  await expect(items).toHaveCount(4)
  await items.first().getByRole('button', { name: /movie/ }).first().click()
  await expect(page.getByLabel('Contents of movie.txt')).toBeVisible()
  await expect(page.locator('[data-row]')).toHaveCount(1)
})

test('keeps what is known after Stop, marked as incomplete', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only Chrome and Edge can add a folder')
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    for (const name of ['aa', 'bb']) {
      const folder = await root.getDirectoryHandle(name, { create: true })
      const writable = await (await folder.getFileHandle('file.txt', { create: true })).createWritable()
      await writable.write('12345')
      await writable.close()
      await folder.getDirectoryHandle('slow', { create: true })
    }
    Object.assign(window, { showDirectoryPicker: () => navigator.storage.getDirectory() })
    // A drive that stops answering in one folder.
    const original = FileSystemDirectoryHandle.prototype.values
    FileSystemDirectoryHandle.prototype.values = function (this: FileSystemDirectoryHandle) {
      const values = original.call(this)
      if (this.name !== 'slow') return values
      return (async function* () {
        await new Promise((resolve) => setTimeout(resolve, 60_000))
        yield* values
      })() as typeof values
    }
  })
  await page.getByRole('button', { name: 'Add folder' }).first().click()
  await expect(page.locator('[data-row]').filter({ hasText: 'aa' })).toBeVisible()
  await page.getByRole('button', { name: 'Folder sizes' }).click()
  await expect(strip(page)).toContainText('1 file, 5 B.')
  await strip(page).getByRole('button', { name: 'Stop' }).click()
  await expect(strip(page)).toContainText('Stopped, so some folders are incomplete')
  // A disk has its own order, so either folder can be the first.
  const rows = page.locator('[data-row]').filter({ hasText: /aa|bb/ })
  await expect(rows.filter({ hasText: '≥ 5 B' })).toHaveCount(1)
  await expect(rows.filter({ has: page.locator('td.size', { hasText: 'Folder' }) })).toHaveCount(1)
})
