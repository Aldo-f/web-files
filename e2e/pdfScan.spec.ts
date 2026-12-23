import type { Page } from '@playwright/test'
import { PDFDocument, PDFName, PDFString } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

const SIDE = 64

/** The left half white and the right half black, as a fax sends it (CCITT G4). */
function faxPicture() {
  const firstLine = '001' + '00011011' + '000001101010'
  const sameAsAbove = '11'
  const end = '000000000001'.repeat(2)
  const bits = firstLine + sameAsAbove.repeat(SIDE - 1) + end
  return Uint8Array.from(bits.match(/.{1,8}/g)!, (byte) => parseInt(byte.padEnd(8, '0'), 2))
}

const number32 = (value: number) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]

/** The same picture as an office scanner writes it. */
function scannerPicture() {
  const segment = (index: number, type: number, data: number[]) =>
    [...number32(index), type, 0, 1, ...number32(data.length), ...data]
  const size = [...number32(SIDE), ...number32(SIDE)]
  const pageInfo = [...size, ...number32(0), ...number32(0), 0, 0, 0]
  const region = [...size, ...number32(0), ...number32(0), 0, 1, ...faxPicture()]
  return Uint8Array.from([...segment(0, 48, pageInfo), ...segment(1, 38, region)])
}

/** JPEG 2000 without any details, which is an even grey. */
function greyPicture() {
  const number16 = (value: number) => [value >> 8, value & 255]
  const size = [...number32(SIDE), ...number32(SIDE)]
  const origin = [...number32(0), ...number32(0)]
  return Uint8Array.from([
    0xff, 0x4f,
    0xff, 0x51, ...number16(41), ...number16(0), ...size, ...origin, ...size, ...origin, ...number16(1), 7, 1, 1,
    0xff, 0x52, ...number16(12), 0, 0, ...number16(1), 0, 0, 4, 4, 0, 1,
    0xff, 0x5c, ...number16(4), 0x40, 8 << 3,
    0xff, 0x90, ...number16(10), ...number16(0), ...number32(15), 0, 1,
    0xff, 0x93, 0, 0xff, 0xd9,
  ])
}

type Scan = [filter: string, picture: Uint8Array, settings: object]
const SCANS: Scan[] = [
  ['JBIG2Decode', scannerPicture(), { BitsPerComponent: 1 }],
  ['CCITTFaxDecode', faxPicture(), {
    BitsPerComponent: 1, DecodeParms: { K: -1, Columns: SIDE, Rows: SIDE },
  }],
  ['JPXDecode', greyPicture(), { BitsPerComponent: 8 }],
]

async function makeScan(scans: Scan[]) {
  const document = await PDFDocument.create()
  for (const [filter, picture, settings] of scans) {
    const image = document.context.stream(picture, {
      Type: 'XObject', Subtype: 'Image', Width: SIDE, Height: SIDE, ColorSpace: 'DeviceGray', Filter: filter, ...settings,
    } as never)
    const page = document.addPage([200, 200])
    page.node.set(PDFName.of('Resources'), document.context.obj({ XObject: { Scan: document.context.register(image) } }))
    const drawing = document.context.stream('q 200 0 0 200 0 0 cm /Scan Do Q')
    page.node.set(PDFName.of('Contents'), document.context.register(drawing))
  }
  return document
}

/** The darkest value in the right half of a page. White is 255. */
const darkest = (page: Page, index: number) =>
  page.locator('canvas').nth(index).evaluate((canvas: HTMLCanvasElement) => {
    if (!canvas.width) return 255
    const { data } = canvas.getContext('2d')!.getImageData(canvas.width / 2, 0, canvas.width / 2, canvas.height)
    return data.reduce((least, value, position) => (position % 4 === 3 ? least : Math.min(least, value)), 255)
  })

const NOTE = 'Part of this page can\u2019t be shown here.'

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

async function expectScans(page: Page) {
  await openFiles(page, testFile('scan.pdf', await (await makeScan(SCANS)).save()))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  for (const [index, limit] of [10, 10, 140].entries()) await expect.poll(() => darkest(page, index)).toBeLessThan(limit)
  await expect(page.getByText(NOTE)).toHaveCount(0)
}

test('shows scans in the page editor and when signing', async ({ page }) => {
  await expectScans(page)
  await page.getByRole('button', { name: 'Page 1' }).click()
  await page.getByRole('button', { name: 'Add text or signature' }).click()
  await expect.poll(() => darkest(page, 0)).toBeLessThan(10)
})

test('shows scans without a connection', async ({ page, context }) => {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) {
      await new Promise((done) => navigator.serviceWorker.addEventListener('controllerchange', done))
    }
  })
  await context.setOffline(true)
  await page.reload()
  await expectScans(page)
})

test('tells when a picture can not be shown', async ({ page }) => {
  const [, , [filter, picture, settings]] = SCANS as [Scan, Scan, Scan]
  const damaged: Scan = [filter, picture.slice(0, 40), settings]
  await openFiles(page, testFile('scan.pdf', await (await makeScan([damaged, SCANS[0]!])).save()))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await expect(page.getByRole('button', { name: 'Page 1' }).getByText(NOTE)).toBeVisible()
  await expect.poll(() => darkest(page, 1)).toBeLessThan(10)
  await expect(page.getByText(NOTE)).toHaveCount(1)
})

test('shows Japanese text in a font that is not in the file', async ({ page }) => {
  const document = await PDFDocument.create()
  const { context } = document
  const descendant = context.obj({
    Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'HeiseiKakuGo-W5', DW: 1000,
  })
  const ordering = context.obj({ Supplement: 2 })
  ordering.set(PDFName.of('Registry'), PDFString.of('Adobe'))
  ordering.set(PDFName.of('Ordering'), PDFString.of('Japan1'))
  descendant.set(PDFName.of('CIDSystemInfo'), ordering)
  const font = context.register(
    context.obj({
      Type: 'Font', Subtype: 'Type0', BaseFont: 'HeiseiKakuGo-W5', Encoding: 'UniJIS-UCS2-H',
      DescendantFonts: [context.register(descendant)],
    }),
  )
  const sheet = document.addPage([200, 200])
  sheet.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font } }))
  const drawing = context.stream('BT /F1 60 Tf 60 80 Td <65E5672C> Tj ET')
  sheet.node.set(PDFName.of('Contents'), context.register(drawing))
  await openFiles(page, testFile('japanese.pdf', await document.save()))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await expect.poll(() => darkest(page, 0)).toBeLessThan(100)
})
