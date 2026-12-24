import type { Page } from '@playwright/test'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

async function makeZip(files: Record<string, string>) {
  const writer = new ZipWriter(new BlobWriter())
  for (const [name, content] of Object.entries(files)) await writer.add(name, new TextReader(content))
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

/** Every text and description on the page that has a private word, and that the browser may translate. */
const translatable = (page: Page) =>
  page.evaluate(() => {
    const isPrivate = (text: string | null) => !!text && /secret/i.test(text)
    const found: string[] = []
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (texts.nextNode()) {
      const { data, parentElement } = texts.currentNode as Text
      if (isPrivate(data) && parentElement!.translate) found.push(data.trim())
    }
    for (const element of document.querySelectorAll<HTMLElement>('body *')) {
      for (const name of ['title', 'alt', 'aria-label', 'placeholder']) {
        if (isPrivate(element.getAttribute(name)) && element.translate) found.push(`${name}: ${element.getAttribute(name)}`)
      }
    }
    return found
  })

const open = (page: Page, name: string) => page.locator('[data-entry]').filter({ hasText: name }).click()

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

test('the browser does not translate names and contents of files', async ({ page }) => {
  const word = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Secret letter</w:t></w:r></w:p></w:body></w:document>'
  const pdf = await PDFDocument.create()
  pdf.addPage([200, 200])
  await openFiles(
    page,
    testFile('secret.txt', 'text'),
    testFile('secret.docx', await makeZip({ 'word/document.xml': word })),
    testFile('secret.pdf', await pdf.save()),
    testFile('secret.zip', await makeZip({ 'secret folder/secret.pdf.exe': 'x' })),
  )
  const check = async () => expect(await translatable(page)).toEqual([])
  const list = page.locator('.list')
  await expect(list.getByText('secret.docx')).toBeVisible()
  await check()
  await open(page, 'secret.docx')
  await expect(page.getByText('Secret letter')).toBeVisible()
  await check()
  await open(page, 'secret.txt')
  await expect(page.getByRole('textbox', { name: 'Contents of secret.txt' })).toBeVisible()
  await check()
  await page.getByRole('button', { name: 'Rename' }).click()
  await expect(page.getByRole('heading', { name: 'Rename secret.txt' })).toBeVisible()
  await check()
  await page.getByRole('textbox', { name: 'New name' }).fill('secret2.txt')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Renamed to secret2.txt.')).toBeVisible()
  await check()

  await open(page, 'secret.pdf')
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await page.getByRole('button', { name: 'Page 1' }).click()
  await page.getByRole('button', { name: 'Add text or signature' }).click()
  await page.getByRole('button', { name: 'Add text', exact: true }).click()
  const field = page.getByRole('textbox', { name: 'Text', exact: true })
  await field.fill('Secret number')
  await check()
  for (const [name, value] of [['spellcheck', 'false'], ['autocomplete', 'off'], ['writingsuggestions', 'false']] as const) {
    await expect(field).toHaveAttribute(name, value)
    await expect(page.getByRole('searchbox')).toHaveAttribute(name, value)
  }
  // The buttons can still be translated.
  expect(await page.getByRole('button', { name: 'Add files' }).evaluate((button: HTMLElement) => button.translate)).toBe(true)
})

test('the browser does not translate names in an archive, its warning, search results and dialogs', async ({ page }) => {
  await openFiles(page, testFile('secret.zip', await makeZip({ 'secret folder/secret.pdf.exe': 'x', 'secret.jpg': 'x' })))
  const check = async () => expect(await translatable(page)).toEqual([])
  await expect(page.getByRole('button', { name: 'secret folder/secret.pdf.exe' })).toBeVisible()
  await check()
  await page.getByRole('button', { name: 'Thumbnails' }).click()
  await check()
  await page.getByRole('searchbox').fill('secret')
  await page.getByRole('checkbox', { name: 'Also in subfolders and zips' }).check()
  await expect(page.getByRole('region', { name: 'Search results' }).getByText('secret.pdf.exe')).toBeVisible()
  await check()
  await page.getByRole('searchbox').fill('')
  await page.getByRole('button', { name: 'Extract all' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await check()
})
