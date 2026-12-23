import { readFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'
import SevenZip from '7z-wasm'
import { PDFDocument } from 'pdf-lib'
import type { Page } from '@playwright/test'
import { expect, openFiles, test, testFile } from './fixtures'

async function makeZip(files: Record<string, string>): Promise<Uint8Array> {
  const writer = new ZipWriter(new BlobWriter())
  for (const [name, content] of Object.entries(files)) await writer.add(name, new TextReader(content))
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`

const makeDocument = (body: string, parts: Record<string, string> = {}) =>
  makeZip({
    '[Content_Types].xml':
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml':
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
      'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">' +
      `<w:body>${body}</w:body></w:document>`,
    ...parts,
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

test('warns before closing a tab with a new zip, but not after only viewing', async ({ page }) => {
  await openFiles(page, testFile('a.txt', 'a'), testFile('b.txt', 'b'))
  await page.getByRole('button', { name: 'a.txt', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Contents of a.txt' })).toBeVisible()
  const wouldAsk = () =>
    page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  expect(await wouldAsk()).toBe(false)

  await page.getByRole('checkbox', { name: 'Select a.txt' }).check()
  await page.getByRole('button', { name: 'Create zip' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Create zip' }).click()
  await expect(page.getByText('Created a.zip.')).toBeVisible()
  expect(await wouldAsk()).toBe(true)
  const question = page.waitForEvent('dialog')
  await page.close({ runBeforeUnload: true })
  expect((await question).type()).toBe('beforeunload')
  await (await question).dismiss()
})

test.describe('with a save dialog', () => {
  /** Picks a file that only this site can see, and tells whether a recent click counted. */
  const offerDialog = (page: Page) =>
    page.evaluate(() => {
      const showSaveFilePicker = async ({ suggestedName }: { suggestedName: string }) => {
        document.title = navigator.userActivation.isActive ? 'clicked' : 'not clicked'
        return (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true })
      }
      Object.assign(window, { showSaveFilePicker })
    })
  const saved = (page: Page, name: string) =>
    page.evaluate(async (file) => {
      const handle = await (await navigator.storage.getDirectory()).getFileHandle(file)
      return (await handle.getFile()).text()
    }, name)

  test('saves in the chosen place and stops warning', async ({ page }) => {
    await offerDialog(page)
    await openFiles(page, testFile('doc.txt', 'old'))
    await page.getByRole('textbox', { name: 'Contents of doc.txt' }).fill('new')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('button', { name: 'Download edited files' }).click()
    await expect(page.getByRole('button', { name: 'doc.txt Not downloaded' })).toBeHidden()
    await expect(page.getByRole('button', { name: 'doc.txt', exact: true })).toBeVisible()
    expect(await saved(page, 'doc.txt')).toBe('new')
    await expect(page).toHaveTitle('clicked')
    await expect(page.getByText('Is it in your Downloads folder?')).toBeHidden()
  })

  test('still counts the click after a warning', async ({ page }) => {
    await offerDialog(page)
    await openFiles(page, testFile('box.zip', await makeZip({ 'invoice.pdf.exe': 'x' })))
    await page.getByRole('checkbox', { name: 'Select invoice.pdf.exe' }).check()
    await page.getByRole('button', { name: 'Download', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Continue anyway' })).toBeVisible()
    await expect(page).not.toHaveTitle('clicked')
    await page.getByRole('button', { name: 'Continue anyway' }).click()
    await expect(page.getByText('Saved invoice.pdf.exe.')).toBeVisible()
    await expect(page).toHaveTitle('clicked')
  })
})

test.describe('when the browser refuses downloads', () => {
  test.use({ acceptDownloads: false })

  test('keeps warning after a blocked download, until the person says it is there', async ({ page }) => {
    const wouldAsk = () =>
      page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
    await openFiles(page, testFile('doc.txt', 'old'))
    await page.getByRole('textbox', { name: 'Contents of doc.txt' }).fill('new')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const downloadButton = page.locator('section').getByRole('button', { name: 'Download', exact: true })

    const blocked = page.waitForEvent('download')
    await downloadButton.click()
    expect(await (await blocked).failure()).not.toBeNull()
    await expect(page.getByText('The browser is saving doc.txt.')).toBeVisible()
    expect(await wouldAsk()).toBe(true)
    await page.getByRole('button', { name: 'No', exact: true }).click()
    await expect(page.getByText('Downloads may be blocked on this PC.')).toBeVisible()
    expect(await wouldAsk()).toBe(true)

    await page.getByRole('button', { name: 'Dismiss' }).click()
    await downloadButton.click()
    await page.getByRole('button', { name: 'Yes, it’s there' }).click()
    await expect(page.getByText('The browser is saving doc.txt.')).toBeHidden()
    expect(await wouldAsk()).toBe(false)
  })
})

test('shows which files are not downloaded yet', async ({ page }) => {
  await openFiles(page, testFile('a.txt', 'old'), testFile('b.txt', 'old'))
  await page.getByRole('button', { name: 'a.txt', exact: true }).click()
  await page.getByRole('textbox', { name: 'Contents of a.txt' }).fill('new')
  await page.getByRole('button', { name: 'Save', exact: true }).click()

  const row = page.getByRole('button', { name: 'a.txt Not downloaded', exact: true })
  const banner = page.getByText('1 edited file is only in this browser tab.')
  const sidebar = page.getByText('Working copy, 1 not downloaded')
  for (const part of [row, banner, sidebar]) await expect(part).toBeVisible()
  await expect(page.getByRole('button', { name: 'b.txt', exact: true })).toBeVisible()
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(violations.map(({ id }) => id)).toEqual([])
  await page.getByRole('button', { name: 'Thumbnails' }).click()
  await expect(page.getByRole('button', { name: /^a\.txt Not downloaded/ })).toBeVisible()
  await page.getByRole('button', { name: 'List', exact: true }).click()

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download edited files' }).click()
  expect(await readFile(await (await download).path(), 'utf8')).toBe('new')
  await page.getByRole('button', { name: 'Yes, it’s there' }).click()
  for (const part of [row, banner, sidebar]) await expect(part).toBeHidden()
})

test('opens a .7z', async ({ page }) => {
  await openFiles(page, testFile('box.7z', await make7z('inside.txt', 'from 7-Zip')))
  await page.getByRole('button', { name: 'inside.txt', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Contents of inside.txt' })).toHaveValue('from 7-Zip')
})

test('shows a Word document', async ({ page }) => {
  await openFiles(page, testFile('letter.docx', await makeDocument(paragraph('Dear reader'))))
  await expect(page.getByText('Dear reader')).toBeVisible()
})

test('shows the checkboxes of a Word document', async ({ page }) => {
  const checkbox = (checked: 0 | 1) =>
    `<w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val="${checked}"/></w14:checkbox></w:sdtPr>` +
    `<w:sdtContent>${paragraph('?')}</w:sdtContent></w:sdt>`
  const body = checkbox(1) + paragraph('YESITEM') + checkbox(0) + paragraph('NOITEM')
  await openFiles(page, testFile('form.docx', await makeDocument(body)))
  await expect(page.locator('.document p')).toHaveText(['☒', 'YESITEM', '☐', 'NOITEM'])
  await expect(page.locator('.document input')).toHaveCount(0)
})

test('shows the list numbers of a Word document', async ({ page }) => {
  const item = (level: number, text: string) =>
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
  const level = (index: number, text: string) =>
    `<w:lvl w:ilvl="${index}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${text}"/></w:lvl>`
  const body = item(0, 'Work') + paragraph('between') + item(0, 'Payment') + item(1, 'Due date')
  const file = await makeDocument(body, {
    'word/_rels/document.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
    'word/numbering.xml':
      '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:abstractNum w:abstractNumId="0">${level(0, 'Article %1.')}${level(1, '%1.%2')}</w:abstractNum>` +
      '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
  })
  await openFiles(page, testFile('contract.docx', file))
  await expect(page.locator('.document')).toHaveText('Article 1. WorkbetweenArticle 2. Payment2.1 Due date')
  await expect(page.locator('.document ol').first()).toHaveCSS('list-style-type', 'none')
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

