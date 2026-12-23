import { readFile, writeFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'
import SevenZip from '7z-wasm'
import { PDFDocument } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

async function makeZip(files: Record<string, string>, options = {}): Promise<Uint8Array<ArrayBuffer>> {
  const writer = new ZipWriter(new BlobWriter(), options)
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

async function make7z(name: string, content: string, ...options: string[]): Promise<Uint8Array> {
  const program = await SevenZip({ print: () => {} })
  program.FS.writeFile(name, content)
  program.callMain(['a', ...options, 'made.7z', name])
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
  await expect(page.getByRole('textbox', { name: 'Contents of a.txt' })).toHaveValue(/^secret/)
})

test('shows that it checks the password of a large older zip, and can stop', async ({ page }, testInfo) => {
  // Stops reading halfway, so a fast computer isn't done before the message appears.
  await page.addInitScript(() => {
    const { stream, arrayBuffer } = Blob.prototype
    let total = 0
    const read = async (size: number) => {
      total += size
      if (total > 5_000_000) await new Promise(() => {})
    }
    // zip.js uses one or the other, depending on the browser.
    Blob.prototype.arrayBuffer = async function () {
      await read(this.size)
      return arrayBuffer.call(this)
    }
    Blob.prototype.stream = function () {
      const slow = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        async transform(part, controller) {
          await read(part.length)
          controller.enqueue(part)
        },
      })
      return stream.call(this).pipeThrough(slow)
    }
  })
  await page.reload()
  const content = 'x'.repeat(10 * 1024 * 1024)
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

test('opens a .7z', async ({ page }) => {
  await openFiles(page, testFile('box.7z', await make7z('inside.txt', 'from 7-Zip')))
  await page.getByRole('button', { name: 'inside.txt', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Contents of inside.txt' })).toHaveValue('from 7-Zip')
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
    const question = page.getByRole('dialog', { name: 'The file names will be readable' })
    if (hidesNames) await question.getByRole('button', { name: 'Save as zip' }).click()
    const bytes = await readFile(await (await download).path())
    await expect(page.getByText('The zip has the same password as box.7z.')).toBeVisible()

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
    await expect(page.getByText(`Can’t open “${name}”. The archive may be damaged.`)).toBeVisible()
    await expect(page.getByRole('dialog')).toBeHidden()
  }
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
