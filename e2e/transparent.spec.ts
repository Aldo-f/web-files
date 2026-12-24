import { readFile } from 'node:fs/promises'
import type { Locator, Page } from '@playwright/test'
import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js'
import { expect, openFiles, test, testFile } from './fixtures'

/** A PNG with a thick line of one color, and nothing else. */
async function makeLine(page: Page, color: string): Promise<Uint8Array> {
  const bytes = await page.evaluate(async (color) => {
    const canvas = document.createElement('canvas')
    Object.assign(canvas, { width: 200, height: 120 })
    const context = canvas.getContext('2d')!
    context.fillStyle = color
    context.fillRect(0, 50, 200, 20)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve))
    return [...new Uint8Array(await blob!.arrayBuffer())]
  }, color)
  return new Uint8Array(bytes)
}

async function makeDocument(picture: Uint8Array): Promise<Uint8Array> {
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const drawing = 'http://schemas.openxmlformats.org/drawingml/2006'
  const relationship = (type: string, target: string) =>
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    `<Relationship Id="r1" Type="${office}/${type}" Target="${target}"/></Relationships>`
  const writer = new ZipWriter(new BlobWriter())
  await writer.add('[Content_Types].xml', new TextReader(
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/></Types>',
  ))
  await writer.add('_rels/.rels', new TextReader(relationship('officeDocument', 'word/document.xml')))
  await writer.add('word/_rels/document.xml.rels', new TextReader(relationship('image', 'media/line.png')))
  await writer.add('word/media/line.png', new Uint8ArrayReader(picture))
  await writer.add('word/document.xml', new TextReader(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${office}" ` +
    `xmlns:wp="${drawing}/wordprocessingDrawing" xmlns:a="${drawing}/main" xmlns:pic="${drawing}/picture">` +
    '<w:body><w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="r1"/></pic:blipFill>' +
    '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>',
  ))
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

/** How much the line differs from the lightest and darkest place around it, from 0 to 255. */
async function visibility(picture: Locator): Promise<number> {
  const screenshot = (await picture.screenshot()).toString('base64')
  return picture.page().evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    const lightness = (x: number, y: number) => context.getImageData(x, y, 1, 1).data[1]!
    const line = lightness(bitmap.width / 2, bitmap.height / 2)
    const around = Array.from({ length: bitmap.width - 20 }, (_, index) => lightness(index + 10, bitmap.height * 0.2))
    return Math.max(...around.map((value) => Math.abs(value - line)))
  }, screenshot)
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const color of ['#141414', '#ffffff']) {
    test(`shows a transparent picture in ${color} in the ${colorScheme} theme`, async ({ page }) => {
      await page.emulateMedia({ colorScheme })
      await page.goto('./')
      const line = await makeLine(page, color)
      await openFiles(page, testFile('line.png', line), testFile('letter.docx', await makeDocument(line)))

      await page.getByRole('button', { name: 'letter.docx', exact: true }).click()
      const inDocument = page.locator('.document img')
      await expect(inDocument).toHaveJSProperty('naturalWidth', 200)
      expect(await visibility(inDocument)).toBeGreaterThan(60)

      await page.getByRole('button', { name: 'line.png', exact: true }).click()
      const preview = page.locator('.stage img')
      await expect(preview).toHaveJSProperty('naturalWidth', 200)
      expect(await visibility(preview)).toBeGreaterThan(60)
      await page.getByRole('button', { name: 'Rotate right' }).click()
      await page.getByRole('button', { name: 'Rotate left' }).click()
      expect(await visibility(page.locator('.stage canvas'))).toBeGreaterThan(60)

      await page.getByRole('button', { name: 'Thumbnails' }).click()
      const thumbnail = page.locator('.thumbnail canvas:visible')
      await expect(thumbnail).toHaveCount(1)
      expect(await visibility(thumbnail)).toBeGreaterThan(60)
    })
  }
}

test('keeps a changed picture transparent when it is saved', async ({ page }) => {
  await page.goto('./')
  await openFiles(page, testFile('line.png', await makeLine(page, '#141414')))
  await page.getByRole('button', { name: 'Rotate right' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download', exact: true }).first().click()
  const saved = (await readFile(await (await download).path())).toString('base64')
  const alpha = await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    return [context.getImageData(5, 5, 1, 1).data[3], context.getImageData(60, 5, 1, 1).data[3]]
  }, saved)
  expect(alpha).toEqual([0, 255])
})