test('shows an SVG apart from the site', async ({ page, context }) => {
  const drawing =
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="red"/></svg>'
  await openFiles(page, testFile('drawing.svg', drawing))
  const image = page.locator('section img')
  await expect(image).toHaveJSProperty('naturalWidth', 40)
  await expect(image).toHaveJSProperty('naturalHeight', 30)

  const alone = await context.newPage()
  await alone.goto((await image.getAttribute('src'))!)
  expect(await alone.evaluate(() => origin)).toBe('null')
})

test('gives a very large SVG no preview', async ({ page }) => {
  const padding = ' '.repeat(5 * 1024 * 1024)
  await openFiles(page, testFile('large.svg', `<svg xmlns="http://www.w3.org/2000/svg">${padding}</svg>`))
  await expect(page.getByText('This file is too large to show here.')).toBeVisible()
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
  test.describe(`${colorScheme} mode`, () => {
    // Set before the page loads. Switching later lets the buttons fade to their new colour,
    // and the check then sometimes measures a colour halfway.
    test.use({ colorScheme })

    test('has no accessibility errors', async ({ page }) => {
      const check = async () => {
        const { violations } = await new AxeBuilder({ page }).analyze()
        expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([])
      }
      await check()
      await openFiles(page, testFile('notes.txt', 'text'))
      await expect(page.getByRole('textbox', { name: 'Contents of notes.txt' })).toBeVisible()
      await check()
    })
  })
}
