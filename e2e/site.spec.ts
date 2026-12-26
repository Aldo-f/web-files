import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import AxeBuilder from '@axe-core/playwright'
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'
import SevenZip from '../vendor/7-zip/7zz.js'
import { PDFDocument } from 'pdf-lib'
import type { Locator, Page } from '@playwright/test'
import { chooseAction, expect, makeTar, openFiles, test, testFile } from './fixtures'

async function makeZip(files: Record<string, string>, options = {}): Promise<Uint8Array<ArrayBuffer>> {
  const writer = new ZipWriter(new BlobWriter(), options)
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

async function make7z(name: string, content: string, ...options: string[]): Promise<Uint8Array> {
  const program = await SevenZip({ print: () => {} })
  program.FS.writeFile(name, content)
  program.callMain(['a', ...options, 'made.7z', name])
  return program.FS.readFile('made.7z') as Uint8Array
}

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

test('checks SHA-256 without WebAssembly, and explains why MD5 is not possible', async ({ page }) => {
  await page.addInitScript('delete window.WebAssembly')
  await page.goto('./')
  await openFiles(page, testFile('a.txt', 'abc'))
  await expect(page.getByRole('textbox', { name: 'Contents of a.txt' })).toHaveContents('abc')
  await page.getByText('Check that a download is intact').click()
  const field = page.getByRole('textbox', { name: 'Code from the website' })
  await field.fill('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  await expect(page.getByText('They match. The download is intact.')).toBeVisible()
  await field.fill('900150983cd24fb0d6963f7d28e17f72')
  await expect(page.getByText('This browser can’t calculate MD5')).toBeVisible()
})

test('finds the file in a pasted list of checksums', async ({ page }) => {
  const line = (name: string) => `${createHash('sha256').update(name).digest('hex')}  ${name}\n`
  await openFiles(page, testFile('two.txt', 'two.txt'))
  // The contents move the checksum down when they appear, so a click before that can miss.
  await expect(page.getByRole('textbox', { name: 'Contents of two.txt' })).toHaveContents('two.txt')
  await page.getByText('Check that a download is intact').click()
  const field = page.getByRole('textbox', { name: 'Code from the website' })
  await expect(field).toHaveAccessibleDescription(/^Some websites show a long code \(checksum\)/)
  await field.fill(line('one.txt') + line('two.txt'))
  await expect(page.getByText('They match.')).toBeVisible()

  await field.fill(line('one.txt') + line('three.txt'))
  await expect(page.getByText('This list has several checksums.')).toBeVisible()
  await expect(page.getByText('damaged')).toBeHidden()
})

test('edits a text file and downloads the result', async ({ page }) => {
  await openFiles(page, testFile('notes.txt', 'old text'))
  const editor = page.getByRole('textbox', { name: 'Contents of notes.txt' })
  await expect(editor).toHaveContents('old text')
  await editor.fill('new text')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved notes.txt in the working copy.')).toBeVisible()

  const download = page.waitForEvent('download')
  await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
  expect(await readFile(await (await download).path(), 'utf8')).toBe('new text')
})

test('names an original that was deleted or changed, and downloads the others', async ({ page, browserName }, info) => {
  await mkdir(info.outputDir, { recursive: true })
  const paths = ['a.txt', 'b.txt', 'c.txt'].map((name) => info.outputPath(name))
  for (const path of paths) await writeFile(path, 'original')
  await openFiles(page, ...paths)
  await expect(page.getByRole('button', { name: 'b.txt', exact: true })).toBeVisible()
  await rm(paths[1]!)
  await writeFile(paths[2]!, 'changed by another program')

  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await page.getByRole('button', { name: 'Download as zip' }).click()
  await expect(page.getByText(/b\.txt.*(no longer exists|can’t be read)/)).toBeVisible()

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download the others' }).click()
  const bytes = await readFile(await (await download).path())
  const zipped = await new ZipReader(new BlobReader(new Blob([bytes]))).getEntries()
  // Firefox doesn't notice that a file changed.
  const seesChange = browserName === 'chromium'
  expect(zipped.map(({ filename }) => filename)).toEqual(seesChange ? ['a.txt'] : ['a.txt', 'c.txt'])
  await expect(page.getByRole('listitem').filter({ hasText: /^c\.txt.*can’t be read/ })).toHaveCount(seesChange ? 1 : 0)
  await expect(page.getByText('doesn’t allow this file name')).toHaveCount(0)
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

/** A wrong password that the quick check of the older encryption accepts, as 1 in 256 does. */
async function passwordPastQuickCheck(zip: Uint8Array<ArrayBuffer>): Promise<string> {
  const [entry] = await new ZipReader(new BlobReader(new Blob([zip]))).getEntries()
  if (!entry || entry.directory) throw new Error('No file')
  for (let number = 0; ; number++) {
    const password = `w${number}`
    const options = { password, checkPasswordOnly: true }
    if (await entry.getData(new BlobWriter(), options).then(() => true, () => false)) return password
  }
}

test('asks again after a wrong password for an older zip', async ({ page }) => {
  const zip = await makeZip({ 'a.txt': 'secret '.repeat(100) }, { password: 'pass', zipCrypto: true })
  await openFiles(page, testFile('old.zip', zip))
  await page.getByRole('button', { name: 'a.txt', exact: true }).click()
  const password = page.getByRole('textbox', { name: 'Password' })
  await password.fill(await passwordPastQuickCheck(zip))
  await password.press('Enter')
  await expect(page.getByText('This password is wrong, or the archive is damaged.')).toBeVisible()
  await password.fill('pass')
  await password.press('Enter')
  await expect(page.getByRole('textbox', { name: 'Contents of a.txt' })).toHaveContents(/^secret/)
})

test('shows that it checks the password of a large older zip, and can stop', async ({ page }, testInfo) => {
  // Stops halfway while it checks the password, so a fast computer isn't done before the message.
  await page.addInitScript(() => {
    const { stream, arrayBuffer } = Blob.prototype
    let total = 0
    const read = async (size: number) => {
      if (!document.querySelector('dialog[open]')) return
      total += size
      if (total > 3_000_000) await new Promise(() => {})
    }
    // zip.js uses one or the other, depending on the browser.
    Blob.prototype.arrayBuffer = async function () {
      await read(this.size)
      return arrayBuffer.call(this)
    }
    Blob.prototype.stream = function () {
      const slow = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        async transform(whole, controller) {
          // Firefox gives contents in memory as one part.
          for (let start = 0; start < whole.length; start += 65_536) {
            const part = whole.slice(start, start + 65_536)
            await read(part.length)
            controller.enqueue(part)
          }
        },
      })
      return stream.call(this).pipeThrough(slow)
    }
  })
  await page.reload()
  const content = 'x'.repeat(6 * 1024 * 1024)
  const zip = await makeZip({ 'a.txt': content }, { password: 'pass', zipCrypto: true, level: 0 })
  // Firefox reads a file on disk in parts, but one from memory all at once.
  const path = testInfo.outputPath('old.zip')
  await writeFile(path, zip)
  await openFiles(page, path)
  const file = page.getByRole('button', { name: 'a.txt', exact: true })
  const dialog = page.getByRole('dialog')
  await file.click()
  await dialog.getByRole('button', { name: 'Unlock' }).click()
  await expect(dialog.getByText('Enter a password.')).toBeVisible()

  await dialog.getByRole('textbox').fill('pass')
  await dialog.getByRole('button', { name: 'Unlock' }).click()
  await expect(dialog.getByRole('status')).toHaveText(/^Checking the password… \d+%$/)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()

  await file.click()
  await expect(dialog.getByRole('status')).toBeEmpty()
  await expect(dialog.getByRole('button', { name: 'Unlock' })).toBeEnabled()
})

test('warns before closing a tab with a new zip, but not after only viewing', async ({ page }) => {
  await openFiles(page, testFile('a.txt', 'a'), testFile('b.txt', 'b'))
  await page.getByRole('button', { name: 'a.txt', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Contents of a.txt' })).toBeVisible()
  const wouldAsk = () =>
    page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  expect(await wouldAsk()).toBe(false)

  await page.getByRole('checkbox', { name: 'Select a.txt' }).check()
  await chooseAction(page, 'Create zip')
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

  test('counts the click in the question about the password', async ({ page }) => {
    await offerDialog(page)
    await openFiles(page, testFile('box.7z', await make7z('inside.txt', 'old', '-ppass')))
    await page.getByRole('textbox', { name: 'Password' }).fill('pass')
    await page.getByRole('textbox', { name: 'Password' }).press('Enter')
    const saveAsZip = page.getByRole('button', { name: 'Save as zip' })
    const question = page.getByRole('dialog', { name: 'Keep the password of box.7z?' })

    await saveAsZip.click()
    await question.getByRole('button', { name: 'Cancel' }).click()
    await expect(question).toBeHidden()
    await expect(saveAsZip).toBeEnabled()
    await expect(page).not.toHaveTitle('clicked')

    await saveAsZip.click()
    // Longer than a click in the page counts, so only the answer can open the dialog.
    await page.waitForTimeout(5500)
    await question.getByRole('button', { name: 'Save without password' }).click()
    await expect(page.getByText('Saved box.zip. The zip has no password.')).toBeVisible()
    await expect(page).toHaveTitle('clicked')
    const bytes = await page.evaluate(async () => {
      const handle = await (await navigator.storage.getDirectory()).getFileHandle('box.zip')
      return [...new Uint8Array(await (await handle.getFile()).arrayBuffer())]
    })
    const [saved] = await new ZipReader(new BlobReader(new Blob([new Uint8Array(bytes)]))).getEntries()
    if (!saved || saved.directory) throw new Error('No file')
    expect(saved.encrypted).toBe(false)
    expect(await saved.getData(new TextWriter())).toBe('old')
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

test('gives safe advice for a dangerous file', async ({ page }) => {
  await openFiles(page, testFile('invoice.pdf.exe', '\0\0\0\0'))
  const pane = page.locator('section', { hasText: 'Dangerous.' })
  await expect(pane).toContainText('Looking at it here is safe, but don’t open it on your PC. It’s best to delete it.')
  await expect(pane).toContainText('Delete the original too')
  await expect(pane).toContainText('There is no preview for this kind of file.')
  await expect(pane).not.toContainText('You can still')

  await openFiles(page, testFile('model.blend', '\0\0\0\0'))
  await expect(page.getByText('There is no preview for this kind of file. You can still download, copy or move it.')).toBeVisible()
})

test('shows a disguised name with its letters in the real order', async ({ page }) => {
  const disguised = 'invoice\u202efdp.exe'
  const shown = 'invoice\ufffdfdp.exe'
  const zip = await makeZip({ [disguised]: 'x', 'setup.pdf.exe': 'x', 'photo.jpg.scr': 'x', 'חשבונית.txt': 'a' })
  await openFiles(page, testFile('box.zip', zip))
  const isClean = async () => expect(await page.content()).not.toMatch(/[\u202a-\u202e]/)
  await expect(page.getByRole('button', { name: shown, exact: true })).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'setup.pdf.exe', exact: true })).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'חשבונית.txt', exact: true })).toBeVisible()
  await isClean()
  await page.getByRole('button', { name: 'Thumbnails' }).click()
  await expect(page.locator('[data-entry]').filter({ hasText: shown })).toBeVisible()
  await page.locator('[data-entry]').filter({ hasText: shown }).click()
  await expect(page.getByRole('heading', { name: shown })).toBeVisible()
  await isClean()

  await page.locator('section').getByRole('button', { name: 'Rename' }).click()
  await expect(page.getByRole('heading', { name: `Rename \u2068${shown}\u2069` })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'New name' })).toHaveValue(disguised)
  await isClean()
  await page.keyboard.press('Escape')

  await page.getByRole('searchbox').fill('fdp')
  await page.getByRole('checkbox', { name: 'Also in subfolders and zips' }).check()
  await expect(page.getByRole('region', { name: 'Search results' }).getByText(shown)).toBeVisible()
  await page.getByRole('searchbox').fill('')
  await page.getByRole('checkbox', { name: `Select \u2068${shown}\u2069` }).check()
  await page.locator('[data-entry]').filter({ hasText: shown }).press('Delete')
  await expect(page.locator('.toast').getByText(`Deleted \u2068${shown}\u2069.`)).toBeVisible()
  await isClean()
})

