import { readFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'
import type { Page } from '@playwright/test'
import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib'
import { expect, openFiles, test, testFile } from './fixtures'

/** A page of paper with letters, with the small colour differences of a real scan and a red strip at the top. As base64. */
const scan = (page: Page, width: number, height: number) =>
  page.evaluate(async ([width, height]) => {
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')!
    context.fillStyle = '#f4f0e8'
    context.fillRect(0, 0, width, height)
    context.fillStyle = '#222'
    context.font = '42px serif'
    for (let y = 400; y < height; y += 70) context.fillText('A letter from the school about the trip to the sea in June', 200, y)
    const image = context.getImageData(0, 0, width, height)
    let seed = 1
    for (let index = 0; index < image.data.length; index++) {
      seed = (seed * 16807) % 2147483647
      if (index % 4 !== 3) image.data[index]! += (seed % 13) - 6
    }
    context.putImageData(image, 0, 0)
    context.fillStyle = '#d02020'
    context.fillRect(0, 0, width, 200)
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })
    const reader = new FileReader()
    reader.readAsDataURL(blob)
    await new Promise((resolve) => (reader.onload = resolve))
    return (reader.result as string).split(',')[1]!
  }, [width, height] as const)

/** A JPG with one colour per pixel, which browsers can't make. All its blocks are the same grey. */
function greyJpg(side: number) {
  const part = (marker: number, ...bytes: number[]) => [0xff, marker, (bytes.length + 2) >> 8, (bytes.length + 2) & 255, ...bytes]
  const oneCode = [1, ...Array<number>(15).fill(0), 0]
  return Buffer.from([
    0xff, 0xd8,
    ...part(0xfe, ...Array<number>(60_000).fill(65)),
    ...part(0xdb, 0, ...Array<number>(64).fill(1)),
    ...part(0xc0, 8, side >> 8, side & 255, side >> 8, side & 255, 1, 1, 0x11, 0),
    ...part(0xc4, 0, ...oneCode),
    ...part(0xc4, 0x10, ...oneCode),
    ...part(0xda, 1, 1, 0, 0, 63, 0),
    ...Array<number>(Math.ceil((side / 8) ** 2 / 4)).fill(0),
    0xff, 0xd9,
  ])
}

const pictures = (doc: PDFDocument) =>
  new Map(
    doc.context.enumerateIndirectObjects().flatMap(([ref, object]) =>
      object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image') ? [[ref, object] as const] : [],
    ),
  )
const numberOf = ({ dict }: PDFRawStream, key: string) => dict.lookup(PDFName.of(key), PDFNumber).asNumber()

/** The colour near the top and in the middle of a JPG. */
const coloursOf = (page: Page, { contents }: PDFRawStream) =>
  page.evaluate(async (bytes) => {
    const blob = new Blob([Uint8Array.from(atob(bytes), (letter) => letter.charCodeAt(0))])
    const bitmap = await createImageBitmap(blob)
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    return [0.02, 0.5].map((part) => [...context.getImageData(4, Math.floor(bitmap.height * part), 1, 1).data.slice(0, 3)])
  }, Buffer.from(contents).toString('base64'))

async function saveSmaller(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Make smaller' })
  await dialog.getByRole('button', { name: 'Save' }).click()
  await page.getByRole('dialog', { name: 'Save as a new PDF' }).getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await page.getByRole('button', { name: /^scan - smaller\.pdf/ }).first().click()
  await expect(page.getByRole('heading', { name: 'scan - smaller.pdf' })).toBeVisible()
  const download = page.waitForEvent('download')
  await page.locator('section').getByRole('button', { name: 'Download', exact: true }).click()
  return readFile(await (await download).path())
}

test.beforeEach(async ({ page }) => {
  await page.goto('./')
})

test('makes a scan at least 3 times smaller, and keeps its text and links', async ({ page }) => {
  const doc = await PDFDocument.create()
  const jpg = Buffer.from(await scan(page, 2480, 3508), 'base64')
  // Phones say how to turn a photo, but a PDF doesn't use that.
  const details = Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0', 'latin1')
  const turned = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, details.length + 2]), details, jpg.subarray(2)])
  for (const bytes of [jpg, turned]) {
    const one = doc.addPage([595, 842])
    one.drawImage(await doc.embedJpg(bytes), { x: 0, y: 0, width: 595, height: 842 })
    one.drawText('Words to search')
  }
  const link = { Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 50, 50], Dest: [doc.getPage(1).ref, 'Fit'] }
  doc.getPage(0).node.set(PDFName.of('Annots'), doc.context.obj([link]))
  const original = Buffer.from(await doc.save())
  await openFiles(page, testFile('scan.pdf', original))
  await page.getByRole('button', { name: 'Make smaller' }).click()
  await expect(page.getByRole('dialog').getByRole('status')).toHaveText(/^From .* to .*, \d+% smaller\.$/, { timeout: 25_000 })

  const saved = await saveSmaller(page)
  expect(original.length / saved.length).toBeGreaterThan(3)
  const result = await PDFDocument.load(saved)
  const found = [...pictures(result).values()]
  expect(found.map((picture) => [numberOf(picture, 'Width'), numberOf(picture, 'Height')])).toEqual([[1240, 1754], [1240, 1754]])
  for (const picture of found) {
    const [top, middle] = await coloursOf(page, picture)
    expect(Math.abs(top![0]! - 0xd0) + Math.abs(top![1]! - 0x20)).toBeLessThan(20)
    expect(Math.abs(middle![0]! - 0xf4) + Math.abs(middle![2]! - 0xe8)).toBeLessThan(20)
  }
  const [note] = result.getPage(0).node.Annots()!.asArray()
  const target = result.context.lookup(note, PDFDict).lookup(PDFName.of('Dest'))
  expect(String(target)).toContain(String(result.getPage(1).ref))
  await page.getByRole('button', { name: 'Edit pages' }).click()
  await expect(page.locator('canvas')).toHaveCount(2)
})

