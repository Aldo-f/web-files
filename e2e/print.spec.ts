import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import type { Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { expect, openFiles, test, testFile } from './fixtures'

// Only this browser can make a PDF of what it would print.
test.skip(({ browserName }) => browserName !== 'chromium')

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

/** Prints as Ctrl + P does, and reads the pages. */
async function printed(page: Page) {
  const data = Uint8Array.from(await page.pdf({ preferCSSPageSize: true }))
  const task = getDocument({ data, verbosity: 0 })
  const doc = await task.promise
  const pages: { text: string; isWide: boolean; letters: string }[] = []
  for (let number = 1; number <= doc.numPages; number++) {
    const sheet = await doc.getPage(number)
    const { width, height } = sheet.getViewport({ scale: 1 })
    const { items } = await sheet.getTextContent()
    const text = items.map((item) => ('str' in item ? item.str : '')).join(' ')
    pages.push({ text, letters: text.replace(/\s/g, ''), isWide: width > height })
  }
  await task.destroy()
  return pages
}

async function zipped(parts: Record<string, string>) {
  const writer = new ZipWriter(new BlobWriter())
  for (const [name, content] of Object.entries(parts)) await writer.add(name, new TextReader(content))
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

const opened = (page: Page) => page.getByRole('button', { name: 'Print', exact: true })

test('prints every line of a text, also what is not saved yet, and nothing of the app', async ({ page }) => {
  const lines = Array.from({ length: 300 }, (_, line) => `Line ${line + 1}.`)
  await openFiles(page, testFile('notes.txt', lines.join('\n')))
  await page.getByRole('textbox', { name: 'Contents of notes.txt' }).fill([...lines, 'x'.repeat(400), 'The end.'].join('\n'))
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    const pages = await printed(page)
    const letters = pages.map((one) => one.letters).join('')
    expect(pages.length).toBeGreaterThan(4)
    for (const line of [1, 75, 300]) expect(letters).toContain(`Line${line}.`)
    expect(letters).toContain('x'.repeat(400) + 'Theend.')
    expect(letters).not.toMatch(/Notsaved|Workingcopy|Openfiles/)
  }
  expect(await page.title()).toBe('Web Files')
  await expect(page.locator('.print-page')).toHaveCount(0)
})

test('prints black on white in dark mode, with the name of the file as title', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await openFiles(page, testFile('notes.txt', 'text'))
  // Before that there is nothing to print yet.
  await expect(page.getByRole('textbox', { name: 'Contents of notes.txt' })).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))
  expect(await page.title()).toBe('notes')
  await page.emulateMedia({ media: 'print', colorScheme: 'dark' })
  const colours = await page.locator('.print-page pre').evaluate((text) => [getComputedStyle(text).color, getComputedStyle(document.documentElement).backgroundColor])
  expect(colours).toEqual(['rgb(0, 0, 0)', 'rgb(255, 255, 255)'])
  await expect(page.getByRole('main')).toBeHidden()
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
  expect(await page.title()).toBe('Web Files')
})

test('the button opens the print window', async ({ page }) => {
  await page.evaluate(() => (window.print = () => (document.body.dataset.printed = 'yes')))
  await openFiles(page, testFile('notes.txt', 'text'))
  await opened(page).click()
  expect(await page.evaluate(() => document.body.dataset.printed)).toBe('yes')
})

test('prints a long document', async ({ page }) => {
  const main = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const paragraphs = Array.from({ length: 200 }, (_, index) => `<w:p><w:r><w:t>Paragraph ${index + 1}.</w:t></w:r></w:p>`)
  await openFiles(page, testFile('letter.docx', await zipped({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<w:document xmlns:w="${main}"><w:body>${paragraphs.join('')}</w:body></w:document>`,
  })))
  await expect(page.getByText('Paragraph 200.')).toBeAttached()
  const pages = await printed(page)
  expect(pages.length).toBeGreaterThan(3)
  const letters = pages.map((one) => one.letters).join('')
  expect(Array.from({ length: 200 }, (_, index) => letters.includes(`Paragraph${index + 1}.`))).not.toContain(false)
  expect(letters).not.toContain('Simpleview')
})

test('prints all columns of a wide table, on pages on their side', async ({ page }) => {
  const row = (number: number) => Array.from({ length: 50 }, (_, column) => `r${number}c${column + 1}e`).join(',')
  await openFiles(page, testFile('wide.csv', Array.from({ length: 40 }, (_, index) => row(index + 1)).join('\n')))
  await expect(page.getByText('r40c1e', { exact: true })).toBeAttached()
  const pages = await printed(page)
  expect(pages.every(({ isWide }) => isWide)).toBe(true)
  // A cell can wrap, but its letters stay after each other.
  const letters = pages.map((one) => one.letters).join('')
  const cells = Array.from({ length: 50 }, (_, column) => [`r1c${column + 1}e`, `r40c${column + 1}e`]).flat()
  expect(cells.filter((cell) => !letters.includes(cell))).toEqual([])
})

test('prints a picture upright on one page, also after a change', async ({ page }) => {
  const picture = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(3000, 1000)
    const context = canvas.getContext('2d')!
    context.fillStyle = 'red'
    context.fillRect(0, 0, 3000, 1000)
    return [...new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())]
  })
  await openFiles(page, testFile('photo.png', Buffer.from(picture)))
  await expect(page.getByRole('button', { name: 'Rotate right' })).toBeEnabled()
  const place = async () => {
    expect((await printed(page)).length).toBe(1)
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))
    await page.emulateMedia({ media: 'print' })
    const box = (await page.locator('.print-page > *').boundingBox())!
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
    await page.emulateMedia({ media: null })
    return box
  }
  const wide = await place()
  expect(wide.width / wide.height).toBeCloseTo(3, 1)
  await page.getByRole('button', { name: 'Rotate right' }).click()
  await expect(page.locator('.stage canvas')).toBeVisible()
  const high = await place()
  expect(high.height / high.width).toBeCloseTo(3, 1)
  expect(high.height).toBeLessThanOrEqual(page.viewportSize()!.height)
})

test('says how to print a PDF', async ({ page }) => {
  const doc = await PDFDocument.create()
  doc.addPage()
  await openFiles(page, testFile('a.pdf', await doc.save()))
  await expect(page.getByRole('button', { name: 'Edit pages' })).toBeVisible()
  const pages = await printed(page)
  expect(pages).toHaveLength(1)
  expect(pages[0]!.text).toMatch(/print it with another program|choose Print at the top/)
})

test('prints a picture in its own shape and size, whatever the zoom', async ({ page }) => {
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    Object.assign(canvas, { width: 400, height: 1600 })
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  await openFiles(page, testFile('tall.png', Buffer.from(data, 'base64')))
  await expect(page.locator('.stage img')).toBeVisible()
  const size = async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))
    await page.emulateMedia({ media: 'print' })
    const box = await page.locator('.print-page img').evaluate((image) => [image.getBoundingClientRect().width, image.getBoundingClientRect().height] as const)
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
    await page.emulateMedia({ media: 'screen' })
    return box
  }
  const [width, height] = await size()
  expect(height / width).toBeCloseTo(4, 1)
  await page.getByRole('button', { name: /Back to 100%/ }).click()
  for (const _ of [1, 2, 3]) await page.getByRole('button', { name: 'Zoom in' }).click()
  expect(await size()).toEqual([width, height])
})
