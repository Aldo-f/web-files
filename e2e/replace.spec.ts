import { readFile, writeFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js'
import { PDFDocument } from 'pdf-lib'
import { expect, test } from './fixtures'

async function makeZip(files: Record<string, string | Buffer>) {
  const writer = new ZipWriter(new BlobWriter())
  for (const [name, content] of Object.entries(files)) {
    if (typeof content === 'string') await writer.add(name, new TextReader(content))
    else await writer.add(name, new Uint8ArrayReader(new Uint8Array(content)))
  }
  return Buffer.from(await (await writer.close()).arrayBuffer())
}

/**
 * Opens a real file, and lets the save dialog pick that same file. Like the browser, the
 * stand-in empties the file when it is picked, and fills it when writing is done.
 */
async function openOriginal(page: Page, path: string) {
  await page.goto('./')
  await page.exposeFunction('writeOriginal', (bytes: number[]) => writeFile(path, Buffer.from(bytes)))
  await page.evaluate(() => {
    const { writeOriginal } = window as unknown as { writeOriginal(bytes: number[]): Promise<void> }
    const showSaveFilePicker = async ({ suggestedName }: { suggestedName: string }) => {
      await writeOriginal([])
      const createWritable = async () => {
        const parts: BlobPart[] = []
        return new WritableStream<BlobPart>({
          write: (part) => void parts.push(part),
          close: async () => writeOriginal([...new Uint8Array(await new Blob(parts).arrayBuffer())]),
        })
      }
      return { name: suggestedName, createWritable }
    }
    Object.assign(window, { showSaveFilePicker })
  })
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Open files' }).first().click()
  await (await chooser).setFiles(path)
}

const goTo = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Path' }).getByRole('button', { name, exact: true }).click()

async function edit(page: Page, name: string, text: string) {
  await page.getByRole('button', { name, exact: true }).click()
  await page.getByRole('textbox', { name: `Contents of ${name}` }).fill(text)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
}

async function expectText(page: Page, row: string, name: string, text: string) {
  await page.getByRole('button', { name: row, exact: true }).click()
  await expect(page.getByRole('textbox', { name: `Contents of ${name}` })).toHaveContents(text)
}

async function sendTo(page: Page, name: string, action: 'Extract' | 'Copy to', confirm: string) {
  await page.getByRole('checkbox', { name: `Select ${name}` }).check()
  const button = page.getByRole('button', { name: action, exact: true })
  // Next to an opened file there is not always room for every action.
  if (!(await button.isVisible())) await page.getByRole('button', { name: 'More', exact: true }).click()
  await button.click()
  const dialog = page.getByRole('dialog')
  // It starts in the open folder.
  await dialog.getByRole('button', { name: confirm }).click()
}

test('keeps extracted files when their zip is replaced', async ({ page }, info) => {
  const path = info.outputPath('z.zip')
  await writeFile(path, await makeZip({ 'in.txt': 'old', 'other.txt': 'other' }))
  await openOriginal(page, path)
  await expect(page.getByRole('button', { name: 'in.txt', exact: true })).toBeVisible()
  await goTo(page, 'Opened files')
  await sendTo(page, 'z.zip', 'Extract', 'Extract to Opened files')
  await page.getByRole('button', { name: 'z.zip', exact: true }).click()
  await edit(page, 'in.txt', 'edited')
  await page.getByRole('button', { name: 'Save and download zip' }).click()
  await expect(page.getByText('Saved z.zip.')).toBeVisible()

  await goTo(page, 'Opened files')
  await page.getByRole('button', { name: 'z Not downloaded', exact: true }).click()
  await expectText(page, 'in.txt Not downloaded', 'in.txt', 'old')
  await expectText(page, 'other.txt Not downloaded', 'other.txt', 'other')
})

test('keeps a zip in a zip when the outer one is replaced', async ({ page }, info) => {
  const path = info.outputPath('outer.zip')
  const inner = await makeZip({ 'in.txt': 'old', 'other.txt': 'other' })
  await writeFile(path, await makeZip({ 'inner.zip': inner, 'beside.txt': 'beside' }))
  await openOriginal(page, path)
  await expect(page.getByRole('button', { name: 'inner.zip', exact: true })).toBeVisible()
  await goTo(page, 'Opened files')
  await sendTo(page, 'outer.zip', 'Extract', 'Extract to Opened files')
  await page.getByRole('button', { name: 'outer.zip', exact: true }).click()
  await page.getByRole('button', { name: 'inner.zip', exact: true }).click()
  await edit(page, 'in.txt', 'edited')
  await page.getByRole('button', { name: 'Save zip' }).click()
  await expect(page.getByText('Saved inner.zip.')).toBeVisible()
  await goTo(page, 'outer.zip')
  await page.getByRole('button', { name: 'Save and download zip' }).click()
  await expect(page.getByText('Saved outer.zip.')).toBeVisible()

  await expectText(page, 'beside.txt', 'beside.txt', 'beside')
  await page.getByRole('button', { name: 'inner.zip', exact: true }).click()
  await expectText(page, 'in.txt', 'in.txt', 'edited')
  await expectText(page, 'other.txt', 'other.txt', 'other')
  await goTo(page, 'Opened files')
  await page.getByRole('button', { name: 'outer Not downloaded', exact: true }).click()
  await page.getByRole('button', { name: 'inner.zip Not downloaded', exact: true }).click()
  await expectText(page, 'in.txt', 'in.txt', 'old')
})

test('keeps a copy when its original is replaced', async ({ page }, info) => {
  const path = info.outputPath('doc.txt')
  await writeFile(path, 'old')
  await openOriginal(page, path)
  await expect(page.getByRole('textbox', { name: 'Contents of doc.txt' })).toHaveContents('old')
  await sendTo(page, 'doc.txt', 'Copy to', 'Copy to Opened files')
  await expect(page.getByRole('button', { name: 'doc (2).txt', exact: true })).toBeVisible()
  // The copy is selected now, and its original no longer.
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(1)
  await expect(page.getByRole('checkbox', { name: 'Select doc (2).txt' })).toBeChecked()
  await edit(page, 'doc.txt', 'edited')
  await page.getByRole('button', { name: 'Download edited files' }).click()
  await expect.poll(() => readFile(path, 'utf8')).toBe('edited')
  await expectText(page, 'doc (2).txt', 'doc (2).txt', 'old')
})

test('saves changed pages when the PDF is replaced', async ({ page }, info) => {
  const path = info.outputPath('doc.pdf')
  const pdf = await PDFDocument.create()
  pdf.addPage([200, 300]).drawText('Page one')
  await writeFile(path, await pdf.save())
  await openOriginal(page, path)
  const rotate = async () => {
    await page.getByRole('button', { name: 'Edit pages' }).click()
    await page.getByRole('button', { name: 'Page 1' }).click()
    await page.getByRole('button', { name: 'Rotate right' }).click()
  }
  await rotate()
  // The app asks to save before it downloads, so only another program can replace it now.
  await writeFile(path, 'replaced')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'doc.pdf Not downloaded' })).toBeVisible()

  await rotate()
  await page.getByRole('checkbox', { name: 'Select doc.pdf' }).check()
  await page.getByRole('button', { name: 'Download', exact: true }).first().click()
  await page.getByRole('button', { name: 'Save and download' }).click()
  const savedAngle = async () => (await PDFDocument.load(await readFile(path))).getPage(0).getRotation().angle
  await expect(async () => expect(await savedAngle()).toBe(180)).toPass()
})

test('saves a filled in form when the PDF is replaced', async ({ page }, info) => {
  const path = info.outputPath('form.pdf')
  const pdf = await PDFDocument.create()
  pdf.getForm().createTextField('name').addToPage(pdf.addPage([200, 300]), { x: 20, y: 200, width: 100, height: 20 })
  await writeFile(path, await pdf.save())
  await openOriginal(page, path)
  const field = page.getByRole('textbox', { name: 'name' })
  await field.fill('Jan')
  // The app asks to save before it downloads, so only another program can replace it now.
  await writeFile(path, 'replaced')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'form.pdf Not downloaded' })).toBeVisible()
  await expect(field).toHaveValue('Jan')

  await field.fill('Piet')
  await page.getByRole('checkbox', { name: 'Select form.pdf' }).check()
  await page.getByRole('button', { name: 'Download', exact: true }).first().click()
  await page.getByRole('button', { name: 'Save and download' }).click()
  const savedName = async () => (await PDFDocument.load(await readFile(path))).getForm().getTextField('name').getText()
  await expect(async () => expect(await savedName()).toBe('Piet')).toPass()
})
