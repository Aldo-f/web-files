import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { expect, openFiles, test, testFile } from './fixtures'

test('an opened zip from a Mac tells which system files are left out', async ({ page }) => {
  const writer = new ZipWriter(new BlobWriter())
  for (const name of ['work/a.txt', 'work/.DS_Store', '__MACOSX/work/._a.txt']) await writer.add(name, new TextReader('x'))
  await page.goto('./')
  await openFiles(page, testFile('mac.zip', new Uint8Array(await (await writer.close()).arrayBuffer())))
  await expect(page.getByText('2 system files from another computer are left out when extracting.')).toBeVisible()
  const show = page.getByRole('button', { name: 'Show', exact: true })
  await expect(show).toHaveAttribute('aria-expanded', 'false')
  await show.click()
  await expect(page.getByRole('button', { name: '__MACOSX/work/._a.txt' })).toBeVisible()
  await show.click()
  await expect(page.getByRole('button', { name: '__MACOSX/work/._a.txt' })).toHaveCount(0)
})
