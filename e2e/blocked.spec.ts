import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { type Page } from '@playwright/test'
import { expect, test } from './fixtures'

type Access = 'granted' | 'prompt' | 'denied'

/** A folder of the browser itself takes the place of a real one, which needs a dialog to pick. */
async function openRealFolder(page: Page, access: Access) {
  await page.addInitScript((start) => {
    const state = window as unknown as { access: string }
    state.access = start
    const query = async ({ mode }: { mode: string }) => (mode === 'read' ? 'granted' : state.access)
    Object.assign(FileSystemDirectoryHandle.prototype, { queryPermission: query, requestPermission: query })
    Object.assign(window, { showDirectoryPicker: async () => (await navigator.storage.getDirectory()).getDirectoryHandle('disk') })
  }, access)
  await page.goto('./')
  const writer = new ZipWriter(new BlobWriter())
  await writer.add('inside.txt', new TextReader('text'))
  const zip = [...new Uint8Array(await (await writer.close()).arrayBuffer())]
  await page.evaluate(async (bytes) => {
    const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle('disk', { create: true })
    for (const [name, contents] of [['a.txt', 'text'], ['b.png', 'image'], ['box.zip', new Uint8Array(bytes)]] as const) {
      const writable = await (await disk.getFileHandle(name, { create: true })).createWritable()
      await writable.write(contents)
      await writable.close()
    }
  }, zip)
  await page.getByRole('button', { name: 'Add folder' }).click()
  await expect(row(page, 'a.txt')).toBeVisible()
}

const row = (page: Page, name: string) => page.locator('[data-entry]').filter({ hasText: name })
const button = (page: Page, name: string) => page.getByRole('main').getByRole('button', { name, exact: true })
const tick = (page: Page, name: string) => page.getByRole('checkbox', { name: `Select ${name}` }).check()

const BLOCKED = 'You can look at the files in this folder, but this browser doesn’t allow changes here.'
const REAL = 'Changes are made right away.'

test('turns off what changes a blocked folder, and says why', async ({ page }) => {
  await openRealFolder(page, 'denied')
  await expect(page.locator('.above').getByText(BLOCKED)).toBeVisible()
  await expect(page.getByText(REAL)).toHaveCount(0)
  for (const name of ['Add files', 'New folder']) await expect(button(page, name)).toBeDisabled()

  await tick(page, 'b.png')
  await expect(button(page, 'Delete')).toBeDisabled()
  await button(page, 'More').click()
  for (const name of ['Create zip', 'Create PDF', 'Move to', 'Rename']) await expect(button(page, name)).toBeDisabled()
  for (const name of ['Download', 'Copy to']) await expect(button(page, name)).toBeEnabled()

  await button(page, 'Copy to').click()
  await page.getByRole('dialog').getByRole('button', { name: 'disk' }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText(BLOCKED)
  await page.keyboard.press('Escape')

  await row(page, 'a.txt').click()
  await expect(page.getByRole('region').getByRole('button', { name: 'Rename' })).toBeDisabled()
  await expect(page.getByRole('region').getByRole('button', { name: 'Download' })).toBeEnabled()
})

test('turns off the same actions under More', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 })
  await openRealFolder(page, 'denied')
  await tick(page, 'b.png')
  await button(page, 'More').click()
  const more = page.locator('#more-actions')
  await expect(more.getByRole('button', { name: 'Rename' })).toBeDisabled()
  await expect(more.getByRole('button', { name: 'Copy to' })).toBeEnabled()
})

test('says that a zip in a blocked folder can’t be saved', async ({ page }) => {
  await openRealFolder(page, 'denied')
  await row(page, 'box.zip').click()
  await expect(page.getByText('so it can’t be saved there')).toBeVisible()
  await tick(page, 'inside.txt')
  await button(page, 'Delete').click()
  await expect(row(page, 'inside.txt')).toHaveCount(0)
  await expect(button(page, 'Save zip')).toBeDisabled()
  await expect(button(page, 'Extract all')).toBeEnabled()
})

test('changes nothing in a folder that is not blocked, until access is taken away', async ({ page }) => {
  await openRealFolder(page, 'prompt')
  await expect(page.getByText(REAL)).toBeVisible()
  await expect(button(page, 'New folder')).toBeEnabled()

  await page.evaluate(() => Object.assign(window, { access: 'denied' }))
  await button(page, 'New folder').click()
  await expect(page.locator('.above').getByText(BLOCKED)).toBeVisible()
  await expect(button(page, 'New folder')).toBeDisabled()
  await page.evaluate(() => Object.assign(window, { access: 'granted' }))
  await button(page, 'Refresh').click()
  await expect(page.getByText(REAL)).toBeVisible()
  await expect(button(page, 'New folder')).toBeEnabled()
})
