import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { expect, openFiles, test, testFile } from './fixtures'

test('goes three folders deep with the keyboard', async ({ page }) => {
  const writer = new ZipWriter(new BlobWriter())
  for (const name of ['a.txt', 'Work/Sub/Deep/b.txt', 'Work/Other/c.txt']) await writer.add(name, new TextReader('text'))
  await page.goto('./')
  await openFiles(page, testFile('box.zip', new Uint8Array(await (await writer.close()).arrayBuffer())))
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