test('leaves out suspicious files, and shows them from the warning', async ({ page }) => {
  const zip = await makeZip({ 'a.txt': 'a', '1.exe': 'x', '2.exe': 'x', '3.exe': 'x', 'sub/invoice.pdf.exe': 'x', 'sub/b.txt': 'b' })
  await openFiles(page, testFile('box.zip', zip))
  await page.getByRole('button', { name: 'Show all' }).click()
  await expect(page.getByRole('button', { name: 'Show all' })).toBeHidden()
  await page.getByRole('button', { name: 'sub/invoice.pdf.exe' }).click()
  await expect(page.getByRole('heading', { name: 'invoice.pdf.exe' })).toBeVisible()
  await expect(page.getByText('Dangerous. A program')).toBeVisible()

  await page.getByRole('checkbox', { name: 'Select all' }).check()
  await page.getByRole('button', { name: 'Download as zip' }).click()
  const safe = page.getByRole('dialog').getByRole('button', { name: 'Leave out 1 file' })
  await expect(safe).toBeFocused()
  const download = page.waitForEvent('download')
  await page.keyboard.press('Enter')
  expect((await download).suggestedFilename()).toBe('b.txt')
  await expect(page.getByText('Left out 1 suspicious file.')).toBeVisible()
})

test('downloads the text that is on screen', async ({ page }) => {
  await openFiles(page, testFile('notes.txt', 'old'))
  await page.getByRole('textbox', { name: 'Contents of notes.txt' }).fill('typed')
  await page.locator('section').getByRole('button', { name: 'Download' }).click()
  await expect(page.getByRole('heading', { name: 'Save notes.txt first?' })).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save and download' }).click()
  expect(await readFile(await (await download).path(), 'utf8')).toBe('typed')
  await expect(page.getByText('Not saved yet')).toHaveCount(0)
})

