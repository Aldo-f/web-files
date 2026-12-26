import AxeBuilder from '@axe-core/playwright'
import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter } from '@zip.js/zip.js'
import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

const message = (page: Page) => page.locator('.toast')
const select = (page: Page, name: string) => page.getByRole('checkbox', { name: `Select ${name}`, exact: true })

async function makeZip(contents: Record<string, string>) {
  const writer = new ZipWriter(new BlobWriter())
  for (const [name, content] of Object.entries(contents)) await writer.add(name, new TextReader(content))
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

/** An action of the bar, which can be under "More". */
async function choose(page: Page, action: string) {
  const button = page.getByRole('button', { name: action, exact: true })
  if (!(await button.isVisible())) await page.getByRole('button', { name: 'More', exact: true }).click()
  await button.click()
}

test('a new zip is selected and in view, and one click downloads it', async ({ page }) => {
  await page.goto('./')
  const files = Array.from({ length: 60 }, (_, index) => testFile(`file ${index}.txt`, 'text'))
  await openFiles(page, ...files)
  await page.getByRole('columnheader', { name: 'Name' }).getByRole('button').click()
  await select(page, 'file 0.txt').check()
  await choose(page, 'Create zip')
  await page.getByRole('dialog').getByRole('textbox').first().fill('zzz')
  await page.keyboard.press('Enter')
  await expect(message(page)).toContainText('Created zzz.zip.')
  await expect(select(page, 'zzz.zip')).toBeChecked()
  await expect(select(page, 'file 0.txt')).not.toBeChecked()
  await expect(page.locator('[data-entry][title="zzz.zip"]')).toBeInViewport()
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(violations.map(({ id }) => id)).toEqual([])

  const started = page.waitForEvent('download')
  await message(page).getByRole('button', { name: 'Download' }).press('Enter')
  const download = await started
  expect(download.suggestedFilename()).toBe('zzz.zip')
  const zip = new ZipReader(new BlobReader(new Blob([await readFile(await download.path())])))
  expect((await zip.getEntries()).map(({ filename }) => filename)).toEqual(['file 0.txt'])
})

test('a saved file can be downloaded from the message', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('answers.txt', 'old'))
  await page.getByRole('textbox', { name: 'Contents of answers.txt' }).fill('new')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(message(page)).toContainText('Saved answers.txt in the working copy.')
  const started = page.waitForEvent('download')
  await message(page).getByRole('button', { name: 'Download' }).click()
  expect(await readFile(await (await started).path(), 'utf8')).toBe('new')
})

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 700 } })

  test('"Show folder" opens what was extracted, and asks first about unsaved edits', async ({ page }) => {
    await page.goto('./')
    await openFiles(page, testFile('plain.zip', await makeZip({ 'in/a.txt': 'a' })), testFile('notes.txt', 'text'))
    await select(page, 'plain.zip').tap()
    await choose(page, 'Extract')
    await page.getByRole('dialog').getByRole('button', { name: 'Extract to Opened files' }).tap()
    await expect(message(page)).toContainText('Extracted to “plain”.')
    await expect(select(page, 'plain')).toBeChecked()

    await page.getByRole('button', { name: 'notes.txt', exact: true }).tap()
    await page.getByRole('textbox', { name: 'Contents of notes.txt' }).fill('edited')
    const show = message(page).getByRole('button', { name: 'Show folder' })
    await show.tap()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing' }).tap()
    await expect(page.getByRole('textbox', { name: 'Contents of notes.txt' })).toHaveContents('edited')
  })
})

test('"Show folder" selects what was moved', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('box.zip', await makeZip({ 'a.txt': 'a', 'b.txt': 'b', 'Work/Old/c.txt': 'c' })))
  await select(page, 'a.txt').check()
  await choose(page, 'Move to')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Work' }).click()
  await dialog.getByRole('button', { name: 'Old', exact: true }).click()
  await dialog.getByRole('button', { name: 'Move to Old' }).click()
  await expect(message(page)).toContainText('Moved a.txt to “Old”.')
  await message(page).getByRole('button', { name: 'Show folder' }).click()
  await expect(page.getByRole('navigation', { name: 'Path' })).toContainText('Old')
  await expect(select(page, 'a.txt')).toBeChecked()
  await expect(select(page, 'c.txt')).not.toBeChecked()
})

test('"Show folder" and "Open" work in a folder on the PC, also in another location', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only Chrome and Edge can add a folder')
  // The browser's private folder stands in for a picked one, because tests can't use the picker.
  await page.addInitScript(() => {
    const allowed = async () => 'granted' as const
    Object.assign(FileSystemDirectoryHandle.prototype, { queryPermission: allowed, requestPermission: allowed })
    const root = navigator.storage.getDirectory()
    Object.assign(window, { showDirectoryPicker: async () => (await root).getDirectoryHandle('USB', { create: true }) })
  })
  await page.goto('./')
  await page.getByRole('button', { name: 'Add folder' }).first().click()
  await openFiles(page, testFile('a.txt', 'a'))
  await select(page, 'a.txt').check()
  await choose(page, 'Copy to')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Folders' }).click()
  await dialog.getByRole('listitem').getByRole('button', { name: 'USB' }).click()
  await dialog.getByRole('button', { name: 'Copy to USB' }).click()
  await expect(message(page)).toContainText('Copied a.txt to “USB”.')
  await message(page).getByRole('button', { name: 'Show folder' }).click()
  await expect(page.getByRole('navigation', { name: 'Path' })).toContainText('USB')
  await expect(select(page, 'a.txt')).toBeChecked()

  await choose(page, 'Create zip')
  await page.getByRole('dialog').getByRole('textbox').first().press('Enter')
  await expect(message(page)).toContainText('Created a.zip.')
  await message(page).getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page.getByRole('navigation', { name: 'Path' })).toContainText('a.zip')
})