test('makes other kinds of pictures smaller too, and leaves out what it can’t', async ({ page }) => {
  const doc = await PDFDocument.create()
  const { context } = doc
  const side = 800
  const add = (bytes: Uint8Array, dict: Record<string, unknown>) =>
    context.register(context.stream(bytes, { Type: 'XObject', Subtype: 'Image', Width: side, Height: side, BitsPerComponent: 8, ...dict } as never))
  // Every row as in a PNG, with the difference from the pixel before it.
  let seed = 1
  const difference = () => ((seed = (seed * 16807) % 2147483647) % 5) - 2
  const row = () => [1, ...Array.from({ length: side * 3 }, (_, place) => (place < 3 ? 100 : difference()))]
  const rows = Buffer.from(Array.from({ length: side }, row).flat())
  const flat = Buffer.alloc(side * side, 90)
  for (let index = 0; index < flat.length; index++) flat[index]! += (index * index) % 7
  const predictor = { Predictor: 15, Colors: 3, Columns: side }
  const mask = add(flat, { ColorSpace: 'DeviceGray' })
  const profile = context.register(context.stream('profile', { N: 3 }))
  const smaller: Record<string, PDFRef> = {
    lossless: add(deflateSync(rows), { ColorSpace: 'DeviceRGB', Filter: 'FlateDecode', DecodeParms: predictor }),
    grey: add(flat, { ColorSpace: 'DeviceGray', SMask: mask }),
    greyJpg: add(greyJpg(side), { ColorSpace: 'DeviceGray', Filter: 'DCTDecode' }),
    packedJpg: add(Buffer.from(`${Buffer.from(await scan(page, side, side), 'base64').toString('hex')}>`), {
      ColorSpace: ['ICCBased', profile], Filter: ['ASCIIHexDecode', 'DCTDecode'],
    }),
  }
  const same: Record<string, PDFRef> = {
    mask,
    colourMask: add(flat, { ColorSpace: 'DeviceGray', Mask: [1, 2] }),
    decode: add(flat, { ColorSpace: 'DeviceGray', Decode: [1, 0] }),
    ink: add(flat, { ColorSpace: 'DeviceCMYK', Width: side / 2, Height: side / 2 }),
  }
  const all = { ...smaller, ...same }
  // Inside a group, on a page of 2 by 2 inches.
  const group = context.register(context.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 144, 144], Resources: { XObject: all } }))
  doc.addPage([144, 144]).node.set(PDFName.of('Resources'), context.obj({ XObject: { group } }))
  const before = pictures(await PDFDocument.load(await doc.save()))
  await openFiles(page, testFile('scan.pdf', await doc.save()))
  await page.getByRole('button', { name: 'Make smaller' }).click()
  await page.getByRole('combobox', { name: 'Use' }).selectOption('Good for printing (200 dpi)')
  await expect(page.getByRole('dialog').getByRole('status')).toHaveText(/smaller\.$/, { timeout: 15_000 })

  const after = pictures(await PDFDocument.load(await saveSmaller(page)))
  for (const [name, ref] of Object.entries(smaller)) {
    const picture = after.get(ref)!
    expect([name, numberOf(picture, 'Width'), String(picture.dict.get(PDFName.of('Filter')))]).toEqual([name, 400, '/DCTDecode'])
    expect(picture.contents.length).toBeLessThan(before.get(ref)!.contents.length)
  }
  expect(String(after.get(smaller.grey!)!.dict.get(PDFName.of('ColorSpace')))).toBe('/DeviceRGB')
  expect((await coloursOf(page, after.get(smaller.grey!)!))[1]![0]).toBeGreaterThan(85)
  expect((await coloursOf(page, after.get(smaller.greyJpg!)!))[1]).toEqual([128, 128, 128])
  for (const [name, ref] of Object.entries(same)) {
    expect([name, Buffer.from(after.get(ref)!.contents).equals(Buffer.from(before.get(ref)!.contents))]).toEqual([name, true])
  }
})

test('says so when a PDF hardly gets smaller', async ({ page }) => {
  const doc = await PDFDocument.create()
  doc.addPage().drawText('Only text')
  await openFiles(page, testFile('text.pdf', await doc.save()))
  await page.getByRole('button', { name: 'Make smaller' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('status')).toHaveText(/hardly gets smaller/)
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('button', { name: 'Make smaller' })).toBeFocused()
})