test.describe('coming back with the Back button', () => {
  /** Playwright turns off the cache behind Back, so this tells the page about it. */
  async function goAwayFor(page: Page, time: string) {
    const say = (type: string) =>
      page.evaluate((name) => void window.dispatchEvent(new PageTransitionEvent(name, { persisted: true })), type)
    await say('pagehide')
    await expect(page.getByRole('button', { name: 'Open files', exact: true })).toBeHidden()
    await page.clock.fastForward(time)
    await say('pageshow')
  }

  test.beforeEach(async ({ page }) => {
    await page.clock.install()
    await page.reload()
    await openFiles(page, testFile('doc.txt', 'private'))
    // Firefox logs an error when the page reloads while the text editor is still loading.
    await expect(field(page)).toBeVisible()
  })
  const field = (page: Page) => page.getByRole('textbox', { name: 'Contents of doc.txt' })

  test('keeps the files after a short time', async ({ page }) => {
    await goAwayFor(page, '00:30')
    await expect(field(page)).toHaveContents('private')
  })

  test('shows the start screen after a longer time', async ({ page }) => {
    await goAwayFor(page, '01:30')
    await expect(page.getByRole('button', { name: 'Open files', exact: true })).toBeVisible()
    await expect(page.getByText('doc.txt')).toHaveCount(0)
  })

  test('asks before changes are lost', async ({ page }) => {
    await field(page).fill('typed')
    await goAwayFor(page, '01:30')
    const dialog = page.getByRole('alertdialog', { name: 'Continue with the files that were open?' })
    await expect(dialog).toBeVisible()
    await expect(field(page)).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(field(page)).toHaveContents('typed')

    await goAwayFor(page, '01:30')
    await dialog.getByRole('button', { name: 'Close everything' }).click()
    await expect(page.getByRole('button', { name: 'Open files', exact: true })).toBeVisible()
    await expect(page.getByText('doc.txt')).toHaveCount(0)
  })
})

