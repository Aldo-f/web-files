import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

test.skip(({ browserName }) => browserName !== 'chromium', 'Only Chrome and Edge can add a folder')

const TRASH = 'Deleted files (Web Files)'
const OLD_TRASH = 'Web Files - Deleted'

/** The browser's private folder stands in for a picked one, because tests can't use the picker. */
async function openDisk(page: Page) {
  await page.addInitScript(() => {
    const allowed = async () => 'granted' as const
    Object.assign(FileSystemDirectoryHandle.prototype, { queryPermission: allowed, requestPermission: allowed })
    Object.assign(window, { showDirectoryPicker: () => navigator.storage.getDirectory() })
  })
  await page.goto('./')
}

async function writeFiles(page: Page, files: Record<string, string>) {
  await page.evaluate(async (contents) => {
    for (const [path, content] of Object.entries(contents)) {
      const parts = path.split('/')
      const name = parts.pop()!
      let folder = await navigator.storage.getDirectory()
      for (const part of parts) folder = await folder.getDirectoryHandle(part, { create: true })
      const writable = await (await folder.getFileHandle(name, { create: true })).createWritable()
      await writable.write(content)
      await writable.close()
    }
  }, files)
}

/** Every file on the disk by path. Empty folders end with a slash. */
const contentsOf = (page: Page) =>
  page.evaluate(async () => {
    const found: Record<string, string> = {}
    const visit = async (folder: FileSystemDirectoryHandle, path: string) => {
      for await (const child of folder.values()) {
        const place = `${path}${child.name}`
        if (child.kind === 'file') found[place] = await (await (child as FileSystemFileHandle).getFile()).text()
        else {
          const before = Object.keys(found).length
          await visit(child as FileSystemDirectoryHandle, `${place}/`)
          if (Object.keys(found).length === before) found[`${place}/`] = ''
        }
      }
    }
    await visit(await navigator.storage.getDirectory(), '')
    return found
  })

const addFolder = (page: Page) => page.getByRole('button', { name: 'Add folder' }).first().click()
const openItem = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()
const selectAll = (page: Page) => page.getByRole('checkbox', { name: 'Select all' }).check()

test('a deleted file goes back to its folder after a reload', async ({ page }) => {
  await openDisk(page)
  await writeFiles(page, { 'USB/Work/a.txt': 'a', 'USB/other.txt': 'other' })
  await addFolder(page)
  await openItem(page, 'USB')
  await openItem(page, 'Work')
  await selectAll(page)
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByText('Moved a.txt')).toBeVisible()

  await page.reload()
  await addFolder(page)
  await openItem(page, TRASH)
  await expect(page.getByText('Deleted files. Restore them')).toBeVisible()
  await selectAll(page)
  const button = page.getByRole('button', { name: 'Restore', exact: true })
  await expect(button).toHaveClass(/primary/)
  await button.click()
  await expect(page.getByText('Restored a.txt.', { exact: true })).toBeVisible()
  expect(await contentsOf(page)).toEqual({ 'USB/Work/a.txt': 'a', 'USB/other.txt': 'other' })
})

