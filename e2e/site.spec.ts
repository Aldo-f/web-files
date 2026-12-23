import { readFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'
import SevenZip from '7z-wasm'
import { PDFDocument } from 'pdf-lib'
import type { Locator, Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

async function makeZip(files: Record<string, string>): Promise<Uint8Array> {
  const writer = new ZipWriter(new BlobWriter())
  for (const [name, content] of Object.entries(files)) await writer.add(name, new TextReader(content))
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

const makeDocument = (text: string) =>
  makeZip({
    '[Content_Types].xml':
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml':
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  })

async function make7z(name: string, content: string): Promise<Uint8Array> {
  const program = await SevenZip({ print: () => {} })
  program.FS.writeFile(name, content)
  program.callMain(['a', 'made.7z', name])
  return program.FS.readFile('made.7z') as Uint8Array
}

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

test('edits a text file and downloads the result', async ({ page }) => {
  await openFiles(page, testFile('notes.txt', 'old text'))
  const editor = page.getByRole('textbox', { name: 'Contents of notes.txt' })
  await expect(editor).toHaveValue('old text')
  await editor.fill('new text')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved notes.txt.')).toBeVisible()

  const download = page.waitForEvent('download')
  await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
  expect(await readFile(await (await download).path(), 'utf8')).toBe('new text')
})

test('edits a file in a zip and keeps the others', async ({ page }) => {
  await openFiles(page, testFile('box.zip', await makeZip({ 'a.txt': 'a', 'b.txt': 'b' })))
  await page.getByRole('button', { name: 'a.txt', exact: true }).click()
  await page.getByRole('textbox', { name: 'Contents of a.txt' }).fill('edited')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save and download zip' }).click()

  const bytes = await readFile(await (await download).path())
  const found: Record<string, string> = {}
  for (const entry of await new ZipReader(new BlobReader(new Blob([bytes]))).getEntries()) {
    if (!entry.directory) found[entry.filename] = await entry.getData(new TextWriter())
  }
  expect(found).toEqual({ 'a.txt': 'edited', 'b.txt': 'b' })
})

test('opens a .7z', async ({ page }) => {
  await openFiles(page, testFile('box.7z', await make7z('inside.txt', 'from 7-Zip')))
  await page.getByRole('button', { name: 'inside.txt', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Contents of inside.txt' })).toHaveValue('from 7-Zip')
})

test('shows a Word document', async ({ page }) => {
  await openFiles(page, testFile('letter.docx', await makeDocument('Dear reader')))
  await expect(page.getByText('Dear reader')).toBeVisible()
})

test('shows the pages of a PDF', async ({ page }) => {
  const document = await PDFDocument.create()
  document.addPage([200, 200]).drawText('Page one')
  document.addPage([200, 200])
  await openFiles(page, testFile('paper.pdf', await document.save()))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await expect(page.locator('canvas')).toHaveCount(2)
})

for (const name of ['photo.jpg', 'photo.png', 'clip.mp4', 'song.mp3']) {
  test(`keeps warning about a program named ${name}`, async ({ page }) => {
    const program = new Uint8Array(508)
    program.set([0x4d, 0x5a, 0x90])
    await openFiles(page, testFile(name, program))
    await expect(page.getByText('Can’t show this file.')).toBeVisible()
    await expect(page.getByText('Dangerous.')).toBeVisible()
    await expect(page.getByText('It may be damaged')).toHaveCount(0)
  })
}

test('shows no warning for a damaged photo, also after a dangerous one', async ({ page }) => {
  const program = testFile('program.jpg', new Uint8Array([0x4d, 0x5a, 0x90, 0]))
  await openFiles(page, program, testFile('damaged.jpg', 'not a photo'))
  await page.getByRole('button', { name: 'program.jpg', exact: true }).click()
  await expect(page.getByText('Dangerous.')).toBeVisible()
  await page.getByRole('button', { name: 'damaged.jpg', exact: true }).click()
  await expect(page.getByText('It may be damaged')).toBeVisible()
  await expect(page.getByText('Dangerous.')).toHaveCount(0)
})

test('opens without a connection after the first visit', async ({ page, context }) => {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) {
      await new Promise((done) => navigator.serviceWorker.addEventListener('controllerchange', done))
    }
  })
  await context.setOffline(true)
  await page.reload()
  await openFiles(page, testFile('box.7z', await make7z('inside.txt', 'offline')))
  await expect(page.getByRole('button', { name: 'inside.txt', exact: true })).toBeVisible()
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`has no accessibility errors in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    const check = async () => {
      const { violations } = await new AxeBuilder({ page }).analyze()
      expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([])
    }
    await check()
    await openFiles(page, testFile('notes.txt', 'text'))
    await expect(page.getByRole('textbox', { name: 'Contents of notes.txt' })).toBeVisible()
    await check()
  })
}

/** Waits between the clicks until the page has changed, which is when the second one went wrong. */
async function doubleClick(page: Page, target: Locator, changed: Locator) {
  const { x, y, width, height } = (await target.boundingBox())!
  await page.mouse.move(x + Math.min(width / 2, 60), y + height / 2)
  await page.mouse.down({ clickCount: 1 })
  await page.mouse.up({ clickCount: 1 })
  await expect(changed).toBeVisible()
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
}

for (const [width, height] of [[1366, 768], [1280, 720]] as const) {
  for (const language of ['en', 'nl', 'fr', 'de']) {
    test(`double-click opens the right file at ${width} px in ${language}`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await page.evaluate((choice) => localStorage.setItem('web-files-language', choice), language)
      await page.reload()
      const names = Array.from({ length: 8 }, (_, index) => `file${index}.txt`)
      await page.locator('input[type=file]:not([webkitdirectory])').first().setInputFiles(names.map((name) => testFile(name, name)))
      const title = page.locator('#pane-title')
      await doubleClick(page, page.getByRole('button', { name: 'file5.txt', exact: true }), title)
      await expect(title).toContainText('file5.txt')
      // Two clicks at different places are not a double-click.
      await page.getByRole('button', { name: 'file2.txt', exact: true }).click()
      await expect(title).toContainText('file2.txt')
    })
  }
}

const NESTED = { 'Folder/Sub/deep.txt': 'deep', 'other.txt': 'other' }

for (const view of ['List', 'Thumbnails']) {
  test(`double-click opens one folder in ${view}`, async ({ page }) => {
    await openFiles(page, testFile('box.zip', await makeZip(NESTED)), testFile('a.txt', 'a'))
    await page.getByRole('button', { name: view, exact: true }).click()
    const items = page.locator('[data-entry]')
    const current = page.locator('main nav [aria-current=page]')
    await doubleClick(page, items.filter({ hasText: 'box.zip' }), items.filter({ hasText: 'Folder' }).first())
    await expect(current).toHaveText('box.zip')
    await doubleClick(page, items.filter({ hasText: 'Folder' }).first(), items.filter({ hasText: 'Sub' }))
    await expect(current).toHaveText('Folder')
    await items.filter({ hasText: 'Sub' }).press('Enter')
    await expect(current).toHaveText('Sub')
  })
}

test('double-click opens one folder as the destination', async ({ page }) => {
  await openFiles(page, testFile('box.zip', await makeZip(NESTED)))
  await page.getByRole('checkbox', { name: 'Select other.txt' }).check()
  await page.getByRole('button', { name: 'Copy to' }).click()
  const dialog = page.getByRole('dialog')
  const folder = (name: string) => dialog.locator('ul').getByRole('button', { name, exact: true })
  await doubleClick(page, folder('box.zip'), folder('Folder'))
  await expect(dialog.locator('nav button')).toHaveText(['Folders', 'box.zip'])
  await doubleClick(page, folder('Folder'), folder('Sub'))
  await expect(dialog.locator('nav button')).toHaveText(['Folders', 'box.zip', 'Folder'])
  await folder('Sub').press('Enter')
  await expect(dialog.locator('nav button')).toHaveText(['Folders', 'box.zip', 'Folder', 'Sub'])
})