test('finds a name with accents from a Mac, in the list and below it', async ({ page }) => {
  const separate = 'résumé.txt'.normalize('NFD')
  const composed = 'résumé.txt'.normalize('NFC')
  const inner = await makeZip({ [separate]: 'a', [composed.toUpperCase()]: 'b', 'other.txt': 'c' })
  await openFiles(page, testFile('box.zip', inner), testFile(separate, 'd'), testFile('other.txt', 'e'))
  const field = page.getByRole('searchbox')
  const rows = page.locator('[data-row]')
  await expect(rows).toHaveCount(3)
  for (const typed of ['résumé'.normalize('NFC'), 'résumé'.normalize('NFD'), 'RÉSUMÉ', 'resume']) {
    await field.fill(typed)
    await expect(rows).toHaveCount(1)
  }
  await page.getByRole('checkbox', { name: 'Also in subfolders and zips' }).check()
  await expect(page.getByText('3 results')).toBeVisible()
})

test('says that the browser leaves out the dot of a name', async ({ page }) => {
  await openFiles(page, testFile('.env', 'a'), testFile('b.txt', 'b'))
  await page.getByRole('checkbox', { name: 'Select .env' }).check()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  expect((await download).suggestedFilename()).toBe('env')
  await expect(page.getByText('The browser saves this as “env”.')).toBeVisible()
  const zip = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download as zip' }).click()
  expect((await zip).suggestedFilename()).toBe('env.zip')
})