test('an older deletion is restored to a folder that the user picks', async ({ page }) => {
  await openDisk(page)
  await writeFiles(page, { [`${OLD_TRASH}/2025-01-02 03.04.05/a.txt`]: 'old', 'Work/a.txt': 'new' })
  await addFolder(page)
  await openItem(page, OLD_TRASH)
  await openItem(page, '2025-01-02 03.04.05')
  await selectAll(page)
  await page.getByRole('button', { name: 'Restore', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Restore to' })
  await dialog.getByRole('list').getByRole('button').first().click()
  await dialog.getByRole('button', { name: 'Work', exact: true }).click()
  await dialog.getByRole('button', { name: 'Restore to Work' }).click()
  await expect(page.getByText('a (2).txt').first()).toBeVisible()
  expect(await contentsOf(page)).toEqual({ 'Work/a.txt': 'new', 'Work/a (2).txt': 'old' })
})

test('Empty in the banner deletes everything after a question', async ({ page }) => {
  await openDisk(page)
  await writeFiles(page, { [`${TRASH}/2025-01-02 03.04.05/a.txt`]: 'old', 'b.txt': 'b' })
  await addFolder(page)
  await openItem(page, TRASH)
  await page.getByRole('button', { name: 'Empty', exact: true }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('Permanently delete all deleted files?')
  await dialog.getByRole('button', { name: 'Delete permanently' }).click()
  await expect(page.getByText('All deleted files are permanently deleted.')).toBeVisible()
  expect(await contentsOf(page)).toEqual({ 'b.txt': 'b' })
})

for (const width of [320, 390, 1280]) {
  test(`Restore is the first action at ${width} pixels in every language`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 })
    await openDisk(page)
    await writeFiles(page, { [`${TRASH}/2025-01-02 03.04.05/a.txt`]: 'old' })
    await addFolder(page)
    await openItem(page, TRASH)
    await selectAll(page)
    for (const [language, label] of [['en', 'Restore'], ['nl', 'Terugzetten'], ['fr', 'Restaurer'], ['de', 'Wiederherstellen']] as const) {
      await page.getByRole('combobox').selectOption(language)
      const first = page.locator('[data-action]').first()
      await expect(first).toHaveText(label)
      await expect(first).toBeVisible()
      await first.scrollIntoViewIfNeeded()
      const { x, width: buttonWidth } = (await first.boundingBox())!
      expect(x + buttonWidth, language).toBeLessThanOrEqual(width)
    }
  })
}

for (const width of [320, 390, 1280]) {
  test(`the message about a deletion fits at ${width} pixels in every language`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 })
    await openDisk(page)
    const names = ['en', 'nl', 'fr', 'de'].map((language) => `${language} ${'a-long-name-'.repeat(8)}.txt`)
    await writeFiles(page, Object.fromEntries(names.map((name) => [name, 'text'])))
    await addFolder(page)
    for (const name of names) {
      const language = name.slice(0, 2)
      await page.getByRole('combobox').selectOption(language)
      await page.getByRole('checkbox', { name }).check()
      await page.keyboard.press('Delete')
      const message = page.locator('.toast.done')
      await expect(message).toContainText(TRASH)
      await message.scrollIntoViewIfNeeded()
      for (const part of [message, ...(await message.getByRole('button').all())]) {
        const { x, y, width: partWidth, height } = (await part.boundingBox())!
        expect(x, language).toBeGreaterThanOrEqual(0)
        expect(x + partWidth, language).toBeLessThanOrEqual(width)
        expect(y, language).toBeGreaterThanOrEqual(0)
        expect(y + height, language).toBeLessThanOrEqual(640)
      }
      expect(await message.evaluate((element) => element.scrollWidth - element.clientWidth), language).toBe(0)
      await message.getByRole('button').last().click()
    }
  })
}

test('moves a file on the disk to a folder that is made on the way', async ({ page }) => {
  await openDisk(page)
  await writeFiles(page, { 'Work/a.txt': 'text', 'Work/b.txt': 'more' })
  await addFolder(page)
  await openItem(page, 'Work')
  await page.getByRole('checkbox', { name: 'Select a.txt' }).check()
  await page.getByRole('button', { name: 'Move to' }).click()
  const dialog = page.getByRole('dialog', { name: 'Move to' })
  await expect(dialog.getByRole('button', { name: 'Move to Work' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'New folder' }).click()
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Done')
  await page.keyboard.press('Enter')
  await dialog.getByRole('button', { name: 'Move to Done' }).click()
  await expect(page.getByText('Moved a.txt to “Done”.')).toBeVisible()
  expect(await contentsOf(page)).toEqual({ 'Work/Done/a.txt': 'text', 'Work/b.txt': 'more' })
})
