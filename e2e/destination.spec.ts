import { BlobWriter, ZipWriter } from '@zip.js/zip.js'
import { expect, openFiles, test, testFile } from './fixtures'

async function makeZip(contents: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const writer = new ZipWriter(new BlobWriter())
  for (const [name, content] of Object.entries(contents)) await writer.add(name, new Blob([content as BlobPart]).stream())
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

test('goes three folders deep with the keyboard', async ({ page }) => {
  const box = await makeZip({ 'a.txt': 'text', 'Work/Sub/Deep/b.txt': 'text', 'Work/Other/c.txt': 'text' })
  await page.goto('./')
  await openFiles(page, testFile('box.zip', box))
  await page.getByRole('checkbox', { name: 'Select a.txt' }).check()
  await page.getByRole('button', { name: 'Copy to' }).press('Enter')

  const dialog = page.getByRole('dialog')
  const folder = (name: string) => dialog.getByRole('listitem').getByRole('button', { name, exact: true })
  const place = dialog.getByRole('navigation').locator('[aria-current=true]')
  const isAt = async (name: string) => {
    await expect(place).toHaveText(name)
    await expect(dialog.getByRole('status')).toHaveText(name)
  }
  await folder('box.zip').focus()
  await page.keyboard.press('Enter')
  await expect(folder('Work')).toBeFocused()
  await isAt('box.zip')
  await page.keyboard.press('Enter')
  await expect(folder('Other')).toBeFocused()
  await isAt('Work')
  await page.keyboard.press('Tab')
  await expect(folder('Sub')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(folder('Deep')).toBeFocused()
  await page.keyboard.press('Enter')
  await isAt('Deep')
  await expect(dialog.getByRole('button', { name: 'Copy here' })).toBeFocused()

  await dialog.getByRole('button', { name: 'Folders' }).press('Enter')
  await expect(folder('box.zip')).toBeFocused()
  for (const name of ['Work', 'Other', 'Copy here']) {
    await page.keyboard.press('Enter')
    await expect(dialog.getByRole('button', { name, exact: true }).last()).toBeFocused()
  }
  await page.keyboard.press('Enter')
  await expect(page.getByText('Copied a.txt to “Other”.')).toBeVisible()
})

test('extracts everything next to the open zip, not into it', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('box.zip', await makeZip({ 'a.txt': 'text' })))
  await page.getByRole('button', { name: 'Extract all' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('listitem')).toHaveText(['Opened filesOpen now'])
  await dialog.getByRole('button', { name: 'Opened files' }).click()
  await dialog.getByRole('button', { name: 'Extract here' }).click()
  await expect(page.getByText('Extracted to “box”.')).toBeVisible()
  await page.getByRole('navigation', { name: 'Path' }).getByRole('button', { name: 'Opened files' }).click()
  await expect(page.getByRole('checkbox', { name: 'Select box', exact: true })).toBeVisible()
})

test('extracts a zip in a zip into the outer one, which then counts as changed', async ({ page }) => {
  await page.goto('./')
  const inner = await makeZip({ 'a.txt': 'text' })
  await openFiles(page, testFile('outer.zip', await makeZip({ 'inner.zip': inner })))
  await page.getByRole('button', { name: 'inner.zip', exact: true }).click()
  await page.getByRole('button', { name: 'Extract all' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('listitem')).toHaveText(['outer.zipOpen now'])
  await dialog.getByRole('button', { name: 'outer.zip' }).click()
  await dialog.getByRole('button', { name: 'Extract here' }).click()
  await expect(page.getByText('Extracted to “inner”.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save zip' })).toBeDisabled()
  await page.getByRole('navigation', { name: 'Path' }).getByRole('button', { name: 'outer.zip' }).click()
  await expect(page.getByRole('checkbox', { name: 'Select inner', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save and download zip' })).toBeEnabled()
})

test('moves within a working copy only', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('a.txt', 'a'), testFile('b.txt', 'b'))
  await page.getByRole('checkbox', { name: 'Select a.txt' }).check()
  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Move to' }).click()
  await expect(dialog.getByRole('listitem')).toHaveText(['Opened filesOpen now'])
  await expect(dialog.getByRole('button', { name: 'Add folder' })).toBeHidden()
})