test('keeps the open file when renaming', async ({ page }) => {
  await openFiles(page, testFile('notes.txt', 'text'))
  await page.getByRole('textbox', { name: 'Contents of notes.txt' }).fill('typed')
  await page.getByRole('button', { name: 'Rename' }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('textbox', { name: 'Contents of notes.txt' })).toHaveContents('typed')

  await page.getByRole('button', { name: 'Rename' }).click()
  await page.getByRole('textbox', { name: 'New name' }).fill('renamed.txt')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Discard changes' }).click()
  await expect(page.getByRole('textbox', { name: 'Contents of renamed.txt' })).toHaveContents('text')
})

test('keeps the results of a search right after a rename and a new file', async ({ page }) => {
  await openFiles(page, testFile('plain.txt', 'a'), testFile('other.txt', 'b'))
  await page.getByRole('searchbox').fill('plain')
  await page.getByRole('checkbox', { name: 'Also in subfolders and zips' }).check()
  const results = page.getByRole('region', { name: 'Search results' })
  await results.getByRole('button', { name: 'plain.txt' }).click()
  await page.getByRole('button', { name: 'Rename' }).click()
  await page.getByRole('textbox', { name: 'New name' }).fill('renamed.txt')
  await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click()
  await expect(results.getByText('0 results')).toBeVisible()
  await expect(results.getByRole('button')).toHaveCount(0)

  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Add files' }).click()
  await (await chooser).setFiles(testFile('plain new.txt', 'c'))
  await expect(results.getByRole('button', { name: 'plain new.txt' })).toBeVisible()
})

