import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { chooseAction, expect, openFiles, test, testFile } from './fixtures'

test('a part and a web page say what is wrong', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('movie.part1.rar', 'Rar!'), testFile('download.zip', '<html><body>Log in</body></html>'))
  await page.getByRole('button', { name: 'movie.part1.rar', exact: true }).click()
  await expect(page.getByText('This is part 1 of a split archive. All parts are needed')).toBeVisible()
  await page.getByRole('button', { name: 'download.zip', exact: true }).click()
  await expect(page.getByText('This is a web page, not an archive.')).toBeVisible()
})

test('an e-book opens as an archive when that is asked', async ({ page }) => {
  const writer = new ZipWriter(new BlobWriter())
  await writer.add('chapter.txt', new TextReader('Once upon a time'))
  const book = new Uint8Array(await (await writer.close()).arrayBuffer())
  await page.goto('./')
  await openFiles(page, testFile('book.epub', book), testFile('a.txt', 'a'))
  await page.getByRole('checkbox', { name: 'Select a.txt' }).check()
  await expect(page.locator('[data-action]').filter({ hasText: 'Open as archive' })).toHaveCount(0)
  await page.getByRole('checkbox', { name: 'Select a.txt' }).uncheck()
  await page.getByRole('checkbox', { name: 'Select book.epub' }).check()
  await chooseAction(page, 'Open as archive')
  await page.getByRole('button', { name: 'chapter.txt', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Contents of chapter.txt' })).toHaveContents('Once upon a time')
})
