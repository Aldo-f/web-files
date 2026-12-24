import { readFile } from 'node:fs/promises'
import { inflateSync } from 'node:zlib'
import type { Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { expect, openFiles, test, testFile } from './fixtures'

/** Everything in the file, with the compressed streams unpacked. */
function unpacked(file: Buffer) {
  const contents = file.toString('latin1')
  const streams = [...contents.matchAll(/stream\r?\n([\s\S]*?)\nendstream/g)].map(([, stream]) => {
    // Only the picture isn't compressed.
    if (stream!.startsWith('\xff\xd8')) return ''
    return inflateSync(Buffer.from(stream!, 'latin1')).toString('latin1')
  })
  return [contents, ...streams].join('\n')
}

function isInside(file: Buffer, word: string) {
  const contents = unpacked(file)
  const wide = Buffer.from(word, 'utf16le').swap16()
  const ways = [word, wide.toString('latin1'), ...[Buffer.from(word), wide].map((bytes) => bytes.toString('hex').toUpperCase())]
  return ways.some((way) => contents.includes(way))
}

/** The text that a reader finds on each page. */
async function textsOf(file: Buffer) {
  const task = getDocument({ data: new Uint8Array(file) })
  const doc = await task.promise
  const texts = []
  for (let page = 1; page <= doc.numPages; page++) {
    const { items } = await (await doc.getPage(page)).getTextContent()
    texts.push(items.map((item) => ('str' in item ? item.str : '')).join(' '))
  }
  await task.destroy()
  return texts
}

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const secrets = ['Account 12345678', 'ANSWER', 'AUTHOR', 'ATTACHED']

async function makePrivate(repeats = false) {
  const document = await PDFDocument.create()
  const page = document.addPage([200, 200])
  page.drawText('Account 12345678', { x: 40, y: 95, size: 12 })
  const field = document.getForm().createTextField('field')
  field.setText('ANSWER')
  field.addToPage(page, { x: 40, y: 20, width: 100, height: 20 })
  document.addPage([200, 200]).drawText(repeats ? 'Account 12345678 again' : 'Other words', { x: 10, y: 95, size: 12 })
  document.setAuthor('AUTHOR')
  await document.attach(Buffer.from('ATTACHED'), 'ATTACHED.txt')
  return testFile('private.pdf', await document.save())
}

async function openPage(page: Page, repeats = false) {
  const file = await makePrivate(repeats)
  for (const secret of secrets) expect(isInside(file.buffer, secret)).toBe(true)
  await openFiles(page, file)
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await page.getByRole('button', { name: 'Page 1', exact: true }).click()
  await page.getByRole('button', { name: 'Add text or signature, or black out' }).click()
  await page.getByRole('button', { name: 'Black out' }).click()
}

async function showResult(page: Page) {
  await page.getByRole('button', { name: 'Back to all pages' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  // Opens the file three times, and draws the page.
  await expect(page.getByRole('heading', { name: 'Check the result' })).toBeFocused({ timeout: 20_000 })
  await expect(page.getByRole('list', { name: 'Pages' })).toHaveCount(0)
}

async function saveCopy(page: Page) {
  await showResult(page)
  await page.getByRole('button', { name: 'Save as a new PDF' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await page.getByRole('button', { name: /^private - blacked out\.pdf/ }).first().click()
  const download = page.waitForEvent('download')
  await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
  return readFile(await (await download).path())
}

/** How dark a place on the drawing of the first page is, from 0 (black) to 255. */
const brightness = (page: Page, x: number, y: number) =>
  page.getByRole('img', { name: 'Page 1', exact: true }).evaluate((canvas: HTMLCanvasElement, [left, top]) => {
    const { data } = canvas.getContext('2d')!.getImageData(canvas.width * left!, canvas.height * top!, 1, 1)
    return data[0]!
  }, [x, y])

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

test('really removes what is under a box', async ({ page }) => {
  await openPage(page)
  const { x, y, width, height } = (await page.getByRole('img', { name: 'Page 1', exact: true }).boundingBox())!
  await page.mouse.move(x + width * 0.15, y + height * 0.42)
  await page.mouse.down()
  await page.mouse.move(x + width * 0.9, y + height * 0.56, { steps: 4 })
  await page.mouse.up()
  await expect(page.getByRole('button', { name: 'Black box' })).toBeFocused()

  const saved = await saveCopy(page)
  for (const secret of secrets) expect(isInside(saved, secret), secret).toBe(false)
  expect((await textsOf(saved)).map((text) => text.trim())).toEqual(['', 'Other words'])
})

test('shows the result before saving, and can go back', async ({ page }) => {
  await openPage(page, true)
  await page.getByRole('button', { name: 'Add a box' }).click()
  for (let step = 0; step < 3; step++) await page.keyboard.press('ArrowDown')
  await showResult(page)
  await expect(page.getByText('These pages are now pictures without text, links or form fields: 1.')).toBeVisible()
  await expect(page.getByText('Something that you blacked out may also be on these pages: 2.')).toBeVisible()
  await expect.poll(() => brightness(page, 0.5, 0.505)).toBeLessThan(10)
  await expect.poll(() => brightness(page, 0.5, 0.2)).toBeGreaterThan(245)
  await page.getByRole('button', { name: 'Back to editing' }).click()
  await expect(page.getByRole('button', { name: 'Add text or signature, or black out' })).toBeFocused()
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
})

test('places, moves and resizes a box with the keyboard', async ({ page }) => {
  await openPage(page)
  await page.getByRole('button', { name: 'Black out' }).press('Tab')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Add a box' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Black box' })).toBeFocused()
  for (let step = 0; step < 15; step++) await page.keyboard.press('ArrowLeft')
  for (let step = 0; step < 35; step++) await page.keyboard.press('Shift+ArrowRight')
  for (let step = 0; step < 3; step++) await page.keyboard.press('ArrowUp')
  for (let step = 0; step < 10; step++) await page.keyboard.press('Shift+ArrowDown')
  await expect(page.getByText('15% from the left, 42% from the top, 75% wide and 15% high.')).toBeAttached()

  const saved = await saveCopy(page)
  for (const secret of secrets) expect(isInside(saved, secret), secret).toBe(false)
})

test('warns when a picture under a box is also on another page', async ({ page }) => {
  const document = await PDFDocument.create()
  const image = await document.embedPng(PNG)
  for (const [x, y] of [[80, 80], [10, 10], [0, 0]] as const) {
    const sheet = document.addPage([200, 200])
    if (x) sheet.drawImage(image, { x, y, width: 40, height: 40 })
    else sheet.drawText('Other words')
  }
  await openFiles(page, testFile('private.pdf', await document.save()))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await page.getByRole('button', { name: 'Page 1', exact: true }).click()
  await page.getByRole('button', { name: 'Add text or signature, or black out' }).click()
  await page.getByRole('button', { name: 'Black out' }).click()
  await page.getByRole('button', { name: 'Add a box' }).click()
  await showResult(page)
  await expect(page.getByText('A picture or drawing that you blacked out may also be on these pages: 2.')).toBeVisible()
})