test('opens no other page in a full screen window', async ({ page }) => {
  const link = page.getByRole('link', { name: 'Source code on GitHub' })
  await expect(link).toHaveAttribute('target', '_blank')

  // A kiosk window reports this display mode.
  await page.addInitScript(() => {
    const { matchMedia } = window
    window.matchMedia = (query) =>
      query.includes('fullscreen') ? Object.assign(new EventTarget(), { matches: true }) as MediaQueryList : matchMedia(query)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => void (document.title = text) },
    })
  })
  await page.reload()
  await expect(page.getByRole('button', { name: 'Open files', exact: true })).toBeVisible()
  await expect(page.locator('a[href]')).toHaveCount(0)
  await expect(page.getByText('https://github.com/KobeBrandt/web-files')).toBeVisible()
  await page.getByRole('button', { name: 'Copy address Source code on GitHub' }).click()
  await expect(page.getByRole('button', { name: 'Copied Source code on GitHub' })).toBeVisible()
  await expect(page).toHaveTitle('https://github.com/KobeBrandt/web-files')
  await page.getByRole('button', { name: 'Copy address Licenses' }).click()
  await expect(page).toHaveTitle(new URL('licenses.txt', page.url()).href)
})

test('opens a .tar with a file and a folder of the same name', async ({ page }) => {
  await openFiles(page, testFile('box.tar', makeTar([['same', 'the file'], ['same/inner.txt', 'inside']])))
  await expect(page.getByRole('button', { name: 'same_1', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'same', exact: true }).click()
  await page.getByRole('button', { name: 'inner.txt', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Contents of inner.txt' })).toHaveContents('inside')
})

test('opens a .tar.gz and its copies', async ({ page }) => {
  const contents = gzipSync(makeTar([['one.txt', 'first'], ['two.txt', 'second']]))
  // The second and third have a name that a browser or a person gives to a copy.
  for (const name of ['app-1.2.tar.gz', 'app-1.2.tar (2).gz', 'app.gz']) {
    await openFiles(page, testFile(name, contents))
    await expect(page.getByRole('button', { name: 'one.txt', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'two.txt', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Opened files' }).first().click()
  }
})

test('shows a password when asked, and helps after a wrong one', async ({ page }) => {
  const writer = new ZipWriter(new BlobWriter(), { password: 'Code 1', encryptionStrength: 3 })
  await writer.add('secret.txt', new TextReader('payslip'))
  await openFiles(page, testFile('locked.zip', new Uint8Array(await (await writer.close()).arrayBuffer())))
  const file = page.locator('[data-entry]').filter({ hasText: 'secret.txt' })
  await file.click()
  const field = page.getByRole('dialog').getByRole('textbox', { name: 'Password' })
  const show = page.getByRole('button', { name: 'Show password' })
  const isShown = async (shown: boolean) => {
    await expect(field).toHaveCSS('-webkit-text-security', shown ? 'none' : 'disc')
    await expect(field).toHaveAttribute('type', 'text')
    await expect(show).toHaveAttribute('aria-pressed', String(shown))
  }
  await field.pressSequentially('nope')
  await page.keyboard.press('ArrowLeft')
  await isShown(false)
  await show.click()
  await isShown(true)
  await expect(field).toBeFocused()
  await page.keyboard.type('X')
  await expect(field).toHaveValue('nopXe')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Space')
  await isShown(false)
  await expect(show).toBeFocused()

  await field.press('Enter')
  await expect(page.getByText('Check capital letters and spaces.')).toBeVisible()
  await field.dispatchEvent('keydown', { key: 'A', modifierCapsLock: true })
  await expect(page.getByText('Caps Lock is on.')).toBeVisible()
  await field.dispatchEvent('keyup', { key: 'CapsLock' })
  await expect(page.getByText('Caps Lock is on.')).toBeHidden()
  await page.keyboard.type('new')
  await expect(field).toHaveValue('new')

  await show.click()
  await isShown(true)
  await page.keyboard.press('Escape')
  await file.click()
  await isShown(false)
  await field.fill('Code 1')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('textbox', { name: 'Contents of secret.txt' })).toHaveContents('payslip')
})

test('hides a password without a field that the browser saves', async ({ page }) => {
  // A browser remembers that a field was once for a password, so look at every field.
  await page.addInitScript(() => {
    const types: string[] = []
    Object.assign(window, { fieldTypes: types })
    new MutationObserver(() => {
      for (const { type } of document.querySelectorAll('input')) types.push(type)
    }).observe(document, { subtree: true, childList: true, attributes: true })
  })
  await page.reload()
  const writer = new ZipWriter(new BlobWriter(), { password: 'Code 1', encryptionStrength: 3 })
  await writer.add('secret.txt', new TextReader('payslip'))
  const zip = new Uint8Array(await (await writer.close()).arrayBuffer())
  await openFiles(page, testFile('locked.zip', zip))
  await page.locator('[data-entry]').filter({ hasText: 'secret.txt' }).click()
  const field = page.getByRole('dialog').getByRole('textbox', { name: 'Password' })
  await expect(field).toHaveCSS('-webkit-text-security', 'disc')
  await expect(field).toHaveAttribute('spellcheck', 'false')
  await field.fill('Code 1')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('textbox', { name: 'Contents of secret.txt' })).toHaveContents('payslip')
  const types = await page.evaluate(() => (window as unknown as { fieldTypes: string[] }).fieldTypes)
  expect(types).toContain('text')
  expect(types).not.toContain('password')

  await page.getByRole('button', { name: 'Rename' }).click()
  const name = page.getByRole('textbox', { name: 'New name' })
  await expect(name).toHaveCSS('-webkit-text-security', 'none')
})

test('opens a .7z', async ({ page }) => {
  await openFiles(page, testFile('box.7z', await make7z('inside.txt', 'from 7-Zip')))
  await page.getByRole('button', { name: 'inside.txt', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Contents of inside.txt' })).toHaveContents('from 7-Zip')
})

test('explains why a .7z does not open when WebAssembly is turned off', async ({ page }) => {
  await page.addInitScript('delete window.WebAssembly')
  await page.goto('./')
  await openFiles(page, testFile('box.7z', await make7z('inside.txt', 'text')))
  await expect(page.getByText('This browser can only open zips')).toBeVisible()
})

for (const method of ['LZMA', 'Deflate64']) {
  test(`opens a zip compressed with ${method}`, async ({ page }) => {
    const text = 'packed '.repeat(100)
    await openFiles(page, testFile('box.zip', await make7z('inside.txt', text, '-tzip', `-mm=${method}`)))
    await page.getByRole('button', { name: 'inside.txt', exact: true }).click()
    await expect(page.getByRole('textbox', { name: 'Contents of inside.txt' })).toHaveContents(text)
  })
}

test('shows thumbnails after a zip is unlocked', async ({ page }) => {
  const picture = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  const writer = new ZipWriter(new BlobWriter(), { password: 'pass' })
  for (const name of ['one.png', 'two.png']) {
    await writer.add(name, new BlobReader(new Blob([Buffer.from(picture, 'base64')])))
  }
  const zip = new Uint8Array(await (await writer.close()).arrayBuffer())
  await openFiles(page, testFile('photos.zip', zip))
  await page.getByRole('button', { name: 'Thumbnails' }).click()
  const pictures = page.locator('.thumbnail canvas')
  await expect(pictures).toHaveCount(2)
  await expect(pictures.first()).toBeHidden()

  await page.locator('[data-entry]').filter({ hasText: 'one.png' }).click()
  const password = page.getByRole('textbox', { name: 'Password' })
  await password.fill('pass')
  await password.press('Enter')
  for (const shown of await pictures.all()) await expect(shown).toBeVisible()
})

test('keeps the password when a folder of a protected zip is downloaded', async ({ page }) => {
  const contents = { 'a.txt': 'a', 'dir/b.txt': 'b' }
  await openFiles(page, testFile('prot.zip', await makeZip(contents, { password: 'pass' })))
  await page.getByRole('checkbox', { name: 'dir' }).check()
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  const password = page.getByRole('textbox', { name: 'Password' })
  await password.fill('pass')
  const download = page.waitForEvent('download')
  await password.press('Enter')
  const bytes = await readFile(await (await download).path())
  await expect(page.getByText('The zip has the same password as prot.zip.')).toBeVisible()

  const entries = await new ZipReader(new BlobReader(new Blob([bytes]))).getEntries()
  const saved = entries.find(({ filename }) => filename === 'dir/b.txt')
  if (!saved || saved.directory) throw new Error('No file')
  expect(saved).toMatchObject({ encrypted: true, zipCrypto: false })
  expect(await saved.getData(new TextWriter(), { password: 'pass' })).toBe('b')
})

for (const hidesNames of [false, true]) {
  test(`keeps the password of a .7z saved as zip (hidden names: ${hidesNames})`, async ({ page }) => {
    const options = ['-ppass', `-mhe=${hidesNames ? 'on' : 'off'}`]
    await openFiles(page, testFile('box.7z', await make7z('inside.txt', 'old', ...options)))
    const password = page.getByRole('textbox', { name: 'Password' })
    await password.fill('wrong')
    await password.press('Enter')
    await expect(page.getByText('This password is wrong, or the archive is damaged.')).toBeVisible()
    await password.fill('pass')
    await password.press('Enter')
    await page.getByRole('button', { name: 'inside.txt', exact: true }).click()
    await page.getByRole('textbox', { name: 'Contents of inside.txt' }).fill('edited')
    await page.getByRole('button', { name: 'Save', exact: true }).click()

    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Save as zip' }).click()
    const question = page.getByRole('dialog', { name: 'Keep the password of box.7z?' })
    await expect(question.getByText('A zip can’t hide the names of its files.')).toBeVisible({ visible: hidesNames })
    await expect(question.getByRole('button', { name: 'Keep password' })).toBeFocused()
    await page.keyboard.press('Enter')
    const bytes = await readFile(await (await download).path())
    await expect(page.getByText('The zip has the same password as box.7z.')).toBeVisible()
    await page.getByRole('button', { name: 'Yes' }).click()
    await expect(page.getByText('The zip has the same password as box.7z.')).toBeHidden()

    const [saved] = await new ZipReader(new BlobReader(new Blob([bytes]))).getEntries()
    if (!saved || saved.directory) throw new Error('No file')
    expect(saved).toMatchObject({ encrypted: true, zipCrypto: false })
    expect(await saved.getData(new TextWriter(), { password: 'pass' })).toBe('edited')
  })
}

test('does not ask a password for a damaged archive with that word in a name', async ({ page }) => {
  const unreadable = testFile('passwords.7z', 'x'.repeat(400))
  const inside = await make7z('wrong password.txt', 'text')
  // The first byte of the contents.
  inside[32]! ^= 0xff
  await openFiles(page, unreadable, testFile('holiday.7z', inside))
  for (const name of ['passwords.7z', 'holiday.7z']) {
    await page.getByRole('button', { name, exact: true }).click()
    await expect(page.getByText(`Can’t open “${name}”. The archive may be damaged or not completely downloaded.`)).toBeVisible()
    await expect(page.getByRole('dialog')).toBeHidden()
  }
})

test('shows a Word document', async ({ page }) => {
  await openFiles(page, testFile('letter.docx', await makeDocument(paragraph('Dear reader'))))
  await expect(page.getByText('Dear reader')).toBeVisible()
  await expect(page.getByText('headers, footers and comments are left out')).toBeVisible()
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
  await dialog.getByRole('button', { name: 'Folders' }).click()
  await doubleClick(page, folder('box.zip'), folder('Folder'))
  await expect(dialog.locator('nav button')).toHaveText(['Folders', 'box.zip'])
  await doubleClick(page, folder('Folder'), folder('Sub'))
  await expect(dialog.locator('nav button')).toHaveText(['Folders', 'box.zip', 'Folder'])
  await folder('Sub').press('Enter')
  await expect(dialog.locator('nav button')).toHaveText(['Folders', 'box.zip', 'Folder', 'Sub'])
})
